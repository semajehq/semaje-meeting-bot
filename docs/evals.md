# Live eval (`npm run eval:live`)

The gate tests prove the bot against fixture pages. Only a real meeting proves that Google,
Microsoft and Zoom still look the way `src/providers/<p>/selectors.ts` expects. Run this before every
release and whenever a provider changes its UI. It is manual and needs people in the meetings.

## What it measures (per provider)

| field | meaning |
|---|---|
| joined | the bot reached the call (`joined` event) |
| s to join | seconds from opening the page to `joined` (includes the time you take to admit it) |
| recording | ffmpeg capture started (`recording` event) |
| audio non-silent | the uploaded Ogg has `max_volume` >= -60 dB |
| ended by | why the recording ended (`max_duration`, `ended`, `alone`, `stopped`, `call_lost`, `capture_stopped`) next to what the scenario wants |
| failure | the `BotFailureReason`, if any, with the detail text |

## Scenarios (`EVAL_SCENARIO`)

Each scenario checks one way a real call ends. The gate tests prove these against fixture pages;
only a live run proves the provider's real "meeting ended" screen and participant count still match
`selectors.ts`.

| scenario | what you do after admitting the bot | passes when the recording ended by |
|---|---|---|
| `record` (default) | play audio for the whole `EVAL_RECORD_SEC` window | `max_duration` (the bot left by itself) |
| `host_ends` | play audio for 30 s or more, then end the meeting for everyone | `ended` (the ended screen was detected) |
| `alone` | play audio for 30 s or more, then every other participant leaves without ending the meeting | `alone` (after `EVAL_ALONE_SEC`, default 30) |
| `stop` | play audio; the eval calls stop `EVAL_RECORD_SEC` after recording starts, as the platform's Stop button does | `stopped` |

`host_ends`, `alone` and `stop` allow `EVAL_RECORD_SEC + 600` s before the max-duration cap, so a
slow host action still counts. `call_lost` in any scenario means the bot lost the call page without
recognising why: look at the logs and the provider's current UI.

**Pass threshold:** Meet and Teams both record non-silent audio, upload it, and end the way the
scenario wants. Zoom is reported but not gated (experimental). The command exits 0 on pass, 1 on
fail, and writes `.eval-results/live-<scenario>-<timestamp>.json` and `.md`. The pure rules live in
`eval/report.ts` and are covered by `test/unit/eval-report.test.ts`.

A release that touches a driver or `selectors.ts` runs all four scenarios on Meet and Teams, as
part of the [live checklist](live-checklist.md), which also covers the end-to-end path through the
real semaje platform.

## How to run it

1. Have the bot deployed (see README). For Meet, sign the bot in first (`npm run login:google`).
   The eval runs in its **own throwaway container** (own PulseAudio and Xvfb) from the same image and
   volume, so it never shares an audio sink with the bot that serves semaje.
2. Start a test meeting on each provider you want to measure, from a normal account on another
   device. Keep the invite links.
3. Start the eval:

   ```sh
   docker compose run --rm --no-deps --entrypoint /app/scripts/isolated.sh \
     -e EVAL_SCENARIO=record \
     -e MEET_TEST_URL='https://meet.google.com/abc-defg-hij' \
     -e TEAMS_TEST_URL='https://teams.microsoft.com/meet/123456789012?p=...' \
     -e ZOOM_TEST_URL='https://us02web.zoom.us/j/81234567890?pwd=...' \
     meeting-bot npm run eval:live
   ```

   Outside Docker (a Linux machine with PulseAudio, ffmpeg and `scripts/pulse-setup.sh` run first),
   plain `npm run eval:live` works too.

   Unset variables skip that provider. Providers run one after another.
4. For each provider: admit **"semaje notetaker (eval)"** from the lobby, then play audio into the
   call (talk, or play music from the host device) and do what the scenario table says. The eval
   prints the instruction for the scenario when it starts each provider.
5. Read the table printed at the end, or `/data/eval-results/live-*.md` in the volume
   (`.eval-results/` when run outside Docker). Received audio is deleted after analysis.

Options: `EVAL_SCENARIO` (default `record`), `EVAL_RECORD_SEC` (>= 60, default 60), `EVAL_ALONE_SEC`
(10-3600, default 30), `EVAL_LOBBY_SEC` (how long to wait for admission, 30-3600, default 300).

## When it fails

- `provider_blocked`: the provider showed a bot check. semaje does not work around it. For Meet,
  use a signed-in account; for Zoom this is expected to happen sometimes.
- `bot_crashed` at `<p>.prejoin.controls_not_found`: the provider changed its pre-join UI. Look at
  the screenshot in `/data/diagnostics/eval/<runId>/` and update `src/providers/<p>/selectors.ts`,
  then add the new screen to `test/fixtures/providers/<p>.html` so the gate tests cover it.
- `no_audio`: nobody played audio, or Chromium's output is not reaching `semaje_bot`. Run
  the audio self-test to check the path without a meeting:
  `docker compose run --rm --no-deps --entrypoint /app/scripts/isolated.sh meeting-bot npm run selftest:audio`.
