# AI cost analytics and financial monitoring (Phase 40A)

Private admin page: **Admin → Cost & profitability** (`/admin/costs`, admins only).

## Collection is off until approved (governance)
Nothing is recorded until the database owner records, in `public.ai_usage_governance`, BOTH an approved retention period
(`retention_months`) and a reference to that approval (`approved_reference`, `approved_on`) and switches
`collection_enabled` on. The database refuses usage rows from the application while it is off, and the writer skips
them (counted as "not collected", never as failures). Application roles and admins cannot change this row. Local
development and automated tests turn it on with `supabase/seed/dev_usage_collection.sql`, labelled
"LOCAL TEST ONLY — not an approval". See `pova-phase40a-data-retention-and-governance-proposal.md`.

## What is recorded
One append-only row in `public.ai_usage_events` per AI generation attempt that reaches the usage guard
(`src/lib/server/ai-guard.ts`): originals and retries, consumer photo analysis (`consumer_frame`), consumer final
verification (`consumer_verify`), admin reference extraction (`admin_extract`) and the admin connection test
(`admin_probe`).

- `sent = true`: the request was dispatched to the provider's endpoint. A `network` or `timeout` outcome means delivery is
  unknown; its cost stays unknown.
- `sent = false`: refused locally before anything was sent (budget, circuit breaker, one-at-a-time). Never billable.
- Locally rejected photos and identical photos whose earlier reading is reused make no request and are not recorded.

Stored: ids that already exist (scan id — pseudonymised personal data while the scan exists, see below), category, provider, model, attempt number, retry flag, outcome, duration,
Gemini's token counts exactly as reported (NULL when not reported — also on error responses that carry usage), and a
cost snapshot (rate card id, exchange-rate version, USD and NGN estimate), the database's `recorded_at` and its anomaly
flags (`high_tokens`, `high_cost`, `inconsistent_counts`: kept as recorded and shown to admins). Values that are
impossible rather than unusual (over 10 million tokens or US$1,000 for one attempt) are refused. Not stored: prompts, responses, images, keys,
emails, phone numbers, payment data.

## Reliability and performance
- The attempts of one guarded call are written once, **awaited**, in the guard's `finally` block (no fire-and-forget).
- Ids are generated before the write; `on conflict do nothing` makes any repeat harmless.
- **Genuinely bounded**: `statement_timeout` (1.2 s) and `lock_timeout` (0.6 s) are set inside the write's transaction,
  so PostgreSQL cancels a slow write; nothing keeps running after we stop waiting. An outer 1.5 s guard covers connection
  acquisition only.
- **No pile-up**: a permanent failure (table missing, privilege revoked) pauses recording on that instance for 60 s and a
  timeout for 15 s — writes are skipped and counted, never queued. At most 20 writes may be outstanding per instance. Only
  a fast (< 300 ms) transient failure is retried, once.
- Verification never waits for, or fails because of, analytics. Measured local latency: see the Phase 40A report
  (`scripts/bench-ai-recording.ts`).

## Durable recording health (reconciliation)
The usage guard already commits durable request counters in `public.rate_limits` **before** every request it lets through:

| Counter | Granularity | Kept | Counts |
|---|---|---|---|
| `ai:scan:<scan id>` | per scan | indefinitely | consumer requests for that scan |
| `ai:gen` | 10 s | 3 days | every request |
| `ai:admin` | UTC day | indefinitely | admin reference extractions |

The page compares them with the usage records (admin-only, read-only functions `ai_reserved_requests_for_scans` and
`ai_reserved_requests_between`, which return counts only). Any shortfall is reported as missing records, across all
instances and restarts. The in-process counters are shown only as "this server instance".

Limits: if the database is unavailable the guard can't reserve a request either, so nothing is sent and nothing goes
unrecorded. A server stopping between reserving and sending would show as a (false) missing record. Global
reconciliation covers only the counters' 72-hour retention; per-scan reconciliation covers everything since
instrumentation.

## Measurement classes (no unknown cost is ever ₦0)
Instrumentation begins at the first usage record. Each verification attempt is: **historical** (started before — not
measured, excluded from all cost figures and readiness), **in progress**, **fully measured** (counter = records, every
record costed in NGN), **genuinely zero** (counter 0, no records), **partially measured** (a record without an NGN cost,
or counters unavailable), or **missing records** (counter > records). Averages use fully measured and genuinely-zero
settled attempts only. Above 5% incomplete (configurable), measured costs are not used for modelling or readiness.

## Cost method
Estimated paid-tier cost = uncached prompt × input rate + cached prompt × cache rate + (output + thinking) × output rate
(+ tool-use prompt × input rate), using the rate card **and** exchange rate in force at the moment that attempt was
dispatched (looked up in the same transaction as the insert, so retries straddling a change are each priced correctly).
Recorded costs are never recalculated. See `src/lib/finance/cost.ts` for the handling of missing counts.

