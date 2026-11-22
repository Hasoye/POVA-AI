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
AI_MODEL_ID=gemini-2.5-flash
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
