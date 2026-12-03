#!/usr/bin/env bash
# Applies all migrations to a throwaway local database and runs the SQL test suite.
# Never point this at a real Supabase project.
set -euo pipefail
DB="pova_test_$$"
PSQL="psql -v ON_ERROR_STOP=1 -q -X -t -A"
cleanup() { dropdb --if-exists "$DB" >/dev/null 2>&1 || true; }
trap cleanup EXIT
createdb "$DB"
$PSQL -d "$DB" -f supabase/tests/00_supabase_shim.sql
for f in supabase/migrations/*.sql; do echo "migrate: $f"; $PSQL -d "$DB" -f "$f"; done
$PSQL -d "$DB" -f supabase/tests/10_security_tests.sql 2>&1 | sed 's/^psql:[^ ]* NOTICE:  /  /'
$PSQL -d "$DB" -f supabase/tests/20_game_tests.sql 2>&1 | sed 's/^psql:[^ ]* NOTICE:  /  /'
$PSQL -d "$DB" -f supabase/tests/30_cost_analytics_tests.sql 2>&1 | sed 's/^psql:[^ ]* NOTICE:  /  /'
