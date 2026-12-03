# AI cost analytics and financial monitoring (Phase 40A)

Private admin page: **Admin → Cost & profitability** (`/admin/costs`, admins only).

## What is recorded
One append-only row in `public.ai_usage_events` per AI generation attempt that reaches the usage guard
(`src/lib/server/ai-guard.ts`): originals and retries, consumer photo analysis (`consumer_frame`), consumer final
verification (`consumer_verify`), admin reference extraction (`admin_extract`) and the admin connection test
(`admin_probe`).

- `sent = true`: the request was dispatched to the provider's endpoint. A `network` or `timeout` outcome means delivery is
  unknown; its cost stays unknown.
- `sent = false`: refused locally before anything was sent (budget, circuit breaker, one-at-a-time). Never billable.
- Locally rejected photos and identical photos whose earlier reading is reused make no request and are not recorded.

Stored: ids that already exist (scan id), category, provider, model, attempt number, retry flag, outcome, duration,
Gemini's token counts exactly as reported (NULL when not reported — also on error responses that carry usage), and a
cost snapshot (rate card id, exchange-rate version, USD and NGN estimate). Not stored: prompts, responses, images, keys,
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
input US$0.03 per 1M tokens (Gemini API pricing page, checked 3 Dec 2026). Seeded planning rate: ₦1,380 per US dollar.

## Planning assumptions
Projected (not confirmed) operating expenses reconcile with the executive report: ₦120,000 a month for hosting, email and
domain (₦150,000 adverse) plus an accountant (₦37,500 a month, midpoint of ₦300k–₦600k a year). Infrastructure is treated
as 100% foreign-billed, so non-recoverable VAT applies to it while VAT-exempt. Confirmed current spending is a separate,
optional field. The monthly plan separates paid-package contribution from the AI cost of free welcome checks and other
unsuccessful attempts, fixed costs, and provisional taxes; unused purchased checks are an outstanding obligation.

## Data protection, retention and lawful deletion (future)
- Usage rows contain no direct personal data. `scan_id` can indirectly link a row to a person while the scan exists.
- There is deliberately no foreign key to `scans`: deleting a scan or an account is never blocked by cost history, and
  the remaining uuid identifies no one once the scan is gone.
- Rows are append-only for the application and for admins (no UPDATE/DELETE/TRUNCATE).
- **Planned, not implemented in this phase:** an owner-run retention task, executed with the database owner's
  credentials only, that (1) sets `scan_id` to NULL on rows older than the retention period (proposed: 24 months, to be
  confirmed with legal advice) and on rows whose scan no longer exists, and (2) handles any individual erasure request by
  nulling `scan_id` for that person's scans before they are deleted. It would run in a security-definer function that sets
  a transaction-local flag which the immutability trigger honours only for `scan_id → NULL`; no application or admin role
  would gain UPDATE or DELETE, and totals, tokens and costs stay intact for financial records.
- Admin-entered rate, assumption and billing versions record the admin's user id (as other admin records do) and are
  retained with the Activity Log.

## Deployment
Apply `supabase/migrations/20261203000014_ai_cost_analytics.sql` (additive). Until it is applied the page shows
"Cost analytics aren't available yet" and every verification works as before (writes fail fast, recording pauses, and the
loss is counted). No new environment variables.
