import { MEETING_BOT_CONTRACT_VERSION, type BotFailureReason, type BotReportedState, type BotRunEvent } from '../contract.ts'
import type { Clock } from '../lib/clock.ts'
import type { Logger } from '../lib/log.ts'
import { retry } from '../lib/retry.ts'
import { callbackUrl } from './callback-url.ts'

/**
 * accepted: 204. rejected: 409 run_terminal/superseded or 401 (token revoked): leave, upload nothing.
 * refused: any other 4xx (e.g. 409 illegal transition): not retried, run continues.
 * gave_up: network/5xx after the retry budget.
 */
export type SendOutcome = 'accepted' | 'rejected' | 'refused' | 'gave_up'
export type RejectReason = 'run_terminal' | 'superseded' | 'unauthorized'

export interface EventReporterOptions {
  callbackBaseUrl: string
  runId: string
  dispatchId: string
  runToken: string
  botInstanceId: string
  clock: Clock
  log: Logger
  fetch?: typeof fetch
  heartbeatMs?: number
  retry?: { attempts: number, baseMs: number, maxMs: number }
  requestTimeoutMs?: number
}

const HEARTBEAT_STATES: readonly BotReportedState[] = ['joining', 'lobby', 'joined', 'recording']

/**
 * Sends BotRunEvents strictly in order. seq is assigned when an event is queued and starts at 1,
 * so a retried request carries the same seq and the platform treats it as a replay.
 */
export class EventReporter {
  private seq = 0
  private chain: Promise<unknown> = Promise.resolve()
  private inFlight = 0
  private stopHeartbeat: (() => void) | null = null
  private rejectListeners: ((r: RejectReason) => void)[] = []
  private readonly fetchImpl: typeof fetch
  readonly url: string
  /** Last state queued; heartbeats repeat it. */
  state: BotReportedState | null = null
  rejectedWith: RejectReason | null = null

  constructor(private readonly o: EventReporterOptions) {
    this.fetchImpl = o.fetch ?? fetch
    this.url = callbackUrl(o.callbackBaseUrl, `/api/meeting-bot/runs/${encodeURIComponent(o.runId)}/events`)
  }

  onRejected(cb: (r: RejectReason) => void) {
    if (this.rejectedWith) cb(this.rejectedWith)
    else this.rejectListeners.push(cb)
  }

  get lastSeq() { return this.seq }

  send(state: BotReportedState, extra: { reason?: BotFailureReason, step?: string, detail?: string } = {}): Promise<SendOutcome> {
    if (this.rejectedWith) return Promise.resolve('rejected')
    const event: BotRunEvent = {
      contractVersion: MEETING_BOT_CONTRACT_VERSION,
      dispatchId: this.o.dispatchId,
      botInstanceId: this.o.botInstanceId,
      seq: ++this.seq,
      state,
      ...(extra.reason ? { reason: extra.reason } : {}),
      ...(extra.detail ? { detail: extra.detail.slice(0, 2000) } : {}),
      ...(extra.step ? { step: extra.step.slice(0, 120) } : {}),
      at: new Date(this.o.clock.now()).toISOString(),
    }
    this.state = state
    if (state === 'failed') this.heartbeat(false)
    this.inFlight++
    const p = this.chain.then(() => this.deliver(event)).finally(() => { this.inFlight-- })
    this.chain = p.catch(() => undefined)
    return p
  }

  /** Same-state heartbeats every heartbeatMs (default 30 s) while the state is non-terminal. */
  heartbeat(on: boolean) {
    this.stopHeartbeat?.()
    this.stopHeartbeat = null
    if (!on) return
    this.stopHeartbeat = this.o.clock.every(this.o.heartbeatMs ?? 30_000, () => {
      const s = this.state
      if (!s || !HEARTBEAT_STATES.includes(s) || this.rejectedWith || this.inFlight > 0) return
      void this.send(s, { step: 'heartbeat', detail: 'heartbeat' })
    })
  }

  close() { this.heartbeat(false) }

  /** Resolves when every queued event has been delivered or given up. */
  idle(): Promise<void> { return this.chain.then(() => undefined) }

  private async deliver(event: BotRunEvent): Promise<SendOutcome> {
    if (this.rejectedWith) return 'rejected'
    const r = await retry<SendOutcome>(async () => {
      if (this.rejectedWith) return { done: true, value: 'rejected' }
      let res: Response
      try {
        res = await this.fetchImpl(this.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${this.o.runToken}` },
          body: JSON.stringify(event),
          signal: AbortSignal.timeout(this.o.requestTimeoutMs ?? 10_000),
        })
      } catch (err) {
        this.o.log.warn('event delivery failed, will retry', { seq: event.seq, state: event.state, err })
        return { done: false, error: err }
      }
      const body = await res.text().catch(() => '')
      if (res.status === 204) return { done: true, value: 'accepted' }
      if (res.status === 401) return { done: true, value: this.reject('unauthorized') }
      if (res.status === 409) {
        const err = parseError(body)
        if (err === 'run_terminal' || err === 'superseded') return { done: true, value: this.reject(err) }
        this.o.log.warn('event refused by the platform', { seq: event.seq, state: event.state, status: 409, error: err })
        return { done: true, value: 'refused' }
      }
      if (res.status >= 500 || res.status === 429 || res.status === 408) {
        this.o.log.warn('event delivery got a retryable status', { seq: event.seq, state: event.state, status: res.status })
        return { done: false, error: new Error(`HTTP ${res.status}`) }
      }
      this.o.log.error('event refused by the platform', { seq: event.seq, state: event.state, status: res.status })
      return { done: true, value: 'refused' }
    }, { clock: this.o.clock, ...(this.o.retry ?? { attempts: 10, baseMs: 1000, maxMs: 30_000 }) })
    if (r.ok) {
      this.o.log.debug('event sent', { seq: event.seq, state: event.state, step: event.step, outcome: r.value })
      return r.value
    }
    this.o.log.error('event delivery gave up', { seq: event.seq, state: event.state, attempts: r.attempts })
    return 'gave_up'
  }

  private reject(r: RejectReason): SendOutcome {
    if (!this.rejectedWith) {
      this.rejectedWith = r
      this.heartbeat(false)
      this.o.log.warn('platform rejected the run; leaving without upload', { rejectReason: r })
      for (const cb of this.rejectListeners.splice(0)) cb(r)
    }
    return 'rejected'
  }
}

function parseError(body: string): string | undefined {
  try { const j = JSON.parse(body); return typeof j?.error === 'string' ? j.error : undefined } catch { return undefined }
}
