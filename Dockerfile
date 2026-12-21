# syntax=docker/dockerfile:1

# ─── Dependencies ─────────────────────────────────────────────

FROM oven/bun:1.2.22-alpine AS deps

WORKDIR /app

COPY package.json bun.lock ./

# Runtime deps only: playwright and the type packages are dev tooling.
RUN bun install --frozen-lockfile --production

# ─── Runtime ──────────────────────────────────────────────────

FROM oven/bun:1.2.22-alpine

ENV NODE_ENV=production
ENV PORT=3000

WORKDIR /app

COPY --from=deps --chown=bun:bun /app/node_modules ./node_modules
COPY --chown=bun:bun package.json tsconfig.json ./
COPY --chown=bun:bun src ./src

# Volume mount points; a missing one is created as root, unwritable by bun.
RUN mkdir -p data webhooks && chown bun:bun data webhooks

USER bun

EXPOSE 3000

# Bun bundles the HTML/React pages at startup, so there is no separate build step.
CMD ["bun", "src/server.ts"]
