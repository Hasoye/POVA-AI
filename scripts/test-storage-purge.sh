#!/usr/bin/env bash
# Verifies local private-storage retention: expired pre-auth scans and orphaned files are removed; live files kept.
set -euo pipefail
cd "$(dirname "$0")/.."
export PGPASSWORD="${PGPASSWORD:-postgres}"
DB=pova_purge_test; DIR=.data/purge-test; URL="postgres://postgres:${PGPASSWORD}@127.0.0.1:5432/$DB"
rm -rf "$DIR"; LOCAL_STORAGE_DIR="$DIR" bash scripts/dev-db.sh "$DB" --demo >/dev/null
P="psql -q -X -t -A -h 127.0.0.1 -U postgres -d $DB -v ON_ERROR_STOP=1"
EXP=e0000000-0000-4000-8000-000000000001; LIVE=e0000000-0000-4000-8000-000000000002
I1=f0000000-0000-4000-8000-000000000001; I2=f0000000-0000-4000-8000-000000000002; ORPH=f0000000-0000-4000-8000-000000000003
$P -c "insert into public.scans (id, pre_auth_token_hash, pre_auth_expires_at, status) values ('$EXP','x', now() - interval '1 hour','awaiting_auth'), ('$LIVE','y', now() + interval '1 hour','capturing');
       insert into public.scan_images (id, scan_id, storage_path, source, mime_type, bytes) values ('$I1','$EXP','$EXP/$I1.jpg','camera','image/jpeg',10), ('$I2','$LIVE','$LIVE/$I2.jpg','camera','image/jpeg',10);"
OLD=e0000000-0000-4000-8000-000000000003; REP=e0000000-0000-4000-8000-000000000004
I3=f0000000-0000-4000-8000-000000000004; I4=f0000000-0000-4000-8000-000000000005
U=d0000000-0000-4000-8000-0000000000be
$P -c "insert into public.scans (id, user_id, status, completed_at) values ('$OLD','$U','completed', now() - interval '31 days'), ('$REP','$U','completed', now() - interval '31 days');
       insert into public.scan_images (id, scan_id, storage_path, source, mime_type, bytes) values ('$I3','$OLD','$OLD/$I3.jpg','camera','image/jpeg',10), ('$I4','$REP','$REP/$I4.jpg','camera','image/jpeg',10);
       insert into public.user_product_reports (user_id, scan_id) values ('$U','$REP');
       insert into public.verification_results (scan_id, verdict, confidence, user_message, next_action, rule_version, initial_assessment, final_assessment, audit)
         values ('$OLD','strong_match','high','x','none','2026.11.1','strong_match','strong_match','{}');"
mkdir -p "$DIR/scan-images/$OLD" "$DIR/scan-images/$REP"
for f in "$DIR/scan-images/$OLD/$I3.jpg" "$DIR/scan-images/$REP/$I4.jpg"; do echo x > "$f"; touch -d '-31 days' "$f"; done
mkdir -p "$DIR/scan-images/$EXP" "$DIR/scan-images/$LIVE" "$DIR/scan-images/$ORPH"
for f in "$DIR/scan-images/$EXP/$I1.jpg" "$DIR/scan-images/$LIVE/$I2.jpg" "$DIR/scan-images/$ORPH/$ORPH.jpg"; do echo x > "$f"; touch -d '-1 hour' "$f"; done
echo x > "$DIR/scan-images/$ORPH/fresh.jpg"   # within the 10-minute grace period
out=$(node scripts/purge-storage.ts "$URL" "$DIR")
fail() { echo "FAIL: $1"; exit 1; }
[ "$($P -c "select count(*) from public.scans where id = '$EXP'")" = "0" ] || fail "expired pre-auth scan not deleted"
[ "$($P -c "select count(*) from public.scans where id = '$LIVE'")" = "1" ] || fail "live pre-auth scan deleted"
[ ! -e "$DIR/scan-images/$EXP/$I1.jpg" ] || fail "expired scan image file kept"
[ ! -e "$DIR/scan-images/$ORPH/$ORPH.jpg" ] || fail "orphan file kept"
[ -e "$DIR/scan-images/$LIVE/$I2.jpg" ] || fail "live image file deleted"
[ -e "$DIR/scan-images/$ORPH/fresh.jpg" ] || fail "file inside grace period deleted"
ls "$DIR/reference-assets"/*/*.jpg >/dev/null || fail "reference images deleted"
[ ! -e "$DIR/scan-images/$OLD/$I3.jpg" ] || fail "31-day-old completed scan photo kept"
[ "$($P -c "select purged_at is not null from public.scan_images where id = '$I3'")" = "t" ] || fail "purged photo not marked purged_at"
[ "$($P -c "select count(*) from public.verification_results where scan_id = '$OLD'")" = "1" ] || fail "verdict removed with photo"
[ -e "$DIR/scan-images/$REP/$I4.jpg" ] || fail "reported scan photo deleted"
echo "$out" | grep -q '"retentionDays":30' || fail "retention period not read from configuration"
echo "storage purge OK $out"
dropdb -h 127.0.0.1 -U postgres "$DB"; rm -rf "$DIR"
