import type { Page } from 'playwright'
import type { BotProvider } from '../contract.ts'
import type { Clock } from '../lib/clock.ts'
import type { Logger } from '../lib/log.ts'
import type { Screen } from '../run/failures.ts'

/** Everything a provider driver needs for one run. */
export interface Session {
  page: Page
  joinUrl: string
  botName: string
  signedIn: boolean
  clock: Clock
  log: Logger
  /** How long join() may wait for the pre-join controls before giving up. */
  prejoinTimeoutMs: number
  signal: AbortSignal
}

export interface Participants {
  /** Participant count including the bot, when the provider UI exposes one. */
  count?: number
  /** Provider says the bot is alone ("You're the only one here"). */
  aloneText: boolean
}

/**
 * One per provider. All DOM knowledge lives in providers/<p>/selectors.ts; drivers only
 * sequence the steps. Drivers never try to hide the bot: botName is the display name,
 * camera off, mic muted, and any bot-detection screen is reported, not worked around.
 */
export interface ProviderDriver {
  provider: BotProvider
  /** Navigate, get through pre-join (name, devices off), send the join request. Throws BotFailure. */
  join(s: Session): Promise<void>
  /** Classify what the page shows now. inCall: the bot is admitted, so call controls take precedence. */
  probe(s: Session, o?: { inCall?: boolean }): Promise<Screen>
  participants(s: Session): Promise<Participants>
  /** Dismiss in-call popups that would block the UI (best effort, never throws). */
  dismissPopups(s: Session): Promise<void>
  /** Leave the call (best effort, never throws). */
  leave(s: Session): Promise<void>
}
