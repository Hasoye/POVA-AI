# Testing

PRD §56–§58. A feature is not complete because it compiles.

## Commands

```bash
npm run test:e2e       # fresh local DB + production build on :3100 + Playwright (desktop & mobile camera)
npm run db:dev         # (re)create the local dev database with fictional seed data
npm run test:storage   # local storage retention/purge
npm run eval:ai        # real-AI evaluation, 14 scenarios (needs AI_PROVIDER_API_KEY, AI_MODEL_ID in env or .env.local); EVAL_DRY=1 harness check
npm run test:gemini-mock  # Gemini adapter end-to-end through the app against a local mock endpoint (no key)
npm run test:ai-protection # AI usage protection: 10 scenarios against a mocked Gemini network (needs a build; no live quota)
npm run ai:usage          # read-only: today's AI attempt counters from the local database
npm run test:e2e:demo  # production build started with ONLY DEMO_MODE=true (no DB/auth/storage/AI vars) on :3200 + Playwright demo project
```


```bash
npm run typecheck      # tsc --noEmit, strict + noUncheckedIndexedAccess
npm run lint           # eslint (typescript-eslint strict, secret-access rule)
npm test               # vitest unit tests
npm run test:db        # migrations + RLS/security tests on a throwaway Postgres
npm run check:secrets  # committed-secret scan
npm run check          # all of the above except test:db
```

## Coverage today

| Category | Where | Count |
|---|---|---|
| Verification rules, conflict resolution, AI-output validation, prompt injection | `tests/verification/engine.test.ts` | 38 |
| Adaptive scanning, upload security | `tests/verification/scan-and-upload.test.ts` | 10 |
| Database: RLS, authorization, integrity guards, audit, OTP rate limit, pre-auth claim, usernames, retention eligibility and holds, cluster independence | `supabase/tests/10_security_tests.sql` | 72 |
| Image quality heuristics (incl. calibration on evaluation photos), EXIF stripping | `tests/server/image-quality.test.ts` | 7 |
| Phone/email normalisation, production provider guard | `tests/server/auth-env.test.ts` | 16 |
| Real AI adapter (mocked network): forced schema, key handling, rejects Verified-by-Manufacturer and extra fields, provider failures | `tests/server/ai-adapter.test.ts` | 5 |
| Gemini adapter (mocked network): request shape, header-only key, inline images, schema conversion, thought parts ignored, strict validation, 429 retry with retryDelay, safe failures | `tests/server/ai-gemini.test.ts` | 6 |
| eval:ai preflight: .env.local parsing, missing key exits 2, key never printed | `tests/server/eval-preflight.test.ts` | 3 |
| Supabase-safe RLS suite (rollback-wrapped, same assertions) | `supabase/tests/supabase_rls_check.sql` | 72 |
| Real-services e2e (needs credentials, see integration-runbook.md) | `tests/e2e/real/real-flow.spec.ts` | 2 |
| Rate-limit client key (spoofed forwarding headers) | `tests/server/client-key.test.ts` | 2 |
| E2E: scan history, report, sign out, returning user keeps account; unsupported product → request verification; cross-user report/request blocked | `tests/e2e/user-features.spec.ts` | 3 |
| E2E: admin access control and no enumeration; catalogue + audit attribution; reference trust workflow; Counterfeit Intelligence statuses; rule versions; review queue; reviewer limits | `tests/e2e/admin.spec.ts` | 3 |
| Storage retention: expired pre-auth scans + orphan files purged, live files kept | `scripts/test-storage-purge.sh` (`npm run test:storage`) | 7 checks |
| E2E: desktop flow (Strong Match, phone, wrong OTP, session reuse) · barcode-of-another-product → Major Mismatch (email) · poor photo → guidance · mobile guided camera flow · pre-auth/other-user result isolation · CSRF · OTP rate limit · security headers · responsive 375/768/1280/1440 | `tests/e2e/*.spec.ts` | 12 |

### PRD §57 verification cases — all covered

valid reference + clean scan · barcode-only · barcode match/packaging differs · barcode mismatch · old legitimate packaging · new legitimate packaging · multiple valid versions · wrong size/variant · poor quality · glare · no barcode · unsupported product · confirmed counterfeit pattern · only unverified social report · pattern vs newer legitimate packaging · visual mismatch/text match · AI overturns initial assessment · unresolved conflict → Review · insufficient evidence → Unable · manufacturer image match → Strong Match · manufacturer verification succeeds · fails · malformed AI output · external provider failure.

