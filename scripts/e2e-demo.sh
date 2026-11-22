#!/usr/bin/env bash
# DEMO_MODE end-to-end run against the production build with ONLY DEMO_MODE=true:
#  - the build is copied to a temp dir WITHOUT any .env* files (next start would otherwise auto-load .env.local),
#  - the server starts under `env -i` (no APP_ENV, DATABASE_URL, SESSION_SECRET, AUTH/STORAGE/AI providers, Supabase or AI keys),
#  - first, the same build WITHOUT DEMO_MODE must fail strictly (no silent fallback to demo mode),
#  - then Playwright's demo project runs. Requires `next build` first.
set -euo pipefail
cd "$(dirname "$0")/.."
RUN="$(mktemp -d /tmp/pova-demo-run.XXXXXX)"
tar --exclude='./.env*' --exclude=./node_modules --exclude=./.git --exclude=./.data --exclude=./test-results -cf - . | tar -xf - -C "$RUN"
ln -s "$PWD/node_modules" "$RUN/node_modules"
if ls -A "$RUN" | grep -q '^\.env'; then echo "refusing: .env file present in demo run dir" >&2; exit 1; fi
ffmpeg -loglevel error -y -loop 1 -i tests/e2e/fixtures/product.jpg -t 30 -r 10 -vf "scale=640:852,format=yuv420p" /tmp/fake-camera.y4m
start() { (cd "$RUN" && env -i PATH="$PATH" HOME="$HOME" "$@" setsid npx next start -p 3200 > /tmp/pova-e2e-demo-server.log 2>&1 &); for i in $(seq 1 40); do curl -sf http://localhost:3200/ >/dev/null && return 0; sleep 0.5; done; return 1; }
stop() { fuser -k 3200/tcp >/dev/null 2>&1 || true; sleep 0.5; }
trap 'stop; rm -rf "$RUN"' EXIT
stop

# 1) No DEMO_MODE and no backend env → the real path must refuse (strict env validation), not fall back to demo.
start
code=$(curl -s -o /tmp/pova-nodemo.json -w '%{http_code}' -X POST -H "origin: http://localhost:3200" http://localhost:3200/api/scans)
if [ "$code" = "201" ] || grep -q '"demo"' /tmp/pova-nodemo.json; then echo "FAIL: scan created without DEMO_MODE (silent fallback)" >&2; exit 1; fi
echo "strict without DEMO_MODE: POST /api/scans -> $code (expected failure)"
stop

# 2) ONLY DEMO_MODE=true.
start DEMO_MODE=true
E2E_DEMO_BASE_URL=http://localhost:3200 npx playwright test --project demo "$@"
