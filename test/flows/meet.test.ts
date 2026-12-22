import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runFlow } from '../helpers/flow.ts'

test('meet guest: name, mic+camera off, ask to join, lobby, admitted, records, alone -> upload', async () => {
  const r = await runFlow('meet', 'admit')
  assert.deepEqual(r.outcome.kind, 'uploaded')
  assert.equal(r.outcome.kind === 'uploaded' && r.outcome.endReason, 'alone')
  assert.deepEqual(r.states, ['joining', 'lobby', 'joined', 'recording'])
  assert.ok(r.reports.includes('name=semaje notetaker'), `botName used verbatim: ${r.reports}`)
  assert.ok(r.reports.includes('mic-off') && r.reports.includes('cam-off'))
  assert.ok(r.reports.includes('leave'), 'left the call before closing')
  const put = r.api.audioPuts[0].at - r.api.calls[0].at
  assert.ok(put < 20_000, `alone detection ended the call (${put} ms), not maxDurationSec`)
  assert.equal(r.api.audioPuts.length, 1)
})

test('meet: meeting ends while recording -> upload', async () => {
  const r = await runFlow('meet', 'end')
  assert.equal(r.outcome.kind, 'uploaded')
  assert.equal(r.outcome.kind === 'uploaded' && r.outcome.endReason, 'ended', 'the ended screen is detected, not the alone timer')
})

test('meet: removed during the call ends it -> upload', async () => {
  const r = await runFlow('meet', 'removed')
  assert.equal(r.outcome.kind, 'uploaded')
})

const failures: [string, string, string][] = [
  ['denied', 'denied_entry', 'meet.lobby.denied'],
  ['expired', 'lobby_timeout', 'meet.lobby.lobby_expired'],
  ['blocked', 'provider_blocked', 'meet.prejoin.blocked'],
  ['signin', 'requires_sign_in', 'meet.prejoin.sign_in'],
  ['cantjoin', 'requires_sign_in', 'meet.prejoin.cant_join'],
  ['invalid', 'invalid_url', 'meet.prejoin.invalid'],
]
for (const [scenario, reason, step] of failures) {
  test(`meet ${scenario} -> failed/${reason}`, async () => {
    const r = await runFlow('meet', scenario)
    assert.deepEqual(r.outcome, { kind: 'failed', reason, step })
    assert.equal(r.failedEvent?.reason, reason)
    assert.equal(r.api.audioPuts.length, 0)
  })
}

test('meet signed in: a cant-join screen is provider_blocked, not requires_sign_in', async () => {
  const r = await runFlow('meet', 'cantjoin', { signedIn: true })
  assert.equal((r.outcome as { reason: string }).reason, 'provider_blocked')
})

test('meet: nobody admits -> lobby_timeout after lobbyTimeoutSec', async () => {
  const r = await runFlow('meet', 'never', { lobbyTimeoutSec: 3 })
  assert.deepEqual(r.outcome, { kind: 'failed', reason: 'lobby_timeout', step: 'meet.lobby.timeout' })
})

test('meet: an off-host navigation is aborted by the guard before it leaves the browser -> invalid_url (nav.blocked)', async () => {
  const r = await runFlow('meet', 'escape')
  assert.deepEqual(r.blocked, ['https://evil.example.com/phish'])
  assert.deepEqual(r.outcome, { kind: 'failed', reason: 'invalid_url', step: 'nav.blocked' })
  assert.ok(!r.failedEvent!.detail!.includes('phish?'), 'no query in detail')
})

test('meet: pre-join controls missing (UI changed) -> clear failure pointing at selectors.ts', async () => {
  const r = await runFlow('meet', 'nocontrols', { prejoinTimeoutMs: 2000 })
  assert.equal((r.outcome as { reason: string }).reason, 'bot_crashed')
  assert.match(r.failedEvent!.detail!, /selectors\.ts/)
})

test('meet: a popup that navigates off-host is closed and blocked without ending the call', async () => {
  const r = await runFlow('meet', 'popup')
  assert.equal(r.outcome.kind, 'uploaded')
  assert.deepEqual(r.states, ['joining', 'lobby', 'joined', 'recording'])
})
