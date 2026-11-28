# Deploy the server with Dockhand

One container, one instance only (the rate-limit counters are in memory: never run two copies).
**[Dockhand]** marks a step only the person who runs Dockhand can do, on its screens. Dockhand's exact
labels are not known to this file: where it says "the add-stack button", look for the closest name, and
report any difference so this file can be corrected. Shell commands were run in Debian (WSL) with Docker 29
unless marked "not run".

## 1. What you need

- **[Dockhand]** The Dockhand environment on the target host (linux, amd64, Docker 29) and a login to it.
- The address players will use (a DNS name over HTTPS). TLS ends at the proxy; the container speaks plain HTTP.
- Read access to the backend repo `lebinhchieu/lastvillage-backend-tmp` (Route A) or a registry (Route B).
- Ask the teammate who set up the openresty proxy: its host, what it points at (container name, or
  `host:port`), and whether the container must join a Docker network the proxy shares. If it must, a
  `networks:` block is added to the compose file after the answer; do not guess one.
- A folder on the host for database backups, outside Docker (for example `/srv/backups`).

## 2. Choose a route

| | Route A: build on the host | Route B: build on a PC, push to a registry |
|---|---|---|
| Stack file | `compose.yaml` (has `build:`) | `compose.registry.yaml` (image only) |
| Needs | Dockhand can build a stack from a Git repo | a registry that Dockhand can pull from |
| Use it when | Dockhand has a Git-stack feature that builds | Dockhand cannot build, or the host is slow |

**Route A. [Dockhand]** Add a stack from Git: the repository URL, branch `main`, compose file
`compose.yaml`, a name such as `lastvil-backend`. Add the variables of part 3 in the stack's environment
section, then deploy. Private repo: give Dockhand a credential (a read-only deploy key or token) in its
Git or credentials screen.

**Route B. PC step** (WSL or Git Bash; in PowerShell set `$env:BACKEND_IMAGE='...'` first). `login` and `push` are
not run: they need a registry account.
```
BACKEND_IMAGE=ghcr.io/<owner>/lastvil-backend:1.0.0 docker compose build
docker login ghcr.io          # a token with package write access
docker push ghcr.io/<owner>/lastvil-backend:1.0.0
```
Use a version tag every time, never only `latest` (part 6 needs it). The host is amd64 and so is the default
build on this PC, so no `--platform` is needed (on an ARM PC use `docker buildx build --platform linux/amd64`;
that build was run and gave `amd64 linux`). Then **[Dockhand]** add a stack with the contents of
`compose.registry.yaml` and set `BACKEND_IMAGE` to the tag you pushed. GHCR is one option: it works if the
package is public or Dockhand has a `ghcr.io` login. Look in Dockhand's registry settings for existing
logins; if there is none, add one or ask the teammate.

## 3. Environment variables (set in the stack, **[Dockhand]**)

Unset means the default. Only the first five matter at first.

| Variable | Default | What to do |
|---|---|---|
| `TRUST_PROXY_HOPS` | `0` | Number of proxies in front. Example: a player at `203.0.113.7` reaches openresty at `172.18.0.2`, which sends the request on. With `0` the server sees `172.18.0.2` for every player (they share one rate limit); with `1` it reads `203.0.113.7` from the `X-Forwarded-For` header, so openresty must send that header. Too high is unsafe: if players can reach `HOST_PORT` directly, a forged header dodges the limits, so only the proxy should reach that port. Check after start (part 5) |
| `MIN_CLIENT_VERSION` | `0.0.0` | Oldest game version served; older gets 426 "update required". Leave `0.0.0` until you must force an update |
| `APPLE_CLIENT_IDS` | empty | The app's bundle id once the Apple account exists (comma list for several). Empty: Apple sign-in answers 503, the rest works. Needs outbound HTTPS to `appleid.apple.com` |
| `HOST_PORT` | `3000` | Port published on the host. If the proxy reaches the container by host port, this is that port |
| `BACKEND_IMAGE` | `lastvil-backend:local` | Route B only: the image tag from part 2 |
| `ENABLE_DOCS` | `false` | `true` serves `/docs`. Leave it off in production |
| `LOG_LEVEL` | `info` | Leave default (`debug` only while hunting a problem) |
| `BODY_LIMIT_BYTES`, `SAVE_BLOB_MAX_BYTES` | server default | Leave default |
| `LIMIT_TIME_PER_MIN`, `LIMIT_GUESTS_PER_MIN`, `LIMIT_GUESTS_PER_HOUR`, `LIMIT_REDEEM_FAILED_PER_MIN`, `LIMIT_REDEEM_FAILED_PER_HOUR`, `LIMIT_REDEEM_ALL_PER_MIN`, `LIMIT_LINK_CODE_PER_HOUR`, `LIMIT_SAVE_PER_MIN`, `LIMIT_ACCOUNT_DELETE_PER_HOUR`, `LIMIT_PROFILE_PER_MIN`, `LIMIT_APPLE_PER_MIN`, `LIMIT_APPLE_PER_HOUR`, `LIMIT_APPLE_LINK_PER_HOUR` | server default | Leave default (rate limits per IP or per account) |
| `NODE_ENV`, `PORT`, `DATABASE_PATH` | fixed | Leave: the compose file and image set them (`production`, `3000`, `/data/lastvil.db`) |

