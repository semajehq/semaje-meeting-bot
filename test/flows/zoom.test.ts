import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runFlow } from '../helpers/flow.ts'

test('zoom (experimental): web client in iframe#webclient, name, mute, stop video, join, waiting room, admitted -> upload', async () => {
  const r = await runFlow('zoom', 'admit')
  assert.equal(r.outcome.kind, 'uploaded')
  assert.equal(r.outcome.kind === 'uploaded' && r.outcome.endReason, 'alone')
  assert.deepEqual(r.states, ['joining', 'lobby', 'joined', 'recording'])
  assert.ok(r.reports.includes('name=semaje notetaker'), String(r.reports))
  assert.ok(r.reports.includes('mic-off') && r.reports.includes('cam-off'))
  assert.ok(r.reports.includes('leave') && r.reports.includes('leave-confirm'))
  const put = r.api.audioPuts[0].at - r.api.calls[0].at
  assert.ok(put < 20_000, `alone detection ended the call (${put} ms), not maxDurationSec`)
})

test('zoom: ended by host -> upload', async () => {
  const ended = (await runFlow('zoom', 'end')).outcome
  assert.equal(ended.kind, 'uploaded')
  assert.equal(ended.kind === 'uploaded' && ended.endReason, 'ended', 'the ended screen is detected, not the alone timer')
})

for (const [scenario, reason] of [['denied', 'denied_entry'], ['blocked', 'provider_blocked'], ['passcode', 'invalid_url']]) {
  test(`zoom ${scenario} -> failed/${reason}`, async () => {
    const r = await runFlow('zoom', scenario)
    assert.equal((r.outcome as { reason: string }).reason, reason)
    assert.equal(r.api.audioPuts.length, 0)
  })
}
