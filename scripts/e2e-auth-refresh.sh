#!/usr/bin/env bash
# BUG-02 end-to-end run: the production build with AUTH_PROVIDER=supabase against a LOCAL fake Supabase Auth server
# (tests/support/fake-gotrue.ts: rotating single-use refresh tokens, expiring JWTs). Fresh local database, local
# storage, dev AI stand-in. Never point this at a real Supabase project. Requires `next build` first.
set -euo pipefail
cd "$(dirname "$0")/.."
DB=pova_e2e_auth
rm -rf .data/e2e-auth
LOCAL_STORAGE_DIR=.data/e2e-auth bash scripts/dev-db.sh "$DB" --demo >/dev/null
export DATABASE_URL="postgres://postgres:${PGPASSWORD:-postgres}@127.0.0.1:5432/$DB" FAKE_GOTRUE_PORT=54329
fuser -k 3300/tcp 54329/tcp >/dev/null 2>&1 || true
setsid node tests/support/fake-gotrue.ts > /tmp/pova-fake-gotrue.log 2>&1 &
AUTHSRV=$!
export APP_ENV=test SESSION_SECRET="e2e-auth-$(openssl rand -hex 24)" AUTH_PROVIDER=supabase STORAGE_PROVIDER=local AI_PROVIDER=dev \
  LOCAL_STORAGE_DIR=.data/e2e-auth TRUST_PROXY_HEADERS=1 NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54329 \
  NEXT_PUBLIC_SUPABASE_ANON_KEY=local-test-anon-key SUPABASE_SERVICE_ROLE_KEY=local-test-service-key \
  AI_BUDGET_PER_SCAN=40 AI_BUDGET_PER_MINUTE=1000 AI_BUDGET_PER_DAY=100000
setsid npx next start -p 3300 > "${AUTH_SERVER_LOG:-/tmp/pova-e2e-auth-server.log}" 2>&1 &
SERVER=$!
trap 'kill -- -$SERVER -$AUTHSRV 2>/dev/null || true; fuser -k 3300/tcp 54329/tcp >/dev/null 2>&1 || true' EXIT
for i in $(seq 1 40); do curl -sf http://localhost:3300/ >/dev/null && curl -sf http://127.0.0.1:54329/__stats >/dev/null && break; sleep 0.5; done
E2E_AUTH_BASE_URL=http://localhost:3300 FAKE_GOTRUE=http://127.0.0.1:54329 AUTH_SERVER_LOG="${AUTH_SERVER_LOG:-/tmp/pova-e2e-auth-server.log}" \
  npx playwright test --project auth-refresh "$@"
