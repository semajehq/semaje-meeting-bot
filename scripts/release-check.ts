// Release version guard. The image tag (from the git tag, via docker/metadata-action), the
// version the bot reports in GET /v1/status (package.json), the CHANGELOG and the version the
// README tells operators to pin must all be the same string. Pure checks + a tiny CLI:
//
//   node scripts/release-check.ts            # drift check only (CI, gate test)
//   node scripts/release-check.ts v1.0.1     # also checks the release tag (release workflow)
//
// Exit 0 when consistent, 1 with one line per problem otherwise. Runs on plain Node 24
// (type stripping), so the release job needs no npm ci.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/

export interface ReleaseInputs {
  pkgVersion: string
  changelog: string
  readme: string
  /** The pushed git tag (GITHUB_REF_NAME), e.g. "v1.0.0". Omit for a drift-only check. */
  tag?: string
}

/** Newest released version in a Keep a Changelog file (skips "Unreleased"). */
export function changelogVersion(changelog: string): string | null {
  for (const m of changelog.matchAll(/^## \[([^\]]+)\]/gm)) {
    if (m[1]!.toLowerCase() !== 'unreleased') return m[1]!
  }
  return null
}

/** Every default the README gives for SEMAJE_MEETING_BOT_VERSION (`${SEMAJE_MEETING_BOT_VERSION:-x}`). */
export function readmePins(readme: string): string[] {
  return [...readme.matchAll(/\$\{SEMAJE_MEETING_BOT_VERSION:-([^}]+)\}/g)].map(m => m[1]!)
}

export function releaseProblems(i: ReleaseInputs): string[] {
  const problems: string[] = []
  if (!SEMVER.test(i.pkgVersion)) problems.push(`package.json version "${i.pkgVersion}" is not semver`)
  const cl = changelogVersion(i.changelog)
  if (cl === null) problems.push('CHANGELOG.md has no released "## [x.y.z]" section')
  else if (cl !== i.pkgVersion) problems.push(`CHANGELOG.md newest release is ${cl}, package.json says ${i.pkgVersion}`)
  const pins = readmePins(i.readme)
  if (pins.length === 0) problems.push('README.md has no ${SEMAJE_MEETING_BOT_VERSION:-x} pin')
  for (const p of pins) {
    if (p !== i.pkgVersion) problems.push(`README.md pins SEMAJE_MEETING_BOT_VERSION to "${p}", package.json says ${i.pkgVersion} (pin a released version, never latest)`)
  }
  if (i.tag !== undefined) {
    if (!/^v/.test(i.tag) || !SEMVER.test(i.tag.slice(1))) problems.push(`tag "${i.tag}" is not v<semver>`)
    else if (i.tag.slice(1) !== i.pkgVersion) problems.push(`tag ${i.tag} does not match package.json version ${i.pkgVersion}: bump package.json and CHANGELOG.md first, then tag`)
  }
  return problems
}

export function readInputs(root: string, tag?: string): ReleaseInputs {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }
  return {
    pkgVersion: pkg.version,
    changelog: readFileSync(join(root, 'CHANGELOG.md'), 'utf8'),
    readme: readFileSync(join(root, 'README.md'), 'utf8'),
    tag,
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const tag = process.argv[2] || undefined
  const inputs = readInputs(root, tag)
  const problems = releaseProblems(inputs)
  if (problems.length) {
    for (const p of problems) process.stderr.write(`release-check: ${p}\n`)
    process.exit(1)
  }
  process.stdout.write(`release-check: ok (version ${inputs.pkgVersion}${tag ? `, tag ${tag}` : ''})\n`)
}
