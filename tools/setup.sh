#!/usr/bin/env bash
# One-time setup of a new Family Lists instance. Safe to run again: each step skips what exists.
#
#   tools/setup.sh <project-id> [billing-account-id]
#
# Before running: create the Firebase project and switch it to the Blaze plan (docs/self-hosting.md),
# and sign in with `gcloud auth login` and `firebase login` as an owner of the project.
# With a billing account id (gcloud billing accounts list), it also adds a $10 monthly budget alert.
# Set DRY_RUN=1 to print the commands without running them.
set -euo pipefail
PROJECT="${1:?usage: tools/setup.sh <project-id> [billing-account-id]}"
BILLING="${2:-}"
LOCATION="${FIRESTORE_LOCATION:-nam5}"
SA="lists-api@${PROJECT}.iam.gserviceaccount.com"

run() { echo "+ $*"; [ -n "${DRY_RUN:-}" ] || "$@"; }
say() { printf '\n== %s\n' "$*"; }
token() { gcloud auth print-access-token; }
rest() { # method url [json]
  local args=(-sS -f -X "$1" -H "Authorization: Bearer $(token)" -H "X-Goog-User-Project: $PROJECT" -H 'Content-Type: application/json' "$2")
  [ $# -ge 3 ] && args+=(-d "$3")
  echo "+ curl -X $1 $2"; [ -n "${DRY_RUN:-}" ] || curl "${args[@]}" >/dev/null
}

say "APIs"
run gcloud services enable --project "$PROJECT" \
  firestore.googleapis.com identitytoolkit.googleapis.com aiplatform.googleapis.com \
  cloudfunctions.googleapis.com run.googleapis.com cloudbuild.googleapis.com \
  artifactregistry.googleapis.com eventarc.googleapis.com apikeys.googleapis.com \
  iam.googleapis.com firebasehosting.googleapis.com

say "Firestore database ($LOCATION)"
if gcloud firestore databases describe --project "$PROJECT" --database='(default)' >/dev/null 2>&1; then
  echo "exists"
else
  run gcloud firestore databases create --project "$PROJECT" --location="$LOCATION" --type=firestore-native
fi

say "Backups: 7 days of point-in-time recovery, delete protection, a daily backup kept 7 days"
run gcloud firestore databases update --project "$PROJECT" --database='(default)' \
  --enable-pitr --delete-protection
if [ -z "$(gcloud firestore backups schedules list --project "$PROJECT" --database='(default)' --format='value(name)' 2>/dev/null)" ]; then
  run gcloud firestore backups schedules create --project "$PROJECT" --database='(default)' --recurrence=daily --retention=7d
else
  echo "backup schedule exists"
fi

say "Sign-in: anonymous on, everything else off"
# Without initializeAuth, anonymous sign-in fails with CONFIGURATION_NOT_FOUND.
rest POST "https://identitytoolkit.googleapis.com/v2/projects/${PROJECT}/identityPlatform:initializeAuth" '{}' || echo "(already initialized)"
rest PATCH "https://identitytoolkit.googleapis.com/admin/v2/projects/${PROJECT}/config?updateMask=signIn.anonymous.enabled,signIn.email.enabled" \
  '{"signIn":{"anonymous":{"enabled":true},"email":{"enabled":false}}}'

say "Web app (the page reads its config from /__/firebase/init.json)"
if [ -n "$(firebase apps:list WEB --project "$PROJECT" 2>/dev/null | grep -E '1:[0-9]+:web:' || true)" ]; then
  echo "exists"
else
  run firebase apps:create WEB "Family Lists" --project "$PROJECT"
fi

say "Service account for the API: database, auth claims and Gemini, nothing else"
if gcloud iam service-accounts describe "$SA" --project "$PROJECT" >/dev/null 2>&1; then
  echo "exists"
else
  run gcloud iam service-accounts create lists-api --project "$PROJECT" --display-name "Family Lists API"
fi
for role in roles/datastore.user roles/firebaseauth.admin roles/aiplatform.user; do
  run gcloud projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$SA" --role "$role" --condition=None --quiet >/dev/null
done

say "Browser key: only sign-in and the database, only from the app's own addresses"
# The web config's apiKey is public by design; these restrictions are what make that safe.
KEY="$(gcloud services api-keys list --project "$PROJECT" --format='value(name)' --filter='displayName~"Browser key"' 2>/dev/null | head -1)"
if [ -z "$KEY" ]; then
  echo "No browser key yet. Firebase makes it with the web app; run this script again in a minute."
else
  run gcloud services api-keys update "$KEY" --project "$PROJECT" \
    --api-target=service=identitytoolkit.googleapis.com \
    --api-target=service=securetoken.googleapis.com \
    --api-target=service=firestore.googleapis.com \
    --allowed-referrers="https://${PROJECT}.web.app/*,https://${PROJECT}.firebaseapp.com/*"
fi

if [ -n "$BILLING" ]; then
  say "Budget alert: \$10 a month, email at 50%, 90% and 100%"
  if gcloud billing budgets list --billing-account "$BILLING" --format='value(displayName)' 2>/dev/null | grep -qx "Family Lists ${PROJECT}"; then
    echo "exists"
  else
    NUM="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"
    run gcloud billing budgets create --billing-account "$BILLING" --display-name "Family Lists ${PROJECT}" \
      --budget-amount=10USD --filter-projects="projects/${NUM}" \
      --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 --threshold-rule=percent=1.0
  fi
fi

cat <<EOF

Setup done. Next:
  (cd functions && npm ci) && (cd web && npm ci)
  tools/deploy.sh ${PROJECT}
  node functions/admin.mjs --project ${PROJECT} invite <Name>
EOF
