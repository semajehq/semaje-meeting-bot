import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

const RETAIN_MS = 7 * 24 * 3600 * 1000
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Deletes only what the bot itself wrote, older than 7 days: <runId>.ogg kept after
 * upload_failed, and <runId>/ diagnostic directories (age = newest file inside).
 * The active run is never touched.
 */
export async function prune(o: { recordingsDir: string, diagnosticsDir: string, now: number, activeRunId: string | null }) {
  for (const name of await readdir(o.recordingsDir).catch(() => [] as string[])) {
    const id = name.replace(/\.ogg$/, '')
    if (!name.endsWith('.ogg') || !RUN_ID.test(id) || id === o.activeRunId) continue
    const s = await stat(join(o.recordingsDir, name)).catch(() => null)
    if (s?.isFile() && o.now - s.mtimeMs > RETAIN_MS) await rm(join(o.recordingsDir, name), { force: true })
  }
  for (const name of await readdir(o.diagnosticsDir).catch(() => [] as string[])) {
    if (!RUN_ID.test(name) || name === o.activeRunId) continue
    const dir = join(o.diagnosticsDir, name)
    const files = await readdir(dir).catch(() => null)
    if (!files) continue
    let newest = 0
    for (const f of files) newest = Math.max(newest, (await stat(join(dir, f)).catch(() => null))?.mtimeMs ?? Date.now())
    if (o.now - newest > RETAIN_MS) await rm(dir, { recursive: true, force: true })
  }
}
