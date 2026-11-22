# Testing

PRD §56–§58. A feature is not complete because it compiles.

## Commands

```bash
npm run test:e2e       # fresh local DB + production build on :3100 + Playwright (desktop & mobile camera)
npm run db:dev         # (re)create the local dev database with fictional seed data
npm run test:storage   # local storage retention/purge
npm run eval:ai        # real-AI evaluation, 14 scenarios (needs AI_PROVIDER_API_KEY, AI_MODEL_ID in env or .env.local); EVAL_DRY=1 harness check
npm run test:gemini-mock  # Gemini adapter end-to-end through the app against a local mock endpoint (no key)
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
- Mobile scanner (2026-11-22, guided-session correction): checkpoints are the shared desktop evidence checkpoints (no Front/Back chips); E2E asserts they complete progressively, reverse on removal, stay incomplete for an unreadable barcode with the current one in sight, flowing guidance without dialogs, and that the page is never widened (layout viewport = device width). Unit: `NextView.targets`; drift guard that both screens render `AiChecks` from server progress.
- Mobile scanner (2026-11-22): `tests/e2e/mobile-flow.spec.ts` — camera-first start with labelled flash/close/gallery; capture → "Front captured" → adaptive next view (carton back; pouch front+back only; jar back label); remove a view → Verify now disappears; retake keeps two views; gallery opens the approved upload flow with camera captures carried over and returns to the camera; unreadable barcode → "Move closer to the barcode" + shared no-barcode continuation, no manual entry; poor capture → "Too blurry" and the retake sends `replaces`; stage loader without percentages; permission denied → gallery fallback without technical errors; 375×812 / 390×844 / 430×932 / 375×640 with all controls on screen and no page scroll. Unit: every next view has one short camera instruction; drift guard that CameraCapture holds no evidence rules.
- Final refinement (2026-11-22): E2E asserts the upload empty state (no body copy, subheading smaller than the page heading), no "AI checks" label with checkpoints present, upload icon on the needed-next slot and Replace, full-width Verify now with no banner, primary action within the viewport at 1440×900 and 1280×800 (also with 3 views), result hero (verdict + "High confidence" chip + one reason; explanation moved lower), mobile hero above the photos, My scans two columns at 1440/1280/768 and one at 375, no Sign out on My scans, whole history card opens the result, and stale-session recovery (deleted user → signed out, no FK error, no scan attached).
- Evidence gate: `tests/server/evidence-gate.test.ts` (shared rule, drift guard, no request-controlled bypass), `tests/e2e/evidence-gate.spec.ts` (direct API rejected for unidentifiable product, conflicting details, missing medicine batch/expiry, front-only incl. forged flags/tokens; eligible no-barcode scan accepted), `npm run test:eval-internal` (harness evaluates incomplete scenarios via the internal route).
- Security: `/status` returns only neutral stage data before verification; another client cannot delete a scan's photos.
