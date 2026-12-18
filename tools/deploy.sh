#!/usr/bin/env bash
# Build, check, deploy, then prove the gates are shut. Usage: tools/deploy.sh <project-id>
set -euo pipefail
cd "$(dirname "$0")/.."
PROJECT="${1:?usage: tools/deploy.sh <project-id>}"
SITE="https://${PROJECT}.web.app"

# Deploy only what git records, so the live site always matches a commit (ALLOW_DIRTY=1 overrides).
if [ -z "${ALLOW_DIRTY:-}" ] && [ -n "$(git status --porcelain -- functions web firestore.rules firestore.indexes.json firebase.json)" ]; then
  echo "ABORT: uncommitted changes; commit first (or ALLOW_DIRTY=1)" >&2; git status --short -- functions web firestore.rules firebase.json >&2; exit 1
fi

(cd functions && npm test)
(cd web && npm run build)

# Nothing secret may ship to the phone: no agent tokens, no Google API keys, no private keys.
if grep -rlE 'fl_[a-z]_[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY' web/dist; then
  echo "ABORT: something that looks like a secret is in web/dist" >&2; exit 1
fi

firebase deploy --project "$PROJECT" --only hosting,firestore,functions

code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
check() { if [ "$2" = "$3" ]; then echo "ok   $1 ($2)"; else echo "FAIL $1: got $2, want $3" >&2; exit 1; fi; }
check "app shell"                 "$(code "$SITE/")" 200
check "icon"                      "$(code "$SITE/apple-touch-icon.png")" 200
check "api without a token"       "$(code "$SITE/api/v1/items")" 401
check "api with a made-up token"  "$(code -H 'Authorization: Bearer fl_r_made-up' "$SITE/api/v1/items")" 401  # gitleaks:allow (made-up token)
check "database without sign-in"  "$(code "https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/items")" 403
check "tokens without sign-in"    "$(code "https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/tokens")" 403
echo "Deployed and checked: $SITE"
