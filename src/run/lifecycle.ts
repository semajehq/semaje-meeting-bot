import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BotDispatchRequest } from '../contract.ts'
import type { Capture, Recorder } from '../audio/capture.ts'
import { isSilent } from '../audio/silence.ts'
import type { BrowserHandle, OpenBrowserOptions } from '../browser/launch.ts'
import { isBotCheckUrl, type NavBlockKind } from '../browser/navguard.ts'
import type { Clock } from '../lib/clock.ts'
import { sanitizeUrl, type Logger } from '../lib/log.ts'
import type { ProviderDriver, Session } from '../providers/types.ts'
import { EventReporter } from './events.ts'
import { BotFailure, screenFailure, toFailure, type Phase } from './failures.ts'
import { uploadAudio } from './upload.ts'

export interface RunConfig {
  recordingsDir: string
  diagnosticsDir: string
  pollMs: number
  heartbeatMs: number
  silenceThresholdDb: number
  prejoinTimeoutMs: number
  /** Consecutive in-call probes that may fail or show a non-call screen before the bot treats the call as gone. */
  inCallLostPolls: number
  eventRetry?: { attempts: number, baseMs: number, maxMs: number }
  uploadRetry?: { attempts: number, baseMs: number, maxMs: number }
}

export interface RunDeps {
  clock: Clock
  log: Logger
  fetch?: typeof fetch
  botInstanceId: string
  recorder: Recorder
  driver: ProviderDriver
  signedIn: boolean
  openBrowser(o: Pick<OpenBrowserOptions, 'provider' | 'onNavBlocked'>): Promise<BrowserHandle>
  config: RunConfig
}

export type RunOutcome =
  | { kind: 'uploaded', jobId: string, endReason: EndReason }
  | { kind: 'failed', reason: string, step: string }
  | { kind: 'rejected' }            // platform said run_terminal / superseded / 401: nothing uploaded
  | { kind: 'not_started', detail: string }

/** Why recording ended. Logged and returned with the upload; the live eval gates on it. */
export type EndReason = 'stopped' | 'ended' | 'alone' | 'max_duration' | 'call_lost' | 'capture_stopped'

/**
 * One meeting run, per contract.md "Events":
 * joining (must get 204 before any page opens) -> [lobby] -> joined -> recording -> upload,
 * or failed with a BotFailureReason. Heartbeats every heartbeatMs until the audio PUT is
 * accepted or a failed event is sent. 409 run_terminal/superseded or 401 at any point: leave,
 * delete the audio, send nothing more.
 */
export class MeetingRun {
  readonly done: Promise<RunOutcome>
  private readonly abort = new AbortController()
  private stopRequested = false
  private rejected = false
  private browser: BrowserHandle | null = null
  private session: Session | null = null
  private capture: Capture | null = null
  private phase: Phase = 'prejoin'
  private navFailure: BotFailure | null = null
  private navEscapedInCall = false
  private lastBlockedHost: string | null = null
  private readonly reporter: EventReporter
  private readonly log: Logger

  constructor(readonly req: BotDispatchRequest, private readonly d: RunDeps) {
    this.log = d.log.child({ runId: req.runId, provider: req.provider })
    this.reporter = new EventReporter({
      callbackBaseUrl: req.callbackBaseUrl,
      runId: req.runId,
      dispatchId: req.dispatchId,
      runToken: req.runToken,
      botInstanceId: d.botInstanceId,
      clock: d.clock,
      log: this.log,
      fetch: d.fetch,
      heartbeatMs: d.config.heartbeatMs,
      retry: d.config.eventRetry,
    })
    this.reporter.onRejected(() => { this.rejected = true; this.abort.abort() })
    this.done = this.execute()
      .catch(err => this.fail(toFailure(err, 'run.unexpected'), this.session ?? undefined))
      .catch(err => { this.log.error('run cleanup failed', { err }); return { kind: 'failed', reason: 'bot_crashed', step: 'run.unexpected' } as RunOutcome })
      .finally(() => this.cleanup())
  }

  get runId() { return this.req.runId }
  get dispatchId() { return this.req.dispatchId }

  /** POST /v1/runs/:runId/stop: leave and upload whatever was recorded. */
  stop() {
    if (this.stopRequested) return
    this.stopRequested = true
    this.log.info('stop requested', { step: 'run.stop' })
    this.abort.abort()
  }

