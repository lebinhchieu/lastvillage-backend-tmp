# API contract v1: Last Village backend <-> Unity client

_Clarifications 2026-11-01 after QA whitebox review (no route, field or code changed): R5 malformed code, R7 empty blob and byte cap, R6/R7 shared bucket, request checks run in the order version, IP limit, auth, account limit, validation._

_Revision 4 (2026-11-02, scope `accountbe`, Tech Lead `lastvil-tech-accountbe`, QA whitebox reviewed): additive. New routes R9-R12 (Sign in with Apple, profile), new codes `apple_token_invalid`, `apple_identity_in_use`, `account_already_linked`, `apple_unavailable`, S4 replaced, S5 rows, S8 added, R8 text extended. R1-R8 bodies and codes unchanged. Agreed with scope `login` through the goal Manager (GOAL-3c)._

**Status: DRAFT 3 (2026-11-01), Tech Lead (draft 3: R8 hard delete, S4 log rule, PO decision 03). Shape follows `scopes/backend/architecture.md`; the Architect accepted every point below (ANSWER 03). The BA answered and applied gaps (ANSWER 03). Pending: PO approval at CP1. Nothing is built on this until the PO approves.**

**What it is:** a small HTTPS JSON API. A player gets a guest Cloud Account with no sign-up, can keep one Cloud Save in the cloud, can attach a new device with a Link Code, and can read the server's time. The game stays fully playable offline (spec v1.8). Words (Cloud Account, Guest, Link Code, Revision, Cloud Save) are the Architect's, `architecture.md` section 10.

Owner: backend Tech Lead. Agreed by (GOAL-3a): Architect (shape), BA (player rules). The `online` scope has no Tech Lead yet, so its contract owner is the goal Manager until one exists. Change this file only by a new revision, never by chat.

## 1. Conventions

| Topic | Rule |
|---|---|
| Base path | `/v1`. Only additive changes inside v1 (new optional request field, new response field, new route). Anything else is `/v2`; v1 stays served until the PO retires it. |
| Transport | HTTPS only in production (TLS ends at the reverse proxy). `Content-Type: application/json; charset=utf-8` both ways. |
| Unknown fields | The server ignores unknown request fields. The client ignores unknown response fields. |
| Time | Every time is epoch **milliseconds** (UTC) as a JSON number; field names end in `Ms`. |
| Client-friendly JSON | Written for Unity `JsonUtility`: flat objects, fixed fields, no top-level arrays, no dictionaries, no null. A missing value is `""`, `0` or `false`, plus a flag where the difference matters (`hasSave`). Epoch ms is read as `long`. |
| Client headers | `X-Client-Version: <semver>` on every request (S6). `X-Request-Id: <uuid>` optional; echoed back, the server makes one if absent; it is in every error body. |
| Auth | `Authorization: Bearer <token>` on routes marked **auth**. |

Unity time mapping: UTC ticks = `621355968000000000 + serverTimeMs * 10000` (that constant is `DateTime.UnixEpoch.Ticks`). How a server time replaces the device clock in `SaveData.LastSeenUtcTicks` is for the `online` scope.

## 2. Routes

| # | Method and path | Auth | Purpose |
|---|---|---|---|
| R1 | `GET /health` | no | Liveness for ops. Not versioned. `{ "status": "ok" }`. |
| R2 | `GET /v1/time` | no | Server time. |
| R3 | `POST /v1/guests` | no | Create a Guest (a Cloud Account and its first device token). |
| R4 | `POST /v1/link-codes` | auth | Make a Link Code on a device that already has the account. |
| R5 | `POST /v1/link-codes/redeem` | no | Redeem a Link Code on another device. |
| R6 | `GET /v1/save` | auth | Read the Cloud Save. |
| R7 | `PUT /v1/save` | auth | Write the Cloud Save (compare-and-swap on revision). |
| R8 | `DELETE /v1/account` | auth | Delete the Cloud Account (app-store rule). |
| R9 | `POST /v1/auth/apple` | no | Sign in with an Apple identity token: get a device token for the Cloud Account that owns this Apple identity, or create one. |
| R10 | `POST /v1/account/apple` | auth | Link an Apple identity to the caller's Cloud Account (the Guest upgrade). |
| R11 | `GET /v1/profile` | auth | Read the profile. |
| R12 | `PUT /v1/profile` | auth | Change the display name. |

