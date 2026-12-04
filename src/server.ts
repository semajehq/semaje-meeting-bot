import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { BotDispatchRequest } from './contract.ts'
import type { Logger } from './lib/log.ts'
import type { RunManager } from './run/manager.ts'
import { parseJoinUrl } from './run/urls.ts'

const MAX_BODY = 64 * 1024

/** Constant-time bearer check: both sides hashed to equal length first, so length leaks nothing. */
export function bearerMatches(header: string | undefined, secret: string): boolean {
  const m = /^Bearer\s+(.+)$/i.exec(header ?? '')
  const given = createHash('sha256').update(m ? m[1].trim() : '').digest()
  const want = createHash('sha256').update(secret).digest()
  return timingSafeEqual(given, want) && m !== null
}

/** Contract validation plus the bot's own stricter checks (explicit ports, http(s) callback). */
export function validateDispatch(body: unknown):
  { ok: true, req: BotDispatchRequest } | { ok: false, issues: { path: string, message: string }[] } {
  const parsed = BotDispatchRequest.safeParse(body)
  if (!parsed.success) return { ok: false, issues: parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })) }
  const req = parsed.data
  const issues: { path: string, message: string }[] = []
  if (!parseJoinUrl(req.joinUrl, req.provider)) issues.push({ path: 'joinUrl', message: 'not a supported meeting URL (explicit ports and credentials are refused)' })
  const cb = new URL(req.callbackBaseUrl)
  if (cb.protocol !== 'http:' && cb.protocol !== 'https:') issues.push({ path: 'callbackBaseUrl', message: 'must be http(s)' })
  if (cb.username || cb.password) issues.push({ path: 'callbackBaseUrl', message: 'must not carry credentials' })
  return issues.length ? { ok: false, issues } : { ok: true, req }
}

function send(res: ServerResponse, status: number, body?: unknown) {
  if (body === undefined) { res.writeHead(status).end(); return }
  const json = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(json) }).end(json)
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY) throw Object.assign(new Error('body too large'), { status: 413 })
    chunks.push(chunk as Buffer)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw Object.assign(new Error('invalid JSON'), { status: 400 }) }
}

export function createBotServer(o: { secret: string, manager: RunManager, log: Logger }): Server {
  return createServer(async (req, res) => {
    let path = '/'
    try {
      try { path = new URL(req.url ?? '/', 'http://bot').pathname } catch { return send(res, 400, { error: 'bad_request' }) }
      if (req.method === 'GET' && path === '/healthz') return send(res, 200, { ok: true })
      if (!bearerMatches(req.headers.authorization, o.secret)) return send(res, 401, { error: 'unauthorized' })

      if (req.method === 'GET' && path === '/v1/status') return send(res, 200, o.manager.status())

      if (req.method === 'POST' && path === '/v1/runs') {
        const v = validateDispatch(await readJson(req))
        if (!v.ok) return send(res, 400, { error: 'invalid_request', issues: v.issues })
        const r = o.manager.dispatch(v.req)
        return send(res, r.status, r.body)
      }

      const stop = /^\/v1\/runs\/([^/]+)\/stop$/.exec(path)
      if (req.method === 'POST' && stop) {
        return o.manager.stop(decodeURIComponent(stop[1])) ? send(res, 204) : send(res, 404, { error: 'not_found' })
      }
      return send(res, 404, { error: 'not_found' })
    } catch (err) {
      const status = (err as { status?: number }).status ?? 500
      if (status === 500) o.log.error('request failed', { path, err })
      return send(res, status, { error: status === 413 ? 'too_large' : status === 400 ? 'invalid_json' : 'internal' })
    }
  })
}
