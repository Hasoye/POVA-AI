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
| AI | `AI_PROVIDER=gemini` (MVP provider, development model `gemini-3.5-flash-lite`, set by `AI_MODEL_ID`; production allowed) or `anthropic`, with `AI_PROVIDER_API_KEY` + `AI_MODEL_ID`; dev stand-in otherwise (`AI_PROVIDER=dev`, `ai-dev-standin.ts`: deterministic fictional fixtures for local use and E2E; refused in production by env validation and by the module itself). Adapters live in `src/lib/server/ai*.ts` behind one `AiProvider` interface; shared instructions and schemas in `ai-shared.ts` | Gemini for the MVP |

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
| `POST /api/scans/:id/report`, `/request` | verified owner | Report a product (unverified intake) / Product Not Found notification request (multipart: name, manufacturer, editable notify email, `scanImageId` = the scan photo kept from the prefill (copied server-side), up to 3 photos in total → private `request-images`; scan photos stay linked — see decisions.md "Product not found + retry flow") |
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

## Physical surface coverage (2026-11-25)
Verification needs BOTH the required evidence AND confirmed physical surfaces; neither substitutes for the other.
- **Observed, never requested.** The frame analysis reports which surface(s) a photo actually shows (`surfaces`:
  front / back / left_side / right_side / top / bottom / cap / base / seal / label_section / other, each with confidence
  and visibility), its packaging structure with a confidence, and the legal manufacturer. The capture request is sent
  as context marked "not evidence"; no code path labels a photo by what was asked for (`viewOf` ignores the request).
- **Stored per photo** in the existing `extracted_features` (`surface_observation`, `packaging_observation`) — no
  schema change. Removing/replacing a photo cascades its observations, and everything is recomputed from the server's
  current photos (the client keeps no authoritative surface state).
- **Structure** is refined from all usable photos (`packagingConsensus`: confidence-weighted, "other_unknown" never
  votes): confirmed / tentative / unknown. **Required surfaces** (`requiredSurfaces`): front and back for every pack
  (round packs: the back of the label); while the structure isn't confirmed, one more distinct surface. Further
  panels, top/bottom, cap or seal are requested only when evidence is still missing there.
- **Confirmed** = high confidence, or medium and fully visible, in a usable photo. Low-confidence or partial sightings
  are uncertain and never count. Poor photos confirm nothing.
