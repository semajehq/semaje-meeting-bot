// Google Meet UI knowledge. Ported from upstream screenappai/meeting-bot GoogleMeetBot.ts
// (texts, aria-labels, data-avatar-count) and extended with sign-in / bot-check screens.
// When Meet changes its UI, this is the only file to edit. Last checked: 2026-12.
import type { ProviderSpec } from '../spec.ts'

export const MEET: ProviderSpec = {
  screens: {
    blocked: {
      text: ['our systems have detected unusual traffic', 'unusual traffic from your computer network', "verify that you're not a robot"],
      selectors: ['iframe[src*="recaptcha"]', 'iframe[src*="/sorry/"]', '#captcha-form'],
      urlPrefixes: ['https://www.google.com/sorry/'],
    },
    sign_in: {
      urlPrefixes: ['https://accounts.google.com/'],
      text: ['sign in to join', 'you need to sign in'],
    },
    cant_join: {
      text: ["you can't join this video call", "you can't join this call", 'you cannot join this video call'],
    },
    invalid: {
      text: ['check your meeting code', "this meeting code isn't valid", 'invalid video call name', "the meeting code you entered doesn't exist"],
    },
    denied: {
      text: ['someone in the call denied your request to join', 'your request to join was denied', 'teilnahmeanfrage wurde abgelehnt'],
    },
    removed: {
      text: ["you've been removed from the meeting", 'you have been removed from the meeting', 'sie wurden aus der besprechung entfernt'],
    },
    lobby_expired: {
      text: ['no one responded to your request to join the call', 'niemand hat auf ihre teilnahmeanfrage geantwortet'],
    },
    ended: {
      text: ['the call has ended', 'this call has ended', 'the meeting has ended', 'the video call has ended', 'you left the meeting', 'der anruf wurde beendet'],
    },
    lobby: {
      text: ['asking to join', "you'll join the call when someone lets you in", 'please wait until a meeting host brings you into the call', 'bitte warten sie, bis sie vom organisator', 'teilnahme wird angefragt'],
    },
    in_call: {
      selectors: ['button[aria-label="Leave call"]', 'button[aria-label="Anruf verlassen"]', '[data-avatar-count]', 'button[aria-label^="People"]'],
    },
    prejoin: {
      selectors: ['input[aria-label="Your name"]'],
      text: ['ready to join?', "what's your name?", 'ask to join', 'join now'],
    },
  },
  prejoin: {
    launchers: {
      texts: ['Continue without microphone and camera', 'Ohne Mikrofon und Kamera fortfahren'],
    },
    nameInput: ['input[aria-label="Your name"]', 'input[placeholder="Your name"]', 'input[type="text"]'],
    devicesOff: {
      selectors: [
        '[role="button"][aria-label^="Turn off microphone"]',
        'button[aria-label^="Turn off microphone"]',
        '[role="button"][aria-label^="Turn off camera"]',
        'button[aria-label^="Turn off camera"]',
      ],
    },
    join: {
      texts: ['Ask to join', 'Join now', 'Join anyway', 'Teilnahme erbitten', 'Jetzt teilnehmen', 'Trotzdem teilnehmen'],
    },
  },
  participants: {
    sources: [
      { selector: '[data-avatar-count]', attr: 'data-avatar-count', pattern: '^(\\d+)$' },
      { selector: 'button[aria-label^="People"]', attr: 'aria-label', pattern: '(\\d+)' },
      { selector: 'button[aria-label^="Personen"]', attr: 'aria-label', pattern: '(\\d+)' },
    ],
    aloneText: ["you're the only one here", 'du bist die einzige person', 'sie sind die einzige person'],
  },
  popups: {
    texts: ['Got it', 'Dismiss', 'Verstanden'],
  },
  leave: {
    selectors: ['button[aria-label="Leave call"]', 'button[aria-label="Anruf verlassen"]'],
  },
}
