// Preflight for a deployed bot, run before a live measurement (docs/live-checklist.md step 1).
// Read-only: GET /healthz, GET /v1/status without and with the secret. Joins nothing, starts
// nothing, never prints the secret.
//
//   SEMAJE_MEETING_BOT_URL=http://localhost:3000 SEMAJE_MEETING_BOT_SECRET=... \
//     npx tsx scripts/preflight.ts [--expect-version 1.0.0] [--need-google]
//
// Exit 0 when every check passes, 1 otherwise. One line per check.
import { fileURLToPath } from 'node:url'
import { BotStatus, MEETING_BOT_CONTRACT_VERSION } from '../src/contract.ts'

export interface Check { name: string, ok: boolean, detail: string }

export interface PreflightOptions {
  baseUrl: string
  secret: string
  expectVersion?: string
  needGoogle?: boolean
  fetch?: typeof fetch
  timeoutMs?: number
}

export async function preflight(o: PreflightOptions): Promise<Check[]> {
  const f = o.fetch ?? fetch
  const base = o.baseUrl.replace(/\/+$/, '')
  const get = (path: string, auth?: string) => f(`${base}${path}`, {
    headers: auth ? { authorization: `Bearer ${auth}` } : {},
    signal: AbortSignal.timeout(o.timeoutMs ?? 5000),
  })
  const checks: Check[] = []
  const add = (name: string, ok: boolean, detail: string) => { checks.push({ name, ok, detail }) }

  try {
    const r = await get('/healthz')
    add('healthz', r.ok, `HTTP ${r.status}`)
  } catch (err) {
    add('healthz', false, `unreachable: ${(err as Error).message}`)
    return checks // nothing else can pass
  }
  if (o.secret.length < 32) add('secret', false, 'SEMAJE_MEETING_BOT_SECRET is shorter than 32 characters')
  try {
    const r = await get('/v1/status')
    add('auth required', r.status === 401, `GET /v1/status without a token -> HTTP ${r.status} (want 401)`)
  } catch (err) {
    add('auth required', false, (err as Error).message)
  }
  let status: BotStatus | null = null
  try {
    const r = await get('/v1/status', o.secret)
    const body = await r.json().catch(() => null)
    const parsed = BotStatus.safeParse(body)
    if (r.status === 401) add('status', false, 'HTTP 401: the secret does not match the bot')
    else if (!parsed.success) add('status', false, `HTTP ${r.status}, body is not a contract v${MEETING_BOT_CONTRACT_VERSION} BotStatus`)
    else { status = parsed.data; add('status', true, `contract v${status.contractVersion}, version ${status.version}`) }
  } catch (err) {
    add('status', false, (err as Error).message)
  }
  if (status) {
    add('idle', !status.busy, status.busy ? `busy with run ${status.activeRunId}; a live eval would get 409` : 'not busy')
    if (o.expectVersion) add('version', status.version === o.expectVersion, `bot reports ${status.version}, expected ${o.expectVersion}`)
    if (o.needGoogle) add('google sign-in', status.googleSignedIn, status.googleSignedIn ? 'signed in' : 'no Google session: run npm run login:google (Meet guests are usually refused)')
    else if (!status.googleSignedIn) add('google sign-in (advisory)', true, 'not signed in; Meet will try a guest join')
  }
  return checks
}

export function formatChecks(checks: Check[]): string {
  return checks.map(c => `${c.ok ? 'ok  ' : 'FAIL'} ${c.name}: ${c.detail}`).join('\n')
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2)
  const flag = (n: string) => args.includes(n)
  const val = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined }
  const checks = await preflight({
    baseUrl: process.env.SEMAJE_MEETING_BOT_URL || 'http://localhost:3000',
    secret: process.env.SEMAJE_MEETING_BOT_SECRET || '',
    expectVersion: val('--expect-version'),
    needGoogle: flag('--need-google'),
  })
  console.log(formatChecks(checks))
  process.exit(checks.every(c => c.ok) ? 0 : 1)
}
