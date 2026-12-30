FROM node:24-slim AS builder
WORKDIR /app

COPY server/package*.json ./
RUN npm ci

COPY server/tsconfig.json ./
COPY server/src ./src
COPY server/scripts ./scripts
RUN npm run build:v2

FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

RUN groupmod -n mwl node && usermod -l mwl -d /nonexistent -s /usr/sbin/nologin node

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 ffmpeg ca-certificates curl \
  && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
  && chmod 0755 /usr/local/bin/yt-dlp \
  && yt-dlp --version \
  && if yt-dlp --help | grep -q -- '--js-runtimes'; then echo '--js-runtimes node' > /etc/yt-dlp.conf; fi \
  && rm -rf /var/lib/apt/lists/*

COPY server/package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist-v2 ./dist-v2
COPY server/public ./public

RUN mkdir -p /app/data/cache /srv/music /srv/imports && chown -R mwl:mwl /app/data /srv/imports
USER mwl

EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist-v2/src/index.js"]
