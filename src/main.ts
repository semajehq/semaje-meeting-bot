import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { prune } from './lib/prune.ts'
import { ffmpegRecorder } from './audio/capture.ts'
import { googleSignedIn } from './browser/google-profile.ts'
import { openBrowser } from './browser/launch.ts'
import { ConfigError, loadConfig } from './config.ts'
import { realClock } from './lib/clock.ts'
import { createLogger, type Level } from './lib/log.ts'
import { DRIVERS } from './providers/index.ts'
import { MeetingRun } from './run/lifecycle.ts'
import { RunManager } from './run/manager.ts'
import { createBotServer } from './server.ts'
import pkg from '../package.json' with { type: 'json' }

async function main() {
  let config
  try {
    config = loadConfig(process.env, pkg.version)
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`semaje-meeting-bot: ${err.message}\n`)
      process.exit(1)
    }
    throw err
  }
  // One random instance id per process: the platform's ownership check ("superseded") keys off it.
  const botInstanceId = `bot-${randomUUID()}`
  const log = createLogger({ service: 'semaje-meeting-bot', botInstanceId }, { level: config.logLevel as Level })
  await Promise.all([config.recordingsDir, config.diagnosticsDir, config.googleProfileDir].map(d => mkdir(d, { recursive: true }).catch(() => undefined)))

  const signedIn = () => googleSignedIn(config.googleProfileDir)
  const recorder = ffmpegRecorder({ source: config.pulseSource, clock: realClock, log })
  const manager = new RunManager({
    version: config.version,
    log,
    signedIn,
    createRun: req => new MeetingRun(req, {
      clock: realClock,
      log,
      botInstanceId,
      recorder,
      driver: DRIVERS[req.provider],
      signedIn: req.provider === 'meet' && signedIn(),
      openBrowser: o => openBrowser({
        ...o,
        headless: config.headless,
        noSandbox: config.noSandbox,
        googleProfileDir: config.googleProfileDir,
        silentMicWav: config.silentMicWav,
        log,
      }),
      config: {
        recordingsDir: config.recordingsDir,
        diagnosticsDir: config.diagnosticsDir,
        pollMs: 2000,
        heartbeatMs: config.heartbeatSec * 1000,
        silenceThresholdDb: config.silenceThresholdDb,
        prejoinTimeoutMs: 90_000,
        inCallLostPolls: 15,
      },
    }),
  })
  const pruneNow = () => prune({ recordingsDir: config.recordingsDir, diagnosticsDir: config.diagnosticsDir, now: Date.now(), activeRunId: manager.status().activeRunId })
    .catch(err => log.warn('prune failed', { err }))
  await pruneNow()
  setInterval(() => void pruneNow(), 6 * 3600 * 1000).unref()

  const server = createBotServer({ secret: config.secret, manager, log })
  server.listen(config.port, config.host, () => {
    log.info('semaje meeting bot listening', { step: 'server.listen', port: config.port, version: config.version, googleSignedIn: signedIn() })
  })

  let shuttingDown = false
  const shutdown = async (signal: string) => {
    if (shuttingDown) return
    shuttingDown = true
    log.info('shutting down; finishing the active run first', { step: 'server.shutdown', signal })
    server.close()
    await manager.drain()
    process.exit(0)
  }
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
  process.on('SIGINT', () => void shutdown('SIGINT'))
}

void main()
