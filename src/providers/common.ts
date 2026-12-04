import type { Frame, Page } from 'playwright'
import { sanitizeUrl } from '../lib/log.ts'
import { BotFailure, type Screen } from '../run/failures.ts'
import { SCREEN_PRECEDENCE, type Clickable, type Matcher, type ProviderSpec } from './spec.ts'
import type { Participants, Session } from './types.ts'

// Page-side code is kept as plain JavaScript strings: functions compiled by tsx/esbuild carry
// `__name(...)` helpers that do not exist inside the browser, so passing them to evaluate() fails.
const PAGE_HELPERS = `
  const norm = s => s.replace(/[\\u2018\\u2019]/g, "'").replace(/[\\u201C\\u201D]/g, '"').replace(/\\s+/g, ' ').toLowerCase();
  const bodyText = () => norm((document.body && document.body.innerText) || '');
  const visible = el => {
    if (!el.getClientRects().length) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none';
  };
`

/** Which matcher keys match in this frame. */
const MATCH_IN_FRAME = `(matchers) => {${PAGE_HELPERS}
  const body = bodyText();
  const hits = [];
  for (const [key, m] of Object.entries(matchers)) {
    const textHit = (m.text || []).some(t => body.includes(norm(t)));
    let selHit = false;
    for (const sel of (m.selectors || [])) {
      try { if (Array.from(document.querySelectorAll(sel)).some(visible)) { selHit = true; break; } } catch (e) {}
    }
    if (textHit || selHit) hits.push(key);
  }
  return hits;
}`

/** Participant count (first source that yields a number) and whether an "alone" text shows. */
const COUNT_IN_FRAME = `(arg) => {${PAGE_HELPERS}
  const body = bodyText();
  const aloneText = arg.aloneText.some(t => body.includes(norm(t)));
  for (const src of arg.sources) {
    let els = [];
    try { els = Array.from(document.querySelectorAll(src.selector)); } catch (e) { continue; }
    for (const el of els) {
      const raw = src.attr ? (el.getAttribute(src.attr) || '') : ((el.getAttribute('aria-label') || '') + ' ' + (el.innerText || el.textContent || ''));
      const m = new RegExp(src.pattern, 'i').exec(raw.replace(/\\s+/g, ' '));
      if (m) {
        const n = Number(m[1]);
        if (Number.isFinite(n) && n >= 0 && n < 10000) return { count: n, aloneText };
      }
    }
  }
  return { aloneText };
}`

function callIn(fnSource: string, arg: unknown): string {
  return `(${fnSource})(${JSON.stringify(arg)})`
}

async function liveFrames(page: Page): Promise<Frame[]> {
  return page.frames().filter(f => !f.isDetached())
}

/** Classifies the page using the provider spec. Errors in one frame (navigation mid-check) are ignored. */
export async function probeScreen(page: Page, spec: ProviderSpec, o: { inCall?: boolean } = {}): Promise<Screen> {
  const hits = new Set<string>()
  const url = sanitizeUrl(page.url())
  for (const [key, m] of Object.entries(spec.screens) as [string, Matcher][]) {
    if (m.urlPrefixes?.some(p => url.startsWith(p))) hits.add(key)
  }
  const matchers = Object.fromEntries(Object.entries(spec.screens).map(([k, m]) => [k, { text: m.text, selectors: m.selectors }]))
  for (const frame of await liveFrames(page)) {
    try { for (const h of await frame.evaluate<string[]>(callIn(MATCH_IN_FRAME, matchers))) hits.add(h) } catch { /* frame navigated away */ }
  }
  // Once admitted, visible call controls win over any text: participant names and chat are
  // page text too, and a person named "Call ended" must not end the recording. Real end/removed
  // screens take the call controls away.
  // Before admission the same holds unless lobby text shows too (Meet keeps "Leave call" in its lobby).
  if (hits.has('in_call') && (o.inCall || !hits.has('lobby'))) return 'in_call'
  return SCREEN_PRECEDENCE.find(s => hits.has(s)) ?? 'unknown'
}

