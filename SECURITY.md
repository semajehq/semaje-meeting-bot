# Security

Report vulnerabilities privately through GitHub's "Report a vulnerability" (Security tab) on
`semajehq/semaje-meeting-bot`. Do not open public issues for security problems.

What the bot protects and how:

- **Dispatch API**: every route except `/healthz` needs `Authorization: Bearer <SEMAJE_MEETING_BOT_SECRET>`,
  compared in constant time. The process refuses to start with a secret shorter than 32 characters.
- **Where the browser may go**: only meeting URLs that pass the contract's `parseMeetingUrl` (plus a
  bot-side refusal of explicit ports). Every top-level navigation outside
  `PROVIDER_NAVIGATION_HOSTS[provider]` is aborted; popups are closed.
- **Run tokens and secrets** never appear in logs; URLs are logged as origin + path only.
- **Google session** (`/data/profiles/google/storage-state.json`) grants access to the bot's Google
  account. Use a dedicated account, keep the volume private, file mode is 0600.
- **Chromium sandbox**: off by default in the image (`SEMAJE_BOT_NO_SANDBOX=true`) because it needs
  unprivileged user namespaces that stock Docker blocks for non-root users. Mitigations: non-root
  user, navigation confined to provider hosts, the volume holds only bot data. To enable it, run the
  container with a seccomp profile that allows user namespaces (Playwright's `seccomp_profile.json`)
  and set `SEMAJE_BOT_NO_SANDBOX=false`.
- **No detection evasion**: no stealth plugins, no fingerprint spoofing, no CAPTCHA solving. A
  provider bot check ends the run as `provider_blocked`.
