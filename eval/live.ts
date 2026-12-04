// Live eval (periodic, manual lane): joins REAL meetings and measures the bot end to end.
//
//   MEET_TEST_URL=https://meet.google.com/xxx-xxxx-xxx \
//   TEAMS_TEST_URL=https://teams.microsoft.com/meet/... \
//   ZOOM_TEST_URL=https://us02web.zoom.us/j/...?pwd=... \
//   npm run eval:live
// In a deployment, run it in a throwaway container (own PulseAudio + Xvfb, never shares a sink
// with a serving bot): docker compose run --rm --no-deps --entrypoint /app/scripts/isolated.sh \
//   -e MEET_TEST_URL=... meeting-bot npm run eval:live
//
// The operator starts each test meeting, admits "semaje notetaker (eval)" and plays audio
// (speech or music) into the call. Each provider records EVAL_RECORD_SEC (default 60) seconds.
// A local fake semaje API receives the events and the audio. Results: $SEMAJE_EVAL_RESULTS_DIR
// (default .eval-results; /data/eval-results in the image)/live-<ts>.{json,md}.
// Pass: Meet and Teams reach recording with non-silent audio. Zoom is reported, not gated.
import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { BotDispatchRequest, BotRunEvent, type BotProvider } from '../src/contract.ts'
import { analyzeVolume, ffmpegRecorder } from '../src/audio/capture.ts'
import { isSilent } from '../src/audio/silence.ts'
import { googleSignedIn } from '../src/browser/google-profile.ts'
import { openBrowser } from '../src/browser/launch.ts'
import { loadConfig } from '../src/config.ts'
import { realClock } from '../src/lib/clock.ts'
import { createLogger } from '../src/lib/log.ts'
import { DRIVERS } from '../src/providers/index.ts'
import { MeetingRun } from '../src/run/lifecycle.ts'

interface ProviderResult {
  provider: BotProvider
  url: string | null
  ran: boolean
  reachedJoined: boolean
  secondsToJoin: number | null
  reachedRecording: boolean
  audioNonSilent: boolean | null
  maxVolumeDb: number | null
  audioSeconds: number | null
  outcome: string
  failureReason: string | null
  failureDetail: string | null
  gated: boolean
  pass: boolean | null
}

const GATED: Record<BotProvider, boolean> = { meet: true, teams: true, zoom: false }
const ENV: Record<BotProvider, string> = { meet: 'MEET_TEST_URL', teams: 'TEAMS_TEST_URL', zoom: 'ZOOM_TEST_URL' }

const config = loadConfig({ SEMAJE_MEETING_BOT_SECRET: 'eval-'.padEnd(40, 'x'), ...process.env })
const log = createLogger({ service: 'eval-live' }, { level: 'info' })
const recordSec = Math.max(60, Number(process.env.EVAL_RECORD_SEC ?? 60))
const lobbySec = Math.max(30, Number(process.env.EVAL_LOBBY_SEC ?? 300))

