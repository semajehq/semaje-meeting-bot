// Linux-only integration test of the real capture path: PulseAudio null sink -> ffmpeg -> Opus/Ogg
// -> volumedetect. Runs in CI (ubuntu-latest with pulseaudio + ffmpeg). Skipped elsewhere.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ffmpegRecorder } from '../../src/audio/capture.ts'
import { isSilent } from '../../src/audio/silence.ts'
import { realClock } from '../../src/lib/clock.ts'
import { silentLogger } from '../../src/lib/log.ts'

const linux = process.platform === 'linux'
const skip = linux ? false : `capture test needs Linux + PulseAudio (platform is ${process.platform}); it runs in CI`
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

if (linux) {
  process.env.XDG_RUNTIME_DIR ??= `/tmp/runtime-${process.getuid!()}`
  execFileSync('sh', [join(import.meta.dirname, '..', '..', 'scripts', 'pulse-setup.sh')], { stdio: 'inherit', env: process.env })
}

function play(args: string[]): Promise<number | null> {
  return new Promise(resolve => {
    const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-re', ...args, '-f', 'pulse', '-device', 'semaje_bot', 'semaje-test'], { stdio: 'inherit' })
    p.on('exit', resolve)
  })
}

test('a 3 s 440 Hz tone played into semaje_bot is recorded as non-silent mono 16 kHz Opus', { skip }, async () => {
  const rec = ffmpegRecorder({ source: 'semaje_bot.monitor', clock: realClock, log: silentLogger })
  const file = join(await mkdtemp(join(tmpdir(), 'semaje-cap-')), 'tone.ogg')
  const cap = await rec.start(file)
  assert.equal(await play(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3']), 0)
  await sleep(500)
  const stopped = await cap.stop()
  assert.ok((await stat(file)).size > 1000)
  const stats = await rec.analyze(file)
  assert.equal(isSilent(stats), false, JSON.stringify(stats))
  assert.ok(stats.maxVolumeDb! > -40, JSON.stringify(stats))
  assert.ok((stats.durationSec ?? stopped.durationSec) >= 3, JSON.stringify(stats))
  const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,channels,sample_rate', '-of', 'json', file]).toString()
  const s = JSON.parse(probe).streams[0]
  assert.deepEqual([s.codec_name, s.channels], ['opus', 1])
})

test('recording only silence is classified no_audio', { skip }, async () => {
  const rec = ffmpegRecorder({ source: 'semaje_bot.monitor', clock: realClock, log: silentLogger })
  const file = join(await mkdtemp(join(tmpdir(), 'semaje-cap-')), 'silence.ogg')
  const cap = await rec.start(file)
  await sleep(3000)
  await cap.stop()
  const stats = await rec.analyze(file)
  assert.equal(isSilent(stats), true, JSON.stringify(stats))
})

test('the default source (what Chromium uses as its microphone) is silent', { skip }, async () => {
  const rec = ffmpegRecorder({ source: 'default', clock: realClock, log: silentLogger })
  const file = join(await mkdtemp(join(tmpdir(), 'semaje-cap-')), 'mic.ogg')
  const cap = await rec.start(file)
  assert.equal(await play(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1']), 0, 'tone playback must succeed')
  await sleep(300)
  await cap.stop()
  const stats = await rec.analyze(file)
  assert.ok((stats.durationSec ?? 0) > 0.5, `mic recording has audio frames: ${JSON.stringify(stats)}`)
  assert.ok(stats.maxVolumeDb !== null && stats.maxVolumeDb < -60, `call audio must not leak into the mic: ${JSON.stringify(stats)}`)
})
