#!/usr/bin/env bash
# Linux/CI wrapper around the cross-platform scripts/dev-db.ts.
set -euo pipefail
DB="${1:-pova_dev}"
export PGPASSWORD="${PGPASSWORD:-postgres}"
# Extra flags (e.g. --demo for the fictional demo dataset used by the e2e/storage tests) are passed through.
DATABASE_URL="postgres://postgres:${PGPASSWORD}@127.0.0.1:5432/$DB" node scripts/dev-db.ts "$DB" "${LOCAL_STORAGE_DIR:-.data/storage}" "${@:2}"
