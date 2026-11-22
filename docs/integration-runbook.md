# Real-services integration runbook (Supabase dev + AI)

Use a **development** Supabase project only. Credentials live in environment variables or deployment secrets, never in the repo or in chat.

## 1. Environment variables

| Variable | Where it comes from | Used by |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase → Settings → API | app (auth, storage), tests |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase → Settings → API (anon / publishable) | app (auth session) |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Settings → API (service_role / secret) | server storage; test OTP helper; reference upload script |
| `DATABASE_URL` | Supabase → Connect → **transaction pooler** URI | server Postgres access (role-switched per request) |
| `AI_PROVIDER_API_KEY` | Anthropic console | server AI adapter |
| `AI_MODEL_ID` | Chosen vision model ID | server AI adapter |
| `SESSION_SECRET` | `openssl rand -hex 32` | rate-limit key hashing |
| `APP_ENV=development`, `AUTH_PROVIDER=supabase`, `STORAGE_PROVIDER=supabase`, `AI_PROVIDER=anthropic` | — | provider switches |
| `E2E_TEST_PHONE`, `E2E_TEST_PHONE_OTP` *(optional)* | Supabase → Auth → Phone → test phone numbers | real phone-OTP e2e |
| `E2E_BASE_URL` *(optional)* | URL of a deployed dev/preview build | real e2e against a deployment |

**Staging/demo deployment (e.g. Vercel) without a backend:** set **only** `DEMO_MODE=true`. None of the variables above are needed, and none should be given fake values. Demo mode is explicit (only the exact value `true`), never a fallback. It runs no real verification and persists nothing (see decisions.md "Demo mode"). A real production deployment still needs the full provider configuration above, and the strict validation in `src/lib/server/env.ts` is unchanged.

## 2. Supabase dashboard settings (dev project)

1. **Auth → Email templates → Magic Link:** the body must contain `{{ .Token }}` so a 6-digit code is emailed rather than only a link.
2. **Auth → Providers → Email:** enabled. The built-in mailer is heavily rate-limited, so for repeated testing configure custom SMTP or raise the limit.
3. **Auth → Providers → Phone:** needs an SMS provider (Twilio, Vonage, MessageBird or Textlocal). For automated tests add a test number with a fixed OTP.
4. **Auth → OTP length:** 6 (default). **OTP expiry:** at most 10 minutes.
5. **Staff accounts:** enable MFA (Auth → MFA) before granting admin/reviewer roles.

## 3. Database (in order)

Apply with the Supabase connector (`apply_migration`), the SQL editor, or `supabase db push`:

1. `supabase/migrations/*.sql` in filename order.
2. *(dev only)* `supabase/seed/dev_seed.sql`, then `supabase/seed/dev_rules.sql`. The data is fictional "Demo Dairy" and must never go into production.
3. Run `supabase/tests/supabase_rls_check.sql`. It runs all 56 authorization assertions in one transaction that **always rolls back**, so it leaves no data behind. Expected last line: `ALL DATABASE TESTS PASSED (rolled back, nothing persisted)`.
4. `NODE_USE_ENV_PROXY=1 node scripts/upload-dev-references.ts` uploads the fictional trusted reference images over HTTPS to the private `reference-assets` bucket.

## 4. End-to-end against real services

```bash
# against a deployed dev/preview build (recommended)
E2E_BASE_URL=https://<preview-url> npm run test:e2e:real
# against a local server (needs a direct TCP route to DATABASE_URL)
npm run test:e2e:real
# real AI only (local Postgres/auth/storage, real vision model)
AI_ONLY=1 npm run test:e2e:real
```

The real suite (`tests/e2e/real/`) covers:
- a genuine pack verified by **email OTP** (code obtained with the admin `generateLink`, not by reading an inbox);
- the private image served to its owner, and the result hidden from another browser;
- **session reuse**: a second scan skips verification, and both scans are owned by the same account (checked with the service role);
- a counterfeit-looking pack verified by **phone OTP** (or email when no test phone is configured), which must not receive a Strong Match;
- on every result: never "Verified by Manufacturer" (no manufacturer adapter exists), and no percentages.

## Known environment limits (this cloud workspace)

- The egress proxy blocks `*.supabase.co` until it's allowlisted (claude.ai → Settings → Capabilities).
- The proxy does **not** carry raw TCP. The app server here cannot reach Supabase Postgres even when allowlisted, so real e2e from this workspace needs `E2E_BASE_URL` (a deployed build) or must run on a machine with direct database access.
- Node's `fetch` honours `HTTPS_PROXY` only with `NODE_USE_ENV_PROXY=1`. The real-e2e script sets it.
