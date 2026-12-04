import { test } from 'node:test'
import assert from 'node:assert/strict'
import { backoffMs, retry } from '../../src/lib/retry.ts'
import { FakeClock } from '../helpers/fake-clock.ts'

test('backoff doubles and caps', () => {
  assert.deepEqual([0, 1, 2, 3, 10].map(a => backoffMs(a, 1000, 5000)), [1000, 2000, 4000, 5000, 5000])
})

test('retry sleeps between attempts using the injected clock and stops on success', async () => {
  const clock = new FakeClock()
  const start = clock.now()
  let calls = 0
  const p = retry(async () => (++calls < 3 ? { done: false, error: new Error('x') } : { done: true, value: 'ok' }), { clock, attempts: 5, baseMs: 1000, maxMs: 10_000 })
  await clock.advance(10_000)
  const r = await p
  assert.deepEqual(r, { ok: true, value: 'ok', attempts: 3 })
  assert.equal(calls, 3)
  assert.ok(clock.now() - start >= 3000)
})

test('retry gives up after the attempt budget, and immediately on final errors', async () => {
  const clock = new FakeClock()
  const p = retry(async () => ({ done: false, error: 'e' }), { clock, attempts: 3, baseMs: 10, maxMs: 10 })
  await clock.advance(1000)
  assert.deepEqual(await p, { ok: false, error: 'e', attempts: 3 })
  let n = 0
  const q = await retry(async () => { n++; return { done: false, error: 'fatal', final: true } }, { clock, attempts: 9, baseMs: 10, maxMs: 10 })
  assert.deepEqual(q, { ok: false, error: 'fatal', attempts: 1 })
  assert.equal(n, 1)
})

test('thrown errors are retried', async () => {
  const clock = new FakeClock()
  let n = 0
  const p = retry(async () => { if (++n === 1) throw new Error('net'); return { done: true, value: n } }, { clock, attempts: 2, baseMs: 5, maxMs: 5 })
  await clock.advance(10)
  assert.deepEqual(await p, { ok: true, value: 2, attempts: 2 })
})
