import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { realClock } from '../../src/lib/clock.ts'
import { silentLogger } from '../../src/lib/log.ts'
import { EventReporter } from '../../src/run/events.ts'
import { FakeClock, flush } from '../helpers/fake-clock.ts'
import { DISPATCH, FakeApi } from '../helpers/fake-api.ts'

function reporter(api: FakeApi, clock = new FakeClock(), extra: Partial<ConstructorParameters<typeof EventReporter>[0]> = {}) {
  api.now = () => clock.now()
  return new EventReporter({
    callbackBaseUrl: DISPATCH.callbackBaseUrl, runId: DISPATCH.runId, dispatchId: DISPATCH.dispatchId, runToken: DISPATCH.runToken,
    botInstanceId: 'bot-test', clock, log: silentLogger, fetch: api.fetch, heartbeatMs: 30_000,
    retry: { attempts: 5, baseMs: 1000, maxMs: 8000 }, ...extra,
  })
}

test('seq starts at 1 and strictly increases; events carry dispatchId, instance and bearer token', async () => {
  const api = new FakeApi()
  const r = reporter(api)
  assert.equal(await r.send('joining', { step: 'run.joining' }), 'accepted')
  assert.equal(await r.send('lobby'), 'accepted')
  assert.equal(await r.send('failed', { reason: 'lobby_timeout', step: 's', detail: 'd' }), 'accepted')
  assert.deepEqual(api.events.map(e => [e.seq, e.state]), [[1, 'joining'], [2, 'lobby'], [3, 'failed']])
  for (const c of api.calls) {
    assert.equal(c.headers.authorization, `Bearer ${DISPATCH.runToken}`)
    assert.equal(c.url, `http://api:3001/api/meeting-bot/runs/${DISPATCH.runId}/events`)
    assert.equal(c.event!.dispatchId, DISPATCH.dispatchId)
    assert.equal(c.event!.botInstanceId, 'bot-test')
  }
})

test('network errors and 5xx are retried with backoff, re-sending the same seq (safe replay)', async () => {
  const api = new FakeApi()
  const clock = new FakeClock()
  let n = 0
  api.onEvent = () => (++n === 1 ? 'network-error' : n === 2 ? { status: 503 } : { status: 204 })
  const r = reporter(api, clock)
  const p = r.send('joining')
  await clock.advance(10_000)
  assert.equal(await p, 'accepted')
  assert.deepEqual(api.events.map(e => e.seq), [1, 1, 1])
  assert.equal(api.calls[1].at - api.calls[0].at, 1000)
  assert.equal(api.calls[2].at - api.calls[1].at, 2000)
})

test('events are delivered strictly in order even while an earlier one is retrying', async () => {
  const api = new FakeApi()
  const clock = new FakeClock()
  let n = 0
  api.onEvent = () => (++n === 1 ? { status: 500 } : { status: 204 })
  const r = reporter(api, clock)
  const a = r.send('joining'); const b = r.send('lobby'); const c = r.send('joined')
  await clock.advance(5000)
  assert.deepEqual(await Promise.all([a, b, c]), ['accepted', 'accepted', 'accepted'])
  assert.deepEqual(api.events.map(e => e.seq), [1, 1, 2, 3])
})

for (const [label, resp, why] of [
  ['409 run_terminal', { status: 409, body: { error: 'run_terminal' } }, 'run_terminal'],
  ['409 superseded', { status: 409, body: { error: 'superseded' } }, 'superseded'],
  ['401 (token revoked)', { status: 401, body: { error: 'unauthorized' } }, 'unauthorized'],
] as const) {
  test(`${label} rejects the run once, is not retried, and stops all further events`, async () => {
    const api = new FakeApi()
    api.onEvent = c => (c.event!.seq === 2 ? resp : { status: 204 })
    const r = reporter(api)
    const seen: string[] = []
    r.onRejected(x => seen.push(x))
    r.heartbeat(true)
    assert.equal(await r.send('joining'), 'accepted')
    assert.equal(await r.send('lobby'), 'rejected')
    assert.equal(await r.send('joined'), 'rejected')
    assert.deepEqual(seen, [why])
    assert.equal(r.rejectedWith, why)
    assert.equal(api.calls.length, 2)
  })
}

