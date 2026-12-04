# Changelog

All notable changes to this project are documented here. Format: [Keep a Changelog](https://keepachangelog.com/en/1.0.0/), [SemVer](https://semver.org/).

## [1.0.0] - 2026-12-04

First semaje release. Forked from [screenappai/meeting-bot](https://github.com/screenappai/meeting-bot) (MIT) with history.

### Added
- semaje meeting-bot contract v1 (`src/contract.ts`, vendored from `semajehq/semaje` @ c54a4cd) with the shared golden fixtures.
- HTTP API: `POST /v1/runs` (idempotent on `dispatchId`, 409 busy), `POST /v1/runs/:runId/stop`, `GET /v1/status`, `GET /healthz`.
- Run lifecycle: `joining` acknowledged before any page opens, `lobby`, `joined`, `recording`, `failed` with fixed reason codes; heartbeats every 30 s through upload; `run_terminal` / `superseded` / 401 leave without upload; lobby, max-duration and alone timers from the dispatch.
- One capture path for all providers: PulseAudio null sink `semaje_bot` -> ffmpeg -> mono 16 kHz Opus/Ogg; volumedetect silence check (`no_audio`); idempotent upload with retry.
- Per-provider selector files (`src/providers/<p>/selectors.ts`) for Meet, Teams and Zoom (experimental, web client only).
- Navigation guard confining the browser to provider hosts.
- Google Meet sign-in via `npm run login:google` and a portable session file.
- Structured JSON logs and failure diagnostics (screenshot + sanitized URL path).
- Gate tests (unit, Playwright flow tests on provider fixtures), Linux capture test, live eval (`npm run eval:live`), audio self-test.
- Single multi-arch Dockerfile, CI and release workflows (`ghcr.io/semajehq/semaje-meeting-bot`).

### Removed (from upstream)
- ScreenApp uploader, bearer/team/user plumbing, S3/Azure/GCS uploaders, Redis broker, Kubernetes lifecycle, Chrome CDP sidecar.
- puppeteer and every `*-extra` / `*-stealth` package, CAPTCHA handling, the Meet display-name rewriting that hid "bot"/"notetaker", moment.
- Upstream Dockerfiles, compose files, scripts and workflows.