Every 2xx body of R2-R7 and R9-R12 contains `serverTimeMs`, except R8. Error bodies do not.

### R2 `GET /v1/time`
Response 200: `{ "serverTimeMs": 1793600000000 }`. The HTTP `Date` header has 1-second resolution, so the body is the time source. Exempt from the 426 check (S6).

### R3 `POST /v1/guests`
Request: `{}`.
Response 201:
```json
{ "accountId": "uuid", "token": "opaque", "revision": 0, "serverTimeMs": 0 }
```
- The token is 32 random bytes, base64url, shown **once**; the server keeps only its SHA-256. It has no expiry. It stops working only when the account is deleted (R8). The client stores it next to its local save and never shows it.
- No `installId`: a guest holds the account by holding the token. If the reply is lost, the client simply calls again; the first account was never used and is an empty orphan (purged by a later cleanup job, never visible to players).
- A client that loses its token (reinstall, wiped data) makes a new Guest. Without a Link Code made earlier, the old Cloud Account cannot be reached (Architect I5a).

### R4 `POST /v1/link-codes` (auth)
Request: `{}`. Response 200: `{ "code": "7K3M-9QXD", "expiresAtMs": 0, "serverTimeMs": 0 }`
- 8 characters of Crockford base32 (`0-9 A-Z` without `I L O U`), shown as `XXXX-XXXX`; 40 bits from a CSPRNG. On input, case and dashes are ignored, `I` and `L` read as `1`, `O` as `0`.
- Life 10 minutes. Single use. Making a new code **ends the account's earlier unused code** (only the code on screen works); ending the old code and inserting the new one happen in one transaction, so two quick requests never leave two live codes.
- Stored as SHA-256 only. The plain code is returned once.

### R5 `POST /v1/link-codes/redeem`
No token is needed: the device may be brand new.

Request: `{ "code": "7K3M-9QXD" }`
Response 200:
```json
{ "accountId": "uuid", "token": "opaque", "hasSave": true, "revision": 7, "serverTimeMs": 0 }
```
- In one transaction: spend the code (`used_at` set where unused and not expired), create a **new device token bound to the code's account**. Devices already on that account keep working (many tokens per account; S2 settles concurrent writes).
- Unknown, expired and already-used codes all give the **same** answer: 404 `link_code_invalid`. No hint which. A malformed code (wrong length or characters) gives the same 404 and counts as a failed try; only a missing or non-string `code`, or a string over 64 characters, gives 400 `invalid_request`. Same answer means same status, `code` and `message`; `requestId` differs. A code is valid while `now < expiresAtMs`.
- The server does not touch the save. The client then calls R6 and, if its local progress differs, shows the conflict dialog. The device's old Guest account stays orphaned on the server.

### R6 `GET /v1/save` (auth)
Response 200:
```json
{ "hasSave": true, "revision": 7, "clientSaveVersion": 1, "blob": "<string>",
  "updatedAtMs": 0, "serverTimeMs": 0 }
```
No save yet: `hasSave:false, revision:0, clientSaveVersion:0, blob:"", updatedAtMs:0`. Never 404 (404 stays for an unknown route).

