# P.O.V.A

Evidence-based counterfeit-risk checking for physical products in Nigeria.

> We will tell you what the available evidence supports — no more and no less.

## Docs

| Doc | Contents |
|---|---|
| [PRD](docs/PRD.md) | Functional source of truth |
| [Architecture](docs/architecture.md) | Stack, request flow, build status |
| [Verification rules](docs/verification-rules.md) | Verdicts, severities, trust tiers, confidence |
| [Conflict resolution](docs/conflict-resolution.md) | How contradictory evidence is resolved |
| [Database](docs/database.md) | Schema, RLS, integrity guards |
| [External APIs](docs/external-apis.md) | Providers and their limits (no NAFDAC automation) |
| [Security & privacy](docs/security-privacy.md) | Secrets, auth, uploads, AI safety |
| [Testing](docs/testing.md) | Commands and coverage |
| [Decisions](docs/decisions.md) | PRD gaps awaiting sign-off |

## Local development on Windows (temporary MVP backend + Gemini evaluation)

Requirements:
- **Node.js 22.18+ or 24 LTS.** The scripts are TypeScript run directly by Node.
- **PostgreSQL 16 or 17** from the Windows installer at postgresql.org (includes `pgcrypto`). Remember the password you set for the `postgres` user.

Run these in **PowerShell** from the project folder.

**1. Dependencies**
```powershell
npm install
```

**2. PostgreSQL** — check the service is running (start it if needed):
```powershell
Get-Service postgresql*
# Start-Service postgresql-x64-17      # use the name shown above
```

**3. `.env.local`** — keep your existing file and make sure it contains these lines. It's git-ignored; never commit it.
```dotenv
APP_ENV=development
DATABASE_URL=postgres://postgres:YOUR_POSTGRES_PASSWORD@localhost:5432/pova_dev
SESSION_SECRET=any-random-string-of-at-least-32-characters
AUTH_PROVIDER=dev
STORAGE_PROVIDER=local
AI_PROVIDER=dev
AI_MODEL_ID=gemini-3.5-flash-lite
AI_PROVIDER_API_KEY=your-existing-key
```
`AI_PROVIDER=dev` keeps everyday local use on the offline stand-in. Gemini is on a free development tier, so **don't send real or private product photos to it**. `npm run eval:ai` switches to Gemini automatically and uses only the fictional test images.

**4. Migrations + seed data** (creates/recreates the local `pova_dev` database)
```powershell
npm run db:dev
```

**5. Application**
```powershell
npm run build
npm start
```
Open http://localhost:3000. Development OTP codes appear in this terminal. Staff area: http://localhost:3000/admin/login with `dev-admin@pova.test` or `dev-reviewer@pova.test`.

**6. Real Gemini AI evaluation** (stop `npm start` first, or leave it running: the evaluation uses port 3300)
```powershell
npm run eval:ai
```
This:
- checks that `AI_PROVIDER_API_KEY` and `AI_MODEL_ID` are set, without printing them;
- builds a separate local database, `pova_ai_eval`, with fictional data only;
- runs all 14 scenarios through the real app with Gemini;
- writes the report to `test-results\ai-eval\gemini\report.md`.

It takes several minutes, because requests are paced for the free tier.
- Run some scenarios only: `$env:EVAL_ONLY="01-genuine,06-barcode-mismatch"; npm run eval:ai`
- Clear it afterwards: `Remove-Item Env:EVAL_ONLY`

