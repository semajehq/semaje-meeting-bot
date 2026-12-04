#!/bin/sh
# Runs a one-off command (live eval, audio self-test) in its OWN container with its own
# PulseAudio daemon and Xvfb, so it can never share the audio sink of a bot that is serving runs:
#   docker compose run --rm --no-deps --entrypoint /app/scripts/isolated.sh meeting-bot npm run eval:live
set -eu
export XDG_RUNTIME_DIR="/tmp/runtime-$(id -u)"
/app/scripts/pulse-setup.sh
Xvfb :99 -screen 0 1280x800x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &
export DISPLAY=:99
export SEMAJE_BOT_HEADLESS=false
exec "$@"
