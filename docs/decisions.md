# Implementation decisions needing product sign-off

The PRD is the source of truth. Where it leaves a value or edge case open, the implementation makes the conservative choice below. All of these are rule values or small code paths, so they can be changed without redesign. **Please confirm or correct.**

| # | PRD gap | Current choice | Where |
|---|---|---|---|
| 1 | "Several major discrepancies" → Major Mismatch: how many? | **2** majors → Major Mismatch; 1 → Review Recommended | `rules.majorCountForMismatch` |
| 2 | How many unexplained moderate differences block Strong Match? | **2** → Review Recommended; 1 is shown as ⚠ but still Strong Match | `rules.moderateCountForReview` |
| 3 | Supporting sources (authorised distributor, product database) | Usable as references, but confidence is at most **Low** unless a tier 1–4 reference was also used | `rules.maxTrustedTier`, `strongTrustTier` |
| 4 | Public "confirmed original" image after review | Can't be verified under its social-media source; a reviewer re-records it as `internal_verified` with physical verification details | DB guard |
| 5 | Medicines: how conservative? | Must cover batch/expiry too or result is at most Review Recommended; Strong Match confidence capped at Moderate; safety notice always shown | `rules.requiredGroupsByCategory`, `highRiskCategories` |
| 6 | Returning user enters their phone/email with a different username | Existing account and username kept; new username ignored | `complete_profile` |
| 7 | How long a pre-auth scan waits for verification | **24 hours**, then the token expires | scan route (to build) |
| 8 | Barcode not in our catalogue / GS1 | Moderate finding ("not recognised"), not a mismatch | engine |
| 9 | Retention of raw scan photos | Proposal: delete raw images after **90 days**, keep result + audit | `system_config` (to build) |
| 10 | Packaging matches only a *retired* version | Review Recommended + escalate (old stock vs. copied old design is ambiguous) | engine |

## Added with Flow 1 (scan → verify → result)

| # | Question | Current choice | Where |
|---|---|---|---|
| 11 | Landing claims: "Nigeria's #1 originality checker" and the ₦100bn / 4,000+ / 20+ stats | Kept as designed, but these are factual or superlative public claims. **Please supply sources or approve the wording.** | `src/app/page.tsx` |
| 12 | Testimonials (Amara, Abdul, Tunde) | **Not shown.** Named quotes presented as genuine need real, consented testimonials. Supply real ones or approve clearly labelled illustrative copy. | landing |
| 13 | Colours for Review Recommended and Unable to Verify (Figma has only green/red) | Amber `#8a5300` on `#fff6e6` for Review; neutral grey for Unable | `globals.css` |
| 14 | Download result, Share, Leave comment (in Figma, not in the PRD) | Not built | result page |
| 15 | "Play game" and "Contact" nav/footer items | Shown as in Figma but inert until those flows are built | `Nav`, `Footer` |
| 16 | Manual barcode entry | **Removed — locked MVP rule (product owner, 2026-11-22): no manual barcode entry anywhere.** Barcodes are only read from product photos. If unreadable, P.O.V.A asks for a closer barcode photo; "Verify with the evidence we have" is offered only after ≥2 unsuccessful barcode photos, only when the barcode is the sole missing evidence, and never when the barcode is needed to pin down the exact product/variant (photos don't match exactly one supported variant) or to resolve a conflict (photos show different brand/name/net content). The deterministic engine still decides verdict and confidence; a missing barcode alone does not lower either (barcode supports identification, it doesn't prove authenticity), so Strong Match / High remain possible; Verified by Manufacturer still requires direct manufacturer verification. The result shows "Barcode — Not available: We couldn't read a barcode from the provided photos." Locked by product owner 2026-11-22. **Enforced server-side** on the public verify endpoint (same `verificationEligibility` rule as the UI; 409 `evidence_required` otherwise); the evaluation harness uses a separate test-only internal route. Enforced in the UI, API (no route) and database (`barcode_results_detected_only`). Supersedes PRD §10 "Enter barcode number". | `evidence.ts`, `scans.ts`, migration 0007 |
| 17 | Rate limits | Scans 20/h, uploads 60/10 min, analyses 10/h, OTP sends 3 per destination per 10 min and 10 per client per hour, OTP verifies 6 per destination per 10 min | API routes |
| 18 | Where to run the real-services e2e, given this workspace can't open raw Postgres connections | Proposed: a deployed dev/preview build tested with `E2E_BASE_URL` (alternatives in integration-runbook.md) | — |

