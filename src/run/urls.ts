import { parseMeetingUrl, type BotProvider } from '../contract.ts'

/**
 * Bot-side gate on top of the contract's parseMeetingUrl. Adds a check the contract misses:
 * WHATWG URL drops a default port (":443"), so "https://meet.google.com:443/..." would parse
 * with an empty port. Any explicit port in the raw authority is refused here.
 */
export function parseJoinUrl(raw: string, provider?: BotProvider): { provider: BotProvider, url: string } | null {
  const m = /^\s*https:\/\/([^/?#]*)/i.exec(raw)
  if (!m || m[1].includes(':') || m[1].includes('@')) return null
  const parsed = parseMeetingUrl(raw)
  if (!parsed) return null
  if (provider && parsed.provider !== provider) return null
  return parsed
}

/** Zoom: always use the web client on the link's own host (experimental). */
export function zoomWebClientUrl(joinUrl: string): string | null {
  const u = new URL(joinUrl)
  const m = /^\/(?:j|w|s|wc\/join)\/(\d{9,12})\/?$/.exec(u.pathname)
  if (!m) return null // /my/<vanity> links are resolved by the page first
  const out = new URL(`https://${u.host}/wc/join/${m[1]}`)
  const pwd = u.searchParams.get('pwd')
  if (pwd) out.searchParams.set('pwd', pwd)
  return out.toString()
}