- `verificationEligibility()` blocks while any required surface is unconfirmed (also for "verify with the evidence we
  have"), and returns `missingSurfaces`; the 409 body includes it.

## AI model & usage protection (2026-11-25)
- **Model.** Gemini development model `gemini-3.5-flash-lite` (stable; image input; structured output via
  `responseMimeType` + `responseJsonSchema` on `v1beta/models/{model}:generateContent`). `AI_MODEL_ID` stays
  configurable and is validated as a model code; there is no automatic fallback to another model. No `temperature`,
  `top_p`/`top_k` or `thinkingBudget` are sent (deprecated for Gemini 3.x). The 2.5 models are restricted to projects
  that used them before, which returns 404 on generation although the model is still listed.
- **Preflight** (`ai-guard.ts` → `provider.preflight()`): a `models.get` metadata request (never a generation), cached
  30 min (60 s when inconclusive) and invalidated when provider/model/key change. Catalogue presence is reported as
  `catalogue_ok`, not as "generation works"; the one controlled inference test is an admin action (once per 10 min).
- **Budgets** (durable, existing `rate_limits` table, no migration; `pg_advisory_xact_lock` serialises reservations):
  `AI_BUDGET_PER_SCAN` (10), `AI_BUDGET_PER_MINUTE` (10, rolling), `AI_BUDGET_PER_DAY` (50, UTC). Every attempt is
  reserved BEFORE it is sent — failures, retries, manual, gallery and verification alike; frame analyses keep one per
  scan and per day for verification.
- **Retries**: at most `AI_MAX_RETRIES` (1) for transient (5xx/network/timeout) or malformed answers, only when the
  wait is ≤ 5 s; never for 400/401/403/404 or 429. Only the server retries; the client never auto-resubmits after a
  service error.
- **Circuit breaker** (per instance): configuration errors open it until the config changes or an admin allows
  requests again; 429 opens it for max(Retry-After, 30 s); 3 consecutive transient failures for 60 s; half-open lets
  exactly one request through.
- **Duplicates**: one active analysis per scan (409 `analysis_in_progress`), an `idempotency-key` per capture, and a
  perceptual hash (`image_phash`) — an (almost) identical photo of the same scan is kept with a copy of the earlier
  analysis and no AI request. Surface recognition itself is unchanged.
- **Errors** reach the client as `ai_unavailable` / `ai_rate_limited` / `ai_budget_exhausted` /
  `ai_temporarily_unavailable` / `frame_unreadable` with a safe code (`AI-404`, `AI-429`, …): the scanner pauses,
  keeps every photo and never shows a verdict. The evidence gate is untouched.
- **Observability**: `[ai:gemini] op model= diag= code= provider_status= ms=` log lines (no key, header or URL),
  `GET /api/admin/ai-usage` (admin), the "AI service" panel on the admin home, and `npm run ai:usage`.
- In-process parts (circuit, single-flight, idempotency cache, counters for tokens/duration) are per server instance;
  the budget counters are shared through the database.

## Autonomous inspection (2026-11-26)
"The user presents the product; the AI manages the inspection." One tap starts the scanner; from then on the
server's inspection (`src/lib/scan/inspection.ts`, pure and shared) decides what to pursue and when to stop.
- **Observations (AI)**: per photo, besides surfaces and legible evidence, the frame analysis reports details that
  are visible but unreadable (`unclear`: too_small / glare / blur / partially_visible / curved / obscured / angle /
  dark), details it is sure are not printed on the faces shown (`absent`), further legible details (`extras`: QR code,
  serial number, ingredients, regulatory marking, security marking) and ONE suggested movement from a fixed
  vocabulary (`suggestion`). Stored per photo in `extracted_features` (`inspection_details`) — no schema change.
- **Objectives (deterministic)**: front · back · barcode · manufacturer · batch/expiry (when the category needs it) ·
  one more side (structure uncertain) · at most one identifying extra seen but unreadable. Each is satisfied, not
  present (reported absent on enough distinct confirmed faces: 2 for flat packs, 3 otherwise), pursuing, or
  exhausted. Order adapts: whatever is shown first is recognised; a detail glimpsed-but-unreadable in the latest photo
  is pursued first.
- **Bounded attempts**: every analysed usable photo records one attempt (`inspection_attempt`, a scan-level
  `extracted_features` row with `image_id` null — durable, never reset by replacing/removing a photo): achieved /
  productive (added anything) / the instruction shown. 3 unproductive attempts per objective (2 for "another side", 1
  for an extra), at most 8 analysed photos, and the scan's request budget (frame analyses left before only the
  verification reserve remains) bound the inspection. A held, already-seen view (nothing sent) is reported by the
  scanner after 8 s (`POST /api/scans/{id}/held`, server-checked, never an AI call) and counts as an idle attempt.
- **Instructions**: one at a time, composed from fixed phrases by the packaging form, the unclear reason, the
  validated suggestion (must target the current objective, suit the form, not concern an absent detail) and the
  attempt number; never the line that just failed. Packaging text is never shown as an instruction.
- **Completion → verification**: when nothing is left worth pursuing (and at least one usable photo exists),
  eligibility is `with_limitations` and the scanner starts verification by itself — no Skip / Continue buttons.
  Completion is not authenticity: `positiveAllowed` (every required detail and face, or — as before — everything but
  a barcode when the photos alone identify one exact supported product) gates any positive verdict; otherwise the
  engine floors the outcome at "review recommended" with the limitations as the reason; photo details that disagree
  with no barcode to settle them are an unresolved conflict. Missing evidence is never a finding.
- **Results**: `audit.inspection` (summary per relevant detail + limitations) feeds the "Product inspection summary"
  on the result page, shown neutrally (no red for unavailable details).
