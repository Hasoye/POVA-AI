# Architecture

> Functional source of truth: [`PRD.md`](./PRD.md). Visual source of truth: the Figma file. This doc describes *how* the PRD is implemented.

## Stack

| Layer | Choice | Why |
|---|---|---|
| Web app | Next.js 16 (App Router, TypeScript, React 19) | Mobile-first web app with camera access, server routes for all privileged work |
| Auth | Supabase Auth — phone/email OTP, no passwords | PRD §6: 6-digit OTP, persistent session |
| Database | Supabase Postgres + Row Level Security | PRD §41, §48: server-side authorization, least privilege |
| Storage | Supabase Storage, private buckets only | PRD §50: private by default, signed URLs |
| AI | Vision-capable LLM called **server-side only**, structured JSON output | PRD §46: validated output, never trusted directly |
| Verdict logic | Deterministic TypeScript engine (`src/lib/verification`) | PRD §45: critical behaviour must not live only in a prompt |

## Request flow (PRD §25)

```
Browser (camera)                      Next.js server routes                       Supabase
─────────────────                     ─────────────────────                       ────────
start scan ─────────────────────────► POST /api/scans  → creates pre-auth scan,   scans (user_id null,
                                       returns one-time token (httpOnly cookie)    token hash, 24h expiry)
capture frame ──────────────────────► POST /api/scans/:id/images
                                       • rate-limit • magic-byte check • size      scan-images bucket
                                       • strip EXIF • server path <scan>/<img>
                                       • quality check (AI stage "quality")        scan_images.usable
                                       ◄── evidence progress + next request        scan_evidence
                                       (src/lib/scan/evidence.ts)
"enough evidence" ──────────────────► POST /api/scans/:id/analyze
                                       1. identify product/variant (barcode + AI)  barcode_results
                                       2. load packaging versions, VERIFIED refs,  catalogue + references
                                          actionable counterfeit patterns          + intelligence
                                       3. AI compare (stage "compare"), retry ≤2   ai_analysis_runs
                                       4. parseAiOutput() → verify() engine
                                       5. store result + checks + conflicts        verification_results
                                       6. escalate if review.required              admin_reviews
                                       scan.status = awaiting_auth
verify (phone|email + username) ────► Supabase OTP → POST /api/auth/complete
                                       • complete_profile(username)
                                       • claim_scan(scan_id, token)                scans.user_id set
                                       ◄── verdict revealed immediately
```

Key properties:

- **The verdict is computed before auth but only revealed after it.** The result row is readable only by the scan owner (RLS), and a pre-auth scan has no owner until `claim_scan` succeeds.
- **AI never writes to the database.** The pipeline stores AI output as data in `ai_analysis_runs`; only the engine's result is written as a verdict.
- **Manufacturer verification** is a separate adapter (`ManufacturerVerification`), never inferred from images. No adapters exist yet; the interface is ready.
- **Regulator integration (NAFDAC)** is not built. It would be another adapter feeding evidence into the engine once authorised access exists (PRD §24).

## Code layout

```
src/
  lib/verification/   engine.ts (verdicts, conflict resolver, confidence), rules.ts (versioned rules),
                      ai-output.ts (strict schema), types.ts
  lib/scan/           evidence.ts — adaptive scanning progress & next-capture requests
  lib/security/       upload.ts — upload validation & safe storage paths
  lib/server/         env.ts — the only place server secrets are read (server-only)
supabase/
  migrations/         schema, security (guards + RLS + audit), storage
  tests/              local shim + SQL security tests
tests/                Vitest unit tests
docs/                 this documentation set
```

## Temporary MVP backend (current)

Supabase integration is paused by product decision. The MVP runs on infrastructure that already works, behind the same provider interfaces, so Supabase can replace each piece later without product changes:

| Concern | MVP now | Later |
|---|---|---|
| Database | Local PostgreSQL with the same migrations, RLS, integrity triggers and audit (queries run as `service_role` or `authenticated` + JWT subject) | Supabase Postgres (`DATABASE_URL`) |
| Auth | Development OTP provider (code shown in the server log; `/api/dev/otp` for tests) + signed httpOnly session cookie. Refused when `APP_ENV=production` | Supabase Auth (`AUTH_PROVIDER=supabase`) |
| Images | Local private directory (`LOCAL_STORAGE_DIR`, outside the web root), served only through owner- or staff-checked routes; `npm run storage:purge` removes expired/orphaned files | Supabase Storage |
| AI | `AI_PROVIDER=gemini` (development/evaluation, free tier) or `anthropic`, with `AI_PROVIDER_API_KEY` + `AI_MODEL_ID`; dev stand-in otherwise (`AI_PROVIDER=dev`, `ai-dev-standin.ts`: deterministic fictional fixtures for local use and E2E; refused in production by env validation and by the module itself). Adapters live in `src/lib/server/ai*.ts` behind one `AiProvider` interface; shared instructions and schemas in `ai-shared.ts` | Production provider TBD |

