#!/usr/bin/env bash
# Real-services e2e. Credentials come from the environment only (never printed).
#   Against a deployed dev/preview build:  E2E_BASE_URL=https://… npm run test:e2e:real
#   Against a local server:                 npm run test:e2e:real   (needs a direct Postgres route to DATABASE_URL)
# Hybrid (real AI, local Postgres/auth/storage): AI_ONLY=1 npm run test:e2e:real
set -euo pipefail
cd "$(dirname "$0")/.."
export NODE_USE_ENV_PROXY=1   # lets Node's fetch use HTTPS_PROXY in sandboxed environments; no-op elsewhere
req() { for v in "$@"; do [ -n "${!v:-}" ] || { echo "missing environment variable: $v"; missing=1; }; done; }
missing=0
if [ "${AI_ONLY:-}" = "1" ]; then
  req AI_PROVIDER_API_KEY AI_MODEL_ID
  [ "$missing" = 0 ] || exit 2
  DB=pova_e2e_real; rm -rf .data/e2e-real
  LOCAL_STORAGE_DIR=.data/e2e-real bash scripts/dev-db.sh "$DB" --demo >/dev/null
  export APP_ENV=test DATABASE_URL="postgres://postgres:${PGPASSWORD:-postgres}@127.0.0.1:5432/$DB" AUTH_PROVIDER=dev STORAGE_PROVIDER=local \
    AI_PROVIDER=anthropic LOCAL_STORAGE_DIR=.data/e2e-real SESSION_SECRET="e2e-$(openssl rand -hex 24)"
else
  req NEXT_PUBLIC_SUPABASE_URL NEXT_PUBLIC_SUPABASE_ANON_KEY SUPABASE_SERVICE_ROLE_KEY AI_PROVIDER_API_KEY AI_MODEL_ID
  [ -n "${E2E_BASE_URL:-}" ] || req DATABASE_URL
  [ "$missing" = 0 ] || exit 2
  export APP_ENV="${APP_ENV:-development}" AUTH_PROVIDER=supabase STORAGE_PROVIDER=supabase AI_PROVIDER=anthropic
  export SESSION_SECRET="${SESSION_SECRET:-e2e-$(openssl rand -hex 24)}"
fi
if [ -z "${E2E_BASE_URL:-}" ]; then
  if [ "${AI_ONLY:-}" != "1" ]; then
    host=$(node -e 'const u=new URL(process.env.DATABASE_URL);console.log(u.hostname+" "+(u.port||5432))')
    timeout 5 bash -c "exec 3<>/dev/tcp/${host% *}/${host#* }" 2>/dev/null || { echo "Cannot open a TCP connection to the database host from here (raw Postgres is blocked in this environment). Use E2E_BASE_URL with a deployed build."; exit 3; }
  fi
  fuser -k 3200/tcp >/dev/null 2>&1 || true
  setsid npx next start -p 3200 > /tmp/pova-e2e-real.log 2>&1 &
  SERVER=$!
  trap 'kill -- -$SERVER 2>/dev/null || true; fuser -k 3200/tcp >/dev/null 2>&1 || true' EXIT
  for i in $(seq 1 40); do curl -sf http://localhost:3200/ >/dev/null && break; sleep 0.5; done
fi
npx playwright test -c playwright.real.config.ts "$@"
