# Live measurement checklist

The gate tests and the flow tests prove the bot against fixture pages. This checklist is the first
real measurement: real Meet and Teams calls (Zoom optional), the real semaje platform, real audio.
Run it before the first release that operators will rely on, and again for any release that touches
a driver or `selectors.ts`. Budget about 90 minutes with a second person or a second device.

Fill in the results table at the end and keep it with the release notes. Every row has a pass rule;
the release is ready when every gated row passes.

## What you need

- A bot deployed with the semaje compose profile (README, "How it plugs into semaje"). The preflight
  below prints the version it runs.
- A **dedicated** Google account for the bot, signed in (`npm run login:google`, README).
- A host account on Google Meet and one on Microsoft Teams (a tenant that allows anonymous join),
  on another device, so you can admit the bot and play audio into the call. Optional: a Zoom host.
- A short audio clip with speech (30 to 60 s) you can play into the call from the host device. The
  same clip each time makes transcripts comparable between releases.

## 1. Preflight (no meeting, read-only)

```sh
docker compose exec meeting-bot npm run preflight -- --expect-version <version> --need-google
```

Pass: every line `ok`, exit 0. It checks `/healthz`, that `/v1/status` refuses a missing token,
that the secret matches, that the bot is idle, the version, and the Google session.

## 2. Audio path (no meeting)

```sh
docker compose run --rm --no-deps --entrypoint /app/scripts/isolated.sh meeting-bot npm run selftest:audio
```

Pass: exit 0 and a non-silent `max_volume`. Runs in a throwaway container, so it cannot touch a
live recording.

## 3. Live eval, all four scenarios (fake platform, real meetings)

For each scenario, start a fresh Meet and Teams meeting, then run (see [evals.md](evals.md)):

```sh
docker compose run --rm --no-deps --entrypoint /app/scripts/isolated.sh \
  -e EVAL_SCENARIO=<record|host_ends|alone|stop> \
  -e MEET_TEST_URL='https://meet.google.com/...' \
  -e TEAMS_TEST_URL='https://teams.microsoft.com/meet/...' \
  meeting-bot npm run eval:live
```

Do what the eval prints for the scenario. Pass: verdict `PASS` (exit 0). Copy the `s to join`,
`audio non-silent` and `ended by` columns into the table below.

## 4. End to end through semaje (real platform)

The eval stands in for the platform. These rows use the real one, from the Meetings page.

| # | Do this | Pass when |
|---|---|---|
| 4.1 | Paste a Teams link, "now". Admit the bot, play the clip, end the meeting. | Run goes invited, joining, lobby, joined, recording, processing, complete; the transcript contains the clip's words. |
| 4.2 | Same with a Meet link. | Same as 4.1. In the Meet roster the bot shows the bot account's name. |
| 4.3 | Paste a link with a start time 3 minutes ahead. | Bot is sent about 60 s before the start; same states as 4.1. |
| 4.4 | Subscribe a calendar feed with a test event that has a Teams link 10 minutes ahead. | A run appears within 5 minutes and joins at the start. |
| 4.5 | Invite the bot, let it reach the lobby, press Stop in semaje. | Run becomes cancelled; the bot leaves the lobby; nothing is uploaded. |
| 4.6 | Invite the bot, admit it, press Stop in semaje after 60 s. | Bot leaves, audio uploads, run reaches complete with about 60 s of transcript. |
| 4.7 | Invite the bot, deny it from the lobby. | Run fails with `denied_entry`. |
| 4.8 | Invite the bot and do not admit it, with a short lobby timeout if your build exposes one (otherwise the default 10 minutes). | Run fails with `lobby_timeout`. |
| 4.9 | Meet link, Google session removed (move `storage-state.json` away, restart the bot), host meeting restricted to signed-in users. | Run fails with `requires_sign_in`. Put the file back afterwards. |
| 4.10 | Admit the bot, play nothing, end after 60 s. | Run fails with `no_audio`, nothing uploaded. |
| 4.11 | Admit the bot, play the clip, then `docker compose stop meeting-bot` while it records. | The bot leaves, the audio uploads within the stop grace period, the run reaches complete. Needs `stop_grace_period: 2m` on the service. |
| 4.12 | Invite a second meeting while the bot records the first. | The second waits for the bot (busy), then fails `bot_unavailable` if the first runs past 10 minutes after its start. |

## 5. What to watch while it runs

```sh
docker compose logs -f meeting-bot | grep -E '"step":"(dispatch|.*lobby|.*in_call|capture|upload|run)\.'
```

Every run logs `upload.accepted` with `endReason`, or `run failed` with `reason` and `step`. A
`bot_crashed` at `<provider>.prejoin.controls_not_found` means the provider changed its UI: the
screenshot is in `/data/diagnostics/<runId>/`.

## Results

| Row | Provider | Result (PASS/FAIL) | s to join | max dB | ended by / failure | Notes |
|---|---|---|---|---|---|---|
| 1 preflight | - | | - | - | - | |
| 2 audio self-test | - | | - | | - | |
| 3 record | meet | | | | | |
| 3 record | teams | | | | | |
| 3 host_ends | meet | | | | | |
| 3 host_ends | teams | | | | | |
| 3 alone | meet | | | | | |
| 3 alone | teams | | | | | |
| 3 stop | meet | | | | | |
| 3 stop | teams | | | | | |
| 4.1 to 4.12 | | | | | | |

Gated rows: 1, 2, every row 3 for Meet and Teams, and 4.1, 4.2, 4.5, 4.6, 4.7, 4.10, 4.11. Zoom
rows are recorded, not gated. Record the bot version, the Playwright version (it pins the Chromium build:
`docker compose exec meeting-bot npx playwright --version`) and the date with the table: provider UIs
change without notice, so a result is only valid for the date it was measured.