export async function readParticipants(page: Page, spec: ProviderSpec): Promise<Participants> {
  let aloneText = false
  let count: number | undefined
  for (const frame of await liveFrames(page)) {
    try {
      const r = await frame.evaluate<{ count?: number, aloneText: boolean }>(callIn(COUNT_IN_FRAME, spec.participants))
      aloneText ||= r.aloneText
      count ??= r.count
    } catch { /* ignore */ }
  }
  return { count, aloneText }
}

function escapeRe(s: string) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }

/** Clicks the first visible, enabled match across all frames. Returns what was clicked, or null. */
export async function clickFirst(page: Page, c: Clickable, opts: { timeoutMs?: number } = {}): Promise<string | null> {
  for (const frame of await liveFrames(page)) {
    for (const sel of c.selectors ?? []) {
      const loc = frame.locator(sel).first()
      if (await loc.isVisible().catch(() => false) && await loc.isEnabled().catch(() => false)) {
        if (await loc.click({ timeout: opts.timeoutMs ?? 3000 }).then(() => true, () => false)) return sel
      }
    }
    for (const text of c.texts ?? []) {
      const name = new RegExp(`^\\s*${escapeRe(text)}\\s*$`, 'i')
      for (const role of ['button', 'link'] as const) {
        const loc = frame.getByRole(role, { name }).first()
        if (await loc.isVisible().catch(() => false) && await loc.isEnabled().catch(() => false)) {
          if (await loc.click({ timeout: opts.timeoutMs ?? 3000 }).then(() => true, () => false)) return `${role}:${text}`
        }
      }
    }
  }
  return null
}

/** Clicks every visible match once (used for "turn off camera" + "mute"). */
export async function clickAll(page: Page, c: Clickable): Promise<string[]> {
  const clicked: string[] = []
  for (const frame of await liveFrames(page)) {
    for (const sel of c.selectors ?? []) {
      const loc = frame.locator(sel).first()
      if (await loc.isVisible().catch(() => false)) {
        if (await loc.click({ timeout: 2000 }).then(() => true, () => false)) clicked.push(sel)
      }
    }
    for (const text of c.texts ?? []) {
      const loc = frame.getByRole('button', { name: new RegExp(`^\\s*${escapeRe(text)}`, 'i') }).first()
      if (await loc.isVisible().catch(() => false)) {
        if (await loc.click({ timeout: 2000 }).then(() => true, () => false)) clicked.push(`button:${text}`)
      }
    }
  }
  return clicked
}

/** Fills the first visible input. Returns the selector used, or null. */
export async function fillFirst(page: Page, selectors: string[], value: string): Promise<string | null> {
  for (const frame of await liveFrames(page)) {
    for (const sel of selectors) {
      const loc = frame.locator(sel).first()
      if (await loc.isVisible().catch(() => false) && await loc.isEditable().catch(() => false)) {
        await loc.fill(value, { timeout: 3000 })
        return sel
      }
    }
  }
  return null
}

export async function anyVisible(page: Page, selectors: string[]): Promise<boolean> {
  for (const frame of await liveFrames(page)) {
    for (const sel of selectors) if (await frame.locator(sel).first().isVisible().catch(() => false)) return true
  }
  return false
}

/** Screens that end pre-join: the lifecycle loop classifies them, so join() just returns. */
const PAST_PREJOIN: readonly Screen[] = ['blocked', 'sign_in', 'cant_join', 'invalid', 'denied', 'removed', 'lobby_expired', 'ended', 'lobby', 'in_call']

export async function navigate(s: Session, url: string, provider: string) {
  s.log.info('opening meeting page', { step: `${provider}.navigate`, url })
  try {
    await s.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  } catch (err) {
    // An aborted navigation (nav guard) or a slow page is not fatal by itself; the probe loop decides.
    s.log.warn('navigation did not complete', { step: `${provider}.navigate`, err })
  }
}