## 4. The volume and backups

The database is one SQLite file in the named volume `lastvil-backend-data` (mounted at `/data`). Keep it a
named volume, not a host folder. Never delete the volume (avoid any stack option that deletes volumes).
**Back up before every release, and always before the first deploy that adds sign-in with Apple (R9-R12).**
Skip it on the very first deploy: the volume does not exist yet (do not create it with the commands below).
The copy is safe only while the container is stopped. **[Dockhand]** stop the stack (on the stack's page), then on the host:
```
mkdir -p /srv/backups
docker run --rm -v lastvil-backend-data:/data:ro -v /srv/backups:/backup busybox \
  cp /data/lastvil.db /backup/lastvil-$(date +%F-%H%M).db
```
A `lastvil.db-journal` next to it means the container did not stop cleanly: copy it too. Then start the stack.
Restore is the same copy the other way, with the stack stopped (everything saved after the backup is lost):
```
docker run --rm -v lastvil-backend-data:/data -v /srv/backups:/backup:ro busybox \
  sh -c 'cp /backup/lastvil-<stamp>.db /data/lastvil.db && rm -f /data/lastvil.db-journal && chown 1000:1000 /data/lastvil.db'
```
Both were run (with another backup folder): after the restore a deleted account's save was readable again.
The image has no `sqlite3` tool.

## 5. After start

**[Dockhand]** The container must show healthy. Then, from any machine with `curl` and a clone of the repo:
`bash scripts/smoke.sh https://<your address>` (or `http://<host>:<HOST_PORT>`). It prints one line per check
and ends `SMOKE OK`. Put `MIN_CLIENT_VERSION=<the server's value>` before the command to run the 426 check;
otherwise that line says `SKIP`.

| Failing line | Meaning |
|---|---|
| `GET /health`, `GET /v1/time` | Container down, or the proxy does not reach it: check the logs, `HOST_PORT`, the proxy upstream |
| `POST /v1/guests` with 429 | Rate limit hit (10 a minute per IP): wait a minute, run again. If it keeps happening, check `TRUST_PROXY_HOPS` below |
| `POST /v1/guests` or the save lines, other | Database problem: read the container log, check `/data` is the volume |
| `deleted guest's token now gets 401` | The delete did not work: send the container log to whoever maintains the server |
| `old X-Client-Version ... 426` | `MIN_CLIENT_VERSION` differs between the server and the command, or the stack was not redeployed |

Check the proxy setting: make one request through the real address, then read the `remoteAddress` of that line in
the container log (`docker logs lastvil-backend`). It must be the player's address, not an address like `172.x`
for every line (set `TRUST_PROXY_HOPS` to the proxy count, and make sure the proxy sends `X-Forwarded-For`). In a test, `1` with a forwarded header logged `203.0.113.7`
and `0` logged the Docker address. Logs rotate at 10 MB x 3 files and hold client IPs; keeping them 14 days is
your decision.

## 6. Update and roll back

- **Update.** Back up (part 4). Route A: **[Dockhand]** redeploy the stack, with its pull and rebuild
  choice switched on if it has one (a plain restart reuses the old image: check the image's created time).
  Route B: push a new version tag, set `BACKEND_IMAGE` to it, redeploy. Run the smoke script.
- **Roll back the code.** Route B: set `BACKEND_IMAGE` to the previous tag and redeploy. Route A: point the
  stack at the previous commit, or at a tag made for each release, and redeploy.
- **Rolling back the account and Apple routes (R9-R12) needs a database restore.** The old code fails on
  delete-account for any account that has a profile: restore the database copy made before the release
  (part 4), or roll forward.

## 7. One instance only

Do not scale the stack or start a second copy, here or on another host: the rate limits would split and the
database file must have one writer. The compose file sets a fixed container name to stop an accidental copy.
