// Parsing of `ffmpeg -af volumedetect` output. Pure, so the no_audio rule is unit-tested.

export interface VolumeStats {
  /** dB; -Infinity for digital silence; null when ffmpeg printed no stats (no audio frames). */
  maxVolumeDb: number | null
  meanVolumeDb: number | null
  /** From the "Duration:" header or the last "time=" progress value; null if unknown. */
  durationSec: number | null
}

function parseDb(s: string | undefined): number | null {
  if (s === undefined) return null
  if (/^-?inf$/i.test(s)) return s.startsWith('-') ? -Infinity : Infinity
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

function hms(h: string, m: string, s: string): number {
  return Number(h) * 3600 + Number(m) * 60 + Number(s)
}

export function parseVolumedetect(stderr: string): VolumeStats {
  const max = /max_volume:\s*(-?inf|-?\d+(?:\.\d+)?)\s*dB/i.exec(stderr)?.[1]
  const mean = /mean_volume:\s*(-?inf|-?\d+(?:\.\d+)?)\s*dB/i.exec(stderr)?.[1]
  const dur = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(stderr)
  const times = [...stderr.matchAll(/time=(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/g)]
  const last = times.at(-1)
  const durationSec = dur ? hms(dur[1], dur[2], dur[3]) : last ? hms(last[1], last[2], last[3]) : null
  return { maxVolumeDb: parseDb(max), meanVolumeDb: parseDb(mean), durationSec }
}

/** The contract's no_audio rule: max_volume below the threshold (default -60 dB), or no audio frames at all. */
export function isSilent(stats: VolumeStats, thresholdDb = -60): boolean {
  return stats.maxVolumeDb === null || stats.maxVolumeDb < thresholdDb
}
