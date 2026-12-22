import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { changelogVersion, readInputs, readmePins, releaseProblems } from '../../scripts/release-check.ts'

const ROOT = join(import.meta.dirname, '..', '..')
const CHANGELOG = '# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-12-04\n\n## [0.9.0]\n'
const README = 'image: ghcr.io/semajehq/semaje-meeting-bot:${SEMAJE_MEETING_BOT_VERSION:-1.0.0}\n'
const ok = { pkgVersion: '1.0.0', changelog: CHANGELOG, readme: README }

test('the repo itself is consistent: package.json, CHANGELOG and README pin agree', () => {
  assert.deepEqual(releaseProblems(readInputs(ROOT)), [])
})

test('changelogVersion skips Unreleased and returns the newest release', () => {
  assert.equal(changelogVersion(CHANGELOG), '1.0.0')
  assert.equal(changelogVersion('# Changelog\n## [Unreleased]\n'), null)
})

test('readmePins finds every compose default', () => {
  assert.deepEqual(readmePins(README + 'x ${SEMAJE_MEETING_BOT_VERSION:-latest}'), ['1.0.0', 'latest'])
})

test('a matching tag passes, a mismatched or malformed tag fails', () => {
  assert.deepEqual(releaseProblems({ ...ok, tag: 'v1.0.0' }), [])
  assert.match(releaseProblems({ ...ok, tag: 'v1.2.35' })[0]!, /does not match package.json version 1.0.0/)
  assert.match(releaseProblems({ ...ok, tag: '1.0.0' })[0]!, /not v<semver>/)
  assert.match(releaseProblems({ ...ok, tag: 'v1.0' })[0]!, /not v<semver>/)
})

test('drift between package.json, CHANGELOG and README is reported', () => {
  assert.match(releaseProblems({ ...ok, pkgVersion: '1.0.1' }).join('\n'), /CHANGELOG.md newest release is 1.0.0/)
  assert.match(releaseProblems({ ...ok, readme: README.replace('1.0.0', 'latest') }).join('\n'), /pins SEMAJE_MEETING_BOT_VERSION to "latest"/)
  assert.match(releaseProblems({ ...ok, readme: 'no pin' }).join('\n'), /no \$\{SEMAJE_MEETING_BOT_VERSION/)
  assert.match(releaseProblems({ ...ok, changelog: '# Changelog\n' }).join('\n'), /no released/)
  assert.match(releaseProblems({ ...ok, pkgVersion: 'one' }).join('\n'), /not semver/)
})

test('CLI runs on plain node (no tsx) and exits 1 on a wrong tag', () => {
  const script = join(ROOT, 'scripts', 'release-check.ts')
  const out = execFileSync(process.execPath, [script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  assert.match(out, /release-check: ok/)
  assert.throws(() => execFileSync(process.execPath, [script, 'v9.9.9'], { stdio: 'pipe' }), (e: { status: number }) => e.status === 1)
})
