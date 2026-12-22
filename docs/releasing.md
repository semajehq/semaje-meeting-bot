# Releasing

One version string, four places, always equal:

| Where | Who reads it |
|---|---|
| `package.json` `version` | the bot reports it in `GET /v1/status` (`version`) and in its startup log |
| newest `## [x.y.z]` in `CHANGELOG.md` | people deciding whether to upgrade |
| `${SEMAJE_MEETING_BOT_VERSION:-x.y.z}` in `README.md` | operators copying the compose snippet |
| the git tag `vx.y.z` | `.github/workflows/release.yml`, which publishes `ghcr.io/semajehq/semaje-meeting-bot:x.y.z` (and `latest` for non-prerelease tags) |

`node scripts/release-check.ts` checks the first three (CI runs it on every push, and
`test/unit/release-check.test.ts` runs it in the gate). The release workflow runs
`node scripts/release-check.ts "$GITHUB_REF_NAME"` before it builds, so a tag that does not match
`package.json` fails before any image is pushed.

## Steps

1. Bump `package.json` (and `package-lock.json`: `npm version --no-git-tag-version x.y.z`), add the
   `## [x.y.z]` section to `CHANGELOG.md`, update the README pin. Run `node scripts/release-check.ts`.
2. Run the gate (`npm run typecheck && npm test`), the flow tests, and the live eval
   ([evals.md](evals.md), all scenarios) and the [live checklist](live-checklist.md) for any
   release that touches a provider driver or selectors.
3. Merge to `main`, then tag `main`: `git tag vx.y.z && git push origin vx.y.z`.
4. In the semaje repo, set the default of `SEMAJE_MEETING_BOT_VERSION` in `docker-compose.yml` and
   `.env.example` to `x.y.z`.

## Tags inherited from upstream

This repo is a fork of `screenappai/meeting-bot` with its history, so a clone that fetched
`upstream` has ScreenApp's tags (`v1.0.0` ... `v1.2.35`). They are not semaje releases and were
never published to GHCR by semaje. `origin` also carries `v1.2.35` (pushed with the fork).
What that means:

- `git tag v1.0.0` fails in a clone that has the upstream `v1.0.0` tag. Delete the local upstream
  tag first (`git tag -d v1.0.0`; it only exists locally, `origin` does not have it).
- `v1.2.35` on `origin` looks like a newer release than `1.0.0`. It is ScreenApp code. Deleting it
  from `origin` (`git push origin :refs/tags/v1.2.35`) removes the confusion; that is a maintainer
  decision, nothing depends on it.
- Never `git push --tags`: it would push every upstream tag to `origin`.
