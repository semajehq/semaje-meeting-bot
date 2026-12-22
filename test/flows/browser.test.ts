import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromiumArgs, openBrowser } from '../../src/browser/launch.ts'
import { silentLogger } from '../../src/lib/log.ts'
import { DRIVERS } from '../../src/providers/index.ts'
import { MEET } from '../../src/providers/meet/selectors.ts'
import type { ProviderSpec } from '../../src/providers/spec.ts'
import { TEAMS } from '../../src/providers/teams/selectors.ts'
import { ZOOM } from '../../src/providers/zoom/selectors.ts'
import { fixtureHosts, TEST_CHROMIUM_CHANNEL } from '../helpers/flow.ts'

function allSelectors(spec: ProviderSpec): string[] {
  return [
    ...Object.values(spec.screens).flatMap(m => m.selectors ?? []),
    ...spec.prejoin.nameInput, ...(spec.prejoin.passcodeInput ?? []),
    ...(spec.prejoin.launchers.selectors ?? []), ...(spec.prejoin.devicesOff.selectors ?? []), ...(spec.prejoin.join.selectors ?? []),
    ...spec.participants.sources.map(s => s.selector),
    ...(spec.popups.selectors ?? []), ...(spec.leave.selectors ?? []), ...(spec.leaveConfirm?.selectors ?? []),
  ]
}

test('every selector in every providers/<p>/selectors.ts is valid CSS in Chromium, and every pattern compiles', async () => {
  const b = await openBrowser({ provider: 'meet', headless: true, noSandbox: false, chromiumChannel: TEST_CHROMIUM_CHANNEL, googleProfileDir: '/nonexistent', onNavBlocked: () => {}, log: silentLogger, testHostOverride: fixtureHosts('admit', []) })
  try {
    await b.page.goto('https://meet.google.com/abc-defg-hij')
    for (const [name, spec] of Object.entries({ MEET, TEAMS, ZOOM })) {
      for (const sel of allSelectors(spec)) {
        const ok = await b.page.evaluate(`(() => { try { document.querySelectorAll(${JSON.stringify(sel)}); return true } catch { return false } })()`)
        assert.equal(ok, true, `${name}: invalid selector ${sel}`)
      }
      for (const s of spec.participants.sources) assert.doesNotThrow(() => new RegExp(s.pattern, 'i'), `${name}: ${s.pattern}`)
    }
  } finally { await b.close() }
})

test('no detection evasion: navigator.webdriver stays true and no stealth flags are passed', async () => {
  const b = await openBrowser({ provider: 'teams', headless: true, noSandbox: false, chromiumChannel: TEST_CHROMIUM_CHANNEL, googleProfileDir: '/nonexistent', onNavBlocked: () => {}, log: silentLogger, testHostOverride: fixtureHosts('admit', []) })
  try {
    await b.page.goto('https://teams.microsoft.com/meet/2345678901')
    assert.equal(await b.page.evaluate('navigator.webdriver'), true)
  } finally { await b.close() }
  const args = chromiumArgs({ noSandbox: false }).join(' ')
  assert.doesNotMatch(args, /AutomationControlled|user-agent|disable-blink-features/i)
  const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'package.json'), 'utf8'))
  const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })
  assert.deepEqual(deps.filter(d => /stealth|extra|puppeteer|captcha/i.test(d)), [])
})

test('drivers exist for every provider', () => {
  assert.deepEqual(Object.keys(DRIVERS).sort(), ['meet', 'teams', 'zoom'])
})
