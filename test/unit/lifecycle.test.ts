import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { harness } from '../helpers/fakes.ts'
import type { Screen } from '../../src/run/failures.ts'

const lobbyThenCall = (admitAt: number) => (t: number): Screen => (t < admitAt ? 'lobby' : 'in_call')

test('happy path: joining (204 before any page) -> lobby -> joined -> recording -> upload; alone timeout ends it', async () => {
  const h = await harness({ screen: lobbyThenCall(10), participants: t => ({ count: t < 300 ? 3 : 1, aloneText: false }) })
  const out = await h.until(1000)
  assert.deepEqual(out, { kind: 'uploaded', jobId: '0e7a1c2b-3d4e-4f50-8a6b-7c8d9e0f1a2b', endReason: 'alone' })
  assert.deepEqual(h.states(), ['joining', 'lobby', 'joined', 'recording'])
  assert.deepEqual(h.eventsBeforeOpen, [1], 'exactly the joining event was acknowledged before the browser opened')
  const seqs = h.api.events.map(e => e.seq)
  assert.deepEqual(seqs, seqs.map((_, i) => i + 1), 'seq starts at 1 and strictly increases')
  const put = h.api.audioPuts[0]
  assert.equal(put.headers['x-semaje-audio-duration-sec'], '41.5')
  // alone from t=300 for aloneTimeoutSec=120 -> recording ends at ~t=420
  assert.ok(put.at - h.api.calls[0].at >= 420_000 && put.at - h.api.calls[0].at < 440_000, `ended at ${(put.at - h.api.calls[0].at) / 1000}s`)
  assert.equal(h.left, 1)
  assert.equal(h.closed, 1)
  assert.equal(existsSync(h.files[0]), false, 'local audio deleted after 202')
})

test('no event gap exceeds 30 s from joining until the upload is accepted (heartbeats through finalize/upload)', async () => {
  const h = await harness({ screen: lobbyThenCall(100), participants: t => ({ count: t < 200 ? 2 : 1, aloneText: false }) })
  let n = 0
  const accept = h.api.onAudio
  h.api.onAudio = c => (++n < 4 ? { status: 503 } : accept(c))
  const out = await h.until(2000)
  assert.equal(out?.kind, 'uploaded')
  assert.equal(h.api.audioPuts.length, 4)
  const times = h.api.calls.map(c => c.at)
  const lastPut = h.api.audioPuts.at(-1)!.at
  const gaps = times.filter(t => t <= lastPut).slice(1).map((t, i) => t - times[i])
  assert.ok(Math.max(...gaps) <= 30_000, `max gap ${Math.max(...gaps)}`)
  const hb = h.api.events.filter(e => e.step === 'heartbeat')
  assert.ok(hb.some(e => e.state === 'recording' && e.at > new Date(h.api.audioPuts[0].at).toISOString()), 'recording heartbeats continue during upload retries')
  const afterAccept = h.api.events.filter(e => Date.parse(e.at) > lastPut)
  await h.clock.advance(120_000)
  assert.equal(h.api.events.filter(e => Date.parse(e.at) > lastPut).length, afterAccept.length, 'heartbeats stop after 202')
})

for (const [label, resp] of [['run_terminal', { status: 409, body: { error: 'run_terminal' } }], ['401', { status: 401 }]] as const) {
  test(`joining answered with ${label}: no page is opened, nothing else is sent`, async () => {
    const h = await harness({ screen: () => 'in_call' }, { setup: api => { api.onEvent = () => resp } })
    const out = await h.until(60)
    assert.deepEqual(out, { kind: 'rejected' })
    assert.equal(h.browserOpenedAt.length, 0)
    assert.equal(h.api.calls.length, 1)
  })
}

test('joining that never gets through (network down) opens no page', async () => {
  const h = await harness({ screen: () => 'in_call' }, { setup: api => { api.onEvent = () => 'network-error' } })
  const out = await h.until(600)
  assert.equal(out?.kind, 'not_started')
  assert.equal(h.browserOpenedAt.length, 0)
})

