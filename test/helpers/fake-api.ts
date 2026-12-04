import { BotRunEvent } from '../../src/contract.ts'

export interface RecordedCall {
  method: string
  url: string
  headers: Record<string, string>
  event?: BotRunEvent
  bodyBytes?: number
  at: number
}

export type Reply = { status: number, body?: unknown } | 'network-error'
/** May be async (e.g. a slow or delayed platform answer). */
type Responder = (call: RecordedCall) => Reply | Promise<Reply>

/**
 * In-memory stand-in for the semaje API's bot callbacks, used as the `fetch` implementation.
 * Validates every event body against the contract schema (an invalid event fails the test).
 */
export class FakeApi {
  calls: RecordedCall[] = []
  onEvent: Responder = () => ({ status: 204 })
  onAudio: Responder = () => ({ status: 202, body: { runId: '5b0f3f7e-8c1a-4d2e-9f00-1a2b3c4d5e6f', state: 'processing', jobId: '0e7a1c2b-3d4e-4f50-8a6b-7c8d9e0f1a2b' } })
  now: () => number = () => Date.now()

  get events() { return this.calls.filter(c => c.event).map(c => c.event!) }
  get audioPuts() { return this.calls.filter(c => c.method === 'PUT') }

  fetch: typeof fetch = async (input, init) => {
    const url = String(input)
    const headers: Record<string, string> = {}
    new Headers(init?.headers).forEach((v, k) => { headers[k] = v })
    const call: RecordedCall = { method: init?.method ?? 'GET', url, headers, at: this.now() }
    if (url.endsWith('/events')) {
      const parsed = BotRunEvent.safeParse(JSON.parse(String(init?.body)))
      if (!parsed.success) throw new Error(`bot sent an invalid event: ${JSON.stringify(parsed.error.issues)}`)
      call.event = parsed.data
      this.calls.push(call)
      return respond(await this.onEvent(call))
    }
    if (url.endsWith('/audio') && call.method === 'PUT') {
      const body = init?.body as Blob
      call.bodyBytes = body.size
      this.calls.push(call)
      return respond(await this.onAudio(call))
    }
    throw new Error(`unexpected call ${call.method} ${url}`)
  }
}

function respond(r: Reply): Response {
  if (r === 'network-error') throw new TypeError('fetch failed')
  return new Response(r.body === undefined || r.status === 204 ? null : JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } })
}

export const DISPATCH = {
  contractVersion: 1 as const,
  runId: '5b0f3f7e-8c1a-4d2e-9f00-1a2b3c4d5e6f',
  dispatchId: '9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
  provider: 'meet' as const,
  joinUrl: 'https://meet.google.com/abc-defg-hij',
  botName: 'semaje notetaker',
  callbackBaseUrl: 'http://api:3001',
  runToken: 'mbt_0123456789abcdef0123456789abcdef0123456789abcdef',
  lobbyTimeoutSec: 600,
  maxDurationSec: 14400,
  aloneTimeoutSec: 120,
}