- **UI**: no Front/Back or evidence checkmarks on the scanner (a hidden mirror of server progress stays for tests);
  one instruction pill; processing states "Checking product details…", "Analysing packaging…", "Reviewing collected
  details…", "Verifying your product…".
- **Sessions & cancellation**: one idempotency key per scanning session (`POST /api/scans` never creates a second
  scan for a repeated key, even concurrently — see Phase 31.1 below for who gets it back); leaving the scanner aborts
  the in-flight upload, stops the camera and timers and ignores late answers (a request a provider already accepted
  may still be processed and counted).
- **Latency instrumentation**: photo submissions return `Server-Timing` (prepare, hash, dedupe, ai, persist,
  progress, total); development builds also log `[scan:timing]` lines on the server and client.

## AI-assisted catalogue registration & scanner refinement (2026-11-26, Phase 31)
- **Admin reading of reference photos** (`src/lib/references/extraction.ts`, `src/lib/server/reference-ai.ts`,
  `POST /api/admin/extract`, `AiAssist.tsx`): after uploading packaging photos in Add product, ONE request reads all of
  them (name, brand, variant/flavour, size, manufacturer, category, country, barcodes, batch, MFG/EXP at source
  precision, security / regulatory markings, other identifiers). Output is schema-validated (strict, no nullable
  enums), barcodes check-digit verified, dates real or downgraded; packaging text is untrusted data. Suggestions fill
  EMPTY fields only (typed values are kept, the difference shown with "Use this"); unclear readings are offered, never
  filled. Admin only; same-origin; `AI_BUDGET_ADMIN_PER_DAY` (bucket `ai:admin`, inside the global budgets, keeps the
  verification reserve); readings reused by photo fingerprint (view + SHA-256 of each image) — the same photos are
  never sent twice, and the signed reading submitted with the form becomes the reference's check (no second call).
- **Reference ⇄ product consistency** (`src/lib/references/consistency.ts`, `ConsistencyPanel.tsx`): the stored reading
  (`reference_feature_values.consistency_check`, with its photo fingerprint) is compared deterministically with the
  CURRENT product details: consistent / conflict / uncertain / unreadable / missing per detail. Material conflicts
  (identity, brand, size, variant, manufacturer, barcode) block verification until the details are corrected or the
  photos replaced; missing or unreadable details never block; packaging design is not compared (redesigns are
  separate packaging versions). Verification requires a check of the CURRENT photos (changed photos = stale); only
  while the AI service is unavailable may staff record a manual comparison (`manual_consistency_check`, audited). The
  check never changes a reference's status, enables scanning or marks anything manufacturer-verified. Changing a
  product's identity (brand, name, size, variant) reopens its trusted references (verified → reviewed, audited).
- **Catalogue matching** (`src/lib/catalogue/matching.ts`): tolerant names (case, punctuation, word order, brand / size
  repeated in the printed name, `name_alias` expected features), sizes as quantities, decisive on size / variant /
  brand, manufacturer only supporting (or rejecting when clearly different), ambiguity preserved; diagnostics in
  `audit.identityMatch` (staff/audit only). Photo-to-photo disagreement uses the same rules (`detailsDisagree`). The
  frame analysis now also reads the variant (`observed_variant`).
- **Dates** (`src/lib/references/dates.ts`): "08/2026" / full dates / unknown; stored in the existing DATE columns as
  the first day of the period with `manufactured_precision` / `expiry_precision` = month beside it (no migration);
  displayed, compared and extracted at source precision. Batch dates stay on the reference, never on product identity.
- **Scanner**: spatial guidance — a detail not yet located is looked for on an area of the pack not shown yet (form-
  aware: box panels / base / top; bottle back label / further round / underside / cap; pouch back / sealed edges),
  "closer" only after it has been seen or every area shown; no instruction repeated while an untried one exists; a
  repeated side is answered with the next movement, never only "already captured". Wider guide (88 % width; the
  on-device ROI matches; capture is always the whole frame) and a shape-independent "close enough" (extent).
  Responsiveness: camera opens in parallel with scan creation; steadiness tracked before the tap and during
  cooldowns; 5 Hz sampling, 2 steady samples, 0.7 s success state, 0.9 s minimum gap. Client lifecycle marks
  (`pova:*` Performance marks, `src/components/scan/timing.ts`).