### R7 `PUT /v1/save` (auth)
Request:
```json
{ "writeId": "uuid", "baseRevision": 7, "clientSaveVersion": 1, "blob": "<string>" }
```
Response 200: `{ "revision": 8, "updatedAtMs": 0, "serverTimeMs": 0 }`
- **Blob is opaque**: a UTF-8 string, at most **262144 bytes**; over: 413 `payload_too_large` (the route's body limit is set above the cap, so the byte check on the field decides). The server never parses, decrypts or validates it. It is client-trusted (spec 6.6: a player who edits the save only cheats themselves).
- `clientSaveVersion` mirrors `SaveData.Version` in plain text, so a client can refuse a Cloud Save newer than its code without opening the blob. The server stores it and checks only that it is an integer >= 1.
- `writeId` is a new UUID for each upload attempt, reused only when the client retries the same attempt.
- `blob` must not be empty (400 `invalid_request`); the size cap counts UTF-8 bytes, not characters. R6 and R7 share one rate-limit bucket per account.
- Revision rule: S2.

### R8 `DELETE /v1/account` (auth)
Deletes the Cloud Account completely (PO decision, 2026-11-01): a **hard delete in one transaction** of the account row, all its device credentials (tokens), its Link Codes and its Cloud Save blob. No soft-delete flag, no tombstone, no "deleted_at". Nothing is kept that points at the account id. Response 200: `{ "deleted": true }`. Its tokens then get 401 (the same as an unknown token). A repeated call gets 401, so it is safe to retry from the client's view. Backups and hosting copies are outside this contract (ADR follow-up for I7). In v1 this is the only way to revoke a token; a later additive route ("sign out other devices") fits inside v1. **Revision 4:** the same transaction also deletes the profile row and the Apple identity row. The Apple identity becomes free: signing in again makes a **new** account with a **new** player number (a number is never reused). Apple's rule that deleting an account also revokes the Apple token needs OP-5 credentials and is not in v1 (open point).

### Profile object (used by R9-R12)
Flat, no null (Unity `JsonUtility`):

| Field | Type | Meaning |
|---|---|---|
| `displayName` | string | The player's chosen name. `""` = never set: the client shows its own default ("Guardian"). |
| `playerId` | string | Player-facing ID, e.g. `LV-000128`. **Opaque display text**: the client shows it and offers copy; it never parses, sorts or validates it. The format is the server's to change. |
| `appleLinked` | bool | This Cloud Account has an Apple identity. |

The chapter line on the profile screen is client-side; the server has no chapter data.

### Client flow (for scope `login`; the client is a stub until OP-5)
1. The client makes a fresh random raw nonce (16 to 128 characters) and asks Apple (via `IAppleSignIn`) with `nonce = lowercase hex of SHA-256 over the UTF-8 bytes of the raw nonce`. It gets an identity token and sends token plus the **raw** nonce.
2. **Client has a Cloud Account token** (the normal case): call **R10**. `200` = linked, done. `409 apple_identity_in_use` = this Apple ID already owns another Cloud Account: show a choice; if the player agrees, call **R9** with the same token and nonce (the token stays valid for a retry). R9 gives a token for that other account; the client then reads R6 and shows the existing save-conflict dialog if local progress differs. The old Guest account is left orphaned, exactly as after R5.
3. **Client has no token** (fresh install, wiped data): call **R9** directly.
4. R9 ignores any `Authorization` header. A client that holds a token and calls R9 on an unknown Apple identity makes a second account and orphans its Guest. So **the client must use R10 when it holds a token.**
5. There is no unlink route in v1 (see Open points).

### R9 `POST /v1/auth/apple`
Request:
```json
{ "identityToken": "<JWT from Apple>", "nonce": "<raw nonce, 16 to 128 chars>" }
```
Response 200:
```json
{ "created": false, "accountId": "uuid", "token": "opaque", "hasSave": true, "revision": 7,
  "displayName": "", "playerId": "LV-000128", "appleLinked": true, "serverTimeMs": 0 }
```
- Apple identity unknown: a new Cloud Account, a new profile and one new device token (`created: true`, `hasSave: false`, `revision: 0`). Known: a **new device token bound to the existing account** (`created: false`), like R5. Existing devices of that account keep working. In both cases `appleLinked` is `true`.
- The token is 32 random bytes base64url, shown once, hashed in the database, no expiry, exactly as R3.
- The server does not touch the save; the client reads R6 afterwards (as after R5).
- Two simultaneous calls for the same new Apple identity make one account; both get a token for it.

### R10 `POST /v1/account/apple` (auth)
Request: same as R9. Response 200:
```json
{ "displayName": "", "playerId": "LV-000128", "appleLinked": true, "serverTimeMs": 0 }
```
- Apple identity unknown and the account has none: link it. Idempotent: linking the same identity again gives 200 with no change.
- Apple identity already linked to **another** Cloud Account: 409 `apple_identity_in_use`. Nothing changes.
- This account is already linked to a **different** Apple identity: 409 `account_already_linked`. Nothing changes.
- The token is not renewed; the caller keeps its own.
- A unique-key clash on insert (same Apple identity or same account, from a parallel call) gives the same 409 as the read path above, never 500.

### R11 `GET /v1/profile` (auth)
Response 200: the Profile object plus `serverTimeMs`. Never 404: every Cloud Account has a profile (R3 and R9 make it; a migration backfills older ones). If the account was deleted between the auth check and the read, the profile row is gone: answer 401 `unauthorized` (also for R12), never 500.

### R12 `PUT /v1/profile` (auth)
Request: `{ "displayName": "Guardian" }`. Response 200: the Profile object plus `serverTimeMs` (the stored, normalised value).
- Normalisation, then rules. The input is bounded by the schema first (at most 200 UTF-16 units), then: Unicode NFC, then trim leading and trailing `White_Space`. The result must be **1 to 20 Unicode code points** (a ZWJ emoji such as a family counts every code point in it) and must pass the rules below, else 400 `invalid_request` (same body as any schema failure; the client validates the same rules locally).
- **Rejected classes** (named, so the result does not change with the Unicode version of Node or of Unity): control `Cc` (tab and new line included), format `Cf` **except** ZWJ U+200D and ZWNJ U+200C (so zero-width space, word joiner, BOM, soft hyphen and every bidi control are rejected), surrogate `Cs`, private use `Co`, line and paragraph separators `Zl` and `Zp`, and these blank-looking letters: U+115F, U+1160, U+3164, U+FFA0 and braille blank U+2800.
- **Allowed:** letters, marks, numbers, punctuation, symbols, ordinary space and other `Zs` inside the name, **ZWJ and ZWNJ** (ZWJ emoji sequences and Persian text work), variation selectors (they are marks). Unassigned code points (`Cn`) are **not** rejected, so an emoji newer than the server's Unicode data is accepted. Emoji tag characters (U+E0020 to U+E007F, as in some flag emoji) are `Cf` and are rejected.
- **A visible character is required:** at least one code point that is not `White_Space`, not `Cf`, and not a mark (`M`). A name of only spaces, ZWJ or variation selectors is rejected.
- Names are not unique and are shown only to their owner in v1. There is no profanity filter in v1 (see Open points).
- Last write wins; no revision. Writing the same value is 200.
- Normalisation can shorten a name; the client shows the returned `displayName`, not what it sent.

### Player ID (`playerId`)
- Server-assigned **when the Cloud Account is created** (R3 and R9), never changes, never re-issued, even after R8.
- Default format (OP-6 default, see Open points): `LV-` + a sequential number, zero-padded to 6 digits (`LV-000128`); past 999999 it grows (`LV-1000000`). The number comes from a counter that holds no account reference, so deleting an account does not free its number and R8's "nothing points at the account" rule holds.
- Not a secret and not a login factor: knowing an ID gives no access.
- R3 and R5 bodies do **not** carry `playerId`. The client calls R11 after them (or gets it from R9).

## 3. Rules

### S1 Errors (one shape for every non-2xx)
```json
{ "code": "revision_conflict", "message": "English, for logs, never shown to players",
  "requestId": "uuid", "retryAfterSec": 0,
  "serverRevision": 0, "clientSaveVersion": 0, "blob": "", "updatedAtMs": 0 }
```
`code` is stable and machine-read; `message` may change. `retryAfterSec` appears only on 429; `serverRevision`, `clientSaveVersion`, `blob` and `updatedAtMs` only on 409. Services throw typed domain errors; one `setErrorHandler` and one `setNotFoundHandler` produce this shape (Fastify's default is replaced), and schema-validation failures become `invalid_request`. No stack, SQL or file path ever leaves the server.

| HTTP | `code` | When |
|---|---|---|
| 400 | `invalid_request` | Body or header fails its schema. |
| 401 | `unauthorized` | Token missing, unknown, or its account was deleted. A 401 on a token that used to work means "the Cloud Account is gone": the client turns sync off and never silently makes a new Guest (BR-15). |
| 403 | `apple_token_invalid` | R9, R10: the identity token or nonce is rejected, **for any reason** (same status, `code` and `message` for every reason; the reason goes only to the server log as a fixed code). 403, not 401: a 401 means "the Cloud Account token is bad / account gone" (BR-15) and must not be reused here. |
| 404 | `link_code_invalid` | R5, any reason. |
| 404 | `not_found` | Unknown route. |
| 409 | `revision_conflict` | R7, S2. |
| 409 | `apple_identity_in_use` | R10 only (see above). |
| 409 | `account_already_linked` | R10 only. |
| 413 | `payload_too_large` | Blob or body over limit. |
| 426 | `upgrade_required` | S6. |
| 429 | `rate_limited` | S5. Also sets the `Retry-After` header. |
| 500 | `internal_error` | Unexpected. |
| 503 | `unavailable` | Database not reachable. |
| 503 | `apple_unavailable` | R9, R10: Apple sign-in is not configured on this server (no client id yet, OP-5), or Apple's keys cannot be fetched and none cached can decide. The client treats it like offline: try again later. Distinct from 503 `unavailable` (database). |

R10 with a bad or unknown `Authorization` token gives 401 `unauthorized` first (auth runs before the body is read).

**What the client does (for scope `login`):**
- **403 `apple_token_invalid`:** final for that token. No automatic retry; ask Apple for a new token and a new nonce. It can also appear for a valid token for up to 5 minutes after Apple rotates its keys (the server may not yet have the new key); the same rule holds: ask Apple again, later.
- **503 `apple_unavailable`:** retry later (treat like offline). Not the player's fault.
- **409 on R10** (`apple_identity_in_use`, `account_already_linked`) has the S1 shape without the save-conflict fields (`serverRevision`, `clientSaveVersion`, `blob`, `updatedAtMs`); they exist only on the R7 409.

### S2 Save revision (compare-and-swap)
- `revision` is an integer **per Cloud Account**, assigned by the server only. 0 = no save yet. Every accepted PUT adds exactly 1. Never reused, never reset.
- A PUT is accepted only if `baseRevision == current revision`, checked and written in one statement (`UPDATE ... WHERE account_id=? AND revision=?`; first write: `INSERT`, a key clash means another device won). Otherwise 409 `revision_conflict`; nothing is stored.
- The 409 carries the server's current `serverRevision`, `clientSaveVersion`, `blob` and `updatedAtMs`, so the client can show the conflict dialog (CP6) from it and needs no second request. The server never merges and never picks a winner.
- Client flow: "Use cloud" = replace local with the 409's blob (or R6). "Keep this device" = PUT again with `baseRevision = serverRevision`. No force flag exists.
- **Replay-safe:** if the PUT's `writeId` equals the account's `last_write_id`, the earlier attempt succeeded and only the reply was lost: return 200 with the current revision instead of 409.
- The revision is not the client's local `SaveSystem` sequence number, which stays device-local.

### S3 Link Code security
40 bits, 10-minute life, single use, newest-only. R5 allows 5 failed tries per minute and 30 per hour per IP (S5): about 720 guesses a day per IP against 2^40 (about 1.1e12) values, and only the account's newest code is live. Hashed storage and the identical failure answer close the rest. Residual risk: anyone who sees the code in its first 10 minutes can attach to the account; the UI text must say so (BA). No password or e-mail exists, by design.

### S4 What the server stores
Account id, token hashes, Link Code hashes, the Cloud Save, timestamps, **plus**: the **SHA-256 of the Apple `sub`** (never the `sub` itself, never the Apple e-mail, never the Apple token), the **display name** (free text typed by the player: personal data the player controls), and the **player number**. Still no e-mail, device id or IP in the database. IPs and request logs as before.
**Logs:** a request log line is still IP, method, route, status, time and request id only. One addition: when Apple verification fails, the server logs one extra line with a **fixed reason code** from a closed list (`malformed`, `unsupported_alg`, `unknown_kid`, `bad_signature`, `wrong_issuer`, `wrong_audience`, `expired`, `not_yet_valid`, `no_sub`, `nonce_mismatch`, `keys_unavailable`, `not_configured`) and the request id. Never the token, its claims, the `sub`, the nonce, the `kid` or the display name. The reason code cannot name an account (no account exists yet at that point).
**For the store privacy answers (OP-1):** data collected now includes a pseudonymous user identifier (hashed Apple ID) and user content (display name). R8 deletes both with the account.

### S5 Rate limits (defaults, set in config)
Per IP unless noted; behind a proxy the server trusts exactly the configured proxy hop. In-memory counters, **single server instance in v1** (a second instance needs a shared store; that changes deployment, not this contract). Excess: 429 `rate_limited` with `retryAfterSec`.

| Route | Limit |
|---|---|
| R2 | 60 per minute |
| R3 | 10 per minute and 300 per hour (many players share one carrier or school IP) |
| R5 | **failed** redeems only: 5 per minute and 30 per hour. A successful redeem does not count. All attempts together: 60 per minute (database protection only) |
| R4 | 5 per hour per account |
| R6, R7 | 30 per minute per account (the client uploads at Match end and on background, not on every change) |
| R8 | 3 per hour per account |
| R9 | per IP: 10 per minute and 300 per hour (same as R3; own bucket) |
| R10 | 5 per hour per account |
| R11, R12 | 30 per minute per account, one shared bucket |

### S6 Client version
Every request carries `X-Client-Version`. If it is below the configured `MIN_CLIENT_VERSION` the answer is 426 `upgrade_required` (the "update required" toast in `flow-and-assets.md`). Exempt: R1, R2. A missing or unparsable header is 400 `invalid_request` (except R1, R2).

### S7 Swagger
OpenAPI 3 is generated from the route schemas (`@fastify/swagger`, UI by `@fastify/swagger-ui`), served at `/docs` and `/docs/json`, off in production unless configured. If the schemas and this file differ, this file wins and the code is fixed.

### S8 Verifying the Apple identity token
RS256 signature against Apple's published keys (`https://appleid.apple.com/auth/keys`, selected by `kid`; the header's own key fields are never used); `iss` = `https://appleid.apple.com`; `aud` is one of the server's configured Apple client ids (the app's bundle id); `exp` in the future and `iat` not in the future (60 s leeway); `sub` present; `nonce` claim = lowercase hex of SHA-256 over the UTF-8 bytes of the raw `nonce` from the request (constant-time compare; uppercase hex is not accepted). The token's `email` and name claims are ignored and never stored or logged.