### PRD §58 security cases

| Case | Status |
|---|---|
| Can't access another user's scans | DB test ✓ |
| Can't access admin data | DB test ✓ (endpoint tests pending with API routes) |
| Manufacturer can't edit another manufacturer | DB test ✓ |
| Unverified evidence can't become trusted automatically | DB test ✓ |
| Private images not publicly accessible | DB test ✓ |
| Private keys never reach frontend | `server-only` + ESLint rule ✓; bundle scan pending with build |
| Unauthorized DB access blocked | DB test ✓ (anon has no access) |
| Wrong type / oversized / path traversal uploads rejected | Unit ✓ |
| OTP abuse rate-limited | DB test ✓ (route wiring pending) |
| Malformed AI output can't create a verdict | Unit ✓ |
| Prompt injection can't alter rules | Unit ✓ |
| Unsupported products get no fabricated verdict | Unit ✓ |
| Unverified fake report can't create Major Mismatch | Unit ✓ |
| Secrets not committed | `check:secrets` ✓ |

## Still to add (with the API and UI)

API/integration tests for each route, auth/OTP flow against a Supabase test project, end-to-end (Playwright) for scan → verify → result → history, responsive tests against Figma breakpoints, dependency audit in CI.

## Capture & verification UX (2026-11-22)
- Unit: `tests/verification/next-view.test.ts` — package-aware next view (flat, carton, bottle/jar, can, medicine), barcode fallback gating, evidence-based sufficiency, recomputation after removal, view labels, stage parsing.
- E2E: desktop flow covers empty state, front → "Next: Back of the box", both views visible, replace, remove (evidence + guidance recalculated), live stages to "Checks complete", result at 1440/1280/768/375; the unreadable-barcode path (dev stand-in: blue back photo) → "One more detail needed: Barcode" → closer photo requested (repeated failures never reveal manual entry; replace/remove recalculate; "Verify with the evidence we have" → engine decides, result shows "Barcode — Not available" + "We couldn't read a barcode from the provided photos."; unit tests lock that the shortcut is withheld when the barcode is needed for exact identification or a conflict, or other evidence is missing, and that a missing barcode alone doesn't lower verdict/confidence); barcode read from a photo belonging to another product (dev stand-in: green back photo) → Major Mismatch; no manual barcode input anywhere on desktop or mobile (UI, `POST /barcode` is 404, DB constraint); retake replaces a poor photo; mobile 375 upload fallback + "Scan with your camera instead".
- Mobile pill + flashlight (2026-11-22): the instruction is a glass pill inside the camera directly above Tap to scan (centred, compact, same computed glass as the gallery control, never truncated, single occurrence); flashlight unit tests (`tests/verification/torch.test.ts`: capability detection, on/off via constraints with read-back, unsupported, constraint failure, ended stream) and E2E with a mocked torch capability (toggle on/off, reset when the stream ends, rejected constraint → unavailable + feedback, no crash). The test camera has no torch, so the control is disabled there.
- Mobile final refinement (2026-11-22): instruction under Tap to scan and not duplicated in the camera view; desktop checkpoint look (no border/background, 13px, `--muted-2`, check icon when done); no Verify now — verification starts automatically exactly once (request counted), never while evidence is insufficient, and never when server progress says insufficient even if every checkpoint looks done; long instructions wrap instead of truncating; mobile menu link consistency, active state only on /history, Sign out separation and 44px targets, CTA colours equal the desktop tokens, 375×640 usable.
- Hands-free mobile capture (2026-11-24): `tests/verification/autocapture.test.ts` (on-device frame checks on synthetic frames; state machine: one Start tap, steady-before-capture, single-flight uploads, cooldown, duplicate-view prevention, retake/removed views, low light/glare/blur instructions, poor-photo and failed-analysis handling with pause, auto-finish on server eligibility, manual shutter). E2E: `mobile-flow.spec.ts` (static fake camera: auto front, "Turn the product" instead of a duplicate, manual fallback for the back, same camera track throughout, never two uploads in flight, recoverable AI failure on camera and upload) and `hands-free.spec.ts` (project `mobile-auto`: a fake camera that turns the pack — one tap, front and back captured automatically, verification once).
- Mobile scanner (2026-11-22, guided-session correction): checkpoints are the shared desktop evidence checkpoints (no Front/Back chips); E2E asserts they complete progressively, reverse on removal, stay incomplete for an unreadable barcode with the current one in sight, flowing guidance without dialogs, and that the page is never widened (layout viewport = device width). Unit: `NextView.targets`; drift guard that both screens render `AiChecks` from server progress.
- Mobile scanner (2026-11-22): `tests/e2e/mobile-flow.spec.ts` — camera-first start with labelled flash/close/gallery; capture → "Front captured" → adaptive next view (carton back; pouch front+back only; jar back label); remove a view → Verify now disappears; retake keeps two views; gallery opens the approved upload flow with camera captures carried over and returns to the camera; unreadable barcode → "Move closer to the barcode" + shared no-barcode continuation, no manual entry; poor capture → "Too blurry" and the retake sends `replaces`; stage loader without percentages; permission denied → gallery fallback without technical errors; 375×812 / 390×844 / 430×932 / 375×640 with all controls on screen and no page scroll. Unit: every next view has one short camera instruction; drift guard that CameraCapture holds no evidence rules.
- Final refinement (2026-11-22): E2E asserts the upload empty state (no body copy, subheading smaller than the page heading), no "AI checks" label with checkpoints present, upload icon on the needed-next slot and Replace, full-width Verify now with no banner, primary action within the viewport at 1440×900 and 1280×800 (also with 3 views), result hero (verdict + "High confidence" chip + one reason; explanation moved lower), mobile hero above the photos, My scans two columns at 1440/1280/768 and one at 375, no Sign out on My scans, whole history card opens the result, and stale-session recovery (deleted user → signed out, no FK error, no scan attached).
- Evidence gate: `tests/server/evidence-gate.test.ts` (shared rule, drift guard, no request-controlled bypass), `tests/e2e/evidence-gate.spec.ts` (direct API rejected for unidentifiable product, conflicting details, missing medicine batch/expiry, front-only incl. forged flags/tokens; eligible no-barcode scan accepted), `npm run test:eval-internal` (harness evaluates incomplete scenarios via the internal route).
- Surface-aware scanning (2026-11-25): `tests/server/evidence-gate.test.ts` "physical surface gate" (front-only, front shown again, duplicates, uncertain/partial, no surface data, poor photo, removed back, evidence still needed, two surfaces in one photo, uncertain structure, all pack types, no-barcode continuation, forged client completion); `tests/verification/next-view.test.ts` (labels from observed surfaces, never the request); `tests/server/ai-dev-standin.test.ts` (the stand-in recognises surfaces from the photo — tilted/zoomed/dimmed fronts never become the back); `tests/server/request-prefill.test.ts`. E2E: `surface-regression.spec.ts` (project `mobile-surface`, mandatory real-device regression: front → tilted/shifted/dimmer fronts → back), `evidence-gate.spec.ts` (direct API: front shown again for the back → 409 `missingSurfaces`; back → allowed; back removed → 409), `desktop-flow.spec.ts` (the same front uploaded again isn't the back), `user-features.spec.ts` (Product Not Found prefill, preview, remove/replace, refresh, server-side copy; owner-only scan photos), `mobile-hydration.spec.ts`.
- Fake cameras: `node scripts/fake-camera.ts` (`npm run e2e:fake-camera`) builds the recordings with FFmpeg in the OS temp folder, full-range JPEGs converted with `scale=out_range=tv` and tagged `-color_range tv` (yuv420p) — without it Chrome showed a false glare warning on Windows. Chrome comes from `CHROME_PATH` or the usual install location (else Playwright's browser); `FAKE_CAMERA`, `FAKE_CAMERA_TURN`, `FAKE_CAMERA_TILT`, `FAKE_CAMERA_DIR` override paths.
- Security: `/status` returns only neutral stage data before verification; another client cannot delete a scan's photos.

## Product not found + retry (2026-11-22)
- Unit (`tests/verification/retry-and-request.test.ts`): `retryChecklist` ordering, dynamic guidance, dedupe and cap; `RequestInput` email normalisation and validation.
- DB (`10_security_tests.sql`): `notify_email` format check; request image MIME check; anon can't read request images; the owner and staff can, other users can't; users can't write image rows.
- E2E desktop (`user-features`):
  - Product not found page: heading, copy and the not-fake note, with no verdict hero.
  - Email prefill.
  - Client validation: no POST until valid.
  - Wrong file type refused; file row add/remove; upload via the chooser; multipart submit.
  - Thank-you state replaces the heading; promo with an inert CTA; remembered on reload.
  - 390px layout with no overflow.
  - Server 400s for a bad email, a short name and a GIF.
- E2E desktop (`desktop-flow`): retry card with a lighting tip and "Retry image" replacing the poor photo; a scan that can't start shows a retry page, and Try again recovers.
- E2E mobile (`mobile-flow`): one glare capture → pill only; two → retry sheet with glare guidance; Retry scan closes it and the camera captures.

## Spot the Original (2026-11-22)
- `tests/e2e/game-desktop.spec.ts`:
  - default state: two products side by side, nothing selected, no confirm button;
  - image names don't reveal the answer;
  - selecting and changing a selection (mouse and keyboard); no submit until "Am I right?";
  - correct answer: +10 and the streak modal (Escape closes it);
  - incorrect answer: Fake / Original labels and three Key differences;
  - Try again: same round, score unchanged, no reload, a retry earns no points;
  - all 5 rounds, including the 250 ml and barcode-rule clues; "You got X out of 5"; Play again resets;
  - Verify a product links to `/scan`;
  - leaderboard closes via the close button (focus returns), Escape and outside click;
  - sound toggle is aria-pressed with no audio element;
  - nav and footer Play game link to `/game`.
- `tests/e2e/game-mobile.spec.ts`:
  - at 320/375/390/430px: products stacked and nearly full width, full-width confirm, no horizontal overflow in the default, incorrect, streak and correct states;
  - leaderboard and streak are bottom sheets anchored to the bottom that close;
  - menu Play game opens `/game`.
- `user-features`: the Product not found "Play now" links to `/game`.
- Game refinements (2026-11-22):
  - result appears before any streak; no streak after individual rounds; the streak follows completion once per session;
  - the first round fits the viewport at 1440×900, 1366×768 and 1280×720;
  - mobile "Am I right?" is fixed at 320×568, 375×667, 390×844 and 430×932, doesn't cover the second product, and disappears after confirming;
  - music: one `<audio>`, paused until the first interaction, mute and unmute (also by keyboard) resume rather than restart, keeps playing across rounds;
  - leaderboard: opens and closes with animation, its body scrolls, page scroll is locked;
  - the nav stays opaque (alpha ≥ 0.95) after scrolling.
- Music + nav fixes (2026-11-22):
  - Sign out is absent from the desktop nav and the mobile menu;
  - the only round floating button in the game is the lavender music control; there is no Next dev indicator;
  - the music preference starts on; the first interaction calls `play()` exactly once;
  - mute pauses and unmute resumes, also by keyboard;
  - one `<audio>`, never re-created, across rounds;
  - the source is `/game/audio/spot-the-original-loop.mp3`: 200, `audio/mpeg`, decodes to more than 15 s, RMS above 0.1;
  - `tests/server/next-config.test.ts` checks `devIndicators: false`.
  - Production builds don't run React Strict Mode's double mount, so the music was also checked by hand under `next dev` in Chrome (desktop and mobile) by measuring the element's live output signal.
- Demo mode (2026-11-22):
  - `tests/server/demo-mode.test.ts` runs with every backend variable removed and tripwires on env/DB/auth/storage/AI. It covers:
    - session, scan creation (UUID, same-origin), and three captures giving front → back label → barcode → sufficient;
    - invalid type, missing file, foreign scan and bad origin refused;
    - remove, retake and replace recalculating guidance backward and forward;
    - analyze returning every real stage key `done`, gated like production; status;
    - report, request and result routes refusing with 403;
    - cookie tamper and size limits;
    - `serverEnv()` staying strict.
  - `tests/e2e/demo-mode.spec.ts` (via `npm run test:e2e:demo`): landing "Verify product →"; the desktop guided upload with remove and retake through the progress screen to the demo result (no OTP, no claims, no %, barcode rule, no report/request, no third-party uploads); mobile camera to the demo result; the game.
  - The normal `desktop-flow` test also checks the CTA. `scripts/e2e.sh` now runs only the desktop and mobile projects.

## AI usage protection (2026-11-25)
`npm run test:ai-protection` builds nothing itself (run `npm run build` first), creates a throwaway database
`pova_ai_protect`, starts a mocked Gemini endpoint on :3398 and the app on :3303, and restarts the app per scenario:
404 incident (10 photos → 1 generation request), preflight 404 (0 requests), 401/403 (1 each), 429 (1, then limited),
503 (≤3), malformed output (2, both counted), duplicates + idempotency, per-scan and per-minute budgets under 12
concurrent submissions, compare failure (no verdict, evidence kept, explicit retry), and the daily budget refusing
verification. It also checks the key never appears in logs. Unit tests: `tests/server/ai-errors.test.ts`,
`tests/server/ai-gemini.test.ts`, `tests/verification/autocapture.test.ts` ("AI service failures stop the scanner").
E2E: `mobile-flow.spec.ts` — provider unavailable (AI-404) pauses after ONE request with no follow-ups over 10 s and a
disabled shutter; 429 waits for an explicit retry. `scripts/e2e.sh` raises the budgets suite-wide (many scans on one
server); protection itself is tested by the script above. None of these send anything to the real Gemini API.

## Autonomous inspection (2026-11-26)
- Unit: `tests/verification/inspection.test.ts` — orientation (front/back first), repeated surfaces, form-aware
  wording, targeted recovery per unclear reason, validated suggestions, no repeated instructions, bounded and idle
  attempts, multiple unavailable categories, "not present" only when established, global/budget bounds, extras,
  summary relevance, and engine integrity (limited inspection never positive, missing evidence never a finding,
  verified discrepancies still reported, conflicting details unresolved).
- E2E with the DETERMINISTIC scripted camera (`tests/e2e/support/scripted-camera.ts`: a canvas stream the test sets
  explicitly): `mobile-inspection.spec.ts` (no-barcode pouch end to end with neutral summary; barcode recovered after
  "Bring the barcode closer"; back-first; leaving during analysis; one scan per session) and
  `surface-regression.spec.ts` (tilted / shifted+zoomed / rotated+dimmer fronts never satisfy the back; the back is
  shown only after those assertions; a round jar case).
- Dev stand-in colour hooks added: orange = pouch back with no barcode, olive = barcode too small, teal = readable.
- `scripts/e2e.sh` needs PostgreSQL on 127.0.0.1:5432; scripted-camera tests take ~1 minute (idle attempts).

## Phase 31 (2026-11-26)
- Unit: `tests/verification/catalogue-and-references.test.ts` — matching fixtures (exact, naming variations, aliases,
  sizes as quantities, flavours, materially different variants, ambiguity, brand-only, disabled, newly registered,
  diagnostics), dates (month/year, full, invalid, display, order), extraction validation (check digits, missing vs
  unclear, impossible dates, injected fields), consistency (custard example, variations, optional evidence, barcodes,
  variants, uncertain). `tests/server/reference-intake.test.ts` — the approval gate (conflict, unchecked/stale, manual
  only when AI unavailable). `tests/server/ai-gemini.test.ts` — extraction request shape and validation.
- `npm run test:ai-protection` scenario 11 — admin reads: 401/403, reuse, own daily budget, separate observability.
- E2E: `admin-registration.spec.ts` (AI-assisted Add product end to end, kept vs filled, month precision, conflicts
  block verification, replacing photos → stale → re-check), `mobile-perf.spec.ts` (SIMULATED lifecycle timings with
  budgets; wide and narrow packs; actionable guidance after a repeated side), PNF summary in `user-features.spec.ts`.
- `npm run https:check [url]` — local HTTPS trust diagnostics (verification stays on).

## Phase 31.1 — camera stability & session resilience (2026-11-27)
- Unit: `tests/verification/camera-session.test.ts` (one request across Strict Mode remounts, no permission timeout,
  ready only on a decoded frame, late stream released, deferred release, refused `play()` → gesture, no automatic
  re-request after denial, bounded frame wait, interrupted / unavailable, one `play()` per element+stream, re-attach
  keeps watching). `tests/verification/scan-session-storage.test.ts` (identifiers only, TTL, validation, blocked
  storage, diagnostics drop identifiers). `tests/server/scan-session-create.test.ts` (one insert and one rate-limit
  hit per key incl. concurrency, reuse only with access, no cookie re-issue, `session_closed`, account scoping,
  429 with exact reset).
- E2E `tests/e2e/mobile-lifecycle.spec.ts` (Chromium, scripted camera with `delayMs` / `deny` / `rejectFirstPlay`):
  zero scans on open and on three reloads; one scan for a triple tap; slow creation; slow permission; denial without
  loop; refused play; leaving mid-permission releases the late stream; reload resumes the same scan; "Start a new
  scan instead"; Close → next visit is a new scan; ownership from a second browser; rate limit (20 pre-requests from
  one forwarded address) → paused card, no retry, camera released; diagnostics overlay counts loads/reloads.
- WebKit: not run here (the Playwright WebKit download is blocked in this environment). Real iPhone Safari remains
  the deciding test — see README "iPhone Safari checklist".

## Phase 31.2 — intelligent scanning & recovery (2026-11-27)
- Unit: `tests/verification/natural-capture.test.ts` (jitter + exposure drift captured, plain packaging capturable,
  constant motion never captured, genuine motion blur held back, robust view hash, wide/tall packs, stable guidance),
  `tests/verification/evidence-driven-scanning.test.ts` (empty AI readings bounded, evidence kept, plain wording,
  barcode skip semantics and restrictions, no unsupported verdict), `tests/server/scan-skip-route.test.ts`.
- E2E `tests/e2e/mobile-scanning-recovery.spec.ts`: unreadable product → sheet → manual photos → bounded → explicit
  finish → "unable to verify"; "Can't find the barcode?" → result shows "not found"; reload during verification;
  lost analyze answer; claim failure explained; wide corners intact.
- Not covered automatically: real camera autofocus/exposure, iPhone Safari, live Gemini on real packaging.

## Phase 32 (2026-12-01)
- Unit: `tests/server/db-ordering.test.ts` (role/claims queued before the caller's queries; string parameters typed
  as unknown), manufacturer guidance in `evidence-driven-scanning.test.ts`, updated `inspection.test.ts`.
- E2E: `mobile-result-transition.spec.ts` (code → result automatically, no Reveal step; signed-in → result with no
  code step; sign-in in another tab; one analysis, one navigation; flashlight off + camera released before
  verification, no reopening during the code step), `responsive-result-copy.spec.ts` (320/375/390/430/1440 px),
  updated `user-features.spec.ts`.
- Latency method (local, isolated DB, dev providers): a TCP proxy between the app and Postgres adds a fixed one-way
  delay (0 / 15 / 35 ms) to model app↔database distance; one scripted journey (create → 2 photos → analyze → code →
  result page) timed over 5–7 runs, medians reported. Hosted (Vercel ↔ Supabase) latency itself was NOT measured.

## Phase 40A — AI cost analytics (2026-12-03, review corrections v2)

No test makes a live Gemini request; everything runs on local databases.

- `tests/server/cost-analytics.test.ts` (unit): usage metadata kept as reported (also on error responses), missing fields
  unknown; the cost engine; instrumentation through the real usage guard (successes, retries, failures, refusals,
  consumer/admin separation, concurrency, dispatch-time stamps, analytics failures never interrupting verification,
  permanent failures pausing recording without slowing later requests, server-cancelled timeouts never retried);
  rate card and exchange rate chosen per attempt time, including a retry straddling a change; measurement classes
  (historical, in progress, fully measured, genuinely zero, partial, missing records) and that historical or missing data
  is never ₦0; readiness refusing favourable verdicts on incomplete data and counting only the post-instrumentation
  population; package contribution against the executive report; the monthly plan's welcome-check acquisition cost,
  other unsuccessful attempts, outstanding obligations, foreign-infrastructure VAT and provisional taxes.
- `supabase/tests/30_cost_analytics_tests.sql` (`npm run test:db`): seeds (incl. the reconciled ₦120k + accountant fixed
  costs), RLS, insert-only service role, no UPDATE/DELETE/TRUNCATE, duplicates ignored, backdating refused, actor checks,
  history unchanged by new rates, Activity Log entries, and the admin-only reconciliation functions (anon, consumers and
  reviewers refused; `rate_limits` itself stays unreadable).
- `npm run test:ai-protection` (real server, mocked Gemini): provider requests = sent usage records in every scenario;
  scenario 15 checks stored counts and cost, an unwritable analytics table (verification unaffected, one request per
  photo, the photo not held up) and durable gap detection from the per-scan counter.
- `node scripts/bench-ai-recording.ts` (optional, local): upload latency with analytics absent (BASELINE_DIR), working,
  failing and blocked by a lock.
- `tests/e2e/admin-costs.spec.ts`: access control, every section, measurement and recording-health panels, audited
  assumption changes, invalid input refused.

## Phase 40A — final security remediation and Product Not Found reliability (2026-12-04)

- `npm run test:db` runs migrations 1–14 with suites 10, 20 and 30; `WITHOUT_GAME=1 npm run test:db` runs migrations
  1–12 + 14 (13 deferred, as in production) with suites 10 and 30. Suite 30 creates its own fixtures (ids `c…`) and no
  longer depends on the game suite. It covers: seeds effective at execution time with a separate research date; the
  governance switch (collection off by default, refused for the app while off, owner-only, needs an approved retention
  period and reference); forged/backdated/future timestamps refused for every application role; occurrence-time window;
  scans that do not exist; impossible token and cost values refused, suspicious ones kept and flagged by the database;
  full assumption validation (missing / unknown keys, strings, booleans, objects, nulls, ranges, integers, > 8 KiB,
  arrays, scalars); historical invoices; an API-shaped login (`pova_test_authenticator`) unable to SET ROLE to the owner
  or to use custom settings; trigger functions not callable; a mistaken EXECUTE grant still refused by the anonymiser;
  function EXECUTE / search_path / SECURITY DEFINER inventory; staff account deletion keeping accountability; consumer
  erasure, orphaned and retention anonymisation preserving every total; the immutable anonymisation log.
- `tests/server/finance-assumptions-sql.test.ts`: the database's assumption key table equals the zod schema (keys,
  bounds, integer and nullable fields, strictness); the shared "version in force" rule.
- `tests/server/product-request.test.ts` and `tests/server/request-submit-outcome.test.ts`: Product Not Found — success
  only after the request and its photos commit together; storage / database failures save nothing and remove stored
  photos; duplicates and races; only a 201 with the request id (or a 409 already_requested) is shown as saved.
- `tests/e2e/user-features-product-request.spec.ts` (desktop) and `tests/e2e/surface-regression-product-request.spec.ts`
  (scripted camera): database-confirmed submissions; proxy 200 pages, redirects, bare 201s and network loss never show
  "Thank you"; injected photo-storage and database failures save nothing and leave no orphaned photo; double click,
  repeated and concurrent submissions; signed-out, someone else's scan, cross-site and expired sign-in (typed details
  restored after signing in again); name only, name + manufacturer, no email (API), extra photos, invalid photo; staff
  Product Requests grouping and demand counts; persistence across reload and sign-out.

