#!/bin/sh
# Starts a user PulseAudio daemon with exactly the devices the bot needs (idempotent):
#   semaje_bot  null sink, default sink: Chromium plays call audio into it; ffmpeg records
#               semaje_bot.monitor.
#   semaje_mic  null sink whose monitor is the default source: a silent microphone.
# Used by the container entrypoint and by the Linux capture test in CI.
set -eu
: "${XDG_RUNTIME_DIR:=/tmp/runtime-$(id -u)}"
export XDG_RUNTIME_DIR
mkdir -p "$XDG_RUNTIME_DIR" && chmod 700 "$XDG_RUNTIME_DIR"

if ! pactl info >/dev/null 2>&1; then
  pulseaudio -n --daemonize=yes --exit-idle-time=-1 --disallow-exit=yes --log-target=stderr \
    -L module-native-protocol-unix
  i=0
  until pactl info >/dev/null 2>&1; do
    i=$((i + 1))
    [ "$i" -gt 100 ] && { echo "pulse-setup: PulseAudio did not start" >&2; exit 1; }
    sleep 0.1
  done
fi

pactl list short sinks | grep -q '\bsemaje_bot\b' || \
  pactl load-module module-null-sink sink_name=semaje_bot sink_properties=device.description=semaje_bot >/dev/null
pactl list short sinks | grep -q '\bsemaje_mic\b' || \
  pactl load-module module-null-sink sink_name=semaje_mic sink_properties=device.description=semaje_silent_mic >/dev/null
pactl set-default-sink semaje_bot
pactl set-default-source semaje_mic.monitor
echo "pulse-setup: default sink semaje_bot, default source semaje_mic.monitor (silent)"
