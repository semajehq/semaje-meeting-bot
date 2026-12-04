import { join } from 'node:path'

export interface Config {
  secret: string
  port: number
  host: string
  version: string
  dataDir: string
  googleProfileDir: string
  diagnosticsDir: string
  recordingsDir: string
  pulseSource: string
  silentMicWav: string
  headless: boolean
  noSandbox: boolean
  heartbeatSec: number
  silenceThresholdDb: number
  logLevel: string
}

export class ConfigError extends Error {}

const MIN_SECRET = 32

function num(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key]
  if (raw === undefined || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n) || n < min || n > max) throw new ConfigError(`${key} must be a number between ${min} and ${max}`)
  return n
}

function bool(env: NodeJS.ProcessEnv, key: string, fallback: boolean): boolean {
  const raw = env[key]
  if (raw === undefined || raw === '') return fallback
  return ['1', 'true', 'yes'].includes(raw.toLowerCase())
}

/** Reads the environment. Throws ConfigError (the process refuses to start) on a missing/short secret. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, version = '1.0.0'): Config {
  const secret = env.SEMAJE_MEETING_BOT_SECRET ?? ''
  if (secret.length < MIN_SECRET) {
    throw new ConfigError(`SEMAJE_MEETING_BOT_SECRET must be set to at least ${MIN_SECRET} characters (the same value the semaje platform uses).`)
  }
  const dataDir = env.SEMAJE_BOT_DATA_DIR || '/data'
  return {
    secret,
    port: num(env, 'PORT', 3000, 1, 65535),
    host: env.HOST || '0.0.0.0',
    version,
    dataDir,
    googleProfileDir: env.SEMAJE_BOT_GOOGLE_PROFILE_DIR || join(dataDir, 'profiles', 'google'),
    diagnosticsDir: env.SEMAJE_BOT_DIAGNOSTICS_DIR || join(dataDir, 'diagnostics'),
    recordingsDir: env.SEMAJE_BOT_RECORDINGS_DIR || join(dataDir, 'recordings'),
    pulseSource: env.SEMAJE_BOT_PULSE_SOURCE || 'semaje_bot.monitor',
    silentMicWav: env.SEMAJE_BOT_SILENT_MIC_WAV || '/opt/semaje/silence.wav',
    headless: bool(env, 'SEMAJE_BOT_HEADLESS', false),
    noSandbox: bool(env, 'SEMAJE_BOT_NO_SANDBOX', false),
    heartbeatSec: num(env, 'SEMAJE_BOT_HEARTBEAT_SEC', 30, 5, 55),
    silenceThresholdDb: num(env, 'SEMAJE_BOT_SILENCE_DB', -60, -120, 0),
    logLevel: env.LOG_LEVEL || 'info',
  }
}
