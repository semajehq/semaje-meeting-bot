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
import { createSettler, realDelay } from './settle.ts'

export interface Script {
  /** Screen at t seconds after join() returned. */
  screen(t: number): Screen
  /**
   * Optional async probe (overrides screen), e.g. to hold a probe open while something else lands.
   * It is tracked, so it may wait on real time or I/O but never on fake time (fake time only moves
   * once tracked work is done; waiting on it would deadlock and settle() would throw).
   */
  probe?(t: number): Promise<Screen>
  participants?(t: number): Participants
  joinThrows?: Error
}

export async function harness(script: Script, opts: { dispatch?: Partial<typeof DISPATCH>, stats?: VolumeStats, signedIn?: boolean, setup?: (api: FakeApi) => void, slowMs?: number, untracked?: (url: string, init?: RequestInit) => boolean } = {}) {
  const clock = new FakeClock()
  const settler = createSettler()
  clock.settle = () => settler.settle()
  const api = new FakeApi()
  let fetchN = 0
  // Every 4th platform call is slow too (all of them would make the gate lane slow for no extra coverage).
  // untracked(): a platform answer that arrives on its own schedule, concurrently with the run.
  const trackedFetch: typeof fetch = (input, init) => (opts.untracked?.(String(input), init) ? api.fetch(input, init) : settler.track((async () => { if (++fetchN % 4 === 0) await slow(); return api.fetch(input, init) })())) // api.fetch read per call, so setup() overrides apply
  api.now = () => clock.now()
  opts.setup?.(api)
  const slow = () => (opts.slowMs ? realDelay(opts.slowMs) : Promise.resolve())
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
    async join() { await slow(); log.push('join'); if (script.joinThrows) throw script.joinThrows; joinedAt = clock.now() },
    async probe() { const t = (clock.now() - joinedAt) / 1000; return script.probe ? script.probe(t) : script.screen(t) },
    async participants() { return script.participants?.((clock.now() - joinedAt) / 1000) ?? { count: 3, aloneText: false } },
    async dismissPopups() {},
    async leave() { left++ },
  }
  const recorder: Recorder = {
    async start(file, signal) {
      await slow()
      if (signal?.aborted) throw new Error('capture start aborted')
      files.push(file)
      await writeFile(file, Buffer.alloc(1000, 1))
      return {
        file, startedAt: clock.now(), exited: new Promise(() => {}),
        async stop() { captureStopped++; return { code: 0, durationSec: 42 } },
      } satisfies Capture
    },
    async analyze() { await slow(); return opts.stats ?? { maxVolumeDb: -12, meanVolumeDb: -30, durationSec: 41.5 } },
  }
  const deps: RunDeps = {
    clock, log: silentLogger, fetch: trackedFetch, botInstanceId: 'bot-test', recorder, driver, signedIn: opts.signedIn ?? true,
    async openBrowser(o) {
      await slow()
      browserOpenedAt.push(clock.now())
      eventsBeforeOpen.push(api.calls.length)
      navBlocked = o.onNavBlocked
      const handle: BrowserHandle = {
        page: {} as Page,
        url: () => 'https://meet.google.com/abc-defg-hij?authuser=0',
        async screenshot(file) { await slow(); await writeFile(file, 'png') },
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
  trackAll(settler.track, driver, recorder)
  const rawOpen = deps.openBrowser
  deps.openBrowser = o => settler.track(rawOpen(o)).then(b => { trackAll(settler.track, b); return b })
  const run = new MeetingRun({ ...DISPATCH, ...opts.dispatch }, deps)
  let outcome: RunOutcome | undefined
  void run.done.then(o => { outcome = o })

  /**
   * Advance fake time until the run finishes or `maxSec` of fake time passes. The fake clock only
   * fires its next timer once the run is idle (settler: no tracked fake call in flight, no real fs
   * request pending), so slow real I/O can never let fake time race past a timeout.
   */
  async function until(maxSec: number, stepMs = 1000): Promise<RunOutcome | undefined> {
    const end = clock.now() + maxSec * 1000
    await settler.settle()
    while (!outcome && clock.now() < end) await clock.advance(stepMs)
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

/** Replaces every function-valued property of each object with one whose promise is tracked. */
function trackAll(track: <T>(p: Promise<T>) => Promise<T>, ...objs: object[]) {
  for (const obj of objs) {
    const o = obj as Record<string, unknown>
    for (const [k, v] of Object.entries(o)) {
      if (typeof v !== 'function') continue
      o[k] = (...args: unknown[]) => {
        const r = (v as (...a: unknown[]) => unknown).apply(obj, args)
        return r instanceof Promise ? track(r) : r
      }
    }
  }
}
