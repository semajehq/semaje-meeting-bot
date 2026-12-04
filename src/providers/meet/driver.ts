import { dismiss, leaveCall, navigate, probeScreen, readParticipants, runPrejoin } from '../common.ts'
import type { ProviderDriver } from '../types.ts'
import { MEET } from './selectors.ts'

/**
 * Google Meet. Signed in (storage state in the profile dir): Meet shows the account's name and
 * there is no name field, so the Google account itself must be named after the bot (see README).
 * Guest: the name field gets botName; Meet refuses many guests -> requires_sign_in.
 */
export const meetDriver: ProviderDriver = {
  provider: 'meet',
  async join(s) {
    if (s.signedIn) s.log.info('joining with the signed-in Google account; its display name is the account name', { step: 'meet.prejoin.account' })
    await navigate(s, s.joinUrl, 'meet')
    await runPrejoin(s, MEET, 'meet', { requireName: !s.signedIn })
  },
  probe: (s, o) => probeScreen(s.page, MEET, o),
  participants: s => readParticipants(s.page, MEET),
  dismissPopups: s => dismiss(s, MEET),
  leave: s => leaveCall(s, MEET, 'meet'),
}
