import { openAsBlob } from 'node:fs'
import { BotAudioAccepted } from '../contract.ts'
import type { Clock } from '../lib/clock.ts'
import type { Logger } from '../lib/log.ts'
import { retry } from '../lib/retry.ts'
import { callbackUrl } from './callback-url.ts'

export type UploadResult =
  | { kind: 'accepted', jobId: string, attempts: number }
  | { kind: 'rejected', status: number, attempts: number }   // 401 / 409 run_terminal|superseded: leave it, upload nothing more
  | { kind: 'failed', detail: string, attempts: number }

export interface UploadOptions {
  callbackBaseUrl: string
  runId: string
  runToken: string
  botInstanceId: string
  file: string
  durationSec: number
  clock: Clock
  log: Logger
  fetch?: typeof fetch
  retry?: { attempts: number, baseMs: number, maxMs: number }
  requestTimeoutMs?: number
}

/**
 * PUT {callbackBaseUrl}/api/meeting-bot/runs/:runId/audio. The platform makes this idempotent
 * (a repeat returns the same jobId), so every network error, timeout, 5xx, 408 and 429 is retried
 * with backoff. 401 and 409 run_terminal/superseded mean the run is no longer ours.
 */
export async function uploadAudio(o: UploadOptions): Promise<UploadResult> {
  const url = callbackUrl(o.callbackBaseUrl, `/api/meeting-bot/runs/${encodeURIComponent(o.runId)}/audio`)
  const fetchImpl = o.fetch ?? fetch
  const r = await retry<UploadResult>(async attempt => {
    let res: Response
    try {
      const body = await openAsBlob(o.file, { type: 'audio/ogg' })
      res = await fetchImpl(url, {
        method: 'PUT',
        headers: {
          'content-type': 'audio/ogg',
          authorization: `Bearer ${o.runToken}`,
          'x-semaje-bot-instance': o.botInstanceId,
          'x-semaje-audio-duration-sec': String(Math.max(0, Math.round(o.durationSec * 10) / 10)),
        },
        body,
        signal: AbortSignal.timeout(o.requestTimeoutMs ?? 10 * 60_000),
      })
    } catch (err) {
      o.log.warn('audio upload attempt failed', { attempt: attempt + 1, err })
      return { done: false, error: `network error: ${(err as Error)?.message ?? err}` }
    }
    const text = await res.text().catch(() => '')
    if (res.status === 202) {
      const parsed = BotAudioAccepted.safeParse(safeJson(text))
      if (parsed.success && parsed.data.runId === o.runId) return { done: true, value: { kind: 'accepted', jobId: parsed.data.jobId, attempts: attempt + 1 } }
      // An ambiguous acknowledgment (proxy page, wrong body) is not proof of a job: retry, the PUT is idempotent.
      o.log.warn('audio 202 did not carry a valid BotAudioAccepted for this run; retrying', { attempt: attempt + 1 })
      return { done: false, error: 'HTTP 202 without a valid BotAudioAccepted body' }
    }
    if (res.status === 401) return { done: true, value: { kind: 'rejected', status: 401, attempts: attempt + 1 } }
    if (res.status === 409) {
      const err = (safeJson(text) as { error?: string } | undefined)?.error
      if (err === 'run_terminal' || err === 'superseded') return { done: true, value: { kind: 'rejected', status: 409, attempts: attempt + 1 } }
      return { done: false, error: `HTTP 409 ${err ?? ''}`.trim(), final: true }
    }
    if (res.status >= 500 || res.status === 408 || res.status === 429) {
      o.log.warn('audio upload got a retryable status', { attempt: attempt + 1, status: res.status })
      return { done: false, error: `HTTP ${res.status}` }
    }
    return { done: false, error: `HTTP ${res.status}`, final: true }
  }, { clock: o.clock, ...(o.retry ?? { attempts: 8, baseMs: 2000, maxMs: 60_000 }) })
  if (r.ok) return r.value
  return { kind: 'failed', detail: `Audio upload failed after ${r.attempts} attempt(s): ${String(r.error).slice(0, 200)}`, attempts: r.attempts }
}

function safeJson(s: string): unknown {
  try { return JSON.parse(s) } catch { return undefined }
}