**7. Testing on an iPhone over local HTTPS (optional)**
Safari only opens the camera on a secure origin, so phone testing uses `next dev --experimental-https` (or your own
mkcert certificate for the PC's LAN address via `--experimental-https-key` / `--experimental-https-cert`). Keep the
certificate files outside the repository.

When a server action redirects (e.g. the admin sign-in), Next.js fetches the redirect target from its own HTTPS
origin. Node.js does not use the Windows certificate store, so it doesn't trust the mkcert root CA and logs
`failed to get redirect response … UNABLE_TO_VERIFY_LEAF_SIGNATURE`; the browser then simply does a normal redirect.
To make Node trust the same local CA (verification stays ON), set this in the terminal before starting the server:
```powershell
$env:NODE_EXTRA_CA_CERTS = "$env:LOCALAPPDATA\mkcert\rootCA.pem"   # mkcert's root CA on Windows
Test-Path $env:NODE_EXTRA_CA_CERTS                                 # must print True
npm run dev -- --experimental-https
npm run https:check                                                # in a second window with the same variable
```
Why the warning can persist even after following this:
- `NODE_EXTRA_CA_CERTS` is read once, when Node starts: set it in the **same** PowerShell window **before**
  `npm run dev` (a line in `.env.local` is read too late, and a new window doesn't have it).
- `Join-Path (mkcert -CAROOT) …` only works when a `mkcert` command is on PATH — Next's `--experimental-https`
  downloads its own copy, so use the `%LOCALAPPDATA%\mkcert\rootCA.pem` path above.
- It must point at **rootCA.pem** (the CA), not at the localhost certificate; Node otherwise still reports
  `UNABLE_TO_VERIFY_LEAF_SIGNATURE` (reproduced locally). `npm run https:check` checks all three without disabling
  verification, and also tells you when your certificate doesn't cover the LAN address you open on the phone.

Never use `NODE_TLS_REJECT_UNAUTHORIZED=0`. Nothing about this applies to production, which uses real certificates.

**Scanner diagnostics on the phone.** Open `https://<PC-LAN-IP>:3000/scan?scan-debug=1`. A small overlay counts
document loads, reloads, scanner mounts, camera requests, streams, scan creations and HMR reloads; in `npm run dev`
the same events appear in the terminal as `[scan-debug] doc#N …` lines next to `✓ Compiled` / `GET /scan`. If
`loads` or `reloads` keep rising while you do nothing, the page itself is being reloaded (development tooling or the
browser) — the scanner no longer creates a scan on load, so this can't use up the scan allowance.

**Production-mode check over HTTPS (no HMR, no Strict Mode)** — tells the app apart from the development tooling:
```powershell
npm run build
npm run start                                            # window 1: production build on http://localhost:3000
$env:POVA_HTTPS_CERT = "C:\path\outside\repo\192.168.18.5+1.pem"      # window 2: your mkcert files
$env:POVA_HTTPS_KEY  = "C:\path\outside\repo\192.168.18.5+1-key.pem"
npm run https:proxy                                      # prints https://<LAN-IP>:3443/scan
```
Open the printed address on the iPhone (add `?scan-debug=1`). TLS stays verified end to end; the proxy refuses
certificate files inside the repository.

**iPhone Safari checklist (Phase 31.1)** — tick each on the physical device:
1. Open `/scan?scan-debug=1`: the permission sheet appears once; answer it slowly (wait 20 s) — no error, no reload.
2. After allowing: the preview shows the camera and **Start scan** becomes active only then. Overlay: `scans 0`.
3. Reload the page three times without tapping Start: `scans` stays 0, `cam req` rises by one per load only.
4. Tap Start once (try a quick double tap): one scan (`scans 1`), capturing begins by itself.
5. After the front is captured, reload: the button reads **Continue scan**, the earlier photo counts; tap it — no
   new scan (`scans` unchanged, `reused` +1).
6. Close the scanner, open it again: **Start scan** (a new scan only when tapped).
7. Deny the camera (or Settings › Safari › Camera › Deny): "Camera access is off" with steps, no repeated prompts;
   allow it again in settings, tap **Try the camera again**.
8. During scanning, take a call or open the Camera app, then return: "Camera paused" → Try the camera again.
9. Lock the phone during the permission sheet, unlock: no stuck screen; the overlay shows no stream left running.
10. Production check (above, `:3443`): repeat 1–5. If the incident only happens in `npm run dev`, it was the
    development tooling; if it happens here too, send the overlay counters.
Do not consider the incident resolved until these pass on the physical iPhone.

**iPhone acceptance checklist (Phase 31.2)** — with `?scan-debug=1`, production-mode proxy preferred:
1. Camera: one permission prompt; Start enabled only with a live preview; reload → still `scans 0`.
2. Natural capture: hold a known demo product normally (no tripod) — captured within ~1–2 s; "Keep still for a
   moment" only appears if you really move; instructions don't flicker.
3. Clear guidance: after the front, "Show the back of the product" — never asked for the front again.
4. No barcode: show front and back, then tap **Can't find the barcode?** — the scan moves on; the result says the
   barcode wasn't found (not that it isn't printed).
5. Unknown / unreadable product (e.g. White Oats with `AI_PROVIDER=dev`): after two photos "We can't read this
   product's details yet" with Try taking a photo / gallery; after four, **Finish scan** → "Unable to verify".
   With live Gemini (needs your approval) an unlisted product should reach "Product not found" instead.
6. Anonymous → verify by code → the result opens (no restart). Reload while the code screen is open → it comes back.
7. Recoverable errors: turn on airplane mode during "Checking product details…", turn it off — the scan continues
   where it is (verification or result), photos kept.
8. Corners: the four wide curved corners at ~88 % width, no closed box.
Phase 31.2 is not complete until this passes on the physical device.

**Optional checks (no key needed)**
```powershell
npm test                    # unit tests
npm run test:gemini-mock    # Gemini adapter end-to-end against a local mock
```

## Setup

```bash
npm install
cp .env.example .env.local      # fill in values; never commit this file
npm run check                   # typecheck, lint, unit tests, secret scan
npm run test:db                 # needs local Postgres 15+ (createdb/psql on PATH)
```

Apply `supabase/migrations/*` to a Supabase project with the Supabase CLI (`supabase db push`). Use separate projects for development, test and production. Create the first admin from the SQL editor (owner session):

```sql
insert into public.user_roles (user_id, role, granted_by) values ('<user-uuid>', 'admin', '<user-uuid>');
```
