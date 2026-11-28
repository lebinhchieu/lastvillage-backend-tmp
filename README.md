# Last Village backend

A small Fastify + TypeScript JSON API (contract: `api.md` in the squad goal folder). Node 24 or newer.

## Run and test

```bash
cd backend
npm ci                 # install the pinned packages (see .nvmrc: Node 24)
npm run dev            # starts src/main.ts on PORT (default 3000), restarts on change
npm run build && node dist/main.js   # production start (after build)
npm run typecheck      # tsc --noEmit, strict: this is the lint gate
npm test               # vitest run (all tests)
npx vitest run test/e2e.test.ts   # one test file
npm run build          # compiles src/ to dist/
```

Tests build the app through `buildApp(deps)` with a fake Clock and a fixed Random, call it with
`app.inject`, and never open a port or wait for real time. The one exception is `test/e2e.test.ts`: it
runs the whole story on a real SQLite temp file with the real clock (still through `inject`, no port).

## Environment variables

Every value is read once by `loadConfig` in `src/platform/config.ts`. A bad value stops the start
with a message that names the variable. No secret is stored in the repo.

| Variable | Default | Meaning |
|---|---|---|
| `NODE_ENV` | `development` | `production` hides `/docs` unless `ENABLE_DOCS` is on |
| `PORT` | `3000` | TCP port |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent` |
| `DATABASE_PATH` | `./data/lastvil.db` | SQLite file; its folder is created if missing, migrations run at start |
| `TRUST_PROXY_HOPS` | `0` | Number of reverse proxies to trust for the client IP. `0` ignores `X-Forwarded-For`. **Set it to the real hop count behind a proxy**: the IP rate limits (R3, R5) key on `request.ip`, so with `0` behind a proxy every player shares the proxy's IP |
| `ENABLE_DOCS` | `false` | `true` or `1` serves `/docs` and `/docs/json` in production |
| `MIN_CLIENT_VERSION` | `0.0.0` | Oldest `X-Client-Version` that is served (`MAJOR.MINOR.PATCH`) |
| `BODY_LIMIT_BYTES` | `1048576` | Largest request body; over it gives 413 |
| `SAVE_BLOB_MAX_BYTES` | `262144` | Largest Cloud Save blob in UTF-8 bytes (R7) |
| `APPLE_CLIENT_IDS` | empty | Comma-separated Apple client ids (the app bundle id) accepted as `aud`. Empty: Apple sign-in answers 503 `apple_unavailable` until OP-5 gives the id |
| `LIMIT_TIME_PER_MIN` | `60` | R2 per IP per minute |
| `LIMIT_GUESTS_PER_MIN` | `10` | R3 per IP per minute |
| `LIMIT_GUESTS_PER_HOUR` | `300` | R3 per IP per hour |
| `LIMIT_REDEEM_FAILED_PER_MIN` | `5` | R5 failed redeems per IP per minute |
| `LIMIT_REDEEM_FAILED_PER_HOUR` | `30` | R5 failed redeems per IP per hour |
| `LIMIT_REDEEM_ALL_PER_MIN` | `60` | R5 all attempts per IP per minute |
| `LIMIT_LINK_CODE_PER_HOUR` | `5` | R4 per account per hour |
| `LIMIT_SAVE_PER_MIN` | `30` | R6 and R7 together, per account per minute |
| `LIMIT_ACCOUNT_DELETE_PER_HOUR` | `3` | R8 per account per hour |
| `LIMIT_PROFILE_PER_MIN` | `30` | R11 and R12 together, per account per minute |
| `LIMIT_APPLE_PER_MIN` | `10` | R9 per IP per minute (own bucket, not shared with R3) |
| `LIMIT_APPLE_PER_HOUR` | `300` | R9 per IP per hour |
| `LIMIT_APPLE_LINK_PER_HOUR` | `5` | R10 per account per hour |

Tests lower these to small numbers; nothing waits for a real minute.

## Run in Docker

One container, one instance only (rate-limit counters are in memory). The SQLite file lives in the
named volume `lastvil-backend-data`, mounted at `/data`.

```bash
docker compose up -d --build --wait     # build the image, start, wait until healthy
bash scripts/smoke.sh http://localhost:3000
docker compose down                     # stop; the volume (and your data) stays. Never add -v.
```

- `compose.yaml` builds from this repo. `compose.registry.yaml` is the same file without `build:`,
  for an image from a registry (`BACKEND_IMAGE` names it).
- Every variable in the table above can be set in the environment or an `.env` file next to the compose
  file; unset ones use the server's own default. `HOST_PORT` (default 3000) is the published port.
  `PORT` and `DATABASE_PATH` are fixed inside the image. Set `TRUST_PROXY_HOPS` to the real proxy count.
- `scripts/smoke.sh <base-url>` needs only `curl`: health, time, guest, save write and read, delete, and
  (when you pass the server's `MIN_CLIENT_VERSION`, above `0.0.0`, in its environment) the 426 check.
- The image runs as the `node` user, has no Python or compiler (better-sqlite3 ships a prebuilt binary,
  so installs use `--ignore-scripts`), and has a `HEALTHCHECK` on `/health`.

## Order of checks on every route

1. Request id (`X-Request-Id` echoed, or made; it is in every error body).
2. Version check: missing or unparsable `X-Client-Version` gives 400, below `MIN_CLIENT_VERSION` gives 426.
   Exempt: `/health`, `/v1/time`, `/docs*`. An old client without a token gets 426, not 401.
3. IP rate limit (429).
4. Auth (401).
5. Per-account rate limit (429, runs in `preValidation`, after auth).
6. Body validation (400).

Exception: a body that is too large (413) or malformed JSON (400) fails while the body is read, before
the auth hook, so an unauthenticated oversize body gets 413, not 401.

## Rate limits in code

`makeLimiter(app, rules, key?)` in `src/plugins/rateLimit.ts` returns one route hook. Several rules
(for example 10 per minute and 300 per hour) are checked in one hook. Build it once and give the same
hook to every route that shares a bucket (R6 and R7). The default key is `request.ip`; per-account
limits pass an account key and use the hook as `preValidation`. The counters are in memory: one server
instance in v1. The limiter store uses real time, so tests use small `max` values instead of waiting.

## Errors

Every non-2xx answer has the S1 shape (`code`, `message`, `requestId`, plus `retryAfterSec` on 429 and the
revision fields on 409). Services throw `AppError` (or `StorageError` for 503); `src/plugins/errorHandler.ts`
is the only place that turns an error into a response. No stack, SQL or path leaves the server.

## Logs

One line per request event: IP, method, route (no query string), status, time and request id. The
`authorization` header is redacted and no body, token, account id or Link Code is logged.

## Docs

`/docs` (UI) and `/docs/json` (OpenAPI 3) come from the route schemas. They are off when
`NODE_ENV=production` unless `ENABLE_DOCS=true`.

## Deploy notes

Order: `npm ci`, `npm run build`, set the env vars above (at least `MIN_CLIENT_VERSION`, `DATABASE_PATH`,
`TRUST_PROXY_HOPS`), start `node dist/main.js` (migrations run at start), then check `GET /health` and
`GET /v1/time`. Rollback: restore the previous build; back up the SQLite file before each migration.
TLS ends at the reverse proxy. Run one instance only: rate-limit counters are in memory (contract S5).
`SIGTERM` and `SIGINT` close the app and the database, then exit 0.

Sign in with Apple (R9, R10, contract revision 4), in this order:

1. Back up the SQLite file first. Migration `0002` (profiles, Apple identities, player numbers) runs at start.
2. Deploy and start the new build. Until `APPLE_CLIENT_IDS` is set, R9 and R10 answer 503 `apple_unavailable`;
   R11 and R12 work.
3. When the Apple account exists (OP-5), set `APPLE_CLIENT_IDS` to the app bundle id (comma list for more
   than one) and restart. The server fetches Apple's keys from `https://appleid.apple.com/auth/keys` itself:
   it needs outbound HTTPS to that host.
4. After deploy check: `GET /health`; `POST /v1/guests` then `GET /v1/profile` returns a `playerId`;
   `POST /v1/auth/apple` with a junk token gives 403 (503 while `APPLE_CLIENT_IDS` is empty);
   `DELETE /v1/account` gives 200.

**Rollback needs the database too.** Restoring only the old code is not enough: the old `DELETE /v1/account`
does not know the new tables and fails on the foreign key for any account that has a profile. Restore the
pre-deploy database file (step 1), or roll forward.

## Data erasure (I7)

Deleting a Cloud Account (`DELETE /v1/account`) removes its rows from every table in one transaction, and
the database runs with `secure_delete=ON`, so the freed bytes in the file are zeroed. This is row-level
erasure. **Backups and hosting-provider copies are out of scope**: the PO decides how long they are kept.
Request logs hold no account id, token or Link Code (contract S4); they keep the IP for 14 days.
