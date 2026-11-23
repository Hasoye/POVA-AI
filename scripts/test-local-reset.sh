#!/usr/bin/env bash
# Verifies `npm run db:reset-local -- --yes` on a disposable local database (pova_reset_test, .data/reset-test):
# a used database comes back as a brand-new installation — empty Products/References/Reviews/Requests/Intelligence and
# an empty Activity Log — keeping the two staff accounts, the rules and the system settings; audit protection and
# normal auditing still work afterwards; and the reset still refuses production / remote / non-pova targets.
set -euo pipefail
cd "$(dirname "$0")/.."
export PGPASSWORD="${PGPASSWORD:-postgres}"
DB=pova_reset_test; DIR=.data/reset-test; URL="postgres://postgres:${PGPASSWORD}@127.0.0.1:5432/$DB"
P="psql -q -X -t -A -h 127.0.0.1 -U postgres -d $DB -v ON_ERROR_STOP=1"
fail() { echo "FAIL: $1"; exit 1; }
LOCAL=(APP_ENV=development STORAGE_PROVIDER=local AUTH_PROVIDER=dev DATABASE_URL="$URL" LOCAL_STORAGE_DIR="$DIR")

# 1. A database in use: demo products, references, scans, requests, intelligence, audit history, photo files.
rm -rf "$DIR"; LOCAL_STORAGE_DIR="$DIR" bash scripts/dev-db.sh "$DB" --demo >/dev/null
[ "$($P -c "select count(*) > 0 from public.products")" = "t" ] || fail "demo setup has no products"
[ "$($P -c "select count(*) > 0 from public.audit_logs")" = "t" ] || fail "demo setup has no audit rows"
mkdir -p "$DIR/scan-images/x"; echo x > "$DIR/scan-images/x/a.jpg"; echo keep > "$DIR/unrelated.txt"

# The Activity Log clearing step refuses a database that holds real data / activity, and any non-local target.
node -e '
  import("./scripts/lib/bootstrap-audit.ts").then(async ({ clearBootstrapAudit }) => {
    const bad = [["'"$URL"'", "development"], ["'"$URL"'".replace("127.0.0.1", "db.example.com"), "development"],
                 ["'"$URL"'".replace("/'"$DB"'", "/postgres"), "development"], ["'"$URL"'", "production"]];
    for (const [u, e] of bad) {
      try { await clearBootstrapAudit(u, e); console.log("NOT REFUSED", u, e); process.exit(1); } catch (err) {
        if (!/^Refusing/.test(String(err.message))) { console.log("unexpected", err.message); process.exit(1); }
      }
    }
  });' || fail "bootstrap-audit clearing did not refuse an unsafe target"
[ "$($P -c "select count(*) > 0 from public.audit_logs")" = "t" ] || fail "a refused clear changed the Activity Log"

# 2. The reset refuses production, remote and non-pova targets (and changes nothing).
for bad in "APP_ENV=production" "DATABASE_URL=postgres://postgres:x@aws-0-eu-west-1.pooler.supabase.com:6543/postgres" \
           "DATABASE_URL=postgres://postgres:x@127.0.0.1:5432/postgres" "STORAGE_PROVIDER=supabase" "AUTH_PROVIDER=supabase"; do
  if env "${LOCAL[@]}" "$bad" node scripts/reset-local.ts --yes >/dev/null 2>&1; then fail "reset ran with $bad"; fi
done
[ "$($P -c "select count(*) > 0 from public.products")" = "t" ] || fail "a refused reset changed the database"
[ -e "$DIR/scan-images/x/a.jpg" ] || fail "a refused reset deleted photos"
# Without --yes it only prints the plan.
env "${LOCAL[@]}" node scripts/reset-local.ts >/dev/null
[ "$($P -c "select count(*) > 0 from public.products")" = "t" ] || fail "reset without --yes changed the database"

# 3. The real reset.
env "${LOCAL[@]}" node scripts/reset-local.ts --yes >/dev/null
for t in manufacturers products product_variants packaging_versions genuine_references reference_assets reference_reviews \
         reference_sources scans scan_images verification_results admin_reviews user_product_reports \
         product_verification_requests product_verification_request_images counterfeit_patterns counterfeit_reports \
         public_intelligence_sources reference_provenance_assets barcode_results emerging_anomaly_clusters audit_logs security_events; do
  [ "$($P -c "select count(*) from public.$t")" = "0" ] || fail "$t is not empty after reset"
done
[ "$($P -c "select string_agg(email, ',' order by email) from auth.users")" = "dev-admin@pova.test,dev-reviewer@pova.test" ] || fail "staff accounts missing"
[ "$($P -c "select string_agg(role::text, ',' order by role::text) from public.user_roles")" = "admin,reviewer" ] || fail "staff roles missing"
[ "$($P -c "select count(*) from public.verification_rule_versions where is_active")" = "1" ] || fail "active rule set missing"
[ "$($P -c "select count(*) > 0 from public.system_config")" = "t" ] || fail "system settings missing"
[ ! -e "$DIR/scan-images" ] || fail "photo storage not cleared"
[ -e "$DIR/unrelated.txt" ] || fail "reset deleted a file outside the app's photo folders"

# 4. Audit behaviour afterwards is unchanged: changes are recorded; audit rows can't be deleted or edited, and the
#    application roles can't truncate the table (only the reset's own privileged owner connection could).
$P -c "insert into public.manufacturers (name) values ('Reset Check Maker')"
[ "$($P -c "select count(*) from public.audit_logs where object_type = 'manufacturers' and action = 'insert'")" = "1" ] || fail "new activity not audited"
$P -c "delete from public.audit_logs" >/dev/null 2>&1 && fail "audit rows could be deleted"
$P -c "update public.audit_logs set action = 'x'" >/dev/null 2>&1 && fail "audit rows could be edited"
for r in anon authenticated service_role; do
  for t in audit_logs verification_results review_decisions; do
    $P -c "set role $r; truncate public.$t" >/dev/null 2>&1 && fail "$r could truncate $t"
  done
done
$P -c "set role service_role; insert into public.audit_logs (action, object_type) values ('insert', 'forged')" >/dev/null 2>&1 && fail "service role could fabricate an audit row"
[ "$($P -c "select count(*) from public.audit_logs")" = "1" ] || fail "audit row changed"
# …and the clearing step now refuses, because this database has real data again.
node -e 'import("./scripts/lib/bootstrap-audit.ts").then(({ clearBootstrapAudit }) => clearBootstrapAudit("'"$URL"'", "development")).then(() => process.exit(1), () => process.exit(0))' \
  || fail "clearing ran on a database with real activity"
[ "$($P -c "select count(*) from public.audit_logs")" = "1" ] || fail "refused clear removed real activity"

psql -q -h 127.0.0.1 -U postgres -c "drop database $DB" >/dev/null; rm -rf "$DIR"
echo "LOCAL RESET TEST PASSED"