for (const why of ['superseded', 'run_terminal', '401'] as const) {
  test(`${why} on a heartbeat during recording: leave at once, delete audio, upload nothing`, async () => {
    const h = await harness({ screen: lobbyThenCall(0) })
    h.api.onEvent = c => (c.event!.step === 'heartbeat' && c.event!.state === 'recording'
      ? (why === '401' ? { status: 401 } : { status: 409, body: { error: why } }) : { status: 204 })
    const out = await h.until(600)
    assert.deepEqual(out, { kind: 'rejected' })
    assert.equal(h.api.audioPuts.length, 0)
    assert.equal(h.left, 1)
    assert.equal(h.closed, 1)
    assert.equal(h.captureStopped, 1)
    assert.equal(existsSync(h.files[0]), false)
    assert.ok(!h.api.events.some(e => e.state === 'failed'))
  })
}

test('lobby timeout counts from page open and saves diagnostics', async () => {
  const h = await harness({ screen: () => 'lobby' }, { dispatch: { lobbyTimeoutSec: 60 } })
  const out = await h.until(200)
  assert.deepEqual(out, { kind: 'failed', reason: 'lobby_timeout', step: 'meet.lobby.timeout' })
  const failed = h.api.events.at(-1)!
  assert.equal(failed.state, 'failed')
  assert.equal(failed.reason, 'lobby_timeout')
  const elapsed = Date.parse(failed.at) - Date.parse(h.api.events[0].at)
  assert.ok(elapsed >= 60_000 && elapsed <= 64_000, `failed after ${elapsed} ms`)
  const diag = readdirSync(join(h.dir, 'diagnostics', h.run.runId))
  assert.ok(diag.some(f => f.endsWith('.png')) && diag.some(f => f.endsWith('.json')))
  assert.equal(h.api.audioPuts.length, 0)
})

for (const [screen, reason] of [['denied', 'denied_entry'], ['blocked', 'provider_blocked'], ['sign_in', 'requires_sign_in'], ['ended', 'meeting_ended'], ['invalid', 'invalid_url'], ['lobby_expired', 'lobby_timeout']] as const) {
  test(`pre-join screen "${screen}" fails the run with ${reason}`, async () => {
    const h = await harness({ screen: t => (t < 6 ? 'lobby' : screen) })
    const out = await h.until(120)
    assert.equal(out?.kind, 'failed')
    assert.equal((out as { reason: string }).reason, reason)
    assert.deepEqual(h.states(), ['joining', 'lobby', 'failed'])
    assert.equal(h.closed, 1)
  })
}

test('meeting ended while recording: leave and upload what was recorded', async () => {
  const h = await harness({ screen: t => (t < 30 ? 'in_call' : 'ended') })
  const out = await h.until(200)
  assert.equal(out?.kind, 'uploaded')
  assert.equal(out?.kind === 'uploaded' && out.endReason, 'ended')
  assert.deepEqual(h.states(), ['joining', 'joined', 'recording'])
})

test('provider alone text ends the recording after aloneTimeoutSec', async () => {
  const h = await harness({ screen: () => 'in_call', participants: () => ({ aloneText: true }) }, { dispatch: { aloneTimeoutSec: 30 } })
  const out = await h.until(200)
  assert.equal(out?.kind, 'uploaded')
  assert.equal(out?.kind === 'uploaded' && out.endReason, 'alone')
  const put = h.api.audioPuts[0].at - h.api.calls[0].at
  assert.ok(put >= 30_000 && put < 40_000, `${put}`)
})

test('maxDurationSec caps the recording', async () => {
  const h = await harness({ screen: () => 'in_call' }, { dispatch: { maxDurationSec: 120 } })
  const out = await h.until(400)
  assert.equal(out?.kind, 'uploaded')
  assert.equal(out?.kind === 'uploaded' && out.endReason, 'max_duration')
  const put = h.api.audioPuts[0].at - h.api.calls[0].at
  assert.ok(put >= 120_000 && put < 130_000, `${put}`)
})

test('silent recording: failed/no_audio, nothing uploaded, file deleted', async () => {
  const h = await harness({ screen: t => (t < 20 ? 'in_call' : 'ended') }, { stats: { maxVolumeDb: -91, meanVolumeDb: -91, durationSec: 20 } })
  const out = await h.until(200)
  assert.deepEqual(out, { kind: 'failed', reason: 'no_audio', step: 'capture.silence' })
  assert.equal(h.api.audioPuts.length, 0)
  assert.equal(existsSync(h.files[0]), false)
})

