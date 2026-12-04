// End-to-end check of the container audio path, no meeting needed:
// Chromium plays a 440 Hz tone (WebAudio) -> PulseAudio sink semaje_bot -> ffmpeg capture of
// semaje_bot.monitor -> volumedetect. Exit 0 when the recording is non-silent.
// Run in a throwaway container (own PulseAudio, so it can never leak a tone into a live recording):
//   docker compose run --rm --no-deps --entrypoint /app/scripts/isolated.sh meeting-bot npm run selftest:audio
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { ffmpegRecorder } from '../src/audio/capture.ts'
import { isSilent } from '../src/audio/silence.ts'
import { chromiumArgs } from '../src/browser/launch.ts'
import { realClock } from '../src/lib/clock.ts'
import { createLogger } from '../src/lib/log.ts'

const log = createLogger({ service: 'selftest-audio' })

// The tone goes into the same sink a live run records, so never run while the bot is busy.
const secret = process.env.SEMAJE_MEETING_BOT_SECRET
if (secret) {
  const res = await fetch(`http://127.0.0.1:${process.env.PORT || 3000}/v1/status`, { headers: { authorization: `Bearer ${secret}` } }).catch(() => null)
  const status = res?.ok ? await res.json() as { busy?: boolean } : null
  if (status?.busy) {
    log.error('the bot is in a meeting right now; the self-test would play a tone into that recording. Try again when idle.', { step: 'selftest.busy' })
    process.exit(2)
  }
}
const dir = await mkdtemp(join(tmpdir(), 'semaje-selftest-'))
const file = join(dir, 'selftest.ogg')
const rec = ffmpegRecorder({ source: process.env.SEMAJE_BOT_PULSE_SOURCE || 'semaje_bot.monitor', clock: realClock, log })
const headless = ['1', 'true'].includes((process.env.SEMAJE_BOT_HEADLESS ?? '').toLowerCase())
const cap = await rec.start(file)
const browser = await chromium.launch({
  headless,
  args: chromiumArgs({ noSandbox: ['1', 'true'].includes((process.env.SEMAJE_BOT_NO_SANDBOX ?? '').toLowerCase()) }),
  ignoreDefaultArgs: ['--mute-audio'],
})
try {
  const page = await browser.newPage()
  await page.setContent('<p>semaje audio self-test</p>')
  await page.evaluate(`(() => { const c = new AudioContext(); const o = c.createOscillator(); o.frequency.value = 440; o.connect(c.destination); o.start(); return c.state })()`)
  await page.waitForTimeout(3000)
} finally {
  await browser.close()
}
await cap.stop()
const stats = await rec.analyze(file)
const ok = !isSilent(stats)
log.info(ok ? 'audio path OK: Chromium output reaches the recorder' : 'audio path BROKEN: recording is silent', { step: 'selftest.audio', ...stats, ok })
await rm(dir, { recursive: true, force: true })
process.exit(ok ? 0 : 1)