## Phase 40A release candidate — reliability hardening (2026-12-04)

- `npm run test:e2e:auth-refresh` (`scripts/e2e-auth-refresh.sh`): BUG-02. The production build with
  `AUTH_PROVIDER=supabase` against a LOCAL fake Supabase Auth (`tests/support/fake-gotrue.ts`: email OTP, rotating
  single-use refresh tokens with a 10-second reuse interval, expiring HS256 access tokens). Admin, reviewer and consumer
  sessions with an expiring token load their pages with exactly one refresh, the new tokens are stored, no
  render-time cookie error; an invalid refresh token signs out with one redirect; concurrent requests; separate
  accounts; sign-out; private/no-store responses; no token in pages or logs. Not reproduced locally: the real Supabase
  Auth service, Vercel's runtime and CDN.
- `tests/e2e/user-features-product-request.spec.ts` adds: a database connection lost inside the save (photos kept,
  "couldn't confirm", retry saved once) followed by cleanup safety checks (see release limitations below); a kept
  scan photo that was purged; browser draft privacy across accounts in one tab.
- Unit: `request-photo-cleanup.test.ts`, `request-draft.test.ts`, and ambiguous-commit / purged-photo cases in
  `product-request.test.ts`.
- `admin-registration.spec.ts` uses letters-only tags in product names: about 2.4 % of base-36 tags contained a
  digit + unit pattern ("c1l30j" → "1 l") that the size parser read as the product size (the intermittent
  "Correct the product details" failure).

## Release limitations: request photo cleanup

- Destructive orphan-photo cleanup is temporarily disabled.
- The operator command rejects --apply before connecting to the database or storage.
- Dry runs do not delete photos but do record a count-only security event.
- Re-enable deletion only after verifying database/storage environment pairing and concurrent-write safety.
- Cleanup selection and deletion safeguards remain covered by unit tests.
- Do not execute the cleanup command against production without an approved operational change.
