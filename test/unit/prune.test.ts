import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prune } from '../../src/lib/prune.ts'

test('prune deletes only bot-written run files older than 7 days and never the active run', async () => {
  const root = await mkdtemp(join(tmpdir(), 'semaje-prune-'))
  const rec = join(root, 'recordings'), diag = join(root, 'diagnostics')
  await mkdir(rec, { recursive: true }); await mkdir(diag, { recursive: true })
  const old = (Date.now() - 8 * 86400_000) / 1000
  const a = '11111111-2222-4333-8444-555555555555', b = '66666666-7777-4888-8999-000000000000', active = '5b0f3f7e-8c1a-4d2e-9f00-1a2b3c4d5e6f'
  const files = {
    oldOgg: join(rec, `${a}.ogg`), newOgg: join(rec, `${b}.ogg`), activeOgg: join(rec, `${active}.ogg`), foreign: join(rec, 'storage-state.json'),
  }
  for (const f of Object.values(files)) await writeFile(f, 'x')
  for (const f of [files.oldOgg, files.activeOgg, files.foreign]) await utimes(f, old, old)
  await mkdir(join(diag, a)); await writeFile(join(diag, a, 'x.png'), 'p'); await utimes(join(diag, a, 'x.png'), old, old)
  await mkdir(join(diag, b)); await writeFile(join(diag, b, 'x.png'), 'p'); await utimes(join(diag, b, 'x.png'), old, old); await writeFile(join(diag, b, 'y.json'), 'fresh')
  await mkdir(join(diag, 'profiles')); await writeFile(join(diag, 'profiles', 'z'), 'z'); await utimes(join(diag, 'profiles', 'z'), old, old)

  await prune({ recordingsDir: rec, diagnosticsDir: diag, now: Date.now(), activeRunId: active })
  assert.equal(existsSync(files.oldOgg), false)
  assert.equal(existsSync(files.newOgg), true)
  assert.equal(existsSync(files.activeOgg), true, 'active run untouched')
  assert.equal(existsSync(files.foreign), true, 'non-run files untouched')
  assert.equal(existsSync(join(diag, a)), false)
  assert.equal(existsSync(join(diag, b)), true, 'a dir with any fresh file is kept')
  assert.equal(existsSync(join(diag, 'profiles')), true, 'non-run dirs untouched')
})
