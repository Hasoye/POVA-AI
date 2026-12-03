#!/usr/bin/env bash
# End-to-end run: fresh local DB + production build of the app on :3100 with dev providers, then Playwright.
set -euo pipefail
cd "$(dirname "$0")/.."
DB=pova_e2e
rm -rf .data/e2e
LOCAL_STORAGE_DIR=.data/e2e bash scripts/dev-db.sh "$DB" --demo >/dev/null
node scripts/fake-camera.ts >/dev/null # fake camera recordings (OS temp folder; tv colour range)
# Game availability (Phase 39): off unless GAME_ENABLED=true is passed in (as in production). While off, the game's
# database objects are REMOVED from the test database, so every default run also proves that the whole app (and the
# disabled game endpoints) works without the Phase 38 game migration. `GAME_ENABLED=true bash scripts/e2e.sh game-`
# runs the full game suites with the migration in place.
if [ "${GAME_ENABLED:-}" != "true" ]; then
  PGPASSWORD="${PGPASSWORD:-postgres}" psql -q -h 127.0.0.1 -U postgres -d "$DB" -v ON_ERROR_STOP=1 -c "
    drop function if exists public.game_issue_round(uuid, text, smallint), public.game_submit_answer(uuid, uuid, smallint),
      public.game_leaderboard(integer), public.game_player_rank(uuid);
    drop table if exists public.game_rounds, public.game_players;" >/dev/null
fi
export GAME_ENABLED="${GAME_ENABLED:-}" E2E_GAME_MIGRATION="$([ "${GAME_ENABLED:-}" = "true" ] && echo applied || echo absent)"
export APP_ENV=test DATABASE_URL="postgres://postgres:${PGPASSWORD:-postgres}@127.0.0.1:5432/$DB" \
  SESSION_SECRET="e2e-$(openssl rand -hex 24)" AUTH_PROVIDER=dev STORAGE_PROVIDER=local AI_PROVIDER=dev LOCAL_STORAGE_DIR=.data/e2e TRUST_PROXY_HEADERS=1 \
  AI_BUDGET_PER_SCAN=40 AI_BUDGET_PER_MINUTE=1000 AI_BUDGET_PER_DAY=100000 # suite-wide; protection itself: npm run test:ai-protection
fuser -k 3100/tcp >/dev/null 2>&1 || true
setsid npx next start -p 3100 > /tmp/pova-e2e-server.log 2>&1 &
SERVER=$!
trap 'kill -- -$SERVER 2>/dev/null || true; fuser -k 3100/tcp >/dev/null 2>&1 || true' EXIT
for i in $(seq 1 40); do curl -sf http://localhost:3100/ >/dev/null && break; sleep 0.5; done
E2E_BASE_URL=http://localhost:3100 npx playwright test --project desktop --project mobile --project mobile-auto --project mobile-surface "$@"
