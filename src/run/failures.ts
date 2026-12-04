import type { BotFailureReason, BotProvider } from '../contract.ts'

/** A classified run failure. Every way a run can fail ends as one of these. */
export class BotFailure extends Error {
  readonly reason: BotFailureReason
  readonly step: string
  readonly detail: string
  constructor(reason: BotFailureReason, step: string, detail: string) {
    super(`${reason} at ${step}: ${detail}`)
    this.name = 'BotFailure'
    this.reason = reason
    this.step = step
    this.detail = detail.slice(0, 500)
  }
}

/** What a provider page is showing right now, from the provider's selectors.ts. */
export type Screen =
  | 'blocked'      // bot detection / CAPTCHA / policy block screen
  | 'sign_in'      // provider wants a signed-in account
  | 'cant_join'    // provider refuses this guest/account outright (e.g. Meet "You can't join this video call")
  | 'invalid'      // meeting does not exist / bad code
  | 'denied'       // host refused admission
  | 'removed'      // removed from the meeting
  | 'lobby_expired'// provider's own lobby gave up ("No one responded to your request")
  | 'ended'        // meeting is over
  | 'lobby'        // waiting for admission
  | 'in_call'      // in the meeting
  | 'prejoin'      // pre-join screen (name input / join button)
  | 'unknown'

export type Phase = 'prejoin' | 'lobby' | 'in_call'

const PROVIDER_NAME: Record<BotProvider, string> = { meet: 'Google Meet', teams: 'Microsoft Teams', zoom: 'Zoom' }

/**
 * Screen -> failure, given where the run is. Returns null when the screen is not a failure
 * (in_call, lobby, prejoin, unknown, and ended/removed once in the call: those end the
 * recording normally and the audio is uploaded).
 */
export function screenFailure(provider: BotProvider, screen: Screen, ctx: { phase: Phase, signedIn: boolean }): BotFailure | null {
  const p = PROVIDER_NAME[provider]
  const step = `${provider}.${ctx.phase}.${screen}`
  switch (screen) {
    case 'blocked':
      return new BotFailure('provider_blocked', step, `${p} showed a bot-detection or CAPTCHA screen. semaje does not bypass it.`)
    case 'sign_in':
      return new BotFailure('requires_sign_in', step, provider === 'meet'
        ? 'Google Meet requires a signed-in account. Sign the bot in with `npm run login:google`.'
        : `${p} requires a signed-in account for this meeting.`)
    case 'cant_join':
      return ctx.signedIn
        ? new BotFailure('provider_blocked', step, `${p} refused this account. The host's organization may block outside accounts, or ${p} flagged the bot.`)
        : new BotFailure('requires_sign_in', step, `${p} refused the guest join. Sign the bot in${provider === 'meet' ? ' with `npm run login:google`' : ''}.`)
    case 'invalid':
      return new BotFailure('invalid_url', step, `${p} says this meeting does not exist or the link is invalid.`)
    case 'denied':
      return new BotFailure('denied_entry', step, `Someone in the ${p} meeting denied the bot's request to join.`)
    case 'removed':
      return ctx.phase === 'in_call' ? null : new BotFailure('denied_entry', step, `The bot was removed from the ${p} meeting before it was admitted.`)
    case 'lobby_expired':
      return new BotFailure('lobby_timeout', step, `${p} stopped the join request: nobody admitted the bot.`)
    case 'ended':
      return ctx.phase === 'in_call' ? null : new BotFailure('meeting_ended', step, `The ${p} meeting had ended before the bot got in.`)
    default:
      return null
  }
}

/** Any thrown value -> BotFailure. Unknown errors are bot_crashed with a short sanitized detail. */
export function toFailure(err: unknown, step: string): BotFailure {
  if (err instanceof BotFailure) return err
  const msg = err instanceof Error ? err.message : String(err)
  return new BotFailure('bot_crashed', step, `Unexpected error: ${msg.split('\n')[0].slice(0, 300)}`)
}
