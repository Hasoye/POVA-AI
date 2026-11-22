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
| 22 | Verification request form (Figma has email + image upload fields) | The user is already verified and the scan photos are attached, so the form asks only product name and manufacturer, and doesn't promise an email notification | result page |
| 23 | Scan history, report form, admin UI | No Figma frames were inspected for these (Figma limit / no admin designs); built from the existing components and tokens | — |
| 24 | Per-client rate limits without a trusted proxy | Forwarding headers are ignored unless `TRUST_PROXY_HEADERS=1`; locally all clients share one stricter limit | `src/lib/server/http.ts` |
| 25 | Retention | `npm run storage:purge` deletes unverified pre-auth scans after 24h and orphaned files. Raw-image retention for completed scans still needs your decision (#9) | `scripts/purge-storage.ts` |

## Resolved 2026-11-21 (product owner)

| # | Decision | Implementation |
|---|---|---|
| 9, 25 | **Raw scan photos: 30 days** for normal completed scans, configurable. Evidence, verdicts, confidence, provenance and audit follow their own retention. Photos are **not** auto-deleted when the scan is reported (report not dismissed), has an open review, is on a staff investigation hold, or contributes to a cluster/pattern still under investigation. Approved reference/evidence assets are separate files and are never purged by this policy. | `system_config.retention.raw_scan_image_days` (30); `public.scan_images_due_for_purge(days)` is the single definition; `npm run storage:purge` deletes files and sets `scan_images.purged_at`; staff hold in Admin → review |
| 20 | **Staff email OTP is approved for development/MVP only.** Stronger staff authentication and MFA are **required before any public production launch** (see security-privacy.md). | No change now |
| 21 | **Emerging-pattern review at 5 independent qualifying scans.** Repeat scans by one user count once; unverified (unclaimed) scans don't count. Staff can investigate below 5. Reaching 5 only queues a review; it never confirms anything. | `system_config.intelligence.cluster_review_threshold` (5); `public.refresh_cluster()` counts distinct verified users; recomputed when results are saved and when a pre-auth scan is claimed |
| 22 | **Verification request form approved:** no email re-entry and no duplicate photo uploads; the scan's photos are reused. Reviewers can ask for more evidence later. | No change |