test('upload that keeps failing: failed/upload_failed, file kept for manual recovery', async () => {
  const h = await harness({ screen: t => (t < 20 ? 'in_call' : 'ended') })
  h.api.onAudio = () => ({ status: 500 })
  const out = await h.until(1000)
  assert.deepEqual(out, { kind: 'failed', reason: 'upload_failed', step: 'upload.failed' })
  assert.equal(h.api.audioPuts.length, 5)
  assert.ok(existsSync(h.files[0]))
})

test('upload answered with superseded: nothing more is sent, audio deleted', async () => {
  const h = await harness({ screen: t => (t < 20 ? 'in_call' : 'ended') })
  h.api.onAudio = () => ({ status: 409, body: { error: 'superseded' } })
  const out = await h.until(200)
  assert.deepEqual(out, { kind: 'rejected' })
  assert.ok(!h.api.events.some(e => e.state === 'failed'))
  assert.equal(existsSync(h.files[0]), false)
})

test('stop during recording uploads what was recorded', async () => {
  const h = await harness({ screen: () => 'in_call' })
  await h.until(40)
  h.run.stop()
  const out = await h.until(100)
  assert.equal(out?.kind, 'uploaded')
  assert.equal(out?.kind === 'uploaded' && out.endReason, 'stopped')
})

test('stop while in the lobby fails the run (meeting_ended) without upload', async () => {
  const h = await harness({ screen: () => 'lobby' })
  await h.until(20)
  h.run.stop()
  const out = await h.until(60)
  assert.deepEqual(out, { kind: 'failed', reason: 'meeting_ended', step: 'meet.lobby.stopped' })
})

test('navigation that escapes the allowed hosts fails with invalid_url; a bot-check redirect with provider_blocked', async () => {
  const a = await harness({ screen: () => 'lobby' })
  await a.until(5)
  a.navBlocked('data:text/html,hi', 'escaped')
  assert.deepEqual(await a.until(30), { kind: 'failed', reason: 'invalid_url', step: 'nav.blocked' })

  const b = await harness({ screen: () => 'prejoin' })
  await b.until(5)
  b.navBlocked('https://www.google.com/sorry/index?continue=x', 'aborted')
  assert.deepEqual(await b.until(30), { kind: 'failed', reason: 'provider_blocked', step: 'nav.blocked' })
  assert.ok(!b.api.events.at(-1)!.detail!.includes('continue='), 'no query string in the detail')

  const c = await harness({ screen: t => (t < 10 ? 'prejoin' : 'in_call') })
  await c.until(5)
  c.navBlocked('https://www.example.com/ad', 'aborted')
  assert.deepEqual(await c.until(30), { kind: 'failed', reason: 'invalid_url', step: 'nav.blocked' }, 'an aborted top-level load leaves no meeting page')
})

test('in-call probe failures for inCallLostPolls polls end the call and upload', async () => {
  const h = await harness({ screen: t => (t < 20 ? 'in_call' : 'unknown') })
  const out = await h.until(200)
  assert.equal(out?.kind, 'uploaded')
})

test('a crash inside join() becomes bot_crashed with diagnostics', async () => {
  const h = await harness({ screen: () => 'prejoin', joinThrows: new Error('Target page, context or browser has been closed') })
  const out = await h.until(30)
  assert.equal((out as { reason: string }).reason, 'bot_crashed')
  assert.match(h.api.events.at(-1)!.detail!, /Target page/)
})

test('a 200 (not 204) to joining opens no page', async () => {
  const h = await harness({ screen: () => 'in_call' }, { setup: api => { api.onEvent = () => ({ status: 200 }) } })
  assert.equal((await h.until(30))?.kind, 'not_started')
  assert.equal(h.browserOpenedAt.length, 0)
})

test('a committed navigation off the provider hosts during the call ends it and uploads', async () => {
  const h = await harness({ screen: () => 'in_call' })
  await h.until(30)
  h.navBlocked('https://evil.example.com/', 'escaped')
  const out = await h.until(60)
  assert.equal(out?.kind, 'uploaded')
  assert.equal(out?.kind === 'uploaded' && out.endReason, 'call_lost')
})

test('the audio PUT waits until joined/recording were delivered', async () => {
  const h = await harness({ screen: t => (t < 4 ? 'in_call' : 'ended') }, {
    setup: api => { let n = 0; api.onEvent = c => (c.event!.state === 'joined' && ++n < 4 ? { status: 503 } : { status: 204 }) },
  })
  assert.equal((await h.until(200))?.kind, 'uploaded')
  const recAck = h.api.calls.filter(c => c.event?.state === 'recording').at(-1)!.at
  assert.ok(h.api.audioPuts[0].at >= recAck)
})