- **Product not found** shows the inspection summary (shared `InspectionSummary`), with a note that authenticity has not
  been established.
- `AI_IMAGE_MAX_EDGE` (default 1568) makes the model image size measurable on real devices; nothing else about the
  provider request changed.

## Camera stability, scanner initialisation & session resilience (2026-11-27, Phase 31.1)
- **Scan creation on intent.** Opening or reloading `/scan` prepares the camera only. `POST /api/scans` is sent by the
  Start scan tap (mobile) or the first gallery photo (desktop / fallback) through `ensureScan()` in `ScanFlow` —
  single-flight, so double taps, remounts and Strict Mode never send a second request. An unused scanner consumes
  none of the scan-creation allowance (unchanged: 20 per hour per client), however often the page reloads.
- **Camera session** (`src/components/scan/camera-session.ts`): one per document, not per React mount.
  States: idle → awaiting_permission → initialising → waiting_for_frame → ready, plus needs_gesture (autoplay
  refused; the Start tap plays it), denied, unavailable, interrupted (track ended / muted) and closed. One pending
  `getUserMedia` shared by every mount; reference-counted with a deferred stop (one task) so a Strict Mode remount
  keeps the stream; a stream that arrives after the scanner was left is stopped at once; one `play()` per element
  and stream. "Ready" requires a decoded frame (`requestVideoFrameCallback`, or a playing element with dimensions
  and `readyState ≥ 2`). No timeout while the permission prompt is open; a bounded wait (10 s) only for frames after
  access was granted. A denial is never re-requested automatically — only from "Try the camera again".
  Capture never runs without a ready camera and a scan (`capture()` hands its turn back otherwise).
- **Session resume** (`scan-session.ts`): after the scan is created, `sessionStorage["pova:scan-session"]` holds
  `{scanId, key, createdAt}` for this tab only (no token; the httpOnly pre-auth cookie or the signed-in session is
  what authorises), 2 h TTL. A document load with an entry calls `GET /api/scans/[id]/progress` (read-only, no AI,
  authorised like every scan route); while the scan is still capturing the scanner shows its progress and
  "Continue scan" (which creates nothing), with "Start a new scan instead" beside it. Completed, analysing, expired,
  foreign or missing scans are discarded. The entry is removed on analysis, Close scanner and "Start a new scan".
