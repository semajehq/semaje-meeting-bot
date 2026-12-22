import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { BotStatus, type BotDispatchRequest } from '../../src/contract.ts'
import { ConfigError, loadConfig } from '../../src/config.ts'
import { silentLogger } from '../../src/lib/log.ts'
import type { MeetingRun, RunOutcome } from '../../src/run/lifecycle.ts'
import { RunManager } from '../../src/run/manager.ts'
import { bearerMatches, createBotServer, validateDispatch } from '../../src/server.ts'
import { DISPATCH } from '../helpers/fake-api.ts'

const SECRET = 's'.repeat(40)

class FakeRun {
  stopped = 0
  finish!: (o: RunOutcome) => void
  done = new Promise<RunOutcome>(r => { this.finish = r })
  constructor(readonly req: BotDispatchRequest) {}
  get runId() { return this.req.runId }
  get dispatchId() { return this.req.dispatchId }
  stop() { this.stopped++ }
}

async function start() {
  const runs: FakeRun[] = []
  const manager = new RunManager({ createRun: req => { const r = new FakeRun(req); runs.push(r); return r as unknown as MeetingRun }, signedIn: () => true, version: '1.0.0', log: silentLogger })
  const server = createBotServer({ secret: SECRET, manager, log: silentLogger })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const call = (method: string, path: string, body?: unknown, auth = `Bearer ${SECRET}`) =>
    fetch(base + path, { method, headers: { authorization: auth, 'content-type': 'application/json' }, body: body === undefined || method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body) })
  return { runs, manager, call, close: () => new Promise(r => server.close(r)) }
}

test('healthz needs no auth; everything else needs the bearer secret', async t => {
  const s = await start(); t.after(s.close)
  assert.equal((await s.call('GET', '/healthz', undefined, '')).status, 200)
  for (const [m, p] of [['GET', '/v1/status'], ['POST', '/v1/runs'], ['POST', `/v1/runs/${DISPATCH.runId}/stop`]]) {
    assert.equal((await s.call(m, p, DISPATCH, '')).status, 401, p)
    assert.equal((await s.call(m, p, DISPATCH, `Bearer ${SECRET}x`)).status, 401, p)
    assert.equal((await s.call(m, p, DISPATCH, `Basic ${SECRET}`)).status, 401, p)
  }
  assert.equal(s.runs.length, 0)
})

test('POST /v1/runs: 202, idempotent on dispatchId, 409 busy for another dispatch, free again after the run ends', async t => {
  const s = await start(); t.after(s.close)
  const r1 = await s.call('POST', '/v1/runs', DISPATCH)
  assert.equal(r1.status, 202)
  assert.deepEqual(await r1.json(), { runId: DISPATCH.runId, accepted: true })
  assert.equal((await s.call('POST', '/v1/runs', DISPATCH)).status, 202)
  assert.equal(s.runs.length, 1, 'same dispatchId does not start a second run')
  const other = { ...DISPATCH, runId: '11111111-2222-4333-8444-555555555555', dispatchId: '66666666-7777-4888-8999-000000000000' }
  const busy = await s.call('POST', '/v1/runs', other)
  assert.equal(busy.status, 409)
  assert.deepEqual(await busy.json(), { error: 'busy', activeRunId: DISPATCH.runId })
  const st = BotStatus.parse(await (await s.call('GET', '/v1/status')).json())
  assert.deepEqual(st, { contractVersion: 1, busy: true, activeRunId: DISPATCH.runId, googleSignedIn: true, version: '1.0.0' })

  s.runs[0].finish({ kind: 'uploaded', jobId: 'j', endReason: 'ended' })
  await new Promise(r => setTimeout(r, 10))
  assert.equal((await s.call('POST', '/v1/runs', DISPATCH)).status, 202, 'replayed dispatch after completion is acknowledged')
  assert.equal(s.runs.length, 1, '...but not run again')
  assert.equal((await s.call('POST', '/v1/runs', other)).status, 202)
  assert.equal(s.runs.length, 2)
})

test('POST /v1/runs: 400 for contract violations and for the bot-side stricter checks', async t => {
  const s = await start(); t.after(s.close)
  for (const bad of [
    { ...DISPATCH, joinUrl: 'https://evil.example.com/abc-defg-hij' },
    { ...DISPATCH, provider: 'zoom' },
    { ...DISPATCH, contractVersion: 2 },
    { ...DISPATCH, joinUrl: 'https://meet.google.com:443/abc-defg-hij' },
    { ...DISPATCH, callbackBaseUrl: 'file:///etc/passwd' },
    { ...DISPATCH, callbackBaseUrl: 'http://u:p@api:3001' },
    { ...DISPATCH, runToken: 'short' },
  ]) {
    const r = await s.call('POST', '/v1/runs', bad)
    assert.equal(r.status, 400, JSON.stringify(bad))
    assert.equal((await r.json()).error, 'invalid_request')
  }
  assert.equal((await s.call('POST', '/v1/runs', '{not json')).status, 400)
  assert.equal((await s.call('POST', '/v1/runs', 'x'.repeat(70_000))).status, 413)
  assert.equal(s.runs.length, 0)
})

