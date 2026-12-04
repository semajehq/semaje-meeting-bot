// Structured JSON logs, one object per line on stdout. Never logs tokens, secrets, cookies or
// URL query strings: keys that look secret are dropped and every URL-looking string is reduced
// to origin + path.

export type Level = 'debug' | 'info' | 'warn' | 'error'
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 }
const SECRET_KEY = /token|secret|authorization|password|cookie|pwd|passcode|storage.?state/i
const URL_IN_TEXT = /\b(https?|wss?):\/\/[^\s"'<>]+/gi

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void
  info(msg: string, fields?: Record<string, unknown>): void
  warn(msg: string, fields?: Record<string, unknown>): void
  error(msg: string, fields?: Record<string, unknown>): void
  child(fields: Record<string, unknown>): Logger
}

/** origin + pathname of a URL; query string, fragment and credentials removed. */
export function sanitizeUrl(raw: string): string {
  try {
    const u = new URL(raw)
    if (u.protocol === 'about:' || u.protocol === 'data:' || u.protocol === 'blob:' || u.protocol === 'javascript:') return `${u.protocol}…`
    return `${u.protocol}//${u.host}${u.pathname}`
  } catch {
    return '[unparseable-url]'
  }
}

export function sanitizeText(s: string): string {
  return s.replace(URL_IN_TEXT, m => sanitizeUrl(m)).replace(/\bmbt_[A-Za-z0-9_-]+/g, 'mbt_[redacted]').replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\b(set-cookie|cookie)\s*:\s*[^\n]*/gi, '$1: [redacted]')
}

export function sanitize(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[depth]'
  if (typeof value === 'string') return sanitizeText(value)
  if (value instanceof Error) return { name: value.name, message: sanitizeText(value.message) }
  if (Array.isArray(value)) return value.slice(0, 50).map(v => sanitize(v, depth + 1))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY.test(k)) continue
      out[k] = sanitize(v, depth + 1)
    }
    return out
  }
  return value
}

export function createLogger(base: Record<string, unknown> = {}, opts: { level?: Level, write?: (line: string) => void } = {}): Logger {
  const min = ORDER[opts.level ?? (process.env.LOG_LEVEL as Level) ?? 'info'] ?? ORDER.info
  const write = opts.write ?? ((line: string) => process.stdout.write(line + '\n'))
  const emit = (level: Level, msg: string, fields?: Record<string, unknown>) => {
    if (ORDER[level] < min) return
    const record = sanitize({ ts: new Date().toISOString(), level, msg, ...base, ...fields }) as Record<string, unknown>
    write(JSON.stringify(record))
  }
  return {
    debug: (m, f) => emit('debug', m, f),
    info: (m, f) => emit('info', m, f),
    warn: (m, f) => emit('warn', m, f),
    error: (m, f) => emit('error', m, f),
    child: fields => createLogger({ ...base, ...fields }, { level: opts.level, write }),
  }
}

export const silentLogger: Logger = {
  debug() {}, info() {}, warn() {}, error() {}, child() { return silentLogger },
}
