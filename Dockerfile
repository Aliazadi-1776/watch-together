ARG NODE_IMAGE=node:24-bookworm-slim
ARG WATCH_TRANSCODE=1
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json
RUN --mount=type=cache,id=watch-npm,target=/root/.npm \
    npm ci --prefer-offline --fetch-retries=4 --no-audit --no-fund --ignore-scripts || \
    npm ci --prefer-offline --no-audit --no-fund --ignore-scripts
COPY backend/ backend/
COPY frontend/ frontend/
RUN --mount=type=cache,id=watch-npm,target=/root/.npm \
    npm run build && npm prune --omit=dev --offline --no-audit --no-fund --ignore-scripts

FROM ${NODE_IMAGE} AS media-0

FROM media-0 AS media-1
ARG TARGETARCH
RUN --mount=type=cache,id=watch-bookworm-lists-${TARGETARCH},target=/var/lib/apt/lists,sharing=locked \
    --mount=type=cache,id=watch-bookworm-packages-${TARGETARCH},target=/var/cache/apt,sharing=locked \
    if command -v ffmpeg >/dev/null && command -v ffprobe >/dev/null; then exit 0; fi; \
    timeout -k 15s 15m sh -ec 'apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=25 -o APT::Update::Error-Mode=any update && \
        apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=25 install -y --no-install-recommends ffmpeg ca-certificates'

FROM media-${WATCH_TRANSCODE}
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3407 WATCH_SQLITE_FILE=/data/watch.sqlite WATCH_HISTORY_DIR=/data
RUN install -d -o node -g node -m 0700 /data
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/backend/dist ./backend/dist
COPY backend/migrations ./backend/migrations
COPY backend/package.json ./backend/package.json
COPY --from=build /app/frontend/dist ./frontend/dist
USER node
EXPOSE 3407
CMD ["node", "/app/backend/dist/main.js"]