test('POST /v1/runs/:runId/stop: 204 for the active run, 404 otherwise', async t => {
  const s = await start(); t.after(s.close)
  assert.equal((await s.call('POST', `/v1/runs/${DISPATCH.runId}/stop`)).status, 404)
  await s.call('POST', '/v1/runs', DISPATCH)
  assert.equal((await s.call('POST', '/v1/runs/00000000-0000-4000-8000-000000000000/stop')).status, 404)
  assert.equal((await s.call('POST', `/v1/runs/${DISPATCH.runId}/stop`)).status, 204)
  assert.equal(s.runs[0].stopped, 1)
})

test('validateDispatch fills the contract defaults', () => {
  const { lobbyTimeoutSec, maxDurationSec, aloneTimeoutSec, ...rest } = DISPATCH
  void lobbyTimeoutSec; void maxDurationSec; void aloneTimeoutSec
  const v = validateDispatch(rest)
  assert.ok(v.ok)
  if (v.ok) assert.deepEqual([v.req.lobbyTimeoutSec, v.req.maxDurationSec, v.req.aloneTimeoutSec], [600, 14400, 120])
})

test('bearerMatches is exact', () => {
  assert.equal(bearerMatches(`Bearer ${SECRET}`, SECRET), true)
  assert.equal(bearerMatches(`bearer ${SECRET}`, SECRET), true)
  assert.equal(bearerMatches(undefined, SECRET), false)
  assert.equal(bearerMatches('Bearer ', SECRET), false)
  assert.equal(bearerMatches(`Bearer ${SECRET.slice(1)}`, SECRET), false)
})

test('the bot refuses to start without a secret of at least 32 characters', () => {
  assert.throws(() => loadConfig({}), ConfigError)
  assert.throws(() => loadConfig({ SEMAJE_MEETING_BOT_SECRET: 'x'.repeat(31) }), ConfigError)
  const c = loadConfig({ SEMAJE_MEETING_BOT_SECRET: 'x'.repeat(32) })
  assert.equal(c.port, 3000)
  assert.equal(c.googleProfileDir, '/data/profiles/google')
  assert.equal(c.diagnosticsDir, '/data/diagnostics')
  assert.equal(c.pulseSource, 'semaje_bot.monitor')
  assert.equal(c.heartbeatSec, 30)
  assert.throws(() => loadConfig({ SEMAJE_MEETING_BOT_SECRET: 'x'.repeat(32), SEMAJE_BOT_HEARTBEAT_SEC: '90' }), ConfigError)
})

test('a malformed request target cannot crash the server', async t => {
  const s = await start(); t.after(s.close)
  const { connect } = await import('node:net')
  const port = Number(new URL((await s.call('GET', '/healthz', undefined, '')).url).port)
  const raw = await new Promise<string>(resolve => {
    const sock = connect(port, '127.0.0.1', () => sock.write('GET http://[bad HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'))
    let out = ''
    sock.on('data', d => { out += d }).on('close', () => resolve(out)).on('error', () => resolve(out))
  })
  assert.match(raw, /^HTTP\/1\.1 400/)
  assert.equal((await s.call('GET', '/healthz', undefined, '')).status, 200, 'still alive')
})

test('a retry of finished dispatch A while dispatch B is running gets the original 202, not 409 busy', async t => {
  const s = await start(); t.after(s.close)
  assert.equal((await s.call('POST', '/v1/runs', DISPATCH)).status, 202)
  s.runs[0].finish({ kind: 'uploaded', jobId: 'j', endReason: 'ended' })
  await new Promise(r => setTimeout(r, 10))
  const b = { ...DISPATCH, runId: '11111111-2222-4333-8444-555555555555', dispatchId: '66666666-7777-4888-8999-000000000000' }
  assert.equal((await s.call('POST', '/v1/runs', b)).status, 202)
  const retryA = await s.call('POST', '/v1/runs', DISPATCH)
  assert.equal(retryA.status, 202)
  assert.deepEqual(await retryA.json(), { runId: DISPATCH.runId, accepted: true })
  assert.equal(s.runs.length, 2, 'A is not started again, B keeps running')
  const c = { ...DISPATCH, runId: '22222222-2222-4333-8444-555555555555', dispatchId: '77777777-7777-4888-8999-000000000000' }
  assert.equal((await s.call('POST', '/v1/runs', c)).status, 409, 'a new dispatch is still busy')
})