**Keys when Apple cannot be reached:** the server keeps Apple's keys for 1 hour (Apple sends `no-store`, so the server sets its own life). A failed fetch (network error, non-200, unreadable body, or a 200 with no usable key) starts a **30-second backoff** in which no new fetch is made, and a 200 with no usable key never replaces the cached keys. Within the backoff or after a failure, a token whose `kid` is in a cache under 24 h old still verifies; otherwise the answer is 503 `apple_unavailable`. A `kid` the cache does not know causes at most one refetch per 5 minutes.

**Replay window (accepted risk in v1, like S3):** the nonce binds an identity token to the request of the client that asked Apple; the server issues no nonce, so it is **not replay protection**. Someone who holds both the token and its raw nonce can sign in as that Apple identity until the token's `exp` plus 60 s leeway (Apple's real token lifetime is not seen until OP-5). Getting both needs access to the device or its memory. A server-issued one-time nonce would close it but changes the client flow; it is an open point for the Manager, and the choice here keeps the R10 409 then R9 retry with the same token working.

### S9 Compatibility and deploy order of revision 4
- Additive only: new routes, new tables, new error codes, new config. R1-R8 and their bodies are unchanged. Old clients never call R9-R12.
- Database: migration `0002` adds tables and backfills a profile for every existing account; runs on start, in one transaction.
- Deploy: ship the new backend before any client calls R9-R12. No other team is affected.
- **Rollback:** the old code has no knowledge of the new tables, and the database has `foreign_keys = ON`, so old R8 would fail on an account that has a profile. Rule: after rolling back the code, restore the database from the pre-deploy backup (the PO takes one before deploy), or roll forward. Nothing is deployed yet (OP-2), so this costs nothing today; it goes into the deploy plan.