- **Idempotency is not authentication.** A repeated key returns the scan only if the requester already passes
  `authorise()` for it (owner, or that scan's pre-auth cookie); otherwise `409 session_pending` with no scan id and no
  cookie. A repeat for a scan that is no longer capturing is `409 session_closed`. The cookie is never re-issued for
  a repeat. The in-memory map (10 min, ≤5 000 entries, per process) only de-duplicates; correctness and security
  never depend on it (after a restart or on another instance, a repeat simply creates a new scan — one more hit
  on the normal rate limit, never a security issue).
- **Rate-limit answer.** `429 rate_limited` with `scope: "scan_create"` and `retryAfterSeconds` = time to the end of
  the fixed, epoch-aligned window used by `check_rate_limit`. The scanner shows "New scans are paused for a
  moment" with the exact time, releases the camera, never retries by itself, and keeps it distinct from the AI
  verification budget. "Back to home" is always available.
- **Diagnostics** (`scan-debug.ts`, `ScanDebugOverlay.tsx`, `POST /api/dev/scan-log`): development builds, or any
  build with `?scan-debug=1`. A bounded (150 events) sessionStorage log that survives reloads: document loads with
  navigation type, scanner mounts/unmounts, camera requests, stream start/stop, camera states, Start taps, scan
  creation / reuse / resume / rate-limit, runtime errors, and Next's "[Fast Refresh] … full reload" messages.
  Development builds relay events to the terminal as `[scan-debug] doc#N +Tms event …`; the route is 404 in
  production. No ids, keys, tokens, cookies, query strings, image or product data are recorded.

## Intelligent scanning, guidance & result recovery (2026-11-27, Phase 31.2)
- **Natural capture** (`src/lib/scan/autocapture.ts`): steadiness is measured after removing uniform brightness
  changes (phone auto-exposure); hand jitter keeps the steadiness count instead of resetting it; a new view held
  without large movement for `settleMs` (1.4 s) is captured even if never perfectly still. Blur is RELATIVE (softer
  than the sharpest recent sample) and plain packaging uses the crispness of its printed pixels, so a mostly white pack
  is not "blurred" forever. View hashes ignore cells near the median (noise on plain packaging no longer makes the same
  view look new). The server still judges every photo (deterministic blur/quality checks run before any AI call).
- **Stable guidance** (`holdGuidance`): neutral instructions stay ≥1.2 s before another neutral one replaces them;
  confirmations, processing, camera states and problems replace them at once. "Keep still for a moment" appears only
  after 0.7 s of settling. Plain wording throughout (see docs/decisions.md for the table).
- **Received ≠ useful**: every photo answer carries `lastImage.usable` and `lastImage.newEvidence` (the server's
  inspection outcome). The scanner shows "Photo captured" only for photos that added something, and only a photo that
  added nothing may be replaced by the next one — a repeated or unsuccessful capture never erases other evidence.
- **Bounded, evidence-aware inspection** (`src/lib/scan/inspection.ts`): instructions that led to other useful
  evidence may be repeated (the specific request beats a vaguer alternative); after `NO_EVIDENCE_FRAMES` (4) analysed
  photos in which nothing at all was read, the inspection stops (`noEvidence`). The scanner then shows "We can't read
  this product's details yet" (after 2) / "We couldn't read this product's details" with: a deliberate photo (manual
  shutter, same pipeline), the gallery, or Finish scan — which can only give "unable to verify". No automatic
  verification and no automatic captures in that state.
- **"Can't find the barcode?"** (`POST /api/scans/[id]/skip`, barcode only, current objective only): a durable
  `skipped` attempt ends the objective as `not_detected` with limitation `barcode_not_found` — never `absent`. The
  existing rules decide the result exactly as for a barcode that couldn't be read (positive only when the photos
  alone pin down one supported product; never when the barcode is needed to identify or to settle a conflict).
- **Analysis → verification → result**: the session is kept until the result is revealed, so a reload during
  verification returns to it (status `awaiting_auth`) without re-analysing; a lost or repeated analyze answer is
  followed through `/status` (bounded) instead of showing an error; if the verified person's scan can't be claimed
  (pre-auth cookie missing / expired) they get a specific explanation instead of a 404. Unmapped error codes no
  longer show a bare "Something went wrong".

## Production experience (2026-12-01, Phase 32)
- **Database round trips** (`src/lib/server/db.ts`): postgres.js, with `prepare: false` (required by the Supabase
  transaction pooler), sends any query with a plain string parameter only after a separate "describe" round trip, so
  such queries could never be pipelined. Transactions now send plain strings with the `unknown` type (705) — resolved
  by Postgres exactly as an unspecified type — and queue the role switch (and user claims) with `.execute()` before
  the caller's queries, so independent queries issued together share one round trip. Queries are lazy in postgres.js:
  the explicit `.execute()` is what guarantees the role/claims run first (regression test `tests/server/db-ordering`).
- `progress()` issues its ten independent reads together; a photo's evidence rows are written together; the photo
  upload to storage runs alongside the AI request; analysis stage updates are queued (ordered, settled before the
  answer and before any reset) instead of blocking the pipeline; the result page reads result, flags and account
  email together.
- **Verification → result**: no "Reveal result" step. A verified code (and username, if needed) opens the result at
  once ("Opening your result…" on the same sheet); signed-in scans go straight from the checks to the result. One
  navigation (`openResult`), one analysis. After the server has finished, the remaining progress checkmarks replay at
  120 ms each (was 380 ms each + 900 ms); nothing is shown as done before the server says so.
- **Camera after capture**: when verification starts, the scanner is `suspended` — flashlight off, camera released
  (stream stopped by the shared camera session, which also switches a lit torch off before stopping a track); it
  reopens only if the person returns to capture. A torch request that resolves after capture ended is reversed.
