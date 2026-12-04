import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright'
import type { Capture, Recorder } from '../../src/audio/capture.ts'
import type { VolumeStats } from '../../src/audio/silence.ts'
import type { BrowserHandle } from '../../src/browser/launch.ts'
import type { NavBlocked } from '../../src/browser/navguard.ts'
import { silentLogger } from '../../src/lib/log.ts'
import type { Participants, ProviderDriver } from '../../src/providers/types.ts'
import type { Screen } from '../../src/run/failures.ts'
import { MeetingRun, type RunDeps, type RunOutcome } from '../../src/run/lifecycle.ts'
import { FakeApi, DISPATCH } from './fake-api.ts'
import { FakeClock } from './fake-clock.ts'

export interface Script {
  /** Screen at t seconds after join() returned. */
  screen(t: number): Screen
  participants?(t: number): Participants
  joinThrows?: Error
}

export async function harness(script: Script, opts: { dispatch?: Partial<typeof DISPATCH>, stats?: VolumeStats, signedIn?: boolean, setup?: (api: FakeApi) => void } = {}) {
  const clock = new FakeClock()
  const api = new FakeApi()
  api.now = () => clock.now()
  opts.setup?.(api)
  const dir = await mkdtemp(join(tmpdir(), 'semaje-run-'))
  const log: string[] = []
  let joinedAt = 0
  let navBlocked: NavBlocked | null = null
  const browserOpenedAt: number[] = []
  const eventsBeforeOpen: number[] = []
  let closed = 0, left = 0, captureStopped = 0
  const files: string[] = []

  const driver: ProviderDriver = {
    provider: (opts.dispatch?.provider ?? 'meet'),
    async join() { log.push('join'); if (script.joinThrows) throw script.joinThrows; joinedAt = clock.now() },
    async probe() { return script.screen((clock.now() - joinedAt) / 1000) },
    async participants() { return script.participants?.((clock.now() - joinedAt) / 1000) ?? { count: 3, aloneText: false } },
    async dismissPopups() {},
    async leave() { left++ },
  }
  const recorder: Recorder = {
    async start(file) {
      files.push(file)
      await writeFile(file, Buffer.alloc(1000, 1))
      return {
        file, startedAt: clock.now(), exited: new Promise(() => {}),
        async stop() { captureStopped++; return { code: 0, durationSec: 42 } },
      } satisfies Capture
    },
    async analyze() { return opts.stats ?? { maxVolumeDb: -12, meanVolumeDb: -30, durationSec: 41.5 } },
  }
  const deps: RunDeps = {
    clock, log: silentLogger, fetch: api.fetch, botInstanceId: 'bot-test', recorder, driver, signedIn: opts.signedIn ?? true,
    async openBrowser(o) {
      browserOpenedAt.push(clock.now())
      eventsBeforeOpen.push(api.calls.length)
      navBlocked = o.onNavBlocked
      const handle: BrowserHandle = {
        page: {} as Page,
        url: () => 'https://meet.google.com/abc-defg-hij?authuser=0',
        async screenshot(file) { await writeFile(file, 'png') },
        async close() { closed++ },
      }
      return handle
    },
    config: {
      recordingsDir: join(dir, 'recordings'), diagnosticsDir: join(dir, 'diagnostics'),
      pollMs: 2000, heartbeatMs: 30_000, silenceThresholdDb: -60, prejoinTimeoutMs: 60_000, inCallLostPolls: 5,
      eventRetry: { attempts: 5, baseMs: 1000, maxMs: 8000 }, uploadRetry: { attempts: 5, baseMs: 2000, maxMs: 60_000 },
    },
  }
  const run = new MeetingRun({ ...DISPATCH, ...opts.dispatch }, deps)
  let outcome: RunOutcome | undefined
  void run.done.then(o => { outcome = o })

  /** Advance fake time in poll-sized steps until the run finishes or `maxSec` passes. */
  async function until(maxSec: number, stepMs = 1000): Promise<RunOutcome | undefined> {
    const end = clock.now() + maxSec * 1000
    while (!outcome && clock.now() < end) {
      await clock.advance(stepMs)
      await new Promise(r => setTimeout(r, 0))
    }
    return outcome
  }

  return {
    run, api, clock, dir, until, files,
    get outcome() { return outcome },
    get browserOpenedAt() { return browserOpenedAt },
    get eventsBeforeOpen() { return eventsBeforeOpen },
    get closed() { return closed },
    get left() { return left },
    get captureStopped() { return captureStopped },
    navBlocked: (url: string, kind: 'aborted' | 'escaped') => navBlocked!(url, kind),
    states: () => api.events.filter(e => e.step !== 'heartbeat').map(e => e.state),
  }
}
