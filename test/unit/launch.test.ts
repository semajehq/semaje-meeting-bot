import { test } from 'node:test'
import assert from 'node:assert/strict'
import { launchOptions } from '../../src/browser/launch.ts'

test('launchOptions: default build unless a channel is set, audio never muted, no stealth flags', () => {
  const plain = launchOptions({ headless: false, noSandbox: true })
  assert.equal('channel' in plain, false)
  assert.equal(plain.headless, false)
  assert.deepEqual(plain.ignoreDefaultArgs, ['--mute-audio'])
  assert.ok(plain.args!.includes('--no-sandbox'))
  assert.ok(!plain.args!.some(a => /AutomationControlled|user-agent|stealth/i.test(a)))

  const dev = launchOptions({ headless: true, noSandbox: false, chromiumChannel: 'chromium' })
  assert.equal(dev.channel, 'chromium')
  assert.ok(!dev.args!.includes('--no-sandbox'))
  assert.equal('channel' in launchOptions({ headless: true, noSandbox: false, chromiumChannel: '' }), false)
})
