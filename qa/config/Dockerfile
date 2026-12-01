FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ git ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund && npm rebuild better-sqlite3
COPY tsconfig.json ./
COPY main ./main
COPY shared ./shared
COPY scripts/copy-runtime-assets.cjs ./scripts/copy-runtime-assets.cjs
RUN npx tsc && node scripts/copy-runtime-assets.cjs && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:22-bookworm-slim
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./package.json
COPY tests/e2e-server.cjs tests/e2e-urls.cjs ./tests/
COPY tests/fixtures/synthetic-flat-rate-pack.json ./tests/fixtures/
COPY tests/fixtures/legacy-tax-packs/official-india.json ./tests/fixtures/legacy-tax-packs/
COPY qa/scripts/container-boundary.cjs qa/scripts/container-health.cjs qa/scripts/container-smoke.cjs qa/scripts/mock-printer.cjs ./qa/scripts/
COPY frontend/out ./frontend/out
RUN mkdir -p /qa/runtime /qa/logs && chown -R 10001:10001 /qa
USER 10001:10001
ENV NODE_ENV=test FLO_QA_MODE=1
CMD ["node", "tests/e2e-server.cjs"]
