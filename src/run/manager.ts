import { MEETING_BOT_CONTRACT_VERSION, type BotDispatchRequest, type BotStatus } from '../contract.ts'
import type { Logger } from '../lib/log.ts'
import type { MeetingRun } from './lifecycle.ts'

export type DispatchResult =
  | { status: 202, body: { runId: string, accepted: true } }
  | { status: 409, body: { error: 'busy', activeRunId?: string } }

/**
 * One run at a time per process. POST /v1/runs is idempotent on dispatchId: the same dispatchId
 * while that run is active, or after it finished in this process, returns 202 and starts nothing.
 */
export class RunManager {
  private active: MeetingRun | null = null
  private readonly seen = new Map<string, string>() // dispatchId -> runId, bounded

  constructor(private readonly o: {
    createRun(req: BotDispatchRequest): MeetingRun
    signedIn(): boolean
    version: string
    log: Logger
  }) {}

  dispatch(req: BotDispatchRequest): DispatchResult {
    const accepted = { status: 202 as const, body: { runId: req.runId, accepted: true as const } }
    // Previously accepted dispatchIds first: a retry of a finished dispatch A must get its original
    // 202 even while another dispatch B is running, not 409 busy.
    if (this.active?.dispatchId === req.dispatchId) return accepted
    if (this.seen.get(req.dispatchId) === req.runId) {
      this.o.log.info('dispatch already handled in this process; not starting again', { runId: req.runId, step: 'dispatch.replay' })
      return accepted
    }
    if (this.active) return { status: 409, body: { error: 'busy', activeRunId: this.active.runId } }
    const run = this.o.createRun(req)
    this.active = run
    this.remember(req.dispatchId, req.runId)
    this.o.log.info('run accepted', { runId: req.runId, provider: req.provider, step: 'dispatch.accepted' })
    void run.done.then(outcome => {
      this.o.log.info('run finished', { runId: req.runId, provider: req.provider, step: 'run.finished', outcome })
    }, err => {
      this.o.log.error('run crashed', { runId: req.runId, step: 'run.crashed', err })
    }).finally(() => { if (this.active === run) this.active = null })
    return accepted
  }

  stop(runId: string): boolean {
    if (!this.active || this.active.runId !== runId) return false
    this.active.stop()
    return true
  }

  /** For SIGTERM: stop the active run and wait for it to finish (upload included). */
  async drain(): Promise<void> {
    const run = this.active
    if (!run) return
    run.stop()
    await run.done.catch(() => undefined)
  }

  status(): BotStatus {
    return {
      contractVersion: MEETING_BOT_CONTRACT_VERSION,
      busy: this.active !== null,
      activeRunId: this.active?.runId ?? null,
      googleSignedIn: this.o.signedIn(),
      version: this.o.version,
    }
  }

  private remember(dispatchId: string, runId: string) {
    this.seen.set(dispatchId, runId)
    while (this.seen.size > 500) this.seen.delete(this.seen.keys().next().value!)
  }
}