## Providers

| Concern | Production | Development / test (refused when `APP_ENV=production`) |
|---|---|---|
| Database | Supabase Postgres via `DATABASE_URL` (pooler), queries run as `service_role` or `authenticated` + JWT sub | Local Postgres with `supabase/tests/00_supabase_shim.sql` |
| OTP auth | Supabase Auth `signInWithOtp` / `verifyOtp`, session cookies via `@supabase/ssr` | In-process OTP stand-in + signed cookie; `GET /api/dev/otp` for automated tests |
| Storage | Supabase Storage private buckets | `.data/storage` (git-ignored) |
| AI | Vision model over HTTPS (`AI_PROVIDER=anthropic`) | Deterministic stand-in (`dev-standin-1`) |

## API (Flow 1)

| Route | Who | Purpose |
|---|---|---|
| `POST /api/scans` | anyone | Start a scan. A pre-auth scan gets a one-time token in an httpOnly cookie (24h). |
| `POST /api/scans/:id/images` | owner / token holder | Validate → normalise (strip EXIF) → quality checks → store → AI frame check → evidence progress |
| `POST /api/internal/eval/scans/:id/analyze` | test-only: requires server-held `EVAL_INTERNAL_TOKEN` (per eval run); 404 otherwise and in production | AI evaluation harness only: verifies incomplete fictional scans without the user evidence gate |
| `POST /api/scans/:id/analyze` | owner / token holder | Run the pipeline and store the verdict. **Does not return the verdict.** |
| `POST /api/auth/otp/send` | anyone (rate-limited) | Phone/email + username → code |
| `POST /api/auth/otp/verify` | anyone (rate-limited) | Verify → session → `complete_profile` → `claim_scan` |
| `GET /api/scans/:id/result`, `/images/:imageId` | verified owner (RLS) | Read the result and private images |
| `POST /api/scans/:id/report`, `/request` | verified owner | Report a product (unverified intake) / Product Not Found notification request (multipart: name, manufacturer, editable notify email, up to 3 optional extra photos → private `request-images`; scan photos stay linked — see decisions.md "Product not found + retry flow") |
| `POST /api/auth/signout` | signed-in user | End the session |
| `POST /api/admin/login/send`, `/verify` | staff emails only | Staff OTP sign-in (no enumeration, no signup) |
| `GET /api/admin/images` | staff | Private image access for review |
| Admin server actions (`src/app/admin/actions.ts`) | staff / admin (RLS) | All admin writes, executed as the staff user |

All state-changing routes need a same-origin `Origin` header (CSRF) and go through `check_rate_limit`.

## Status

| Area | Status |
|---|---|
| Verification engine, rules, AI-output validation | Built, tested |
| Flow 1: landing → adaptive capture → analysis → verify gate → OTP → result | Built. Unit, DB, API and e2e (desktop + mobile camera) tested |
| Supabase Auth / Storage, production AI adapter | Code written; **not yet run against real services** (no project or key in this workspace) |
| Scan history, report product, request verification, sign out | Built, e2e tested |
| Spot the Original game (`/game`, client-only, demo leaderboard) | Built, e2e tested |
| Demo mode for staging (`DEMO_MODE=true`: no DB/auth/storage/AI; metadata-only cookie; demo result) | Built, unit + e2e tested |
| Emerging anomaly clusters (PRD §21) | Built: pending review only, queued at 3 scans |
| Admin (PRD §40): staff OTP login, catalogue, packaging versions, identifiers, structured features, references + provenance + review, Counterfeit Intelligence + clusters, review queue, verification requests, rule versions, audit log | Built, e2e tested |
| Manufacturer portal (approved manufacturer users) | Database ready (RLS + approval); no UI yet |

## Evidence gate on user verification (2026-11-22)
`POST /api/scans/:id/analyze` enforces evidence eligibility server-side before any verification runs:
`verificationEligibility()` (src/lib/scan/evidence.ts) over server-computed progress. The same function decides which
button the upload/camera screens show, so UI and server cannot drift. The route reads nothing from the request body,
query or headers. Ineligible → `409 {"error":"evidence_required","required":{"missing":[…],"barcodeNeededFor":…,"next":{…}}}`,
the scan stays `capturing`, no verdict is produced. The scan is locked (`capturing → analyzing`) before the check so
photos can't change between check and run.
The AI evaluation harness uses `evaluateScan()` via the internal route above; there is no client flag that skips the gate.
