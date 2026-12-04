// Microsoft Teams UI knowledge. Ported from upstream screenappai/meeting-bot MicrosoftTeamsBot.ts
// (launcher buttons, prejoin data-tids, ended/alone phrases, roster count) and extended with
// sign-in and CAPTCHA screens. When Teams changes its UI, this is the only file to edit.
// Last checked: 2026-12.
import type { ProviderSpec } from '../spec.ts'

export const TEAMS: ProviderSpec = {
  screens: {
    blocked: {
      text: ["verify you're human", 'verify you are human', "prove you're not a robot", 'complete the security check'],
      selectors: ['iframe[src*="captcha" i]', 'iframe[src*="hcaptcha"]', 'iframe[src*="recaptcha"]', '[data-tid*="captcha" i]', '#hipEnforcementContainer'],
    },
    sign_in: {
      urlPrefixes: ['https://login.microsoftonline.com/', 'https://login.live.com/', 'https://login.microsoftonline.us/'],
      text: ['sign in to join this meeting', 'only people with access can join', 'this meeting is only for people in'],
    },
    invalid: {
      text: ["we couldn't find this meeting", "this meeting link isn't valid", 'meeting not found', "this link isn't valid"],
    },
    denied: {
      text: ['sorry, but you were denied access to the meeting', 'you were denied access', 'someone in the meeting denied your request', 'your request to join was declined'],
    },
    removed: {
      text: ['you have been removed', "you've been removed", 'removed from the meeting', 'sie wurden entfernt', 'du wurdest entfernt'],
    },
    lobby_expired: {
      text: ['no one responded to your request', 'nobody let you in', 'your request to join timed out'],
    },
    ended: {
      text: ['the meeting has ended', 'this meeting has ended', 'meeting has been ended', 'call ended', 'besprechung wurde beendet', 'anruf beendet'],
    },
    lobby: {
      text: [
        'someone in the meeting should let you in soon',
        "we've let people in the meeting know you're waiting",
        "when the meeting starts, we'll let people know you're waiting",
        'waiting for someone to let you in',
        'jemand in der besprechung sollte sie in kürze zulassen',
      ],
    },
    in_call: {
      selectors: ['#hangup-button', 'button[data-tid="hangup-main-btn"]', 'button[data-tid="call-hangup"]', 'button[aria-label="Leave"]', 'button[aria-label^="Leave ("]'],
    },
    prejoin: {
      selectors: ['input[data-tid="prejoin-display-name-input"]', 'button[data-tid="prejoin-join-button"]'],
    },
  },
  prejoin: {
    launchers: {
      selectors: [
        'button[aria-label="Join meeting from this browser"]',
        'button[aria-label="Continue on this browser"]',
        'button[aria-label="Join on this browser"]',
        'button[data-tid="joinOnWeb"]',
      ],
      texts: ['Continue on this browser', 'Join from browser', 'Join on the web instead', 'Use the web app instead'],
    },
    nameInput: ['input[data-tid="prejoin-display-name-input"]', 'input[placeholder="Type your name"]', 'input[placeholder="Enter name"]'],
    devicesOff: {
      selectors: [
        'input[data-tid="toggle-video"][checked]',
        'button[aria-label^="Turn camera off" i]',
        'input[type="checkbox"][title^="Turn camera off" i]',
        'input[data-tid="toggle-mute"]:not([checked])',
        // Anchored with ^= so "Unmute microphone" can never match (that would turn the mic ON).
        'button[aria-label^="Mute microphone" i]',
        'input[type="checkbox"][title^="Mute mic" i]',
      ],
    },
    join: {
      selectors: ['button[data-tid="prejoin-join-button"]'],
      texts: ['Join now', 'Join', 'Ask to join', 'Join meeting'],
    },
  },
  participants: {
    sources: [
      { selector: 'button[data-tid*="roster" i]', pattern: '(\\d{1,3})' },
      { selector: '[data-tid*="roster" i]', pattern: '(\\d{1,3})' },
      { selector: 'button[aria-label*="people" i]', pattern: '(?:people|participants?)\\D{0,30}(\\d{1,3})' },
      { selector: 'button[aria-label*="participant" i]', pattern: '(\\d{1,3})\\D{0,30}participants?' },
    ],
    aloneText: [
      "you're the only one here", 'you are the only one here', "you're the only one in this meeting",
      'you are the only one in this meeting', 'no one else is here', 'waiting for others to join',
      'sie sind der einzige', 'du bist der einzige', 'warten auf andere',
    ],
  },
  popups: {
    selectors: ['button[aria-label="Close"]', 'button[title="Close"]'],
    texts: ['Dismiss', 'Got it'],
  },
  leave: {
    selectors: ['#hangup-button', 'button[data-tid="hangup-main-btn"]', 'button[data-tid="call-hangup"]', 'button[aria-label="Leave"]', 'button[aria-label^="Leave ("]'],
  },
}
