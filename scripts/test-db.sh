#!/usr/bin/env bash
# Applies all migrations to a throwaway local database and runs the SQL test suite.
# Never point this at a real Supabase project.
#
#   scripts/test-db.sh                         migrations 1–14, suites 10, 20, 30
#   WITHOUT_GAME=1 scripts/test-db.sh          migrations 1–12 + 14 (13 deferred, as in production), suites 10 and 30
set -euo pipefail
DB="pova_test_$$"
PSQL="psql -v ON_ERROR_STOP=1 -q -X -t -A"
cleanup() { dropdb --if-exists "$DB" >/dev/null 2>&1 || true; }
trap cleanup EXIT
createdb "$DB"
$PSQL -d "$DB" -f supabase/tests/00_supabase_shim.sql
for f in supabase/migrations/*.sql; do
  if [ -n "${WITHOUT_GAME:-}" ] && [[ "$f" == *_game_scores.sql ]]; then echo "skip:    $f (deferred)"; continue; fi
  echo "migrate: $f"; $PSQL -d "$DB" -f "$f"
done
run() { $PSQL -d "$DB" -f "supabase/tests/$1" 2>&1 | sed 's/^psql:[^ ]* NOTICE:  /  /'; }
run 10_security_tests.sql
if [ -z "${WITHOUT_GAME:-}" ]; then run 20_game_tests.sql; fi
run 30_cost_analytics_tests.sql
node scripts/test-cost-anomaly-query.mjs "$DB"
