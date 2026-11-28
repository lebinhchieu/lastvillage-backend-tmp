# Last Village backend. One instance only: rate-limit counters live in memory.
# better-sqlite3 ships a prebuilt Linux binary, so every install uses --ignore-scripts
# (npm's default `node-gyp rebuild` would need Python and a compiler, and no stage has either).

# Stage 1: compile src/ to dist/ (needs the dev dependencies).
FROM node:24-bookworm-slim AS build
ENV NPM_CONFIG_UPDATE_NOTIFIER=false
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# Stage 2: production dependencies only.
FROM node:24-bookworm-slim AS deps
ENV NPM_CONFIG_UPDATE_NOTIFIER=false
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

# Stage 3: runtime. Only dist, node_modules and package.json ("type":"module" lives there);
# no sources, tests, .git or .env. Runs as the built-in unprivileged `node` user (uid 1000).
FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    DATABASE_PATH=/data/lastvil.db
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
# Made here so a new named volume inherits the node user as owner (a bind mount does not).
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 3000
# No curl in the slim image: a node one-liner. /health skips the version check and rate limit.
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# Exec form: node is PID 1 and receives SIGTERM itself (main.ts closes the app, then exits 0).
CMD ["node", "dist/main.js"]
