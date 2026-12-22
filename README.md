# semaje meeting bot

A container that joins a Google Meet, Microsoft Teams or Zoom (experimental) call as a **clearly
named, visible participant**, records the call audio, and hands it to the
[semaje](https://github.com/semajehq/semaje) platform for local transcription. Nothing leaves your
infrastructure: the bot talks only to the meeting provider and to your semaje API.

It is optional. semaje runs without it; when it is configured, the Meetings page lets you paste a
meeting link or subscribe a calendar, and the bot joins, waits for the host to admit it, records,
and uploads the audio.

Forked from [screenappai/meeting-bot](https://github.com/screenappai/meeting-bot) (MIT, history
kept). The provider join knowledge comes from upstream; the ScreenApp uploaders, Redis broker,
Kubernetes lifecycle and every stealth/CAPTCHA component were removed. See [CHANGELOG](CHANGELOG.md).

## Consent and provider terms (read this first)

- **Recording consent and disclosure are your responsibility.** Tell participants the meeting is
  recorded and transcribed, and follow the recording laws that apply to you and to them.
- **No provider's terms of service allow unattended bots.** Google, Microsoft and Zoom may block the
  bot at any time. semaje does not try to hide it: the bot uses the name you configure (default
  "semaje notetaker"), keeps its camera off and mic muted, and waits in the lobby for a host.
- **semaje never evades bot detection.** No stealth plugins, no fingerprint spoofing, no CAPTCHA
  solving. If a provider shows a bot check, the run fails with `provider_blocked`.

## Provider support

| Provider | Status | How it joins | What can go wrong |
|---|---|---|---|
| Google Meet | supported | **Signed-in dedicated Google account recommended** (`npm run login:google`). Without one it tries a guest join. | Meet refuses most anonymous guests (`requires_sign_in`) and screens bots. When signed in, Meet shows the **account's** name, so name the account after the bot. |
| Microsoft Teams | supported | Named guest via "Continue on this browser". The host admits it from the lobby. | The tenant may block anonymous or bot joins (`requires_sign_in`, `denied_entry`); suspected bots wait in the lobby (`lobby_timeout`). |
| Zoom | **experimental** | Web client only (`/wc/join/<id>` on the link's host). Include the passcode in the link. | Zoom's SDK terms ban bots and the web client may show a bot CAPTCHA, which semaje does not bypass (`provider_blocked`). |

Provider UIs change. Every selector and text matcher lives in one file per provider:
`src/providers/meet/selectors.ts`, `src/providers/teams/selectors.ts`, `src/providers/zoom/selectors.ts`.

## How it plugs into semaje

The semaje compose file has the bot under the `meeting-bot` profile:

```yaml
services:
  meeting-bot:
    image: ghcr.io/semajehq/semaje-meeting-bot:${SEMAJE_MEETING_BOT_VERSION:-1.0.0}
    profiles: [meeting-bot]
    environment:
      SEMAJE_MEETING_BOT_SECRET: ${SEMAJE_MEETING_BOT_SECRET}   # same value the api/worker use
    volumes:
      - meetingbotdata:/data
    shm_size: 1gb
    stop_grace_period: 2m   # lets an active run leave and upload on shutdown
volumes:
  meetingbotdata:
```

On the api and worker set `SEMAJE_MEETING_BOT_URL=http://meeting-bot:3000` and the same
`SEMAJE_MEETING_BOT_SECRET` (at least 32 characters, e.g. `openssl rand -hex 32`). Then:

```sh
docker compose --profile meeting-bot up -d
```

Pin a released version (`SEMAJE_MEETING_BOT_VERSION`, see [docs/releasing.md](docs/releasing.md)),
not `latest`: a provider UI fix ships as a new version and you want to choose when it lands.

**One bot container per deployment in v1.** A container records one meeting at a time, and the
platform sends `POST /v1/runs/:runId/stop` to `SEMAJE_MEETING_BOT_URL`, not to the container that
owns the run. With `--scale meeting-bot=N` Docker's DNS spreads those calls across replicas, so a
stop can land on the wrong one and get `404`. Scaling needs stop routing on the platform side first.

**Keep `stop_grace_period: 2m` (or longer).** On `SIGTERM` the bot leaves the call and uploads what
it recorded before it exits. Docker's default grace is 10 s, which kills the upload of any call
longer than a few minutes; the recording then stays in `/data/recordings/` but never reaches semaje.

For local development of the bot itself, semaje's `compose.dev.yml` builds from `../semaje-meeting-bot`.

### Flow

1. The semaje worker `POST`s a dispatch to `/v1/runs` (202; 409 when this container is busy).
2. The bot reports `joining` and waits for the platform's `204` **before** opening any page.
3. It opens the meeting, sets its name, turns the camera off and mutes the mic, asks to join
   (`lobby`), and once admitted reports `joined` and starts recording (`recording`).
4. It stops when the meeting ends, when it has been alone for `aloneTimeoutSec`, at
   `maxDurationSec`, or on `POST /v1/runs/:runId/stop`. Then it leaves, checks the recording is not
   silent, and uploads it. semaje transcribes it and the run becomes `complete`.
5. Heartbeats go out every 30 s until the upload is accepted. A `409 run_terminal`/`superseded` or
   `401` at any point makes the bot leave immediately and upload nothing.

Contract: `src/contract.ts` is vendored from `semajehq/semaje` (`packages/schemas/src/meeting-bot.ts`).
Do not edit it here; change it upstream and re-vendor. The authoritative text is
`services/meeting-bot/contract.md` in the semaje repo.

## Google Meet sign-in

Meet is only dependable with a signed-in account. Use a **dedicated** Google account, named after
the bot (for example "semaje notetaker"), never a personal one.

On your own machine (needs Node 24 and a Chromium or Chrome):

```sh
git clone https://github.com/semajehq/semaje-meeting-bot && cd semaje-meeting-bot
npm ci
npx playwright install chromium        # or pass --browser "<path to Chrome>"
npm run login:google                   # sign in in the window that opens, then press Enter
docker compose cp ~/.semaje/google-profile/storage-state.json meeting-bot:/data/profiles/google/storage-state.json
docker compose exec -u root meeting-bot chown node:node /data/profiles/google/storage-state.json
```

The browser window is a normal, non-automated browser while you sign in; the script attaches
afterwards only to export the cookies. The session is stored as a Playwright storage-state file
rather than a raw Chromium profile directory because Chromium encrypts cookies with an OS-specific
key (macOS Keychain, Windows DPAPI), so a profile made on your laptop cannot be read inside the
Linux container. The bot refreshes the file after every Meet run. `GET /v1/status` (and the semaje
Meetings page) shows `googleSignedIn: true` when the file holds an unexpired Google auth cookie.
Without it, Meet runs attempt a guest join and fail with `requires_sign_in` when Meet refuses.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `SEMAJE_MEETING_BOT_SECRET` | (required, >= 32 chars) | Shared secret for the dispatch API. The bot refuses to start without it. |
| `PORT` | `3000` | HTTP port. |
| `SEMAJE_BOT_DATA_DIR` | `/data` | Volume root. |
| `SEMAJE_BOT_GOOGLE_PROFILE_DIR` | `/data/profiles/google` | Holds `storage-state.json`. |
| `SEMAJE_BOT_DIAGNOSTICS_DIR` | `/data/diagnostics` | Failure screenshots + sanitized URL per run. |
| `SEMAJE_BOT_RECORDINGS_DIR` | `/data/recordings` | In-progress audio; deleted after upload, kept 7 days after `upload_failed`. |
| `SEMAJE_BOT_PULSE_SOURCE` | `semaje_bot.monitor` | PulseAudio source ffmpeg records. |
| `SEMAJE_BOT_SILENCE_DB` | `-60` | `max_volume` below this = `no_audio`. |
| `SEMAJE_BOT_HEARTBEAT_SEC` | `30` | Heartbeat interval (5-55). |
| `SEMAJE_BOT_NO_SANDBOX` | `true` in the image | See [SECURITY.md](SECURITY.md). |
| `SEMAJE_BOT_HEADLESS` | `false` | Local development only; the image always runs headed on Xvfb. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`. |

## HTTP API

All routes except `/healthz` need `Authorization: Bearer $SEMAJE_MEETING_BOT_SECRET`.

| Route | Result |
|---|---|
| `POST /v1/runs` (body `BotDispatchRequest`) | `202 {runId, accepted: true}`; same `dispatchId` again -> `202` without a second run; another dispatch while busy -> `409 {error: "busy", activeRunId}`; invalid -> `400` |
| `POST /v1/runs/:runId/stop` | `204` (leaves, uploads what was recorded) / `404` |
| `GET /v1/status` | `BotStatus {contractVersion, busy, activeRunId, googleSignedIn, version}` |
| `GET /healthz` | `200` |

## Failures

Every failure ends with one of the contract's fixed codes: `invalid_url`, `requires_sign_in`,
`denied_entry`, `lobby_timeout`, `meeting_ended`, `provider_blocked`, `no_audio`, `bot_crashed`,
`upload_failed`. The event's `detail` says what happened in plain words. On a failure before the
call, the bot saves a screenshot and the page's URL path (no query string) to
`/data/diagnostics/<runId>/`. `bot_crashed` at step `<provider>.prejoin.controls_not_found` almost
always means the provider changed its UI: update that provider's `selectors.ts`.

A stop requested before the bot was admitted is reported as `meeting_ended` (the contract has no
"cancelled by user" code the bot may send).

## Logs

One JSON object per line on stdout with `runId`, `provider` and `step`. Tokens, secrets, cookies and
URL query strings are never logged.

## Development

```sh
npm ci
npm run typecheck
npm test                                  # gate: unit tests, fake clock + fake platform API (~5 s)
npx playwright install --only-shell chromium
npm run test:flows                        # Playwright against local provider fixture pages (~1 min)
SEMAJE_TEST_CHROMIUM_CHANNEL=chromium npm run test:flows   # same, on the full Chromium (no headless shell installed)
npm run test:capture                      # Linux + PulseAudio + ffmpeg only (skipped on macOS)
npm run eval:live                         # real meetings, manual: see docs/evals.md
npm run preflight                         # read-only checks against a running bot (docs/live-checklist.md)
npm run selftest:audio                    # Chromium -> PulseAudio -> ffmpeg (see below for Docker)
```

In a deployment, run the self-test and the live eval in a throwaway container with its own
PulseAudio so they never touch a live recording:

```sh
docker compose run --rm --no-deps --entrypoint /app/scripts/isolated.sh meeting-bot npm run selftest:audio
```

Flow tests serve fixture pages at the real provider URLs through a test-only host override that is
installed before the navigation guard, so the guard still checks every navigation. CI
(`.github/workflows/ci.yml`) runs all of the above plus a Docker build and in-image smoke test;
tagging `v*` publishes `ghcr.io/semajehq/semaje-meeting-bot:{version,latest}` for amd64 and arm64.

## License

MIT. Copyright (c) 2025 ScreenApp.io, Copyright (c) 2026 semaje contributors. See [LICENSE](LICENSE).
