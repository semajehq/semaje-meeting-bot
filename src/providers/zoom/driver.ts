import { zoomWebClientUrl } from '../../run/urls.ts'
import { dismiss, leaveCall, navigate, probeScreen, readParticipants, runPrejoin } from '../common.ts'
import type { ProviderDriver } from '../types.ts'
import { ZOOM } from './selectors.ts'

/**
 * Zoom, EXPERIMENTAL: web client only (/wc/join/<id> on the link's own host). /my/<vanity>
 * links open the launch page first and the "Join from your browser" link is followed.
 */
export const zoomDriver: ProviderDriver = {
  provider: 'zoom',
  async join(s) {
    s.log.warn('Zoom support is experimental (web client only; Zoom may block bots)', { step: 'zoom.experimental' })
    await navigate(s, zoomWebClientUrl(s.joinUrl) ?? s.joinUrl, 'zoom')
    await runPrejoin(s, ZOOM, 'zoom', { requireName: true })
  },
  probe: (s, o) => probeScreen(s.page, ZOOM, o),
  participants: s => readParticipants(s.page, ZOOM),
  dismissPopups: s => dismiss(s, ZOOM),
  leave: s => leaveCall(s, ZOOM, 'zoom'),
}
