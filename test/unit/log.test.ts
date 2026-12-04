import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLogger, sanitizeText, sanitizeUrl } from '../../src/lib/log.ts'

test('sanitizeUrl keeps origin and path, drops query, fragment and credentials', () => {
  assert.equal(sanitizeUrl('https://u:p@us02web.zoom.us/j/81234567890?pwd=secret#x'), 'https://us02web.zoom.us/j/81234567890')
  assert.equal(sanitizeUrl('data:text/html,<b>x</b>'), 'data:…')
  assert.equal(sanitizeUrl('nope'), '[unparseable-url]')
})

test('sanitizeText strips URLs, run tokens and bearer values inside free text', () => {
  const s = sanitizeText('went to https://teams.microsoft.com/meet/123456?p=abc with mbt_abcDEF_-123 and Bearer s3cr3t')
  assert.equal(s, 'went to https://teams.microsoft.com/meet/123456 with mbt_[redacted] and Bearer [redacted]')
})

test('logger writes one JSON object per line and drops secret-looking keys', () => {
  const lines: string[] = []
  const log = createLogger({ runId: 'r1' }, { write: l => lines.push(l), level: 'debug' }).child({ provider: 'meet' })
  log.info('hello', { step: 'meet.prejoin', runToken: 'mbt_x', authorization: 'Bearer y', url: 'https://meet.google.com/abc-defg-hij?authuser=1', nested: { cookie: 'c', ok: 1 } })
  assert.equal(lines.length, 1)
  const rec = JSON.parse(lines[0])
  assert.equal(rec.msg, 'hello')
  assert.equal(rec.runId, 'r1')
  assert.equal(rec.provider, 'meet')
  assert.equal(rec.step, 'meet.prejoin')
  assert.equal(rec.url, 'https://meet.google.com/abc-defg-hij')
  assert.deepEqual(rec.nested, { ok: 1 })
  assert.ok(!('runToken' in rec) && !('authorization' in rec))
  assert.ok(!lines[0].includes('mbt_x'))
})

test('logger respects the level', () => {
  const lines: string[] = []
  const log = createLogger({}, { write: l => lines.push(l), level: 'warn' })
  log.info('no'); log.warn('yes')
  assert.equal(lines.length, 1)
})

test('cookie headers in free text and error messages are redacted', () => {
  assert.equal(sanitizeText('sent Cookie: SID=abc; HSID=def'), 'sent Cookie: [redacted]')
  assert.equal(sanitizeText('got set-cookie: __Secure-1PSID=zzz; Path=/'), 'got set-cookie: [redacted]')
  const lines: string[] = []
  createLogger({}, { write: l => lines.push(l) }).error('boom', { err: new Error('Cookie: SID=leak') })
  assert.ok(!lines[0].includes('leak'))
})
