// Zoom web client UI knowledge (EXPERIMENTAL). Ported from upstream screenappai/meeting-bot
// ZoomBot.ts / RecordingTask.ts (iframe#webclient, #wc-footer participant count, "ended by host"
// modal) and extended with waiting-room and CAPTCHA screens. Zoom's SDK terms ban bots and its
// web client may show a bot CAPTCHA; semaje reports that as provider_blocked and never solves it.
// When Zoom changes its UI, this is the only file to edit. Last checked: 2026-12.
import type { ProviderSpec } from '../spec.ts'

export const ZOOM: ProviderSpec = {
  screens: {
    blocked: {
      text: ["i'm not a robot", 'verify you are human', 'please complete the captcha', 'complete the security verification'],
      selectors: ['iframe[src*="recaptcha"]', 'iframe[src*="hcaptcha"]', 'iframe[src*="captcha" i]', '#captcha', '.captcha-container'],
    },
    sign_in: {
      urlPrefixes: ['https://zoom.us/signin', 'https://zoom.us/web/sso'],
      text: ['this meeting is for authorized attendees only', 'sign in to join this meeting', 'only signed-in users can join'],
    },
    invalid: {
      text: ['invalid meeting id', 'this meeting id is not valid', 'meeting does not exist', 'the meeting link is invalid'],
    },
    denied: {
      text: ['the host has removed you from the waiting room', 'you have been removed from the waiting room', 'host has denied your request'],
    },
    removed: {
      text: ['you have been removed', 'removed from the meeting by the host'],
    },
    ended: {
      text: ['this meeting has been ended by host', 'the meeting has ended', 'this meeting has ended', 'meeting is end now'],
      selectors: ['[aria-label="Meeting is end now"]'],
    },
    lobby: {
      text: [
        'please wait, the meeting host will let you in soon',
        'waiting for the host to start this meeting',
        'waiting for the host to start the meeting',
        "host has joined. we've let them know you're here",
        'you are in the waiting room',
      ],
    },
    in_call: {
      // Zoom's aria-label has been seen misspelled ("[3] particpants"), so match on "partic".
      selectors: ['.footer__leave-btn', 'button[aria-label="Leave"]', '#wc-footer button[aria-label*="partic" i]'],
    },
    prejoin: {
      selectors: ['#input-for-name', 'button.preview-join-button'],
    },
  },
  prejoin: {
    launchers: {
      texts: ['Reject All Cookies', 'Reject Cookies', 'Accept Cookies', 'Join from your browser', 'Join from browser'],
    },
    nameInput: ['#input-for-name', 'input[placeholder="Your Name"]', 'input[type="text"]'],
    devicesOff: {
      selectors: ['#preview-audio-control-button[aria-label="Mute"]', '#preview-video-control-button[aria-label="Stop Video"]', 'button[aria-label="Mute"]', 'button[aria-label="Stop Video"]'],
    },
    join: {
      selectors: ['button.preview-join-button'],
      texts: ['Join'],
    },
    passcodeInput: ['#input-for-pwd'],
  },
  participants: {
    sources: [
      { selector: '#wc-footer button[aria-label*="partic" i]', attr: 'aria-label', pattern: '\\[?(\\d+)\\]?\\s*partic' },
      { selector: '.footer-button__number-counter', pattern: '(\\d+)' },
      { selector: '#wc-footer button', pattern: '^\\s*(\\d+)\\b' },
    ],
    aloneText: [],
  },
  popups: {
    texts: ['Got it', 'Dismiss'],
  },
  leave: {
    selectors: ['.footer__leave-btn', 'button[aria-label="Leave"]'],
  },
  leaveConfirm: {
    selectors: ['.leave-meeting-options__btn'],
    texts: ['Leave Meeting', 'Leave meeting'],
  },
}