## Open points (blocking final)
Differences from `architecture.md` (Architect to accept or answer within 2 rounds):
1. R3 has no `installId`, and tokens never expire (matches the Architect). Dropped a design with installId, rotation and a 90-day token: the empty-orphan case it fixed is harmless.
2. R7 uses `writeId`, `baseRevision`, `clientSaveVersion`; the 409 carries the full blob (accepted). Times end in `Ms` (`updatedAtMs`).
3. R6 returns 200 with `hasSave:false` for "no save", not 404 (Unity treats any 404 as a failed request).
4. R4 ends the earlier unused code. R5 is unauthenticated (a new device has no token yet). Blob cap 256 KiB (Architect's number).
5. Package list (versions to pin in the ADR) and the driver: `better-sqlite3` accepted, with a Developer check that it installs on this Windows machine and on the deploy image (task B1).

BA / PO: code life (10 min), single use and newest-only; the "a stranger who sees the code gets your save" warning text; `DELETE /v1/account` in v1 (Tech Lead and Architect both recommend yes).
Manager: `project.md` has no backend test command and says "no worktrees" (written for Unity); add a backend row before CP2.

## Open points of revision 4 (to the Manager; none blocks the build)
1. **OP-6 Player ID**: default above (server, at account creation, `LV-` + 6 digits, sequential, opaque to the client). Sequential numbers show the player count and can be guessed (harmless: not a secret). Random digits avoid that but need a retry on clash and cap at 1M. Cost to change later: medium, because players see the ID; because the client treats it as opaque text, the change is server-only.
2. **No unlink route** in v1: a link cannot be undone except by R8 (delete the account). Adding `DELETE /v1/account/apple` later is additive, no data-model change.
3. **Apple token revocation on account deletion**: Apple's guidance for Sign in with Apple apps asks for it; it needs the Apple Developer account (OP-5), a signing key and an authorization code from the client. Not designed now; flag for store submission.
4. **Display name**: 1 to 20 code points, no uniqueness, no profanity filter (nobody else sees it in v1). A filter and uniqueness become needed the day names are shown to other players.
5. **Token replay (accepted risk)**: see section 6. A server-issued one-time nonce (a new route and a client step) closes it; costly to add after release, cheap before. Manager decides whether to put it in `open-points.md`.