async function runOne(provider: BotProvider, url: string): Promise<ProviderResult> {
  const base: ProviderResult = {
    provider, url: url.split('?')[0], ran: true, reachedJoined: false, secondsToJoin: null, reachedRecording: false,
    audioNonSilent: null, maxVolumeDb: null, audioSeconds: null, outcome: 'not_started', failureReason: null, failureDetail: null,
    gated: GATED[provider], pass: null,
  }
  const work = await mkdtemp(join(tmpdir(), `semaje-eval-${provider}-`))
  const events: BotRunEvent[] = []
  let audio: { maxVolumeDb: number | null, durationSec: number | null } | null = null
  const runId = randomUUID()
  const server = createServer(async (req, res) => {
    if (req.method === 'POST' && req.url?.endsWith('/events')) {
      let body = ''
      for await (const c of req) body += c
      const e = BotRunEvent.safeParse(JSON.parse(body))
      if (!e.success) { res.writeHead(400).end(); return }
      events.push(e.data)
      log.info('event', { provider, seq: e.data.seq, state: e.data.state, step: e.data.step, reason: e.data.reason, detail: e.data.detail })
      res.writeHead(204).end()
      return
    }
    if (req.method === 'PUT' && req.url?.endsWith('/audio')) {
      const file = join(work, 'received.ogg')
      await pipeline(req, createWriteStream(file))
      const stats = await analyzeVolume(file)
      audio = { maxVolumeDb: stats.maxVolumeDb, durationSec: stats.durationSec }
      res.writeHead(202, { 'content-type': 'application/json' }).end(JSON.stringify({ runId, state: 'processing', jobId: randomUUID() }))
      return
    }
    res.writeHead(404).end()
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port

  const req = BotDispatchRequest.parse({
    contractVersion: 1, runId, dispatchId: randomUUID(), provider, joinUrl: url, botName: 'semaje notetaker (eval)',
    callbackBaseUrl: `http://127.0.0.1:${port}`, runToken: `mbt_eval_${randomUUID()}`,
    lobbyTimeoutSec: lobbySec, maxDurationSec: recordSec, aloneTimeoutSec: 120,
  })
  const started = Date.now()
  const run = new MeetingRun(req, {
    clock: realClock, log, botInstanceId: `bot-eval-${randomUUID()}`,
    recorder: ffmpegRecorder({ source: config.pulseSource, clock: realClock, log }),
    driver: DRIVERS[provider],
    signedIn: provider === 'meet' && googleSignedIn(config.googleProfileDir),
    openBrowser: o => openBrowser({ ...o, headless: config.headless, noSandbox: config.noSandbox, googleProfileDir: config.googleProfileDir, silentMicWav: config.silentMicWav, log }),
    config: {
      recordingsDir: join(work, 'rec'), diagnosticsDir: join(config.diagnosticsDir, 'eval'), pollMs: 2000, heartbeatMs: 30_000,
      silenceThresholdDb: config.silenceThresholdDb, prejoinTimeoutMs: 90_000, inCallLostPolls: 15,
    },
  })
  const outcome = await run.done.finally(async () => {
    server.close()
    await rm(work, { recursive: true, force: true }) // received meeting audio is not kept
  })
  const joined = events.find(e => e.state === 'joined')
  const failed = events.find(e => e.state === 'failed')
  const a = audio as { maxVolumeDb: number | null, durationSec: number | null } | null
  const result: ProviderResult = {
    ...base,
    reachedJoined: Boolean(joined),
    secondsToJoin: joined ? Math.round((Date.parse(joined.at) - started) / 100) / 10 : null,
    reachedRecording: events.some(e => e.state === 'recording'),
    audioNonSilent: a ? !isSilent({ maxVolumeDb: a.maxVolumeDb, meanVolumeDb: null, durationSec: a.durationSec }, config.silenceThresholdDb) : (failed?.reason === 'no_audio' ? false : null),
    maxVolumeDb: a?.maxVolumeDb ?? null,
    audioSeconds: a?.durationSec ?? null,
    outcome: outcome.kind,
    failureReason: failed?.reason ?? null,
    failureDetail: failed?.detail ?? null,
  }
  result.pass = result.reachedRecording && result.audioNonSilent === true
  return result
}

const results: ProviderResult[] = []
for (const provider of ['meet', 'teams', 'zoom'] as const) {
  const url = process.env[ENV[provider]]
  if (!url) {
    results.push({ provider, url: null, ran: false, reachedJoined: false, secondsToJoin: null, reachedRecording: false, audioNonSilent: null, maxVolumeDb: null, audioSeconds: null, outcome: 'skipped', failureReason: null, failureDetail: `${ENV[provider]} not set`, gated: GATED[provider], pass: null })
    continue
  }
  log.info(`starting ${provider}: admit "semaje notetaker (eval)" and play audio into the call`, { provider })
  results.push(await runOne(provider, url))
}

const gatedResults = results.filter(r => r.gated)
const pass = gatedResults.every(r => r.ran && r.pass === true)
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const resultsDir = process.env.SEMAJE_EVAL_RESULTS_DIR || '.eval-results'
await mkdir(resultsDir, { recursive: true })
const report = { kind: 'semaje-meeting-bot-live-eval', at: new Date().toISOString(), threshold: 'meet and teams reach recording with non-silent audio; zoom reported only', pass, results }
await writeFile(join(resultsDir, `live-${stamp}.json`), JSON.stringify(report, null, 2))
const row = (r: ProviderResult) => `| ${r.provider}${r.gated ? '' : ' (not gated)'} | ${r.ran ? 'yes' : 'skipped'} | ${r.reachedJoined ? 'yes' : 'no'} | ${r.secondsToJoin ?? '-'} | ${r.reachedRecording ? 'yes' : 'no'} | ${r.audioNonSilent === null ? '-' : r.audioNonSilent ? `yes (${r.maxVolumeDb} dB)` : 'no'} | ${r.failureReason ?? '-'} | ${r.pass === null ? '-' : r.pass ? 'PASS' : 'FAIL'} |`
const md = [
  `# semaje meeting bot live eval, ${report.at}`, '',
  `Verdict: **${pass ? 'PASS' : 'FAIL'}** (${report.threshold})`, '',
  '| provider | ran | joined | s to join | recording | audio non-silent | failure | result |',
  '|---|---|---|---|---|---|---|---|',
  ...results.map(row), '',
  ...results.filter(r => r.failureDetail).map(r => `- ${r.provider}: ${r.failureDetail}`),
].join('\n')
await writeFile(join(resultsDir, `live-${stamp}.md`), md + '\n')
console.log('\n' + md)
process.exit(pass ? 0 : 1)
