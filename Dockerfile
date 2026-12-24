# syntax=docker/dockerfile:1

# Сборка: полный набор зависимостей, сборка core, server и web.
FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY packages/server/package.json packages/server/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm -r build

# Рантайм: только собранный код, медиапакет и зависимости.
# Каталог node_modules переносится из сборки целиком: better-sqlite3 уже собран,
# а workspace-ссылка @mafia/core валидна, потому что структура пакетов сохранена.
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    DB_PATH=/data/mafia.db \
    STATIC_DIR=/app/apps/web/dist \
    MEDIA_DIR=/app/media
WORKDIR /app

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/packages/core/package.json packages/core/package.json
COPY --from=build /app/packages/core/dist packages/core/dist
COPY --from=build /app/packages/server/package.json packages/server/package.json
COPY --from=build /app/packages/server/node_modules packages/server/node_modules
COPY --from=build /app/packages/server/dist packages/server/dist
COPY --from=build /app/apps/web/dist apps/web/dist
COPY media ./media
COPY tools/backup ./tools/backup

RUN mkdir -p /data && chown -R node:node /data /app
USER node
EXPOSE 3000

# Healthcheck без curl: Node уже есть в образе (§4.9, S-10).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "packages/server/dist/main.js"]
