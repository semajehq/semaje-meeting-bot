import { test } from 'node:test'
import assert from 'node:assert/strict'
import { callbackUrl } from '../../src/run/callback-url.ts'
import { parseJoinUrl, zoomWebClientUrl } from '../../src/run/urls.ts'

test('parseJoinUrl refuses explicit ports, including the default :443 that URL() hides', () => {
  assert.equal(parseJoinUrl('https://meet.google.com:443/abc-defg-hij'), null)
  assert.equal(parseJoinUrl('https://meet.google.com:/abc-defg-hij'), null)
  assert.equal(parseJoinUrl('https://x@meet.google.com/abc-defg-hij'), null)
  assert.equal(parseJoinUrl('https://meet.google.com/abc-defg-hij')?.provider, 'meet')
})

test('parseJoinUrl enforces provider match', () => {
  assert.equal(parseJoinUrl('https://meet.google.com/abc-defg-hij', 'zoom'), null)
  assert.equal(parseJoinUrl('https://teams.live.com/meet/9876543210?p=x', 'teams')?.provider, 'teams')
  assert.equal(parseJoinUrl('http://meet.google.com/abc-defg-hij'), null)
})

test('zoom links map to the web client on the same host and keep only pwd', () => {
  assert.equal(zoomWebClientUrl('https://us02web.zoom.us/j/81234567890?pwd=abc&uname=x'), 'https://us02web.zoom.us/wc/join/81234567890?pwd=abc')
  assert.equal(zoomWebClientUrl('https://zoom.us/wc/join/123456789'), 'https://zoom.us/wc/join/123456789')
  assert.equal(zoomWebClientUrl('https://acme.zoom.us/my/standup'), null)
})

test('callbackUrl keeps a base path prefix and drops base query', () => {
  assert.equal(callbackUrl('http://api:3001', '/api/x'), 'http://api:3001/api/x')
  assert.equal(callbackUrl('https://semaje.example.com/base/?q=1', '/api/x'), 'https://semaje.example.com/base/api/x')
})