## Added with the temporary backend + remaining MVP features

| # | Question | Current choice | Where |
|---|---|---|---|
| 19 | Supabase vs local backend | Temporary local backend (Postgres, private local storage, dev OTP, real AI) behind provider interfaces; Supabase later | `src/lib/server/*` |
| 20 | Staff sign-in and MFA | Staff use email OTP (dev provider for now). PRD §48 asks for MFA on privileged accounts "where possible": enable Supabase MFA for staff when Supabase returns | `/admin/login` |
| 21 | When an emerging anomaly cluster is queued for human review | After the same unexplained difference appears in **3** scans of a variant | `ANOMALY_REVIEW_THRESHOLD` |
| 22 | Verification request form (Figma has email + image upload fields) | The user is already verified and the scan photos are attached, so the form asks only product name and manufacturer, and doesn't promise an email notification. **Superseded 2026-11-22 for Product Not Found requests — see "Product not found + retry flow" below.** | result page |
| 23 | Scan history, report form, admin UI | No Figma frames were inspected for these (Figma limit / no admin designs); built from the existing components and tokens | — |
| 24 | Per-client rate limits without a trusted proxy | Forwarding headers are ignored unless `TRUST_PROXY_HEADERS=1`; locally all clients share one stricter limit | `src/lib/server/http.ts` |
| 25 | Retention | `npm run storage:purge` deletes unverified pre-auth scans after 24h and orphaned files. Raw-image retention for completed scans still needs your decision (#9) | `scripts/purge-storage.ts` |

## Resolved 2026-11-21 (product owner)

| # | Decision | Implementation |
|---|---|---|
| 9, 25 | **Raw scan photos: 30 days** for normal completed scans, configurable. Evidence, verdicts, confidence, provenance and audit follow their own retention. Photos are **not** auto-deleted when the scan is reported (report not dismissed), has an open review, is on a staff investigation hold, or contributes to a cluster/pattern still under investigation. Approved reference/evidence assets are separate files and are never purged by this policy. | `system_config.retention.raw_scan_image_days` (30); `public.scan_images_due_for_purge(days)` is the single definition; `npm run storage:purge` deletes files and sets `scan_images.purged_at`; staff hold in Admin → review |
| 20 | **Staff email OTP is approved for development/MVP only.** Stronger staff authentication and MFA are **required before any public production launch** (see security-privacy.md). | No change now |
| 21 | **Emerging-pattern review at 5 independent qualifying scans.** Repeat scans by one user count once; unverified (unclaimed) scans don't count. Staff can investigate below 5. Reaching 5 only queues a review; it never confirms anything. | `system_config.intelligence.cluster_review_threshold` (5); `public.refresh_cluster()` counts distinct verified users; recomputed when results are saved and when a pre-auth scan is claimed |
| 22 | **Verification request form approved:** no email re-entry and no duplicate photo uploads; the scan's photos are reused. Reviewers can ask for more evidence later. **Updated 2026-11-22 for Product Not Found requests only** (new design): see "Product not found + retry flow" below. | Superseded for Product Not Found |

## Product not found + retry flow (2026-11-22, product owner)
- **Product not found** (`nextAction = request_product_verification`) is a dedicated page, not a verdict screen. It always says the product is not necessarily fake.
- **Intentional update to decision 22 (Product Not Found notification requests only).** The supplied Product Not Found design adds a notification email and an optional image upload, so decision 22 ("no email re-entry, no duplicate photo uploads") no longer holds for this one request type:
  - **Email:** users who verified by email get their account email prefilled. They may edit it for this request. Phone-verified users may enter one. It is stored per request in `product_verification_requests.notify_email` (format-checked in the DB) and is used only to tell them when the product is added. It does not change the account's contact details.
  - **Photos:** the original scan photos stay associated automatically (the request links to the scan). Up to 3 optional additional product photos (JPEG/PNG/WebP, 10 MB each) can be supplied. They are re-encoded server-side and stored privately in the `request-images` bucket, with one row each in `product_verification_request_images`. RLS lets only the requester and staff read them; users can't write the rows directly. Photos with no matching row are removed by `storage:purge`.
  - **Scope:** this applies only to Product Not Found notification requests (`POST /api/scans/:id/request`). It does not redefine product reports, the verification engine, or any review / manual-review workflow. Those keep their existing rules, and how reviewers use these extras is decided when that workflow is built.
- **Prefill (2026-11-25):** the form opens with what the scan already read — product name (brand + name + size as printed, only when a product name was read), the legal manufacturer (never the brand; empty if not printed) and the clearest usable scan photo (a confirmed front first), shown as a preview and removable/replaceable. Computed server-side from the stored scan for its owner only (`requestPrefill`), so it survives navigation, refresh and the verification step; no new AI call. A kept scan photo is sent by id and copied server-side into `request-images` (scan photos are purged after the retention period; the request keeps its copy). Prefilled values are initial values only; the person's edits are never overwritten.
- **Retry:** a poor photo is a fixable issue. The checklist comes from one shared function, `retryChecklist` (what failed → what's still needed → keep labels visible). Mobile shows the bottom sheet after 2 unusable captures in a row; the first one keeps the inline pill. Desktop shows the retry card in place of the retake row. A scan that fails to start or to finish shows a retry page and starts a fresh scan.
- **"Spot the original"** promo on the thank-you state: "Play now" is inert until the game page exists, like the nav's "Play game".

## Spot the Original game (2026-11-22, attached designs)
- `/game` is open to everyone and runs entirely in the browser: no auth, database, AI calls or server persistence. It is isolated from the verification engine.
- Its "Original" / "Fake" wording applies only inside the game, because every round uses labelled fixtures (`src/lib/game/rounds.ts`). The real scan flow keeps its PRD verdicts.
- Rounds:
  - 5 deterministic rounds: brand spelling, back label, packaging design, product variant, barcode consistency.
  - The original appears left, right, right, left, right; desktop and mobile use the same order.
  - Images are copied from `tests/ai-eval/fixtures` into `public/game` under neutral names, so the URL doesn't reveal the answer.
- The barcode round teaches the locked rule: "A barcode identifies the claimed product. A barcode alone does not prove authenticity."
- Points:
  - A correct answer on a round's first attempt earns +10; a wrong answer earns 0.
  - "Try again" resets the round without a reload, and a correct retry earns no points.
  - Points start at a demo value of 12 and last only for the browser tab.
- Rank (#34 of 5,812 players), the 6-day streak and "Top spotters" are static demo values, not live players. The leaderboard says so.
- The streak celebration appears once per session, about a second after the completion screen. It never interrupts a round's result. There is no date tracking.
- Background music:
  - an original loop made for the project (`public/game/audio/spot-the-original-loop.mp3`, 16 s, 96 kbps, mid register, normalised to −14 LUFS), generated by `scripts/make-game-music.py` and released by the project as CC0, so no third-party licence applies;
  - the preference starts ON. `play()` is called on the first interaction (a product tap or the music button), as browser autoplay rules require, at volume 0.25;
  - the button pauses and resumes from the same position. Its label is "Mute game music" / "Play game music";
  - one persistent `<audio>` element, no native controls, so it never restarts or overlaps between rounds;
  - unmount only pauses it, because stripping `src` broke playback under React Strict Mode in `next dev`;
  - playback failures are logged with `console.warn` in development;
  - a player who mutes it is never auto-resumed.
- The persistent navigation (desktop links and mobile menu) no longer shows **Sign out** (2026-11-22). The sign-out API and `SignOutButton` stay for future account flows.
- `next.config.ts` sets `devIndicators: false`, which hides the black circular "N" Next.js dev indicator. It never appears in production.
- "Play game" in the nav, mobile menu and footer, and "Play now" on the Product not found thank-you card, link to `/game`. Contact stays inert.

## Demo mode for staging (2026-11-22)
- `DEMO_MODE=true` is the **only** variable a staging/demo deployment such as Vercel needs. It is explicit (only the exact value `true`) and never a fallback. Without it, every real backend rule and the strict `serverEnv()` validation apply unchanged.
- Architecture:
  - `isDemoMode()` (`src/lib/server/demo.ts`) reads `process.env.DEMO_MODE` without calling `serverEnv()`;
  - each affected route branches first, before rate limiting, `auth()`, `accessFor()`, DB, storage or AI;
  - the handlers live in `src/lib/server/demo-routes.ts`; scan state is metadata in one cookie (`src/lib/scan/demo.ts`).
- Covered routes and pages:
  - `GET /api/auth/session` returns `{ authenticated: false, demo: true }`;
  - `POST /api/scans`;
  - image upload, remove, retake and replace;
  - analyze (same evidence gate) and status;
  - `/result/[id]` renders the demo result with no auth gate or OTP;
  - `/history` shows the signed-out state;
  - `/report/[id]`, the report and request APIs, result JSON and image reads are unavailable.
- Guidance is deterministic: photos are credited front → back label → barcode, and the real `scanProgress()` / `viewOf()` produce the progress. It demonstrates the adaptive scanner; it does not analyse the photo.
- The demo result is "Demo verification result", **Unable to Verify**, **Low** confidence. It never calls a product genuine, original, fake or counterfeit, shows no percentage, states the barcode rule ("A barcode identifies the claimed product; a barcode alone does not prove authenticity.") and says to connect the production verification backend for evidence-based results.
- No persistence: nothing reaches My scans, reports or product requests, and images are never stored (security-privacy.md).
- The real production backend still needs its proper providers later (integration-runbook.md).
- The landing hero CTA now reads **Verify product →** (arrow only; the upload icon is removed) and still goes to `/scan`.

## Structured genuine-reference intake (2026-11-23)
- **Photos:** each reference photo is uploaded in its own named field. Its `reference_assets.view` is exactly that field, never derived from upload order.
  - Required: front, back, barcode, batch_expiry.
  - Optional: left_side, right_side, top, bottom, seal_cap, logo_detail, overall, other_detail.
  - The legacy `detail` value stays readable for older rows.
- **Batch details:** `batch_lot`, `manufactured_on` and `expires_on` sit on `genuine_references`. The supplier, store or distributor name stays in `reference_sources.name`, so nothing is duplicated. Many batches can coexist under one packaging version; no minimum batch count. A redesign is a new `packaging_versions` row and never overwrites an older one.
- **Proof of purchase / source evidence** is stored in its own table `reference_provenance_assets` and private bucket `reference-provenance`, never in `reference_assets`. Comparison code reads only verified `reference_assets`, so a receipt can't be sent to the AI as packaging imagery.
- **Status:** new references always start `pending`. Verifying is a deliberate staff action with a stated method, and a variant is never marked supported automatically.
- **One-staff MVP:** the uploader may verify their own reference. `uploaded_by`, `verified_by`, `verified_at`, `verification_method` and `reference_reviews` keep the history. A two-person rule can be added later as one check in `guard_reference_status()`.
- **Customer photos are leads only:** customer scan and Product Not Found photos never become references, and the source-trust guard refuses verification for `user_submission` and `social_media` sources.
- Migration `20261123000009_structured_reference_intake.sql` was created, but not executed.

## Admin information architecture (2026-11-23)
- Navigation: Overview · Products · Trusted References · Scan Reviews · Product Requests · Intelligence, then (admin only) Settings · Activity Log.
  - Routes are unchanged: `/admin/catalogue` is Products, `/admin/references` is Trusted References, `/admin/reviews` is Scan Reviews, `/admin/requests` is Product Requests, `/admin/rules` is Settings, `/admin/audit` is Activity Log.
  - Exactly one nav item is active; detail pages belong to their section.
- Labels, statuses and activity descriptions come from `src/lib/admin/presentation.ts`. That is presentation only: stored values, permissions and verification semantics are unchanged. Raw table names, actions, IDs and JSON stay available under "View technical details" / "Advanced configuration".
- **Add product** (`createProductGuided`, admin only) creates or reuses the manufacturer and product, then creates the variant and its first packaging version in one transaction. These are the same rows the separate forms create.
- **Continue reference** (`addReferencePhotos`, staff) adds photos only for views not yet captured, only on references awaiting approval. It never replaces a captured view or changes a trusted, rejected or archived reference.
- Intelligence stays a first-class MVP area: patterns show their trust level ("not used against products" until Corroborated or Confirmed); anomalies show scans, independent users, first and last seen, and the review threshold from `system_config`.

## Scanner initialisation & session resilience (2026-11-27, Phase 31.1)
- **The scan is created when the person starts** (Start scan, or the first gallery photo), not when the scanner
  opens. Reason: a real iPhone session reloaded `/scan` repeatedly; every load created a scan until the scan-creation
  limit (20/hour per client) answered "Too many attempts". The limit itself is unchanged.
- **Reloads resume, they don't restart.** The active scan's id and session key live in sessionStorage (this tab only,
  2 h); neither is a credential. Close scanner, "Start a new scan instead" and analysis end the session.
- **A session key is not a credential.** A repeated key gets the scan back only from a requester who already has
  access to it; otherwise 409 without the id. The pre-auth cookie is issued once, at creation.
- **Scan-creation limit is explained, never retried automatically**, with the exact reset time from the fixed window.
- **Proposed, not migrated — durable scan sessions.** The idempotency map is per server process. If several app
  instances are ever deployed, or exact de-duplication across restarts matters, add a column
  `scans.client_session_key uuid null` with a unique partial index on `(coalesce(user_id::text, pre_auth_token_hash),
  client_session_key)` where status = 'capturing', and look the key up there before inserting. Not needed for the
  current single-instance MVP; no migration was created or run in Phase 31.1.

## Contextual instruction copy (2026-11-30, Phase 31.3)
- Copy only; no change to capture, inspection, evidence or verification logic. Requests for a detail carry its usual
  location as a suggestion: "Show manufacturer details (usually on the back)", "Show the product name (usually on the
  front)" (once the front was seen but the name not read; a new surface is still "Show the front of the product"),
  "Show the barcode (check the back or side)", "Show the expiry date (check the bottom or back)". "Bring … closer"
  stays the wording for information already visible.
- Low light: "Find better light or use the flashlight" when the device has a flashlight and it is off, otherwise
  "Move somewhere brighter" (replaces "Move to a brighter spot" in the Phase 31.2 table below).
- Not applicable today: the inspection has no separate batch-number, ingredients or net-weight requests (batch and
  expiry are one objective; ingredients are only recorded), so those suggested phrases are not used.

## Scanning guidance & recovery (2026-11-27, Phase 31.2)
- Copy follows one plain table: "Show the front of the product", "Keep still for a moment", "Show the back of the
  product", "Bring the product slightly closer", "Move the product slightly back", "Show another side", "Show the
  barcode, if available", "Show the manufacturer details", "Show the expiry date", "Tilt the product slightly", "Move
  to a brighter spot", "Photo captured", "Checking product details…", "Try taking a photo", "We need a clearer photo".
- "Can't find the barcode?" is allowed only for the barcode. It is equivalent to the barcode attempts running out
  (existing policy); it is recorded as "not found", never as "not printed". Identity, manufacturer and batch/expiry
  can't be skipped. **Needs product-owner confirmation** if skipping should require at least one barcode attempt first.
- An unreadable product (nothing read from 4 usable photos) is never verified automatically; finishing is an explicit
  choice and can only produce "unable to verify".
- The development AI stand-in recognises only the fictional fixtures and test colours; real packaging (e.g. the
  White Oats test) yields valid but empty readings by design. It was not changed to "recognise" real products.

## Phase 32 decisions (2026-12-01)
- Removed the "Reveal result" confirmation; nothing replaces it. Verification outcomes and ownership checks unchanged.
- Product not found: icon + "Product not found" + "Not in our verified database yet. This doesn't mean it's fake."
  The evidence checklist and limitations stay (as an unlabelled-heading region named "What we could read from your
  photos"). Notify us: "Request a product review. We'll let you know when it's available."; "Upload product image
  (optional)"; upload hint "N more images · JPG, PNG, WebP · 10 MB each" (dynamic; "Up to 3…" when none attached);
  email hint "We'll email you when it's available."
- A contextual detail request ("Show manufacturer details (usually on the back)", barcode, expiry) is asked BEFORE a
  live model's generic movement suggestion; the suggestion is used once that request was tried without result.
- **Recommended, not changed (deployment configuration):** run the Vercel functions in the same region as the
  Supabase project (Vercel project settings → Functions → Region, or `regions` in vercel.json). Every photo still needs
  ~20–30 sequential database round trips; at a cross-region distance each costs tens of milliseconds.
