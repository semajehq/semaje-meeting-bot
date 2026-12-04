import { dismiss, leaveCall, navigate, probeScreen, readParticipants, runPrejoin } from '../common.ts'
import type { ProviderDriver } from '../types.ts'
import { TEAMS } from './selectors.ts'

/** Microsoft Teams, always as a named guest. The host admits the bot from the lobby. */
export const teamsDriver: ProviderDriver = {
  provider: 'teams',
  async join(s) {
    await navigate(s, s.joinUrl, 'teams')
    await runPrejoin(s, TEAMS, 'teams', { requireName: true })
  },
  probe: (s, o) => probeScreen(s.page, TEAMS, o),
  participants: s => readParticipants(s.page, TEAMS),
  dismissPopups: s => dismiss(s, TEAMS),
  leave: s => leaveCall(s, TEAMS, 'teams'),
}