test('an unexpected throw still closes the browser and stops capture before the slot frees', async () => {
  const h = await harness({ screen: () => 'in_call', participants: () => { throw new Error('page crashed') } })
  const out = await h.until(200)
  assert.equal(out?.kind, 'uploaded', 'participant probe errors count as lost polls, then upload')
  assert.equal(out?.kind === 'uploaded' && out.endReason, 'call_lost')
  assert.equal(h.closed, 1)
})

test('deterministic under a slow disk / slow dependencies: identical fake-time outcome with 200 ms real delays', async () => {
  const script = { screen: lobbyThenCall(10), participants: (t: number) => ({ count: t < 300 ? 3 : 1, aloneText: false }) }
  const offsets: number[][] = []
  for (const slowMs of [0, 200]) {
    const h = await harness(script, { slowMs })
    const out = await h.until(1000)
    assert.equal(out?.kind, 'uploaded', `slowMs=${slowMs}`)
    const t0 = h.api.calls[0].at
    offsets.push(h.api.calls.filter(c => c.event?.step !== 'heartbeat').map(c => c.at - t0))
  }
  assert.deepEqual(offsets[1], offsets[0], 'fake timestamps of every non-heartbeat call are identical with and without slow I/O')
})

test('platform cancel (409 run_terminal) landing while the admission probe is pending: no capture, no upload, nothing more sent', async () => {
  let probeStarted!: () => void
  const admissionProbe = new Promise<void>(r => { probeStarted = r })
  const h = await harness({
    screen: () => 'lobby',
    probe: async t => {
      if (t < 2) return 'lobby'
      probeStarted()                                    // the lobby event's 409 lands now...
      await new Promise(r => setTimeout(r, 50))         // ...while this probe is still pending
      return 'in_call'                                  // and the host admitted the bot meanwhile
    },
  }, {
    untracked: (_url, init) => JSON.parse(String(init?.body ?? '{}')).state === 'lobby',
    setup: api => { api.onEvent = async c => c.event!.state === 'lobby' ? (await admissionProbe, { status: 409, body: { error: 'run_terminal' } }) : { status: 204 } },
  })
  const out = await h.until(60)
  assert.deepEqual(out, { kind: 'rejected' })
  assert.equal(h.files.length, 0, 'capture never started')
  assert.equal(h.api.audioPuts.length, 0)
  assert.deepEqual(h.states(), ['joining', 'lobby'], 'no joined/recording/failed after the rejection')
  assert.equal(h.closed, 1)
})

test('/stop arriving while the admission probe is pending: no capture, failed/meeting_ended', async () => {
  let stop = () => {}
  const h = await harness({
    screen: () => 'lobby',
    probe: async t => { if (t < 2) return 'lobby'; stop(); return 'in_call' },
  })
  stop = () => h.run.stop()
  const out = await h.until(60)
  assert.deepEqual(out, { kind: 'failed', reason: 'meeting_ended', step: 'meet.lobby.stopped' })
  assert.equal(h.files.length, 0, 'capture never started')
  assert.equal(h.api.audioPuts.length, 0)
})

test('joined answered with 409 run_terminal: capture startup is abandoned, no recording event, audio deleted', async () => {
  const h = await harness({ screen: () => 'in_call' }, {
    slowMs: 100,
    setup: api => { api.onEvent = c => (c.event!.state === 'joined' ? { status: 409, body: { error: 'run_terminal' } } : { status: 204 }) },
  })
  const out = await h.until(60)
  assert.deepEqual(out, { kind: 'rejected' })
  assert.deepEqual(h.states(), ['joining', 'joined'])
  assert.equal(h.api.audioPuts.length, 0)
  for (const f of h.files) assert.equal(existsSync(f), false)
})

test('/stop during capture startup is a stop (meeting_ended), not bot_crashed', async () => {
  const h = await harness({ screen: () => 'in_call' }, {
    slowMs: 100,
    setup: api => { api.onEvent = c => { if (c.event!.state === 'joined') h.run.stop(); return { status: 204 } } },
  })
  const out = await h.until(60)
  assert.deepEqual(out, { kind: 'failed', reason: 'meeting_ended', step: 'capture.stopped' })
  assert.equal(h.api.audioPuts.length, 0)
})
