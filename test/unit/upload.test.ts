import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { silentLogger } from '../../src/lib/log.ts'
import { uploadAudio } from '../../src/run/upload.ts'
import { FakeClock } from '../helpers/fake-clock.ts'
import { DISPATCH, FakeApi } from '../helpers/fake-api.ts'

async function audioFile() {
  const dir = await mkdtemp(join(tmpdir(), 'semaje-up-'))
  const f = join(dir, 'r.ogg')
  await writeFile(f, Buffer.alloc(4096, 1))
  return f
}

async function run(api: FakeApi, attempts = 5) {
  const clock = new FakeClock()
  api.now = () => clock.now()
  const p = uploadAudio({ callbackBaseUrl: DISPATCH.callbackBaseUrl, runId: DISPATCH.runId, runToken: DISPATCH.runToken, botInstanceId: 'bot-i', file: await audioFile(), durationSec: 12.34, clock, log: silentLogger, fetch: api.fetch, retry: { attempts, baseMs: 2000, maxMs: 60_000 } })
  await clock.advance(10 * 60_000)
  return p
}

test('PUTs the raw ogg with the contract headers', async () => {
  const api = new FakeApi()
  const r = await run(api)
  assert.deepEqual(r, { kind: 'accepted', jobId: '0e7a1c2b-3d4e-4f50-8a6b-7c8d9e0f1a2b', attempts: 1 })
  const c = api.audioPuts[0]
  assert.equal(c.url, `http://api:3001/api/meeting-bot/runs/${DISPATCH.runId}/audio`)
  assert.equal(c.headers['content-type'], 'audio/ogg')
  assert.equal(c.headers.authorization, `Bearer ${DISPATCH.runToken}`)
  assert.equal(c.headers['x-semaje-bot-instance'], 'bot-i')
  assert.equal(c.headers['x-semaje-audio-duration-sec'], '12.3')
  assert.equal(c.bodyBytes, 4096)
})

test('retries network errors, 5xx and 429 with backoff, then succeeds (idempotent PUT)', async () => {
  const api = new FakeApi()
  const seq: ReturnType<FakeApi['onAudio']>[] = ['network-error', { status: 503 }, { status: 429 }]
  const accept = api.onAudio
  api.onAudio = c => seq.shift() ?? accept(c)
  const r = await run(api)
  assert.equal(r.kind, 'accepted')
  assert.equal(r.attempts, 4)
  const t = api.audioPuts.map(c => c.at)
  assert.deepEqual(t.slice(1).map((x, i) => x - t[i]), [2000, 4000, 8000])
})

test('gives up after the budget -> failed with a detail', async () => {
  const api = new FakeApi()
  api.onAudio = () => ({ status: 500 })
  const r = await run(api, 3)
  assert.equal(r.kind, 'failed')
  assert.equal(api.audioPuts.length, 3)
  assert.match((r as { detail: string }).detail, /3 attempt/)
})

test('401 and 409 run_terminal/superseded are rejections, never retried', async () => {
  for (const resp of [{ status: 401 }, { status: 409, body: { error: 'run_terminal' } }, { status: 409, body: { error: 'superseded' } }]) {
    const api = new FakeApi()
    api.onAudio = () => resp
    const r = await run(api)
    assert.equal(r.kind, 'rejected', JSON.stringify(resp))
    assert.equal(api.audioPuts.length, 1)
  }
})

test('other 4xx fail immediately', async () => {
  const api = new FakeApi()
  api.onAudio = () => ({ status: 413 })
  const r = await run(api)
  assert.equal(r.kind, 'failed')
  assert.equal(api.audioPuts.length, 1)
})

test('a 202 without a valid BotAudioAccepted for this run is not trusted: retried, then failed (file is kept by the caller)', async () => {
  const api = new FakeApi()
  api.onAudio = () => ({ status: 202, body: '<html>proxy</html>' })
  const r = await run(api, 3)
  assert.equal(r.kind, 'failed')
  assert.equal(api.audioPuts.length, 3)
  const api2 = new FakeApi()
  api2.onAudio = () => ({ status: 202, body: { runId: '11111111-2222-4333-8444-555555555555', state: 'processing', jobId: '0e7a1c2b-3d4e-4f50-8a6b-7c8d9e0f1a2b' } })
  assert.equal((await run(api2, 2)).kind, 'failed', 'jobId for another run is not an acknowledgment')
  const api3 = new FakeApi()
  api3.onAudio = () => ({ status: 200, body: { runId: DISPATCH.runId, state: 'processing', jobId: '0e7a1c2b-3d4e-4f50-8a6b-7c8d9e0f1a2b' } })
  assert.equal((await run(api3, 2)).kind, 'failed', 'only 202 counts')
})
