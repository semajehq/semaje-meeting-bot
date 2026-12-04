/**
 * Quiescence for fake-clock tests. Fake time must only move when the code under test is parked on
 * the fake clock: no fake dependency call in flight and no real fs request pending. Otherwise a slow
 * disk lets fake time race past timeouts and the gate test flakes.
 */
// Pending fs requests only. Long-lived watchers (FSEvent, StatWatcher) are not in-flight work.
const REAL_IO = /^(FSReq|FileHandle)/

export interface Settler {
  /** Wraps a fake dependency's async work so settle() waits for it. */
  track<T>(p: Promise<T>): Promise<T>
  /** Resolves once nothing tracked is in flight and no real fs I/O is pending, 5 turns in a row. */
  settle(): Promise<void>
  readonly inflight: number
}

export function createSettler(maxWaitMs = 10_000): Settler {
  let inflight = 0
  return {
    get inflight() { return inflight },
    track<T>(p: Promise<T>): Promise<T> {
      inflight++
      return p.finally(() => { inflight-- })
    },
    async settle() {
      const deadline = Date.now() + maxWaitMs
      let quiet = 0
      while (quiet < 5) {
        await new Promise<void>(r => setImmediate(r))
        const busy = inflight > 0 || process.getActiveResourcesInfo().some(r => REAL_IO.test(r))
        if (!busy) { quiet++; continue }
        quiet = 0
        if (Date.now() > deadline) throw new Error(`run never went idle (inflight=${inflight}, resources=${process.getActiveResourcesInfo().join(',')}). A tracked fake is probably waiting on FAKE time: tracked work may only wait on real time or I/O.`)
        await new Promise<void>(r => setTimeout(r, 1))
      }
    },
  }
}

/** Real-time delay, used to simulate a slow disk or a slow dependency. */
export const realDelay = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
