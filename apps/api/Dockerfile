# Build from the repo root:  docker build -f apps/api/Dockerfile .
FROM node:24-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable && apt-get update && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /repo

FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/api/prisma apps/api/prisma
RUN pnpm install --frozen-lockfile --filter @rolelens/api...
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @rolelens/shared build && pnpm --filter @rolelens/api build

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build /repo /repo
WORKDIR /repo/apps/api
RUN mkdir -p /data/storage && chown -R node:node /data/storage
USER node
EXPOSE 4000
# Apply pending migrations, then start. Safe to run on every boot.
CMD ["sh", "-c", "node_modules/.bin/prisma migrate deploy && node dist/main.js"]
