// Pure parts of the live eval (eval/live.ts): scenarios, per-provider judgement, verdict and the
// Markdown report. No I/O here, so test/unit/eval-report.test.ts covers every rule the live run
// is judged by.
import type { BotProvider } from '../src/contract.ts'
import type { EndReason } from '../src/run/lifecycle.ts'

export type Scenario = 'record' | 'host_ends' | 'alone' | 'stop'

export interface ScenarioSpec {
  /** How the recording must end for the scenario to pass. */
  expectedEnd: EndReason
  /** Timers sent in the dispatch. */
  timers(o: { recordSec: number, aloneSec: number }): { maxDurationSec: number, aloneTimeoutSec: number }
  /** Whether the eval itself calls stop() recordSec after recording starts. */
  evalStops: boolean
  /** What the operator does once the bot is admitted. */
  operator: string
}

const LONG = 3600 // contract max for aloneTimeoutSec; keeps the alone timer out of the way

export const SCENARIOS: Record<Scenario, ScenarioSpec> = {
  record: {
    expectedEnd: 'max_duration',
    timers: ({ recordSec }) => ({ maxDurationSec: recordSec, aloneTimeoutSec: 120 }),
    evalStops: false,
    operator: 'play audio into the call for the whole window; the bot leaves by itself at the end of it',
  },
  host_ends: {
    expectedEnd: 'ended',
    timers: ({ recordSec }) => ({ maxDurationSec: recordSec + 600, aloneTimeoutSec: LONG }),
    evalStops: false,
    operator: 'play audio for at least 30 s, then END THE MEETING FOR EVERYONE from the host',
  },
  alone: {
    expectedEnd: 'alone',
    timers: ({ recordSec, aloneSec }) => ({ maxDurationSec: recordSec + 600, aloneTimeoutSec: aloneSec }),
    evalStops: false,
    operator: 'play audio for at least 30 s, then have every other participant LEAVE (do not end the meeting for all)',
  },
  stop: {
    expectedEnd: 'stopped',
    timers: ({ recordSec }) => ({ maxDurationSec: recordSec + 600, aloneTimeoutSec: LONG }),
    evalStops: true,
    operator: 'play audio into the call; the eval sends stop (as the platform does) at the end of the window',
  },
}

export function parseScenario(raw: string | undefined): Scenario {
  const s = (raw || 'record').trim()
  if (s in SCENARIOS) return s as Scenario
  throw new Error(`EVAL_SCENARIO must be one of ${Object.keys(SCENARIOS).join(', ')} (got "${s}")`)
}

/** EVAL_RECORD_SEC >= 60 (contract minimum maxDurationSec), EVAL_ALONE_SEC 10..3600, EVAL_LOBBY_SEC 30..3600. */
export function evalTimers(env: Record<string, string | undefined>) {
  const n = (k: string, d: number, min: number, max: number) => {
    const v = Number(env[k] ?? d)
    return Math.min(max, Math.max(min, Number.isFinite(v) ? Math.round(v) : d))
  }
  return { recordSec: n('EVAL_RECORD_SEC', 60, 60, 6 * 3600 - 600), aloneSec: n('EVAL_ALONE_SEC', 30, 10, 3600), lobbySec: n('EVAL_LOBBY_SEC', 300, 30, 3600) }
}

export const GATED: Record<BotProvider, boolean> = { meet: true, teams: true, zoom: false }
export const ENV: Record<BotProvider, string> = { meet: 'MEET_TEST_URL', teams: 'TEAMS_TEST_URL', zoom: 'ZOOM_TEST_URL' }

export interface ProviderResult {
  provider: BotProvider
  url: string | null
  ran: boolean
  reachedJoined: boolean
  secondsToJoin: number | null
  reachedRecording: boolean
  audioNonSilent: boolean | null
  maxVolumeDb: number | null
  audioSeconds: number | null
  outcome: string
  endReason: EndReason | null
  expectedEnd: EndReason
  failureReason: string | null
  failureDetail: string | null
  gated: boolean
  pass: boolean | null
}

export function skippedResult(provider: BotProvider, scenario: Scenario): ProviderResult {
  return {
    provider, url: null, ran: false, reachedJoined: false, secondsToJoin: null, reachedRecording: false, audioNonSilent: null,
    maxVolumeDb: null, audioSeconds: null, outcome: 'skipped', endReason: null, expectedEnd: SCENARIOS[scenario].expectedEnd,
    failureReason: null, failureDetail: `${ENV[provider]} not set`, gated: GATED[provider], pass: null,
  }
}

/** A provider passes when it recorded non-silent audio, uploaded it, and the recording ended the way the scenario expects. */
export function judge(r: Omit<ProviderResult, 'pass'>): boolean | null {
  if (!r.ran) return null
  return r.reachedRecording && r.audioNonSilent === true && r.outcome === 'uploaded' && r.endReason === r.expectedEnd
}

/** Every gated provider (Meet, Teams) must have run and passed. Zoom is reported, never gating. */
export function verdict(results: ProviderResult[]): boolean {
  return results.filter(r => r.gated).every(r => r.ran && r.pass === true)
}

export function thresholdText(scenario: Scenario): string {
  return `meet and teams reach recording, upload non-silent audio and end by "${SCENARIOS[scenario].expectedEnd}"; zoom reported only`
}

export function renderMarkdown(report: { at: string, scenario: Scenario, pass: boolean, results: ProviderResult[] }): string {
  const yn = (b: boolean) => (b ? 'yes' : 'no')
  const row = (r: ProviderResult) => [
    `${r.provider}${r.gated ? '' : ' (not gated)'}`,
    r.ran ? 'yes' : 'skipped',
    r.ran ? yn(r.reachedJoined) : '-',
    r.secondsToJoin ?? '-',
    r.ran ? yn(r.reachedRecording) : '-',
    r.audioNonSilent === null ? '-' : r.audioNonSilent ? `yes (${r.maxVolumeDb} dB)` : 'no',
    r.ran ? `${r.endReason ?? '-'} (want ${r.expectedEnd})` : '-',
    r.failureReason ?? '-',
    r.pass === null ? '-' : r.pass ? 'PASS' : 'FAIL',
  ].join(' | ')
  return [
    `# semaje meeting bot live eval, ${report.at}`, '',
    `Scenario: \`${report.scenario}\`. Verdict: **${report.pass ? 'PASS' : 'FAIL'}** (${thresholdText(report.scenario)})`, '',
    '| provider | ran | joined | s to join | recording | audio non-silent | ended by | failure | result |',
    '|---|---|---|---|---|---|---|---|---|',
    ...report.results.map(r => `| ${row(r)} |`), '',
    ...report.results.filter(r => r.failureDetail).map(r => `- ${r.provider}: ${r.failureDetail}`),
  ].join('\n')
}
