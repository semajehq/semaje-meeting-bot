import type { Clock } from '../../src/lib/clock.ts'

/**
 * Deterministic clock. Time only moves when advance() / runUntil() is called; sleeping promises
 * and `every` callbacks fire in time order as it moves.
 */
export class FakeClock implements Clock {
  private t: number
  private seq = 0
  private timers: { at: number, id: number, fn: () => void, every?: number }[] = []
  /**
   * Called before each timer fires and at the end of advance(). Default: drain microtasks.
   * Harnesses set it to a Settler's settle() so time only moves while the code under test is idle.
   */
  settle: () => Promise<void> = flush
  constructor(start = Date.parse('2026-12-04T10:00:00.000Z')) { this.t = start }

  now() { return this.t }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise(resolve => {
      if (signal?.aborted) return resolve()
      const id = ++this.seq
      this.timers.push({ at: this.t + Math.max(0, ms), id, fn: resolve })
      signal?.addEventListener('abort', () => { this.timers = this.timers.filter(x => x.id !== id); resolve() }, { once: true })
    })
  }

  every(ms: number, fn: () => void): () => void {
    const id = ++this.seq
    this.timers.push({ at: this.t + ms, id, fn, every: ms })
    return () => { this.timers = this.timers.filter(x => x.id !== id) }
  }

  pending() { return this.timers.length }

  /** Moves time forward by ms, firing due timers in order and letting microtasks settle between them. */
  async advance(ms: number) {
    const end = this.t + ms
    for (;;) {
      await this.settle()
      this.timers.sort((a, b) => a.at - b.at || a.id - b.id)
      const next = this.timers[0]
      if (!next || next.at > end) break
      this.t = next.at
      if (next.every) next.at += next.every
      else this.timers.shift()
      next.fn()
    }
    this.t = end
    await this.settle()
  }
}

export async function flush() {
  for (let i = 0; i < 20; i++) await new Promise<void>(r => setImmediate(r))
}
