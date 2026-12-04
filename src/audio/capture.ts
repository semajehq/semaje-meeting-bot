import { spawn, type ChildProcess } from 'node:child_process'
import { stat } from 'node:fs/promises'
import type { Clock } from '../lib/clock.ts'
import type { Logger } from '../lib/log.ts'
import { parseVolumedetect, type VolumeStats } from './silence.ts'

/** ffmpeg arguments for the one capture path: PulseAudio monitor -> mono 16 kHz Opus in Ogg. */
export function captureArgs(source: string, outFile: string): string[] {
  return ['-hide_banner', '-nostdin', '-loglevel', 'warning', '-y',
    '-f', 'pulse', '-i', source,
    '-ac', '1', '-ar', '16000', '-c:a', 'libopus', '-b:a', '32k',
    // Write each Ogg page as soon as it is muxed: without this, avio buffers ~32 KB (8 s at 32 kbps),
    // so the start check sees an empty file, and a crash loses the buffered tail.
    '-flush_packets', '1', '-f', 'ogg', outFile]
}

export interface Capture {
  readonly file: string
  readonly startedAt: number
  /** Stops ffmpeg cleanly (SIGINT so it finalizes the Ogg), SIGKILL after 10 s. */
  stop(): Promise<{ code: number | null, durationSec: number }>
  /** Resolves if ffmpeg exits by itself (crash / PulseAudio gone). */
  readonly exited: Promise<{ code: number | null, stderr: string }>
}

export interface Recorder {
  /** signal aborts the startup wait (ffmpeg is killed and start() rejects). */
  start(outFile: string, signal?: AbortSignal): Promise<Capture>
  analyze(file: string): Promise<VolumeStats>
}

/** Real recorder backed by ffmpeg. */
export function ffmpegRecorder(o: { source: string, clock: Clock, log: Logger, ffmpeg?: string }): Recorder {
  const bin = o.ffmpeg ?? 'ffmpeg'
  return {
    async start(outFile, signal) {
      const child = spawn(bin, captureArgs(o.source, outFile), { stdio: ['ignore', 'ignore', 'pipe'] })
      let stderr = ''
      child.stderr!.on('data', d => { stderr = (stderr + d).slice(-8000) })
      const exited = new Promise<{ code: number | null, stderr: string }>(resolve => {
        child.on('exit', code => resolve({ code, stderr }))
        child.on('error', err => { stderr += String(err); resolve({ code: -1, stderr }) })
      })
      const startedAt = o.clock.now()
      // ffmpeg writes the Ogg header as soon as the pulse input opens. Wait for a non-empty
      // file while the process is alive; fail fast if it exits.
      const deadline = startedAt + 10_000
      for (;;) {
        if (signal?.aborted) { kill(child); await exited; throw new Error('capture start aborted') }
        const done = await Promise.race([exited.then(r => r), o.clock.sleep(250, signal).then(() => null)])
        if (done) throw new Error(`ffmpeg capture exited (code ${done.code}): ${done.stderr.trim().split('\n').slice(-3).join(' | ')}`)
        const size = await stat(outFile).then(s => s.size).catch(() => 0)
        if (size > 0) break
        if (o.clock.now() > deadline) { kill(child); throw new Error('ffmpeg capture produced no output within 10 s') }
      }
      o.log.info('audio capture started', { step: 'capture.started', source: o.source })
      return {
        file: outFile,
        startedAt,
        exited,
        async stop() {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGINT')
            const killed = await Promise.race([exited, o.clock.sleep(10_000).then(() => null)])
            if (!killed) { kill(child); await exited }
          }
          const r = await exited
          return { code: r.code, durationSec: (o.clock.now() - startedAt) / 1000 }
        },
      }
    },
    analyze: file => analyzeVolume(file, bin),
  }
}

function kill(child: ChildProcess) {
  try { child.kill('SIGKILL') } catch { /* already gone */ }
}

/** Runs `ffmpeg -af volumedetect` over the file and parses the result. */
export function analyzeVolume(file: string, bin = 'ffmpeg'): Promise<VolumeStats> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['-hide_banner', '-nostdin', '-nostats', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr!.on('data', d => { if (stderr.length < 200_000) stderr += d })
    child.on('error', reject)
    child.on('exit', () => resolve(parseVolumedetect(stderr)))
  })
}
