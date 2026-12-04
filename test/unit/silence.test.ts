import { test } from 'node:test'
import assert from 'node:assert/strict'
import { captureArgs } from '../../src/audio/capture.ts'
import { isSilent, parseVolumedetect } from '../../src/audio/silence.ts'

const TONE = `Input #0, ogg, from 'r.ogg':
  Duration: 00:00:03.02, start: 0.000000, bitrate: 33 kb/s
  Stream #0:0: Audio: opus, 48000 Hz, mono, fltp
[Parsed_volumedetect_0 @ 0x1] n_samples: 144000
[Parsed_volumedetect_0 @ 0x1] mean_volume: -21.3 dB
[Parsed_volumedetect_0 @ 0x1] max_volume: -18.1 dB
[Parsed_volumedetect_0 @ 0x1] histogram_18db: 4`

test('parses volumedetect stats and the duration header', () => {
  assert.deepEqual(parseVolumedetect(TONE), { maxVolumeDb: -18.1, meanVolumeDb: -21.3, durationSec: 3.02 })
  assert.equal(isSilent(parseVolumedetect(TONE)), false)
})

test('digital silence (-91 dB or -inf) is no_audio', () => {
  assert.equal(isSilent(parseVolumedetect('max_volume: -91.0 dB\nmean_volume: -91.0 dB')), true)
  const inf = parseVolumedetect('mean_volume: -inf dB\nmax_volume: -inf dB')
  assert.equal(inf.maxVolumeDb, -Infinity)
  assert.equal(isSilent(inf), true)
})

test('the -60 dB threshold is strict and configurable', () => {
  assert.equal(isSilent(parseVolumedetect('max_volume: -60.0 dB')), false)
  assert.equal(isSilent(parseVolumedetect('max_volume: -60.1 dB')), true)
  assert.equal(isSilent(parseVolumedetect('max_volume: -50.0 dB'), -40), true)
})

test('no stats at all (empty or broken file) counts as silent', () => {
  const s = parseVolumedetect('Output file is empty, nothing was encoded')
  assert.equal(s.maxVolumeDb, null)
  assert.equal(isSilent(s), true)
})

test('falls back to the last progress time when there is no Duration header', () => {
  assert.equal(parseVolumedetect('size=N/A time=00:00:01.50 x\nsize=N/A time=00:01:02.25 x\nmax_volume: -3 dB').durationSec, 62.25)
})

test('capture uses the contract encoding: pulse monitor -> mono 16 kHz libopus 32k ogg', () => {
  const a = captureArgs('semaje_bot.monitor', '/data/recordings/r.ogg').join(' ')
  assert.match(a, /-f pulse -i semaje_bot\.monitor -ac 1 -ar 16000 -c:a libopus -b:a 32k -flush_packets 1 -f ogg \/data\/recordings\/r\.ogg$/)
})
