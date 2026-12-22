import { readFileSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BotProvider } from '../../src/contract.ts'
import type { Recorder } from '../../src/audio/capture.ts'
import { openBrowser, type TestHostOverride } from '../../src/browser/launch.ts'
import { realClock } from '../../src/lib/clock.ts'
import { createLogger, silentLogger } from '../../src/lib/log.ts'
import { DRIVERS } from '../../src/providers/index.ts'
import { MeetingRun, type RunOutcome } from '../../src/run/lifecycle.ts'
import { DISPATCH, FakeApi } from './fake-api.ts'

const FIX = join(import.meta.dirname, '..', 'fixtures', 'providers')
const page = (name: string, scenario: string) => readFileSync(join(FIX, name), 'utf8').replaceAll('__SCENARIO__', scenario)

/**
 * TEST ONLY host override: serves the fixture pages at the real provider URLs, so the
 * production navigation guard (installed after this, so it runs first) checks real URLs.
 * Everything not listed is aborted, so no test ever reaches the network.
 */
export function fixtureHosts(scenario: string, reports: string[]): TestHostOverride {
  return {
    fulfill(url) {
      if (url.pathname === '/__report') { reports.push(url.searchParams.get('what') ?? ''); return { body: '', contentType: 'text/plain' } }
      if (url.hostname === 'accounts.google.com' || url.hostname === 'login.microsoftonline.com') return { body: page('signin.html', '') }
      if (url.hostname === 'meet.google.com' && /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(url.pathname)) return { body: page('meet.html', scenario) }
      if (url.hostname === 'teams.microsoft.com' && /^\/meet\/\d+$/.test(url.pathname)) return { body: page('teams.html', scenario) }
      if (url.hostname.endsWith('zoom.us') && /^\/wc\/join\/\d+$/.test(url.pathname)) return { body: page('zoom.html', scenario) }
      if (url.hostname.endsWith('zoom.us') && url.pathname === '/__zoom_app') return { body: page('zoom-app.html', url.searchParams.get('scenario') ?? '') }
      if (/recaptcha|captcha/.test(url.pathname)) return { body: '<p>captcha widget</p>' }
      return null
    },
  }
}

/** Dev machines with the full Chromium but no headless shell: SEMAJE_TEST_CHROMIUM_CHANNEL=chromium. */
export const TEST_CHROMIUM_CHANNEL = process.env.SEMAJE_TEST_CHROMIUM_CHANNEL || undefined

export const JOIN_URLS: Record<BotProvider, string> = {
  meet: 'https://meet.google.com/abc-defg-hij',
  teams: 'https://teams.microsoft.com/meet/2345678901?p=abcDEF',
  zoom: 'https://us02web.zoom.us/j/81234567890?pwd=abc',
}

export interface FlowResult {
  outcome: RunOutcome
  api: FakeApi
  reports: string[]
  blocked: string[]
  states: string[]
  failedEvent?: { reason?: string, step?: string, detail?: string }
}

export async function runFlow(provider: BotProvider, scenario: string, o: { signedIn?: boolean, lobbyTimeoutSec?: number, prejoinTimeoutMs?: number, verbose?: boolean } = {}): Promise<FlowResult> {
  const api = new FakeApi()
  const reports: string[] = []
  const blocked: string[] = []
  const dir = await mkdtemp(join(tmpdir(), `semaje-flow-${provider}-`))
  const log = o.verbose || process.env.FLOW_VERBOSE ? createLogger({ test: `${provider}/${scenario}` }, { level: 'debug' }) : silentLogger
  const recorder: Recorder = {
    async start(file) {
      await writeFile(file, Buffer.alloc(2000, 1))
      return { file, startedAt: Date.now(), exited: new Promise(() => {}), async stop() { return { code: 0, durationSec: 3 } } }
    },
    async analyze() { return { maxVolumeDb: -10, meanVolumeDb: -25, durationSec: 3 } },
  }
  const run = new MeetingRun({
    ...DISPATCH, provider, joinUrl: JOIN_URLS[provider], botName: 'semaje notetaker',
    lobbyTimeoutSec: o.lobbyTimeoutSec ?? 8, aloneTimeoutSec: 2, maxDurationSec: 60,
  }, {
    clock: realClock, log, fetch: api.fetch, botInstanceId: 'bot-flow', recorder, driver: DRIVERS[provider], signedIn: o.signedIn ?? false,
    openBrowser: b => openBrowser({
      ...b, headless: true, noSandbox: false, googleProfileDir: join(dir, 'google'), log, chromiumChannel: TEST_CHROMIUM_CHANNEL,
      onNavBlocked: (url, kind) => { blocked.push(url); b.onNavBlocked(url, kind) },
      testHostOverride: fixtureHosts(scenario, reports),
    }),
    config: {
      recordingsDir: join(dir, 'rec'), diagnosticsDir: join(dir, 'diag'), pollMs: 250, heartbeatMs: 30_000, silenceThresholdDb: -60,
      prejoinTimeoutMs: o.prejoinTimeoutMs ?? 8000, inCallLostPolls: 8,
      eventRetry: { attempts: 2, baseMs: 10, maxMs: 10 }, uploadRetry: { attempts: 2, baseMs: 10, maxMs: 10 },
    },
  })
  const outcome = await run.done
  const failed = api.events.find(e => e.state === 'failed')
  return { outcome, api, reports, blocked, states: api.events.filter(e => e.step !== 'heartbeat').map(e => e.state), failedEvent: failed }
}
