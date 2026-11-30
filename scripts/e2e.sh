#!/usr/bin/env bash
# End-to-end run: fresh local DB + production build of the app on :3100 with dev providers, then Playwright.
set -euo pipefail
cd "$(dirname "$0")/.."
DB=pova_e2e
rm -rf .data/e2e
LOCAL_STORAGE_DIR=.data/e2e bash scripts/dev-db.sh "$DB" --demo >/dev/null
node scripts/fake-camera.ts >/dev/null # fake camera recordings (OS temp folder; tv colour range)
export APP_ENV=test DATABASE_URL="postgres://postgres:${PGPASSWORD:-postgres}@127.0.0.1:5432/$DB" \
  SESSION_SECRET="e2e-$(openssl rand -hex 24)" AUTH_PROVIDER=dev STORAGE_PROVIDER=local AI_PROVIDER=dev LOCAL_STORAGE_DIR=.data/e2e TRUST_PROXY_HEADERS=1 \
  AI_BUDGET_PER_SCAN=40 AI_BUDGET_PER_MINUTE=1000 AI_BUDGET_PER_DAY=100000 # suite-wide; protection itself: npm run test:ai-protection
fuser -k 3100/tcp >/dev/null 2>&1 || true
setsid npx next start -p 3100 > /tmp/pova-e2e-server.log 2>&1 &
SERVER=$!
trap 'kill -- -$SERVER 2>/dev/null || true; fuser -k 3100/tcp >/dev/null 2>&1 || true' EXIT
for i in $(seq 1 40); do curl -sf http://localhost:3100/ >/dev/null && break; sleep 0.5; done
E2E_BASE_URL=http://localhost:3100 npx playwright test --project desktop --project mobile --project mobile-auto --project mobile-surface "$@"