  private async execute(): Promise<RunOutcome> {
    const step = (s: string) => `${this.req.provider}.${s}`
    const first = await this.reporter.send('joining', { step: 'run.joining', detail: `Opening ${this.req.provider} meeting as "${this.req.botName}"` })
    if (first !== 'accepted') {
      this.log.warn('joining event not accepted; not opening the meeting', { step: 'run.joining', outcome: first })
      return first === 'rejected' ? { kind: 'rejected' } : { kind: 'not_started', detail: `joining event ${first}` }
    }
    this.reporter.heartbeat(true)
    if (this.stopRequested) return this.fail(new BotFailure('meeting_ended', 'run.stopped', 'Stopped by the platform before the bot opened the meeting.'))

    let session: Session
    try {
      await mkdir(this.d.config.recordingsDir, { recursive: true })
      this.browser = await this.d.openBrowser({ provider: this.req.provider, onNavBlocked: (url, kind) => this.onNavBlocked(url, kind) })
      session = {
        page: this.browser.page,
        joinUrl: this.req.joinUrl,
        botName: this.req.botName,
        signedIn: this.d.signedIn,
        clock: this.d.clock,
        log: this.log,
        prejoinTimeoutMs: this.d.config.prejoinTimeoutMs,
        signal: this.abort.signal,
      }
      this.session = session
    } catch (err) {
      return this.fail(toFailure(err, 'browser.launch'))
    }

    // ── pre-join + lobby ─────────────────────────────────────────────
    const joinStartedAt = this.d.clock.now()
    const lobbyDeadline = joinStartedAt + this.req.lobbyTimeoutSec * 1000
    try {
      await this.d.driver.join(session)
      for (;;) {
        if (this.rejected) return this.leaveRejected()
        if (this.navFailure) throw this.navFailure
        if (this.stopRequested) throw new BotFailure('meeting_ended', `${step(this.phase)}.stopped`, 'Stopped by the platform before the bot was admitted.')
        const screen = await this.d.driver.probe(session)
        // A 409/401 (e.g. a platform-side cancel) can land while the probe is pending: never
        // act on what the probe saw (above all, never start capturing an admitted call) after that.
        if (this.rejected) return this.leaveRejected()
        if (this.stopRequested) throw new BotFailure('meeting_ended', `${step(this.phase)}.stopped`, 'Stopped by the platform before the bot was admitted.')
        const failure = screenFailure(this.req.provider, screen, { phase: this.phase, signedIn: this.d.signedIn })
        if (failure) throw failure
        if (screen === 'lobby' && this.phase === 'prejoin') {
          this.phase = 'lobby'
          this.log.info('waiting in the lobby', { step: step('lobby') })
          void this.reporter.send('lobby', { step: step('lobby.waiting'), detail: 'Waiting for the host to admit the bot.' })
        }
        if (screen === 'in_call') break
        if (this.d.clock.now() >= lobbyDeadline) {
          throw new BotFailure('lobby_timeout', step(`${this.phase}.timeout`), this.phase === 'lobby'
            ? `Nobody admitted the bot within ${this.req.lobbyTimeoutSec} s.`
            : `The bot did not reach the lobby or the call within ${this.req.lobbyTimeoutSec} s (last screen: ${screen}${this.lastBlockedHost ? `; blocked navigation to ${this.lastBlockedHost}` : ''}).`)
        }
        await this.d.clock.sleep(this.d.config.pollMs, this.abort.signal)
      }
    } catch (err) {
      if (this.rejected) return this.leaveRejected()
      if (this.stopRequested && !(err instanceof BotFailure)) {
        return this.fail(new BotFailure('meeting_ended', `${step(this.phase)}.stopped`, 'Stopped by the platform before the bot was admitted.'), session)
      }
      return this.fail(this.navFailure ?? toFailure(err, step(`${this.phase}.error`)), session)
    }

    // ── in call ──────────────────────────────────────────────────────
    this.phase = 'in_call'
    this.log.info('admitted to the call', { step: step('in_call') })
    void this.reporter.send('joined', { step: step('in_call.joined'), detail: 'Admitted to the meeting.' })
    const file = join(this.d.config.recordingsDir, `${this.req.runId}.ogg`)
    if (this.rejected) return this.leaveRejected()
    // Capture starts right away (waiting for the joined ack would cut the opening of every call);
    // a rejection or stop aborts the startup wait at once, and leaveRejected() deletes the file.
    try {
      this.capture = await this.d.recorder.start(file, this.abort.signal)
    } catch (err) {
      if (this.rejected) return this.leaveRejected(file)
      if (this.stopRequested) return this.fail(new BotFailure('meeting_ended', 'capture.stopped', 'Stopped by the platform before recording started; nothing was recorded.'), session, file)
      return this.fail(new BotFailure('bot_crashed', 'capture.start', `Audio capture failed to start: ${(err as Error).message}`.slice(0, 400)), session)
    }
    if (this.rejected) return this.leaveRejected(file)
    void this.reporter.send('recording', { step: 'capture.started', detail: 'Recording call audio.' })

    const endReason = await this.recordUntilDone(session)
    this.log.info('recording finished', { step: 'capture.end', endReason })
    if (this.rejected) return this.leaveRejected()

    // ── finalize: heartbeats keep running through all of this ───────
    await this.d.driver.leave(session)
    await this.closeBrowser()
    const stopped = await this.stopCapture()
    if (this.rejected) return this.leaveRejected()
    let stats
    try {
      stats = await this.d.recorder.analyze(file)
    } catch (err) {
      return this.fail(new BotFailure('bot_crashed', 'capture.analyze', `Could not analyze the recording: ${(err as Error).message}`.slice(0, 300)), undefined, file)
    }
    const durationSec = stats.durationSec ?? stopped.durationSec
    this.log.info('recording analyzed', { step: 'capture.analyze', maxVolumeDb: stats.maxVolumeDb, meanVolumeDb: stats.meanVolumeDb, durationSec })
    if (isSilent(stats, this.d.config.silenceThresholdDb)) {
      const level = stats.maxVolumeDb === null ? 'no audio frames' : `max volume ${stats.maxVolumeDb} dB`
      return this.fail(new BotFailure('no_audio', 'capture.silence', `The recording contained only silence (${level}, threshold ${this.d.config.silenceThresholdDb} dB). Nothing was uploaded.`), undefined, file)
    }
    // joined/recording must reach the platform before the audio PUT (it is only accepted in those states).
    await this.reporter.idle()
    if (this.rejected) return this.leaveRejected(file)

    const up = await uploadAudio({
      callbackBaseUrl: this.req.callbackBaseUrl,
      runId: this.req.runId,
      runToken: this.req.runToken,
      botInstanceId: this.d.botInstanceId,
      file,
      durationSec,
      clock: this.d.clock,
      log: this.log,
      fetch: this.d.fetch,
      retry: this.d.config.uploadRetry,
    })
    if (up.kind === 'accepted') {
      this.reporter.close()
      await rm(file, { force: true })
      this.log.info('audio uploaded', { step: 'upload.accepted', jobId: up.jobId, attempts: up.attempts, durationSec, endReason })
      return { kind: 'uploaded', jobId: up.jobId, endReason }
    }
    if (up.kind === 'rejected') {
      this.rejected = true
      return this.leaveRejected(file)
    }
    this.log.error('audio upload failed; the file is kept for manual recovery', { step: 'upload.failed', file })
    return this.fail(new BotFailure('upload_failed', 'upload.failed', up.detail))
  }

