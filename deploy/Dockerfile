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

COPY server/package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist-v2 ./dist-v2
COPY server/public ./public

RUN mkdir -p /app/data/cache /srv/music && chown -R mwl:mwl /app/data
USER mwl

EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist-v2/src/index.js"]
