# Security & privacy

PRD §47–§53. Defence in depth: the UI hides, the server authorises, RLS restricts, triggers guard integrity.

## Secrets

- Real `.env*` files are git-ignored; only `.env.example` (placeholders) is committed.
- Server secrets (`SUPABASE_SERVICE_ROLE_KEY`, `AI_PROVIDER_API_KEY`) are read **only** in `src/lib/server/env.ts`, which imports `server-only` (build fails if bundled for the browser). ESLint blocks reading them anywhere else.
- `npm run check:secrets` scans tracked files for env files, JWTs, provider keys and private keys.
- A leaked secret is compromised: rotate it, don't just delete the commit.

## Auth

- Phone/email OTP via Supabase Auth; no passwords, no social login (PRD §6).
- Username reserved only after OTP succeeds (`complete_profile`), so unverified sign-ups can't squat names.
- Email/phone stay in `auth.users`; `profiles` exposes only the username, and only to the owner and staff.
- Admin/reviewer roles have no signup path; granted by an admin only. MFA should be required for staff accounts in Supabase Auth settings.
- Manufacturer accounts require admin-approved membership.

## AI provider keys

`AI_PROVIDER_API_KEY` is read only in `src/lib/server/env.ts`. It's sent only in the provider's auth header (`x-api-key` for Anthropic, `x-goog-api-key` for Gemini), never in URLs, logs, reports or the browser. Tests assert that sentinel keys never appear in output or reports. **Gemini (free tier) is development/evaluation only**: it's refused when `APP_ENV=production`, and the evaluation sends only fictional images. Don't point it at real user scans.

## AI safety (PRD §47)

- AI output is parsed with a strict schema; unknown keys, wrong types, oversized strings or unknown ids are rejected/discarded. Malformed output never yields a verdict.
- The AI cannot propose *Verified by Manufacturer*, cannot set severity for known fields, and cannot write to the database.
- OCR/packaging/QR/web text is placed in prompts as quoted data with an instruction that it is untrusted; the engine's decision depends on rule tables, not on text content (tested with an injection string).
- DB triggers stop the service role from granting roles, verifying references, confirming patterns, changing rules or deleting evidence without a human actor.

## Uploads (PRD §50)

Magic-byte type detection (JPEG/PNG/WebP only — no SVG), 10 MB limit, server-built UUID paths (no client filenames, no traversal), private buckets with bucket-level MIME/size limits, short-lived signed URLs, every image re-encoded server-side (auto-orient, all EXIF/GPS metadata stripped, max 2000px), never executed. Images are served only through an owner-checked route, never from a public URL.

**Reference provenance evidence** (receipts, invoices, delivery or distributor evidence) is staff-only. It lives in its own RLS-forced table and private bucket, is recorded against the uploader, can never be deleted, and every change is audited. It is never used as comparison imagery.

**Demo mode (`DEMO_MODE=true`, staging only):** an upload's bytes are validated (magic-byte type, size, owning demo scan, same-origin) and discarded within the request. They are never written to disk, a database, Supabase, Vercel Blob or any other storage, and never sent to an AI provider. Previews stay as browser-local object URLs. The only state is one httpOnly cookie of scan metadata (scan id, image ids, step indexes, about 40 bytes per photo), scoped to `/api/scans` with a 1-hour lifetime. Reports, product requests, history and image reads are unavailable for demo scans.

## Privacy (PRD §51)

- No precise location, contacts or device data collected. Report location is optional, free-text, coarse.
- Product photos are cropped to the product where practical; raw photos follow the 30-day retention policy below.
- Deleting an account deletes the user's scans, images, results, reports and requests.
- **Raw photo retention:** 30 days for normal completed scans (`system_config.retention.raw_scan_image_days`). Photos of reported, escalated, held or under-investigation scans are kept. Unverified pre-auth scans are removed after 24h. Run `npm run storage:purge` on a schedule (e.g. daily).

## ⚠ Required before public production launch

Staff/admin sign-in currently uses **email OTP only**. That is approved for development/MVP testing only. **Before any public production launch**, staff accounts must get stronger authentication, including **MFA** (e.g. TOTP or WebAuthn through the production auth provider), plus session timeouts and re-authentication for sensitive admin actions. Don't launch publicly without it.

## Admin access (PRD §40, §48)

- There's no signup: roles are granted only by an admin (enforced by a DB trigger), and staff OTP codes are sent only to existing staff emails. The response is identical for everyone (no enumeration).
- Every admin page and action re-checks the role on the server and runs **as the staff user**. RLS decides admin-only vs reviewer, integrity triggers still apply, and the audit log records the real actor.
- Reviewers can't see or change rules, the audit log, or the catalogue (read-only).

## Abuse protection (PRD §52)

`check_rate_limit` (Postgres fixed window; client key = hashed address, and forwarding headers are trusted only with `TRUST_PROXY_HEADERS=1`) for OTP send/verify, username checks, uploads, analysis/AI calls, barcode lookups and reports, keyed by user id or a hash of IP. Per-user daily AI budget in `system_config`.

## Request integrity

- State-changing API routes require a same-origin `Origin` header (CSRF), on top of `SameSite=Lax` cookies.
- The pre-auth scan token is 256-bit random, stored only as a SHA-256 hash, expires after 24h, and is single-use on claim.
- A verdict is never returned to an unverified client. `analyze` returns only a status; result reads run as the user under RLS.
- `GET /api/dev/otp` and all dev providers answer only outside production with the dev auth provider. `serverEnv()` refuses dev providers when `APP_ENV=production`.

## HTTP

Security headers in `next.config.ts` (nosniff, frame-deny, HSTS, strict referrer, camera-only permissions policy).

## Verification evidence gate (2026-11-22)
- The public verify endpoint independently enforces evidence eligibility; the frontend is never trusted to decide.
- No request field, query parameter or header can skip it (static + E2E tests try `skipValidation`, `force`, `internal`, forged eval tokens).
- The internal evaluation route is test-only: it exists only when the server has `EVAL_INTERNAL_TOKEN` (random per `npm run eval:ai` run, never printed), compares it in constant time, returns 404 otherwise, and env validation refuses the variable in production.