  private async recordUntilDone(session: Session): Promise<EndReason> {
    const startedAt = this.d.clock.now()
    const maxEnd = startedAt + this.req.maxDurationSec * 1000
    const aloneMs = this.req.aloneTimeoutSec * 1000
    let aloneSince: number | null = null
    let lost = 0
    let captureGone = false
    void this.capture!.exited.then(r => { if (!this.abort.signal.aborted) { captureGone = true; this.log.error('ffmpeg stopped during the call', { step: 'capture.exited', code: r.code }) } })
    for (let tick = 0; ; tick++) {
      if (this.rejected) return 'stopped'
      if (this.stopRequested) return 'stopped'
      if (captureGone) return 'capture_stopped'
      if (this.navEscapedInCall) return 'call_lost'
      const now = this.d.clock.now()
      if (now >= maxEnd) return 'max_duration'
      try {
        const screen = await this.d.driver.probe(session, { inCall: true })
        if (screen === 'ended' || screen === 'removed') return 'ended'
        if (screen !== 'in_call') {
          if (++lost >= this.d.config.inCallLostPolls) return 'call_lost'
        } else {
          const p = await this.d.driver.participants(session)
          lost = 0
          const alone = p.aloneText || (p.count !== undefined && p.count <= 1)
          if (alone) {
            aloneSince ??= now
            if (now - aloneSince >= aloneMs) return 'alone'
          } else {
            aloneSince = null
          }
          if (tick % 5 === 0) await this.d.driver.dismissPopups(session)
        }
      } catch (err) {
        if (this.abort.signal.aborted) continue
        this.log.warn('in-call probe failed', { step: 'in_call.probe', err })
        if (++lost >= this.d.config.inCallLostPolls) return 'call_lost'
      }
      await this.d.clock.sleep(this.d.config.pollMs, this.abort.signal)
    }
  }

