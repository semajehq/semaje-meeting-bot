#!/bin/sh
# Container entrypoint (run under tini): PulseAudio + null sink, Xvfb for a normal headed
# Chromium, then the bot server. Chromium runs headed (not hidden): semaje never disguises
# the bot; headed mode is simply the plain browser.
set -eu
export XDG_RUNTIME_DIR="/tmp/runtime-$(id -u)"
/app/scripts/pulse-setup.sh

# The image ships the full Chromium only (no headless shell), so it always runs headed on Xvfb.
Xvfb :99 -screen 0 1280x800x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &
export DISPLAY=:99
export SEMAJE_BOT_HEADLESS=false

# node directly (not npm) so SIGTERM reaches the server and the active run is finished cleanly.
exec node --import tsx /app/src/main.ts
