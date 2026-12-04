import type { BrowserContext, Frame, Page, Route } from 'playwright'
import { isAllowedNavigation, type BotProvider } from '../contract.ts'

export type NavBlockKind = 'aborted' | 'escaped'
/** frame: the top-level frame the navigation belonged to, when known. */
export type NavBlocked = (url: string, kind: NavBlockKind, frame?: Frame) => void

/**
 * Context-level guard: any main-frame document request whose URL fails
 * isAllowedNavigation(provider, url) is aborted before it leaves the browser ("aborted").
 * Navigations that never hit the network (data:, blob:, javascript:, about:srcdoc) cannot be
 * routed, so every committed main-frame URL is checked too ("escaped"); the run fails on those.
 */
export async function installNavigationGuard(context: BrowserContext, provider: BotProvider, onBlocked: NavBlocked): Promise<void> {
  await context.route('**/*', async (route: Route) => {
    const req = route.request()
    // Fail closed: a navigation request whose frame cannot be resolved is treated as top-level.
    let topLevel = false
    if (req.isNavigationRequest()) {
      try { topLevel = req.frame().parentFrame() === null } catch { topLevel = true }
    }
    if (topLevel && !isAllowedNavigation(provider, req.url())) {
      let frame: Frame | undefined
      try { frame = req.frame() } catch { frame = undefined }
      onBlocked(req.url(), 'aborted', frame)
      return route.abort('blockedbyclient')
    }
    return route.fallback()
  })
  // Redirect hops are not routed by Playwright, so the committed URL of every main frame is
  // checked as well. Callers must treat "escaped" as fatal in every phase.
  const watch = (page: Page) => {
    page.on('framenavigated', frame => {
      if (frame !== page.mainFrame()) return
      const url = frame.url()
      // Chromium commits chrome-error:// after any failed or aborted load (including our own
      // abort above and plain network errors); that is a consequence, not an escape.
      if (url.startsWith('chrome-error://')) return
      if (!isAllowedNavigation(provider, url)) onBlocked(url, 'escaped', frame)
    })
  }
  context.pages().forEach(watch)
  context.on('page', watch)
}

/** A blocked navigation that is itself a provider bot check (Google "sorry" page, CAPTCHA hosts). */
export function isBotCheckUrl(url: string): boolean {
  try {
    const u = new URL(url)
    return /(^|\.)google\.com$/.test(u.hostname) && u.pathname.startsWith('/sorry')
      || /captcha|challenge/i.test(u.hostname + u.pathname)
  } catch {
    return false
  }
}
