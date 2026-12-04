# semaje meeting bot: Chromium (Playwright) + PulseAudio + ffmpeg + the bot server.
# Multi-arch (linux/amd64, linux/arm64). Port 3000, volume /data.
FROM node:24-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    NODE_ENV=production \
    PORT=3000 \
    SEMAJE_BOT_DATA_DIR=/data \
    SEMAJE_BOT_SILENT_MIC_WAV=/opt/semaje/silence.wav \
    SEMAJE_BOT_NO_SANDBOX=true \
    SEMAJE_EVAL_RESULTS_DIR=/data/eval-results

RUN apt-get update \
 && apt-get install -y --no-install-recommends pulseaudio pulseaudio-utils ffmpeg xvfb xauth tini ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
 && npx playwright install --with-deps --no-shell chromium \
 && rm -rf /var/lib/apt/lists/* /root/.npm /tmp/*

# 10 s of digital silence for Chromium's fake microphone (it loops).
RUN mkdir -p /opt/semaje \
 && ffmpeg -hide_banner -loglevel error -f lavfi -i anullsrc=r=48000:cl=mono -t 10 /opt/semaje/silence.wav

COPY src ./src
COPY scripts ./scripts
COPY eval ./eval
RUN mkdir -p /data && chown -R node:node /data

USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--", "/app/scripts/entrypoint.sh"]
