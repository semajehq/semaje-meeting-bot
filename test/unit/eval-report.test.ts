import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BotDispatchRequest } from '../../src/contract.ts'
import { evalTimers, judge, parseScenario, renderMarkdown, SCENARIOS, skippedResult, verdict, type ProviderResult } from '../../eval/report.ts'
import { DISPATCH } from '../helpers/fake-api.ts'

const passing = (over: Partial<ProviderResult> = {}): ProviderResult => {
  const r = {
    provider: 'meet', url: 'https://meet.google.com/abc-defg-hij', ran: true, reachedJoined: true, secondsToJoin: 12.3, reachedRecording: true,
    audioNonSilent: true, maxVolumeDb: -8.1, audioSeconds: 60, outcome: 'uploaded', endReason: 'max_duration', expectedEnd: 'max_duration',
    failureReason: null, failureDetail: null, gated: true, ...over,
  } as Omit<ProviderResult, 'pass'>
  return { ...r, pass: judge(r) }
}

test('parseScenario: record by default, rejects unknown names', () => {
  assert.equal(parseScenario(undefined), 'record')
  assert.equal(parseScenario(''), 'record')
  assert.equal(parseScenario(' host_ends '), 'host_ends')
  assert.throws(() => parseScenario('kick'), /EVAL_SCENARIO must be one of record, host_ends, alone, stop/)
})

test('every scenario sends timers the contract accepts, at the edges of evalTimers', () => {
  for (const env of [{}, { EVAL_RECORD_SEC: '1', EVAL_ALONE_SEC: '1', EVAL_LOBBY_SEC: '1' }, { EVAL_RECORD_SEC: '999999', EVAL_ALONE_SEC: '999999', EVAL_LOBBY_SEC: '999999' }, { EVAL_RECORD_SEC: 'abc' }]) {
    const t = evalTimers(env)
    for (const [name, spec] of Object.entries(SCENARIOS)) {
      const parsed = BotDispatchRequest.safeParse({ ...DISPATCH, lobbyTimeoutSec: t.lobbySec, ...spec.timers(t) })
      assert.ok(parsed.success, `${name} ${JSON.stringify(env)}: ${parsed.success ? '' : parsed.error.message}`)
    }
  }
  assert.deepEqual(evalTimers({}), { recordSec: 60, aloneSec: 30, lobbySec: 300 })
})

test('scenarios that wait for the meeting keep the other timers out of the way', () => {
  const t = { recordSec: 60, aloneSec: 20 }
  assert.equal(SCENARIOS.record.timers(t).maxDurationSec, 60)
  assert.ok(SCENARIOS.host_ends.timers(t).maxDurationSec > 60 && SCENARIOS.host_ends.timers(t).aloneTimeoutSec === 3600)
  assert.equal(SCENARIOS.alone.timers(t).aloneTimeoutSec, 20)
  assert.ok(SCENARIOS.stop.evalStops && !SCENARIOS.record.evalStops)
})

test('judge: needs recording, non-silent audio, an upload and the expected end', () => {
  assert.equal(passing().pass, true)
  assert.equal(passing({ audioNonSilent: false }).pass, false)
  assert.equal(passing({ audioNonSilent: null }).pass, false)
  assert.equal(passing({ reachedRecording: false }).pass, false)
  assert.equal(passing({ outcome: 'failed', endReason: null, failureReason: 'upload_failed' }).pass, false)
  assert.equal(passing({ endReason: 'alone' }).pass, false, 'host_ends detection that only fired via the alone timer is a failure')
  assert.equal(passing({ endReason: 'ended', expectedEnd: 'ended' }).pass, true)
  assert.equal(skippedResult('teams', 'record').pass, null)
})

test('verdict: Meet and Teams gate, Zoom never does, a skipped gated provider fails', () => {
  const teams = passing({ provider: 'teams' })
  const zoomFail = passing({ provider: 'zoom', gated: false, audioNonSilent: false })
  assert.equal(verdict([passing(), teams, zoomFail]), true)
  assert.equal(verdict([passing(), teams, skippedResult('zoom', 'record')]), true)
  assert.equal(verdict([passing(), skippedResult('teams', 'record'), zoomFail]), false)
  assert.equal(verdict([passing({ endReason: 'call_lost' }), teams]), false)
})

test('renderMarkdown: verdict line, one row per provider, end reason against the expectation, no query strings', () => {
  const md = renderMarkdown({ at: '2026-12-22T10:00:00.000Z', scenario: 'host_ends', pass: false, results: [
    passing({ endReason: 'alone', expectedEnd: 'ended' }),
    skippedResult('teams', 'host_ends'),
    passing({ provider: 'zoom', gated: false, outcome: 'failed', endReason: null, failureReason: 'provider_blocked', failureDetail: 'bot check', reachedRecording: false, audioNonSilent: null, expectedEnd: 'ended' }),
  ] })
  assert.match(md, /Scenario: `host_ends`\. Verdict: \*\*FAIL\*\*/)
  assert.match(md, /\| meet \| yes \| yes \| 12.3 \| yes \| yes \(-8.1 dB\) \| alone \(want ended\) \| - \| FAIL \|/)
  assert.match(md, /\| teams \| skipped \| - \| - \| - \| - \| - \| - \| - \|/)
  assert.match(md, /\| zoom \(not gated\) \|.*\| provider_blocked \| FAIL \|/)
  assert.match(md, /- teams: TEAMS_TEST_URL not set/)
  assert.doesNotMatch(md, /\?/)
})