/**
 * Generic pre-join loop shared by all providers: until the join request is sent or the
 * provider shows a screen past pre-join, click launchers, fill the name, turn devices off,
 * press join. Throws BotFailure when the controls never appear.
 */
export async function runPrejoin(s: Session, spec: ProviderSpec, provider: string, opts: { requireName: boolean }): Promise<void> {
  const deadline = s.clock.now() + s.prejoinTimeoutMs
  let named = false
  let devicesOff = false
  for (;;) {
    if (s.signal.aborted) return
    const screen = await probeScreen(s.page, spec)
    if (PAST_PREJOIN.includes(screen)) {
      s.log.info('pre-join ended on a provider screen', { step: `${provider}.prejoin.${screen}` })
      return
    }
    if (spec.prejoin.passcodeInput && await anyVisible(s.page, spec.prejoin.passcodeInput)) {
      throw new BotFailure('invalid_url', `${provider}.prejoin.passcode`, 'The meeting asks for a passcode that the link does not include. Use the full invite link (with pwd=...).')
    }
    const launcher = await clickFirst(s.page, spec.prejoin.launchers, { timeoutMs: 2000 })
    if (launcher) s.log.info('clicked launcher', { step: `${provider}.prejoin.launcher`, target: launcher })

    if (!named) {
      const sel = await fillFirst(s.page, spec.prejoin.nameInput, s.botName)
      if (sel) { named = true; s.log.info('display name set', { step: `${provider}.prejoin.name`, botName: s.botName }) }
    }
    const canJoin = await anyVisibleClickable(s.page, spec.prejoin.join)
    if (canJoin && !devicesOff) {
      const off = await clickAll(s.page, spec.prejoin.devicesOff)
      devicesOff = true
      s.log.info('camera off / mic muted', { step: `${provider}.prejoin.devices`, clicked: off.length })
    }
    if (canJoin && (named || !opts.requireName)) {
      const clicked = await clickFirst(s.page, spec.prejoin.join)
      if (clicked) {
        s.log.info('join requested', { step: `${provider}.prejoin.join`, target: clicked, named })
        return
      }
    }
    if (s.clock.now() >= deadline) {
      throw new BotFailure('bot_crashed', `${provider}.prejoin.controls_not_found`,
        `The ${provider} pre-join controls (${!named && opts.requireName ? 'name field' : 'join button'}) were not found within ${Math.round(s.prejoinTimeoutMs / 1000)} s. The provider UI may have changed; update src/providers/${provider}/selectors.ts.`)
    }
    await s.clock.sleep(500, s.signal)
  }
}

async function anyVisibleClickable(page: Page, c: Clickable): Promise<boolean> {
  for (const frame of await liveFrames(page)) {
    for (const sel of c.selectors ?? []) if (await frame.locator(sel).first().isVisible().catch(() => false)) return true
    for (const text of c.texts ?? []) {
      const name = new RegExp(`^\\s*${escapeRe(text)}\\s*$`, 'i')
      if (await frame.getByRole('button', { name }).first().isVisible().catch(() => false)) return true
    }
  }
  return false
}

export async function leaveCall(s: Session, spec: ProviderSpec, provider: string): Promise<void> {
  try {
    const clicked = await clickFirst(s.page, spec.leave, { timeoutMs: 2000 })
    if (clicked && spec.leaveConfirm) {
      await s.page.waitForTimeout(500).catch(() => undefined)
      await clickFirst(s.page, spec.leaveConfirm, { timeoutMs: 2000 })
    }
    s.log.info('left the call', { step: `${provider}.leave`, clicked: Boolean(clicked) })
  } catch (err) {
    s.log.warn('leave failed (browser is closed next anyway)', { step: `${provider}.leave`, err })
  }
}

export async function dismiss(s: Session, spec: ProviderSpec): Promise<void> {
  try { await clickFirst(s.page, spec.popups, { timeoutMs: 1000 }) } catch { /* best effort */ }
}
