import { existsSync, readFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * The Google profile is a Playwright storage-state file (cookies + localStorage) in the profile
 * directory, not a raw Chromium user-data-dir. Chromium encrypts cookies with an OS-specific key
 * (macOS Keychain, Windows DPAPI, Linux "basic"), so a profile directory created on the
 * operator's laptop cannot be decrypted inside the Linux container. Storage state is portable.
 */
export const STORAGE_STATE_FILE = 'storage-state.json'

/** Google auth cookies that only exist for a signed-in account. */
const AUTH_COOKIES = new Set(['SID', '__Secure-1PSID', '__Secure-3PSID'])

export function storageStatePath(profileDir: string): string {
  return join(profileDir, STORAGE_STATE_FILE)
}

interface Cookie { name: string, domain: string, expires?: number }

/** True when the profile holds an unexpired Google auth cookie. */
export function googleSignedIn(profileDir: string, nowMs = Date.now()): boolean {
  const file = storageStatePath(profileDir)
  if (!existsSync(file)) return false
  try {
    const state = JSON.parse(readFileSync(file, 'utf8')) as { cookies?: Cookie[] }
    return (state.cookies ?? []).some(c =>
      AUTH_COOKIES.has(c.name)
      && (c.domain === '.google.com' || c.domain === 'google.com')
      && (c.expires === undefined || c.expires === -1 || c.expires * 1000 > nowMs))
  } catch {
    return false
  }
}

/** Atomic write so a crash mid-save never leaves a truncated profile. */
export async function saveStorageState(profileDir: string, state: unknown): Promise<void> {
  const file = storageStatePath(profileDir)
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify(state), { mode: 0o600 })
  await rename(tmp, file)
}
