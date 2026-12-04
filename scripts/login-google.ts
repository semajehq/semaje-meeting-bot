// Signs the bot's dedicated Google account in ONCE on the operator's machine and exports a
// portable session (Playwright storage state) for the container.
//
//   npm run login:google                 # uses Playwright's Chromium (npx playwright install chromium)
//   npm run login:google -- --browser "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
//   npm run login:google -- --out ~/.semaje/google-profile   (default; outside any checkout)
//
// The browser is launched as a normal, non-automated window (no Playwright control while you
// type your password); the script only attaches over the DevTools port afterwards to export the
// cookies. Result: <out>/storage-state.json. Copy it into the bot's volume at
// /data/profiles/google/storage-state.json (see README "Google Meet sign-in").
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { resolve, join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { chromium } from 'playwright'
import { googleSignedIn, saveStorageState, storageStatePath } from '../src/browser/google-profile.ts'

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)) }).on('error', rej)
  })
}

const out = resolve(arg('out') ?? join(homedir(), '.semaje', 'google-profile'))
const userDataDir = join(out, 'chromium-user-data')
const browserPath = arg('browser') ?? chromium.executablePath()
if (!existsSync(browserPath)) {
  console.error(`No browser at ${browserPath}. Run \`npx playwright install chromium\` or pass --browser <path to Chrome/Chromium>.`)
  process.exit(1)
}
await mkdir(userDataDir, { recursive: true })
const port = await freePort()
const child = spawn(browserPath, [
  `--user-data-dir=${userDataDir}`,
  `--remote-debugging-port=${port}`,
  '--remote-debugging-address=127.0.0.1',
  '--no-first-run',
  '--no-default-browser-check',
  'https://accounts.google.com/',
], { stdio: 'ignore', detached: false })

console.log(`
A browser window opened at accounts.google.com.
  1. Sign in with the bot's DEDICATED Google account (not a personal one).
     Name that account after the bot (e.g. "semaje notetaker"): Meet shows the account name.
  2. Optionally open https://meet.google.com once to confirm you are signed in.
  3. Come back here and press Enter. Leave the browser window open until this script finishes.
`)
const rl = createInterface({ input: process.stdin, output: process.stdout })
await rl.question('Press Enter when signed in... ')
rl.close()

const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
const state = await browser.contexts()[0].storageState()
await saveStorageState(out, state)
await browser.close().catch(() => undefined)
child.kill()

if (!googleSignedIn(out)) {
  console.error(`\nNo Google sign-in cookies found in ${storageStatePath(out)}. Did the sign-in finish? Run the script again.`)
  process.exit(1)
}
console.log(`
Signed in. Session written to ${storageStatePath(out)} (it is a secret: it grants access to that Google account).

Copy it into the meeting bot volume:
  docker compose cp ${storageStatePath(out)} meeting-bot:/data/profiles/google/storage-state.json
  docker compose exec -u root meeting-bot chown node:node /data/profiles/google/storage-state.json

Then GET /v1/status (or the semaje Meetings page) shows googleSignedIn: true.
The bot refreshes this file after every Meet run. Delete ${out} from this machine when done.
`)
