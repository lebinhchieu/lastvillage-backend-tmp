#!/usr/bin/env bash
# Smoke test for a running Last Village backend.
#   scripts/smoke.sh <base-url>        e.g. scripts/smoke.sh http://localhost:3000
# Prints one line per check (PASS or FAIL) and exits 1 if any check failed, 2 on bad usage.
# Needs only `curl`. It creates one guest account and deletes it again; it leaves nothing behind
# unless a check in between fails and the cleanup call fails too.
# Environment:
#   MIN_CLIENT_VERSION  set it to the server's real MIN_CLIENT_VERSION (above 0.0.0) to run the
#                       "old version gets 426" check; when unset that check prints SKIP.
#   CLIENT_VERSION      X-Client-Version of the normal calls (default 999.0.0, never a false 426)

if [ $# -ne 1 ]; then
  echo "usage: $0 <base-url>" >&2
  exit 2
fi
BASE=${1%/}
CLIENT_VERSION=${CLIENT_VERSION:-999.0.0}
OLD_VERSION=0.0.0
TMP=$(mktemp -d) || exit 2
cleanup() {
  # A failed run must not leave its guest behind: delete it if the script stopped before R8.
  if [ -n "$TOKEN" ]; then
    curl -sS -m 15 -o /dev/null -X DELETE -H "X-Client-Version: $CLIENT_VERSION"       -H "Authorization: Bearer $TOKEN" "$BASE/v1/account" >/dev/null 2>&1
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT
FAILED=0
TOKEN=

pass() { echo "PASS $1"; }
fail() { echo "FAIL $1: $2"; FAILED=1; }

# request <method> <path> <version> [token] [json-body]: sets CODE and writes the body to $TMP/body.
request() {
  method=$1 path=$2 version=$3 token=${4:-} body=${5:-}
  set -- -sS -m 15 -o "$TMP/body" -w '%{http_code}' -X "$method" -H "X-Client-Version: $version"
  [ -n "$token" ] && set -- "$@" -H "Authorization: Bearer $token"
  [ -n "$body" ] && set -- "$@" -H 'Content-Type: application/json' --data "$body"
  CODE=$(curl "$@" "$BASE$path" 2>"$TMP/err") || CODE="000 ($(cat "$TMP/err"))"
}

# expect <name> <wanted-code> [body-substring]
expect() {
  if [ "$CODE" != "$2" ]; then
    fail "$1" "wanted HTTP $2, got $CODE $(head -c 200 "$TMP/body" 2>/dev/null)"
  elif [ -n "${3:-}" ] && ! grep -q "$3" "$TMP/body"; then
    fail "$1" "HTTP $2 but body lacks $3: $(head -c 200 "$TMP/body")"
  else
    pass "$1"
  fi
}

new_uuid() {
  if [ -r /proc/sys/kernel/random/uuid ]; then cat /proc/sys/kernel/random/uuid
  elif command -v uuidgen >/dev/null 2>&1; then uuidgen | tr 'A-Z' 'a-z'
  else printf '%s' '00000000-0000-4000-8000-0000000000'"$(date +%S)"; fi
}

request GET /health "$CLIENT_VERSION";  expect "GET /health is 200" 200 '"ok"'
request GET /v1/time "$CLIENT_VERSION"; expect "GET /v1/time is 200" 200 serverTimeMs

request POST /v1/guests "$CLIENT_VERSION" '' '{}'
if [ "$CODE" = 201 ]; then
  TOKEN=$(sed -n 's/.*"token":"\([A-Za-z0-9_-]*\)".*/\1/p' "$TMP/body")
fi
if [ -n "$TOKEN" ]; then pass "POST /v1/guests creates a guest (201 and a token)"
else fail "POST /v1/guests creates a guest" "wanted 201 and a token, got $CODE $(head -c 200 "$TMP/body" 2>/dev/null)"; fi

if [ -n "$TOKEN" ]; then
  BLOB="smoke-$(date +%s)"
  request PUT /v1/save "$CLIENT_VERSION" "$TOKEN" \
    "{\"writeId\":\"$(new_uuid)\",\"baseRevision\":0,\"clientSaveVersion\":1,\"blob\":\"$BLOB\"}"
  expect "PUT /v1/save writes the save" 200 '"revision":1'
  request GET /v1/save "$CLIENT_VERSION" "$TOKEN"
  expect "GET /v1/save reads the same blob back" 200 "\"blob\":\"$BLOB\""
  request DELETE /v1/account "$CLIENT_VERSION" "$TOKEN"
  expect "DELETE /v1/account deletes the guest" 200 '"deleted":true'
  DELETED_TOKEN=$TOKEN
  TOKEN=
  request GET /v1/save "$CLIENT_VERSION" "$DELETED_TOKEN"
  expect "the deleted guest's token now gets 401" 401
else
  echo "SKIP save, delete and token checks: no guest"
fi

if [ -n "${MIN_CLIENT_VERSION:-}" ] && [ "$MIN_CLIENT_VERSION" != 0.0.0 ]; then
  request GET /v1/profile "$OLD_VERSION"
  expect "an old X-Client-Version ($OLD_VERSION) gets 426" 426 upgrade_required
else
  echo "SKIP an old X-Client-Version gets 426: set MIN_CLIENT_VERSION (above 0.0.0) here and on the server"
fi

if [ "$FAILED" -eq 0 ]; then echo "SMOKE OK"; else echo "SMOKE FAILED"; fi
exit "$FAILED"
