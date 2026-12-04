import type { Screen } from '../run/failures.ts'

/**
 * Data-only description of a provider's UI. Each provider keeps one of these in
 * providers/<p>/selectors.ts so a UI change at Google/Microsoft/Zoom is a one-file edit.
 *
 * Text matchers are case-insensitive substrings of the page's visible text (innerText of every
 * frame, whitespace collapsed, curly quotes straightened). Selectors match only visible elements.
 */
export interface Matcher {
  text?: string[]
  selectors?: string[]
  /** Prefixes of the main-frame URL (origin + path), e.g. "https://accounts.google.com/". */
  urlPrefixes?: string[]
}

/** A thing to click: CSS selectors first, then buttons/links whose accessible name matches a text. */
export interface Clickable {
  selectors?: string[]
  texts?: string[]
}

export interface CountSource {
  selector: string
  /** Attribute to read; defaults to aria-label + visible text. */
  attr?: string
  /** Regex source with one capture group for the number. */
  pattern: string
}

export interface ProviderSpec {
  /** Screens are tested in SCREEN_PRECEDENCE order; the first match wins. */
  screens: Partial<Record<Exclude<Screen, 'unknown'>, Matcher>>
  prejoin: {
    /** Interstitials to get past before the pre-join form (e.g. "Continue on this browser"). */
    launchers: Clickable
    nameInput: string[]
    /** Buttons that turn the camera OFF / mute the mic. Only "turn off" labels, never toggles that would turn them on. */
    devicesOff: Clickable
    join: Clickable
    /** Visible when the provider wants a passcode the link did not carry. */
    passcodeInput?: string[]
  }
  participants: {
    sources: CountSource[]
    aloneText: string[]
  }
  popups: Clickable
  leave: Clickable
  leaveConfirm?: Clickable
}

/**
 * Precedence: hard stops first (a CAPTCHA page may also contain a name input), then lobby before
 * in_call (Meet shows "Leave call" while still asking to join), prejoin last.
 */
export const SCREEN_PRECEDENCE: readonly Exclude<Screen, 'unknown'>[] = [
  'blocked', 'sign_in', 'cant_join', 'invalid', 'denied', 'removed', 'lobby_expired', 'ended', 'lobby', 'in_call', 'prejoin',
]