  private onNavBlocked(url: string, kind: NavBlockKind) {
    const safe = sanitizeUrl(url)
    this.log.warn('navigation blocked', { step: 'nav.blocked', url: safe, kind })
    try { this.lastBlockedHost = new URL(url).host || safe } catch { this.lastBlockedHost = safe }
    // Either way the meeting page is gone (an aborted main-frame load leaves Chromium's error page).
    if (this.phase === 'in_call') {
      this.navEscapedInCall = true
      this.abort.abort()
      return
    }
    if (this.navFailure) return
    this.navFailure = isBotCheckUrl(url)
      ? new BotFailure('provider_blocked', 'nav.blocked', `The provider redirected to a bot check (${safe}). semaje does not bypass it.`)
      : new BotFailure('invalid_url', 'nav.blocked', `The meeting page tried to leave the allowed ${this.req.provider} hosts (${safe}); the navigation was blocked.`)
    this.abort.abort() // interrupt join(); the loop then raises navFailure
  }

  private async fail(f: BotFailure, session?: Session, fileToDelete?: string): Promise<RunOutcome> {
    if (this.rejected) return this.leaveRejected(fileToDelete)
    this.log.error('run failed', { step: f.step, reason: f.reason, detail: f.detail })
    if (session) {
      await this.saveDiagnostics(f)
      await this.d.driver.leave(session)
    }
    await this.closeBrowser()
    await this.stopCapture().catch(() => undefined)
    if (fileToDelete) await rm(fileToDelete, { force: true })
    await this.reporter.send('failed', { reason: f.reason, step: f.step, detail: f.detail })
    return { kind: 'failed', reason: f.reason, step: f.step }
  }

  private async leaveRejected(file?: string): Promise<RunOutcome> {
    this.reporter.close()
    if (this.browser && this.session) await this.d.driver.leave(this.session).catch(() => undefined)
    await this.closeBrowser()
    await this.stopCapture().catch(() => undefined)
    await rm(file ?? join(this.d.config.recordingsDir, `${this.req.runId}.ogg`), { force: true })
    this.log.warn('left the meeting after the platform rejected the run; nothing uploaded', { step: 'run.rejected', rejectReason: this.reporter.rejectedWith })
    return { kind: 'rejected' }
  }

  /** Last line of defence: whatever happened, Chromium and ffmpeg are gone before the slot frees up. */
  private async cleanup() {
    this.reporter.close()
    await this.closeBrowser()
    await this.stopCapture()
  }

  private captureStop: ReturnType<Capture['stop']> | null = null
  /** Idempotent: ffmpeg is signalled once, every caller gets the same result. */
  private stopCapture(): ReturnType<Capture['stop']> {
    if (!this.capture) return Promise.resolve({ code: null, durationSec: 0 })
    this.captureStop ??= this.capture.stop()
    return this.captureStop
  }

  private async closeBrowser() {
    const b = this.browser
    this.browser = null
    if (b) await b.close().catch(err => this.log.warn('browser close failed', { err }))
  }

  /** Screenshot + sanitized URL path to <diagnosticsDir>/<runId>/ on failure. */
  private async saveDiagnostics(f: BotFailure) {
    if (!this.browser) return
    const dir = join(this.d.config.diagnosticsDir, this.req.runId)
    try {
      await mkdir(dir, { recursive: true })
      const stamp = new Date(this.d.clock.now()).toISOString().replace(/[:.]/g, '-')
      const shot = join(dir, `${stamp}-${f.reason}.png`)
      await this.browser.screenshot(shot).catch(err => this.log.warn('diagnostic screenshot failed', { err }))
      await writeFile(join(dir, `${stamp}-${f.reason}.json`), JSON.stringify({
        runId: this.req.runId, provider: this.req.provider, reason: f.reason, step: f.step, detail: f.detail,
        page: sanitizeUrl(this.browser.url()), at: new Date(this.d.clock.now()).toISOString(),
      }, null, 2))
      this.log.info('diagnostics saved', { step: 'diagnostics.saved', dir })
    } catch (err) {
      this.log.warn('could not save diagnostics', { err })
    }
  }
}
