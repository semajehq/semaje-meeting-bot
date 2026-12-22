import { existsSync } from 'node:fs'
import { chromium, type Browser, type BrowserContext, type LaunchOptions, type Page, type Route } from 'playwright'
import type { BotProvider } from '../contract.ts'
import type { Logger } from '../lib/log.ts'
import { googleSignedIn, saveStorageState, storageStatePath } from './google-profile.ts'
import { installNavigationGuard, type NavBlocked } from './navguard.ts'

export interface BrowserHandle {
  page: Page
  url(): string
  screenshot(file: string): Promise<void>
  /** Saves the refreshed Google session (Meet, signed-in only) and closes Chromium. */
  close(): Promise<void>
}

export interface TestHostOverride {
  /**
   * TEST ONLY. Serves provider URLs (e.g. https://meet.google.com/abc-defg-hij) from local fixture
   * files instead of the network. It is installed *before* the navigation guard, so the guard sees
   * the real provider URL and still aborts anything outside PROVIDER_NAVIGATION_HOSTS.
   */
  fulfill(url: URL): { status?: number, contentType?: string, body: string } | null
}

export interface OpenBrowserOptions {
  provider: BotProvider
  headless: boolean
  noSandbox: boolean
  googleProfileDir: string
  /** Silent WAV fed to Chromium's fake microphone so the bot never transmits a test tone. */
  silentMicWav?: string
  onNavBlocked: NavBlocked
  log: Logger
  testHostOverride?: TestHostOverride
  /**
   * Playwright channel. Unset (the image and CI) uses the default build: the full Chromium when
   * headed, the headless shell when headless. "chromium" runs the full Chromium in its new headless
   * mode, for dev machines that have the full build but not the headless shell.
   */
  chromiumChannel?: string
}

/**
 * Plain Playwright Chromium. Deliberately no stealth: navigator.webdriver stays true, the
 * user agent is Chromium's own, and nothing hides that this is an automated participant.
 * Flags only (a) auto-accept the camera/mic permission prompt, (b) use a fake camera and a
 * silent fake mic, (c) let audio autoplay, and (d) keep audio output on (Playwright mutes it by
 * default) so it reaches the PulseAudio sink we record.
 */
export function chromiumArgs(o: Pick<OpenBrowserOptions, 'noSandbox' | 'silentMicWav'>): string[] {
  const args = [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1280,800',
  ]
  if (o.silentMicWav && existsSync(o.silentMicWav)) args.push(`--use-file-for-fake-audio-capture=${o.silentMicWav}`)
  if (o.noSandbox) args.push('--no-sandbox')
  return args
}

export function launchOptions(o: Pick<OpenBrowserOptions, 'headless' | 'noSandbox' | 'silentMicWav' | 'chromiumChannel'>): LaunchOptions {
  return {
    headless: o.headless,
    args: chromiumArgs(o),
    ignoreDefaultArgs: ['--mute-audio'],
    ...(o.chromiumChannel ? { channel: o.chromiumChannel } : {}),
  }
}

export async function openBrowser(o: OpenBrowserOptions): Promise<BrowserHandle> {
  const browser: Browser = await chromium.launch(launchOptions(o))
  try {
    const statePath = storageStatePath(o.googleProfileDir)
    const useGoogleState = o.provider === 'meet' && googleSignedIn(o.googleProfileDir)
    const context: BrowserContext = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      permissions: ['microphone', 'camera'],
      storageState: useGoogleState ? statePath : undefined,
      serviceWorkers: 'block',
    })
    if (o.testHostOverride) {
      const override = o.testHostOverride
      await context.route('**/*', async (route: Route) => {
        const hit = override.fulfill(new URL(route.request().url()))
        if (!hit) return route.abort('internetdisconnected')
        return route.fulfill({ status: hit.status ?? 200, contentType: hit.contentType ?? 'text/html; charset=utf-8', body: hit.body })
      })
    }
    let page: Page | null = null
    // Navigation is blocked in every tab (the guard aborts regardless). Only the meeting tab's
    // blocks affect the run. A request whose frame Playwright cannot resolve is a popup's first
    // load (issued before its frame exists); the meeting tab's frame always exists.
    await installNavigationGuard(context, o.provider, (url, kind, from) => {
      if (!page || (from && from === page.mainFrame())) o.onNavBlocked(url, kind)
      else o.log.warn('blocked a popup navigation', { step: 'nav.blocked.popup', url })
    })
    page = await context.newPage()
    const meetingPage = page
    // The bot only ever needs its one tab. Popups (window.open, target=_blank) are closed at once.
    context.on('page', p => { if (p !== meetingPage) void p.close().catch(() => undefined) })
    let closed = false
    return {
      page: meetingPage,
      url: () => meetingPage.url(),
      screenshot: async file => { await meetingPage.screenshot({ path: file, fullPage: false, timeout: 10_000 }) },
      close: async () => {
        if (closed) return
        closed = true
        if (useGoogleState) {
          try { await saveStorageState(o.googleProfileDir, await context.storageState()) } catch (err) { o.log.warn('could not save refreshed Google session', { err }) }
        }
        await browser.close().catch(() => undefined)
      },
    }
  } catch (err) {
    await browser.close().catch(() => undefined)
    throw err
  }
}
