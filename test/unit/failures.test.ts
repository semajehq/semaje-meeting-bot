import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BotFailureReason } from '../../src/contract.ts'
import { BotFailure, screenFailure, toFailure, type Screen } from '../../src/run/failures.ts'

const pre = { phase: 'prejoin' as const, signedIn: false }

test('every pre-join failure screen maps to a fixed contract reason code', () => {
  const table: [Screen, string][] = [
    ['blocked', 'provider_blocked'],
    ['sign_in', 'requires_sign_in'],
    ['cant_join', 'requires_sign_in'],
    ['invalid', 'invalid_url'],
    ['denied', 'denied_entry'],
    ['removed', 'denied_entry'],
    ['lobby_expired', 'lobby_timeout'],
    ['ended', 'meeting_ended'],
  ]
  for (const [screen, reason] of table) {
    const f = screenFailure('teams', screen, pre)
    assert.ok(f, screen)
    assert.equal(f.reason, reason, screen)
    assert.ok(BotFailureReason.options.includes(f.reason))
    assert.match(f.step, /^teams\.prejoin\./)
  }
})

test('bot detection is provider_blocked and says semaje does not bypass it', () => {
  const f = screenFailure('zoom', 'blocked', { phase: 'lobby', signedIn: false })!
  assert.equal(f.reason, 'provider_blocked')
  assert.match(f.detail, /does not bypass/)
})

test("Meet's can't-join screen: requires_sign_in for guests, provider_blocked when signed in", () => {
  assert.equal(screenFailure('meet', 'cant_join', { phase: 'prejoin', signedIn: false })!.reason, 'requires_sign_in')
  assert.equal(screenFailure('meet', 'cant_join', { phase: 'prejoin', signedIn: true })!.reason, 'provider_blocked')
})

test('non-failure screens and in-call end screens return null', () => {
  for (const s of ['lobby', 'in_call', 'prejoin', 'unknown'] as Screen[]) assert.equal(screenFailure('meet', s, pre), null, s)
  assert.equal(screenFailure('meet', 'ended', { phase: 'in_call', signedIn: true }), null)
  assert.equal(screenFailure('meet', 'removed', { phase: 'in_call', signedIn: true }), null)
})

test('unknown errors become bot_crashed with a one-line detail; BotFailure passes through', () => {
  const f = toFailure(new Error('boom\nstack line'), 'x.y')
  assert.equal(f.reason, 'bot_crashed')
  assert.equal(f.detail, 'Unexpected error: boom')
  const b = new BotFailure('no_audio', 's', 'd')
  assert.equal(toFailure(b, 'other'), b)
})
