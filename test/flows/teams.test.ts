import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runFlow } from '../helpers/flow.ts'

test('teams guest: continue on browser, name, devices off, join, lobby, admitted, alone text -> upload', async () => {
  const r = await runFlow('teams', 'admit')
  assert.equal(r.outcome.kind, 'uploaded')
  assert.equal(r.outcome.kind === 'uploaded' && r.outcome.endReason, 'alone')
  assert.deepEqual(r.states, ['joining', 'lobby', 'joined', 'recording'])
  assert.ok(r.reports.includes('launcher'))
  assert.ok(r.reports.includes('name=semaje notetaker'), String(r.reports))
  assert.ok(r.reports.includes('cam-off') && r.reports.includes('mic-off'), String(r.reports))
  assert.ok(!r.reports.includes('UNMUTED'), 'never clicks an Unmute control')
  assert.ok(r.reports.includes('leave'))
  const put = r.api.audioPuts[0].at - r.api.calls[0].at
  assert.ok(put < 20_000, `alone detection ended the call (${put} ms), not maxDurationSec`)
})

test('teams: meeting ends while recording -> upload', async () => {
  const ended = (await runFlow('teams', 'end')).outcome
  assert.equal(ended.kind, 'uploaded')
  assert.equal(ended.kind === 'uploaded' && ended.endReason, 'ended', 'the ended screen is detected, not the alone timer')
})

for (const [scenario, reason] of [['denied', 'denied_entry'], ['blocked', 'provider_blocked'], ['signin', 'requires_sign_in'], ['invalid', 'invalid_url']]) {
  test(`teams ${scenario} -> failed/${reason}`, async () => {
    const r = await runFlow('teams', scenario)
    assert.equal(r.outcome.kind, 'failed')
    assert.equal((r.outcome as { reason: string }).reason, reason)
    assert.equal(r.api.audioPuts.length, 0)
  })
}

test('teams: nobody admits -> lobby_timeout', async () => {
  const r = await runFlow('teams', 'never', { lobbyTimeoutSec: 3 })
  assert.equal((r.outcome as { reason: string }).reason, 'lobby_timeout')
})

test('teams: participant names / roster text that look like end or denied screens do not end the recording', async () => {
  const r = await runFlow('teams', 'trap')
  assert.equal(r.outcome.kind, 'uploaded')
  assert.deepEqual(r.states, ['joining', 'lobby', 'joined', 'recording'])
  const put = r.api.audioPuts[0].at - r.api.calls[0].at
  assert.ok(put > 3500, `recorded until alone (${put} ms), not cut short by roster text`)
})