test('a 409 that is not run_terminal/superseded (illegal transition) is refused, not retried, run continues', async () => {
  const api = new FakeApi()
  api.onEvent = c => (c.event!.seq === 1 ? { status: 409, body: { error: 'illegal_transition' } } : { status: 204 })
  const r = reporter(api)
  assert.equal(await r.send('joined'), 'refused')
  assert.equal(r.rejectedWith, null)
  assert.equal(await r.send('recording'), 'accepted')
  assert.equal(api.calls.length, 2)
})

test('gives up after the retry budget', async () => {
  const api = new FakeApi()
  const clock = new FakeClock()
  api.onEvent = () => ({ status: 502 })
  const r = reporter(api, clock, { retry: { attempts: 3, baseMs: 100, maxMs: 100 } })
  const p = r.send('joining')
  await clock.advance(1000)
  assert.equal(await p, 'gave_up')
  assert.equal(api.calls.length, 3)
})

test('heartbeats repeat the current state every 30 s and stop after failed', async () => {
  const api = new FakeApi()
  const clock = new FakeClock()
  const r = reporter(api, clock)
  await r.send('joining')
  r.heartbeat(true)
  await clock.advance(30_000)
  await r.send('lobby')
  await clock.advance(60_000)
  await r.send('failed', { reason: 'lobby_timeout' })
  await clock.advance(120_000)
  assert.deepEqual(api.events.map(e => `${e.seq}:${e.state}${e.step === 'heartbeat' ? '♥' : ''}`),
    ['1:joining', '2:joining♥', '3:lobby', '4:lobby♥', '5:lobby♥', '6:failed'])
  const gaps = api.calls.slice(1).map((c, i) => c.at - api.calls[i].at)
  assert.ok(gaps.every(g => g <= 30_000), `gaps ${gaps}`)
})

test('heartbeats are skipped while an event is still in flight (no pile-up)', async () => {
  const api = new FakeApi()
  const clock = new FakeClock()
  api.onEvent = () => ({ status: 503 })
  const r = reporter(api, clock, { retry: { attempts: 100, baseMs: 60_000, maxMs: 60_000 } })
  void r.send('joining')
  r.heartbeat(true)
  await clock.advance(200_000)
  assert.ok(api.events.every(e => e.seq === 1), 'only seq 1 attempts while it is still retrying')
})

test('wire format against a real HTTP server', async () => {
  const bodies: unknown[] = []
  const srv = createServer((req, res) => {
    let b = ''
    req.on('data', d => { b += d })
    req.on('end', () => { bodies.push({ path: req.url, auth: req.headers.authorization, type: req.headers['content-type'], body: JSON.parse(b) }); res.writeHead(204).end() })
  })
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r))
  const port = (srv.address() as AddressInfo).port
  const r = new EventReporter({ callbackBaseUrl: `http://127.0.0.1:${port}`, runId: DISPATCH.runId, dispatchId: DISPATCH.dispatchId, runToken: DISPATCH.runToken, botInstanceId: 'bot-x', clock: realClock, log: silentLogger })
  assert.equal(await r.send('joining', { step: 'run.joining' }), 'accepted')
  srv.close()
  await flush()
  const got = bodies[0] as { path: string, auth: string, type: string, body: Record<string, unknown> }
  assert.equal(got.path, `/api/meeting-bot/runs/${DISPATCH.runId}/events`)
  assert.equal(got.auth, `Bearer ${DISPATCH.runToken}`)
  assert.equal(got.type, 'application/json')
  assert.equal(got.body.seq, 1)
  assert.equal(got.body.contractVersion, 1)
})

test('only 204 acknowledges an event (a 200 from a proxy page does not)', async () => {
  const api = new FakeApi()
  api.onEvent = () => ({ status: 200, body: { ok: true } })
  const r = reporter(api)
  assert.equal(await r.send('joining'), 'refused')
})