Seeded rate card: Gemini 3.5 Flash-Lite, Standard paid tier — input US$0.30, output (incl. thinking) US$2.50, cached
input US$0.03 per 1M tokens (Gemini API pricing page; `researched_on` 3 Dec 2026). Seeded planning rate: ₦1,380 per US
dollar. Both seeds take effect at the moment the migration runs (`effective_from = now()`), whatever the date or time
zone; the research date is kept separately.

## Versions and time
Each rate card has an **effective time** (`effective_from`: when it starts pricing attempts), a **research date**
(`researched_on`: when the published rates were checked) and a **creation time** (`created_at`: set by the database).
Assumption versions have an effective time, an exchange-rate date and a creation time. Billing records have a **billing
period** (any past period may be recorded — historical invoices stay recordable and nothing is re-priced) and a creation
time. For rows written by the application (admins, the app server) the database sets `created_at` / `recorded_at`
itself and refuses supplied values that differ, refuses effective times in the past (5-minute tolerance) or more than
400 days ahead, research and exchange-rate dates in the future, billing periods that start in the future, and usage
occurrence times more than a day before or five minutes after its own clock. Rows written by the database owner (the
migration, a restore, the retention function) keep their values. "Owner" is the identity the statement runs as
(`current_user`), never a setting a session can change; the trigger functions run as the caller (SECURITY INVOKER) so
that identity is visible to them. The version in force at an instant is chosen by one shared rule
(`src/lib/finance/versions.ts`): latest effective time that has arrived, then latest entered.

Planning assumptions are validated by the database exactly as by the app (`public.finance_assumptions_valid`: the 24
keys, JSON numbers only, ranges, integers, the one nullable field, at most 8 KiB, unknown keys refused). If the version
in force ever failed the app's validation, the page withholds package, tax and planning figures and says why — it never
falls back to an older version.

## Planning assumptions
Projected (not confirmed) operating expenses reconcile with the executive report: ₦120,000 a month for hosting, email and
domain (₦150,000 adverse) plus an accountant (₦37,500 a month, midpoint of ₦300k–₦600k a year). Infrastructure is treated
as 100% foreign-billed, so non-recoverable VAT applies to it while VAT-exempt. Confirmed current spending is a separate,
optional field. The monthly plan separates paid-package contribution from the AI cost of free welcome checks and other
unsuccessful attempts, fixed costs, and provisional taxes; unused purchased checks are an outstanding obligation.

## Data protection, retention and lawful deletion
- `scan_id` is treated as **pseudonymised personal data**: while the scan exists it can be joined to its owner. Other
  links to the same id exist outside these tables (`rate_limits` `ai:scan:<id>` counters, Activity Log and admin review
  records) — documented as inherited items in the governance proposal, not changed here.
- No foreign key to `scans`: deleting a scan or an account is never blocked by cost history, and new usage rows may only
  name a scan that exists.
- **Implemented (owner only):** `public.ai_usage_anonymise(mode, reference, scan_ids, max_rows)` sets `scan_id` to NULL
  (and `scan_unlinked_at`) — mode `retention` (older than the APPROVED `retention_months`; refused while none is
  recorded), `orphaned` (scan no longer exists) or `scans` (an erasure request). Amounts, tokens, pricing snapshots and
  categories are untouched, so totals are preserved. Each run appends counts (never ids) to
  `public.ai_usage_anonymisation_log`, which is copied to the Activity Log. EXECUTE is revoked from anon, authenticated
  and service_role, and the function itself refuses unless both the login identity and the active role are the owner.
  The update trigger allows only that unlinking, and only for the owner identity.
- No retention period is assumed. Until one is approved and recorded, collection stays off.
- Admin-entered versions record the admin's user id WITHOUT a foreign key, so deleting a staff account neither is
  blocked by nor erases the accountability record (the same pattern as `audit_logs.actor_id`).

## Deployment
Apply `supabase/migrations/20261203000014_ai_cost_analytics.sql` ON ITS OWN, in one transaction with lock and statement
timeouts, exactly as in `pova-phase40a-revised-production-migration-and-recovery-plan.md` — never with a command that
applies every pending migration (that would also apply the deferred game migration 13). It does not depend on 13.
Until it is applied the page shows "Cost analytics aren't available yet" and every verification works as before (writes
fail fast, recording pauses, and the loss is counted). After it is applied, collection stays off until approved. No new
environment variables.

## Release limitations: measurement coverage

- Governance transition timestamps are audit timestamps, not exact transaction commit boundaries.
- Session measurement coverage is deliberately conservative after collection pauses and anonymisation.
- Unavailable measurement must not be interpreted as zero usage.
- Reserved-request reconciliation detects possible recording gaps; it does not independently prove provider request delivery.
- Estimated costs remain distinct from confirmed provider billing.
- Production migration status must be verified separately before deployment.
