import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import type { BotDispatchRequest } from '../../src/contract.ts'
import { silentLogger } from '../../src/lib/log.ts'
import type { MeetingRun } from '../../src/run/lifecycle.ts'
import { RunManager } from '../../src/run/manager.ts'
import { createBotServer } from '../../src/server.ts'
import { formatChecks, preflight } from '../../scripts/preflight.ts'
import { DISPATCH } from '../helpers/fake-api.ts'

const SECRET = 'p'.repeat(40)

async function bot(o: { signedIn?: boolean, busy?: boolean } = {}) {
  const manager = new RunManager({
    createRun: (req: BotDispatchRequest) => ({ runId: req.runId, dispatchId: req.dispatchId, stop() {}, done: new Promise(() => {}) }) as unknown as MeetingRun,
    signedIn: () => o.signedIn ?? false, version: '1.0.0', log: silentLogger,
  })
  if (o.busy) manager.dispatch(DISPATCH)
  const server = createBotServer({ secret: SECRET, manager, log: silentLogger })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() }
}

const byName = (checks: { name: string, ok: boolean }[]) => Object.fromEntries(checks.map(c => [c.name, c.ok]))

test('preflight passes against an idle, signed-in bot of the expected version', async () => {
  const b = await bot({ signedIn: true })
  try {
    const checks = await preflight({ baseUrl: b.url + '/', secret: SECRET, expectVersion: '1.0.0', needGoogle: true })
    assert.ok(checks.every(c => c.ok), formatChecks(checks))
    assert.deepEqual(Object.keys(byName(checks)), ['healthz', 'auth required', 'status', 'idle', 'version', 'google sign-in'])
    assert.doesNotMatch(formatChecks(checks), new RegExp(SECRET), 'never prints the secret')
  } finally { b.close() }
})

test('preflight fails on a wrong secret, a busy bot, a version mismatch and a missing Google session', async () => {
  const b = await bot({ busy: true })
  try {
    assert.equal(byName(await preflight({ baseUrl: b.url, secret: 'x'.repeat(40) })).status, false)
    const checks = byName(await preflight({ baseUrl: b.url, secret: SECRET, expectVersion: '1.0.1', needGoogle: true }))
    assert.equal(checks.idle, false)
    assert.equal(checks.version, false)
    assert.equal(checks['google sign-in'], false)
    assert.equal(byName(await preflight({ baseUrl: b.url, secret: 'short' })).secret, false)
  } finally { b.close() }
})

test('preflight reports an unreachable bot as one failing check', async () => {
  const checks = await preflight({ baseUrl: 'http://127.0.0.1:9', secret: SECRET, timeoutMs: 1000 })
  assert.equal(checks.length, 1)
  assert.equal(checks[0]!.ok, false)
})
