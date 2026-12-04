import type { Clock } from './clock.ts'

/** Exponential backoff with full jitter disabled (deterministic): base * 2^attempt, capped. */
export function backoffMs(attempt: number, baseMs: number, maxMs: number): number {
  return Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt))
}

export interface RetryOptions {
  clock: Clock
  attempts: number
  baseMs: number
  maxMs: number
  signal?: AbortSignal
}

/**
 * Runs fn until it returns { done: true } or attempts run out. fn decides what is retryable by
 * returning { done: false, error }; throwing is treated as retryable too.
 */
export async function retry<T>(fn: (attempt: number) => Promise<{ done: true, value: T } | { done: false, error: unknown, final?: boolean }>, o: RetryOptions):
  Promise<{ ok: true, value: T, attempts: number } | { ok: false, error: unknown, attempts: number }> {
  let lastError: unknown
  for (let attempt = 0; attempt < o.attempts; attempt++) {
    if (o.signal?.aborted) return { ok: false, error: new Error('aborted'), attempts: attempt }
    let r: Awaited<ReturnType<typeof fn>>
    try { r = await fn(attempt) } catch (e) { r = { done: false, error: e } }
    if (r.done) return { ok: true, value: r.value, attempts: attempt + 1 }
    lastError = r.error
    if (r.final) return { ok: false, error: lastError, attempts: attempt + 1 }
    if (attempt + 1 < o.attempts) await o.clock.sleep(backoffMs(attempt, o.baseMs, o.maxMs), o.signal)
  }
  return { ok: false, error: lastError, attempts: o.attempts }
}
