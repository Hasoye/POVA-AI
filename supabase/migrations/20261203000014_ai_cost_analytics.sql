-- Phase 40A: private AI cost analytics and financial monitoring.
--
-- FOR REVIEW. Not applied to production. Additive only: four new tables, two seed rows, triggers and policies on the
-- new tables. No existing table, column, policy, grant, trigger or record is modified.
--
-- What is stored (and what is not):
--  * ai_usage_events: ONE row per AI generation attempt that reached the usage guard (ai-guard.ts) — the original attempt
--    and every retry, consumer and admin alike — plus attempts the guard refused BEFORE anything was sent (sent=false,
--    never billable). Token counts are copied from the provider's usageMetadata; a field the provider did not report is
--    NULL (unknown), never 0. No prompt, response, image, key, email or phone is stored — only ids that already exist
--    (scan id) and counts. The estimated cost is a SNAPSHOT taken at write time with the pricing version and exchange
--    rate then in force (both recorded on the row), so later rate changes never silently re-price history.
--  * ai_pricing_versions / finance_assumption_versions: immutable, versioned rates and planning assumptions. A change is a
--    NEW row (admins only, audited); the latest row whose effective date has arrived is the one in force.
--  * ai_billed_amounts: amounts an admin confirmed from the provider's own billing (e.g. a Google Cloud invoice). The only
--    place an "actual billed" figure can come from; everything else is an estimate.
--
-- Security model: RLS forced on all four tables. Browsers (anon) get nothing. Signed-in users get nothing unless they
-- are admins (reviewers included get nothing). Admins may READ everything and INSERT new rate/assumption/billing
-- versions as themselves; nobody — not even the app server — may UPDATE, DELETE or TRUNCATE any row. The server (service
-- role) may only INSERT usage events and READ the rate tables it prices with.

-- ---------------------------------------------------------------- pricing versions (per provider + model)
create table public.ai_pricing_versions (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider ~ '^[a-z0-9_-]{2,32}$'),
  model text not null check (model ~ '^[a-z0-9][a-z0-9.-]{0,79}$'),
  effective_from timestamptz not null,
  -- USD per 1,000,000 tokens, paid tier, standard (not batch/flex/priority) processing.
  input_usd_per_mtok numeric(12,6) not null check (input_usd_per_mtok >= 0),
  output_usd_per_mtok numeric(12,6) not null check (output_usd_per_mtok >= 0),
  -- NULL: cached input is not separately priced (charged at the input rate).
  cached_input_usd_per_mtok numeric(12,6) check (cached_input_usd_per_mtok >= 0),
  -- NULL: thinking tokens are billed at the output rate (Gemini: "output price includes thinking tokens").
  thinking_usd_per_mtok numeric(12,6) check (thinking_usd_per_mtok >= 0),
  source_url text not null check (source_url ~ '^https://[^[:space:]]+$' and length(source_url) <= 300),
  source_note text not null check (length(source_note) between 3 and 500),
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  -- Rates can't be backdated: a new version applies from (at the earliest) the day it is entered.
  check (effective_from >= date_trunc('day', created_at)),
  unique (provider, model, effective_from)
);
create index ai_pricing_versions_lookup on public.ai_pricing_versions (provider, model, effective_from desc);

-- ---------------------------------------------------------------- financial planning assumptions (global)
create table public.finance_assumption_versions (
  id uuid primary key default gen_random_uuid(),
  effective_from timestamptz not null,
  usd_ngn_rate numeric(12,4) not null check (usd_ngn_rate > 0 and usd_ngn_rate < 100000),
  fx_source text not null check (length(fx_source) between 3 and 300),
  fx_rate_date date not null,
  -- Validated by the app (src/lib/finance/assumptions.ts) before insert; every value is also range-checked here.
  assumptions jsonb not null check (jsonb_typeof(assumptions) = 'object'),
  notes text check (notes is null or length(notes) <= 500),
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  check (effective_from >= date_trunc('day', created_at)),
  check (
    (assumptions->>'outputVatRate')::numeric between 0 and 0.5 and
    (assumptions->>'foreignVatRate')::numeric between 0 and 0.5 and
    (assumptions->>'citRate')::numeric between 0 and 0.6 and
    (assumptions->>'devLevyRate')::numeric between 0 and 0.2 and
    (assumptions->>'paystackPercent')::numeric between 0 and 0.2 and
    (assumptions->>'paystackFlatNgn')::numeric between 0 and 10000 and
    (assumptions->>'monthlyInfraNgn')::numeric >= 0 and
    (assumptions->>'infraForeignShare')::numeric between 0 and 1 and
    (assumptions->>'monthlyAccountingNgn')::numeric >= 0 and
    (assumptions->>'freeToPaidConversion')::numeric between 0 and 1 and
    (assumptions->>'welcomeUtilization')::numeric between 0 and 1 and
    (assumptions->>'welcomeDeliveryRate')::numeric > 0 and (assumptions->>'welcomeDeliveryRate')::numeric <= 1 and
    (assumptions->>'maxIncompleteShare')::numeric between 0 and 0.5
  )
);
create index finance_assumption_versions_recent on public.finance_assumption_versions (effective_from desc);

-- ---------------------------------------------------------------- usage events (append-only)
create table public.ai_usage_events (
  -- Generated by the server once per attempt BEFORE the write, so a repeated write of the same attempt is a no-op.
  id uuid primary key,
  -- One guarded call (the original attempt and its retries share it).
  call_id uuid not null,
  attempt_no smallint not null check (attempt_no between 1 and 10),
  is_retry boolean not null,
  category text not null check (category in ('consumer_frame', 'consumer_verify', 'admin_extract', 'admin_probe')),
  provider text not null check (provider ~ '^[a-z0-9_-]{2,32}$'),
  model text not null check (length(model) between 1 and 80),
  -- The consumer scan session (existing id). No foreign key on purpose: deleting a scan (account deletion, retention)
  -- must not be blocked by, or rewrite, immutable cost history; a uuid on its own identifies no one.
  scan_id uuid,
  -- true: a request was sent to the provider. false: the guard refused it before sending (budget, circuit breaker,
  -- one-at-a-time) — never billable.
  sent boolean not null,
  outcome text not null check (outcome in ('success', 'malformed', 'blocked', 'rate_limited', 'provider_error',
    'config_error', 'timeout', 'network', 'refused_budget', 'refused_circuit', 'refused_busy')),
  failure_code text check (failure_code is null or failure_code ~ '^[a-z_]{2,40}$'),
  duration_ms integer check (duration_ms is null or duration_ms between 0 and 600000),
  -- Raw provider usage metadata. NULL = not reported (unknown), never "0".
  usage_reported boolean not null,
  prompt_tokens integer check (prompt_tokens >= 0),
  cached_tokens integer check (cached_tokens >= 0),
  output_tokens integer check (output_tokens >= 0),
  thinking_tokens integer check (thinking_tokens >= 0),
  tool_use_tokens integer check (tool_use_tokens >= 0),
  total_tokens integer check (total_tokens >= 0),
  -- Cost snapshot at write time.
  cost_status text not null check (cost_status in ('estimated', 'unpriced', 'not_billable')),
  cost_basis text check (cost_basis is null or cost_basis in ('reported', 'reconciled_from_total', 'conservative')),
  pricing_version_id uuid references public.ai_pricing_versions (id),
  assumption_version_id uuid references public.finance_assumption_versions (id),
  estimated_usd numeric(16,10) check (estimated_usd >= 0),
  usd_ngn_rate numeric(12,4) check (usd_ngn_rate > 0),
  estimated_ngn numeric(16,6) check (estimated_ngn >= 0),
  occurred_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  check (sent or (cost_status = 'not_billable' and not usage_reported)),
  check ((cost_status = 'estimated') = (estimated_usd is not null and pricing_version_id is not null)),
  check ((estimated_ngn is null) = (usd_ngn_rate is null)),
  check (estimated_ngn is null or estimated_usd is not null),
  check (category not in ('consumer_frame', 'consumer_verify') or scan_id is not null),
  check (category in ('consumer_frame', 'consumer_verify') or scan_id is null)
);
create index ai_usage_events_time on public.ai_usage_events (occurred_at desc);
create index ai_usage_events_scan on public.ai_usage_events (scan_id, occurred_at) where scan_id is not null;
create index ai_usage_events_category_time on public.ai_usage_events (category, occurred_at desc);
-- The same attempt can never be recorded twice under different ids (one row per call attempt).
create unique index ai_usage_events_one_per_attempt on public.ai_usage_events (call_id, attempt_no);

-- ---------------------------------------------------------------- confirmed billing (admin-entered)
create table public.ai_billed_amounts (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider ~ '^[a-z0-9_-]{2,32}$'),
  period_start date not null,
  period_end date not null,
  amount_usd numeric(14,4) check (amount_usd >= 0),
  amount_ngn numeric(16,2) check (amount_ngn >= 0),
  source_note text not null check (length(source_note) between 3 and 300),
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  check (period_end >= period_start),
  check (amount_usd is not null or amount_ngn is not null)
);
create index ai_billed_amounts_period on public.ai_billed_amounts (period_start desc);

-- ---------------------------------------------------------------- integrity: append-only, actor recorded
do $$ declare t text; begin
  foreach t in array array['ai_pricing_versions', 'finance_assumption_versions', 'ai_usage_events', 'ai_billed_amounts'] loop
    execute format('create trigger %I_immutable before update on public.%I for each row execute function public.forbid_update()', t, t);
    execute format('create trigger %I_no_delete before delete on public.%I for each row execute function public.forbid_delete()', t, t);
  end loop;
end $$;

-- Admin-entered rows must name the admin making the change (same rule as rule versions).
create or replace function public.guard_finance_actor() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.assert_actor(new.created_by); -- with a user JWT, created_by must be that user
  return new;
end $$;
revoke execute on function public.guard_finance_actor() from public, anon, authenticated;
do $$ declare t text; begin
  foreach t in array array['ai_pricing_versions', 'finance_assumption_versions', 'ai_billed_amounts'] loop
    execute format('create trigger %I_actor before insert on public.%I for each row execute function public.guard_finance_actor()', t, t);
    -- Every change to rates, assumptions or confirmed billing appears in the Activity Log.
    execute format('create trigger %I_audit after insert or update or delete on public.%I for each row execute function public.audit_row()', t, t);
  end loop;
end $$;

-- ---------------------------------------------------------------- RLS and least privilege
alter table public.ai_pricing_versions enable row level security;
alter table public.ai_pricing_versions force row level security;
alter table public.finance_assumption_versions enable row level security;
alter table public.finance_assumption_versions force row level security;
alter table public.ai_usage_events enable row level security;
alter table public.ai_usage_events force row level security;
alter table public.ai_billed_amounts enable row level security;
alter table public.ai_billed_amounts force row level security;

revoke all on table public.ai_pricing_versions, public.finance_assumption_versions, public.ai_usage_events, public.ai_billed_amounts
  from public, anon, authenticated, service_role;
-- Admins (checked by policy): read all four; add rate/assumption/billing versions. Never update/delete.
grant select on table public.ai_pricing_versions, public.finance_assumption_versions, public.ai_usage_events, public.ai_billed_amounts to authenticated;
grant insert on table public.ai_pricing_versions, public.finance_assumption_versions, public.ai_billed_amounts to authenticated;
-- The app server: record usage, read the rates it prices with. Nothing else.
grant select, insert on table public.ai_usage_events to service_role;
grant select on table public.ai_pricing_versions, public.finance_assumption_versions to service_role;

create policy ai_pricing_admin_read on public.ai_pricing_versions for select to authenticated using (public.is_admin());
create policy ai_pricing_admin_insert on public.ai_pricing_versions for insert to authenticated
  with check (public.is_admin() and created_by = auth.uid());
create policy finance_assumptions_admin_read on public.finance_assumption_versions for select to authenticated using (public.is_admin());
create policy finance_assumptions_admin_insert on public.finance_assumption_versions for insert to authenticated
  with check (public.is_admin() and created_by = auth.uid());
create policy ai_usage_admin_read on public.ai_usage_events for select to authenticated using (public.is_admin());
create policy ai_billed_admin_read on public.ai_billed_amounts for select to authenticated using (public.is_admin());
create policy ai_billed_admin_insert on public.ai_billed_amounts for insert to authenticated
  with check (public.is_admin() and created_by = auth.uid());
-- service_role: Supabase's service role bypasses RLS; its reach is limited by the grants above and the triggers.
create policy ai_usage_service_insert on public.ai_usage_events for insert to service_role with check (true);
create policy ai_usage_service_read on public.ai_usage_events for select to service_role using (true);
create policy ai_pricing_service_read on public.ai_pricing_versions for select to service_role using (true);
create policy finance_assumptions_service_read on public.finance_assumption_versions for select to service_role using (true);


-- ---------------------------------------------------------------- reconciliation with the usage guard's durable counters
-- The usage guard (ai-guard.ts reserveAttempt) commits, BEFORE every request it lets through to the provider:
--   ai:scan:<scan id>  (window 0)       +1 per consumer request for that scan — never deleted;
--   ai:gen             (10-second windows) +1 per request of any kind — kept 3 days;
--   ai:admin           (UTC day)          +1 per admin reference extraction.
-- Comparing these with ai_usage_events finds missing usage records across all instances and restarts. rate_limits stays
-- invisible to browsers and users: these read-only functions return counts only, to admins only.
create or replace function public.ai_reserved_requests_for_scans(p_since timestamptz)
returns table (scan_id uuid, reserved integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'admins only' using errcode = '42501'; end if;
  return query
    select s.id, coalesce(r.hits, 0)::int
    from public.scans s
    left join public.rate_limits r on r.bucket = 'ai:scan:' || s.id::text and r.window_start = to_timestamp(0)
    where s.created_at >= p_since;
end $$;

create or replace function public.ai_reserved_requests_between(p_from timestamptz, p_to timestamptz)
returns table (reserved integer, admin_reserved integer, oldest_kept timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'admins only' using errcode = '42501'; end if;
  return query select
    (select coalesce(sum(hits), 0)::int from public.rate_limits where bucket = 'ai:gen' and window_start >= p_from and window_start < p_to),
    (select coalesce(sum(hits), 0)::int from public.rate_limits where bucket = 'ai:admin' and window_start >= p_from and window_start < p_to),
    (select min(window_start) from public.rate_limits where bucket = 'ai:gen');
end $$;
revoke execute on function public.ai_reserved_requests_for_scans(timestamptz), public.ai_reserved_requests_between(timestamptz, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.ai_reserved_requests_for_scans(timestamptz), public.ai_reserved_requests_between(timestamptz, timestamptz) to authenticated;

-- ---------------------------------------------------------------- data protection (see docs/cost-analytics.md)
-- Usage rows hold no personal data, but scan_id can indirectly link a row to a user while the scan exists. The rows are
-- append-only for the app and for admins. Lawful deletion / anonymisation is a future, owner-run retention task (planned:
-- a security-definer function, executable by the table owner only, that sets scan_id to NULL on rows older than the
-- retention period or whose scan no longer exists, inside a session flag the immutability trigger checks). It is
-- deliberately NOT implemented in this phase, and no application or admin role gains UPDATE or DELETE.

-- ---------------------------------------------------------------- seeds (system rows, created_by NULL)
-- Gemini 3.5 Flash-Lite, Gemini Developer API, Standard paid tier (checked 3 Dec 2026): input $0.30 / 1M tokens
-- (text, image, video, audio), output $2.50 / 1M tokens INCLUDING thinking tokens, context-cache input $0.03 / 1M.
-- The free tier is "no charge" but is not assumed to continue: estimates always use the paid tier.
insert into public.ai_pricing_versions (provider, model, effective_from, input_usd_per_mtok, output_usd_per_mtok,
  cached_input_usd_per_mtok, thinking_usd_per_mtok, source_url, source_note)
values ('gemini', 'gemini-3.5-flash-lite', '2026-12-03T00:00:00Z', 0.30, 2.50, 0.03, null,
  'https://ai.google.dev/gemini-api/docs/pricing',
  'Gemini API pricing page, Standard paid tier, checked 3 Dec 2026. Output price includes thinking tokens. Free-tier usage is not billed but is not assumed to continue.');

-- Planning assumptions from the Executive Pricing Report and its Nigerian taxation addendum. Not legal or tax advice.
-- Fixed costs are PROJECTED commercial operating expenses, reconciled with the report: hosting, email and domain about
-- ₦120,000 a month (₦150,000 in its adverse case), plus an accountant at the midpoint of the addendum's ₦300k–₦600k a
-- year (₦37,500 a month). Infrastructure is treated as 100% foreign-billed (conservative), so non-recoverable VAT applies
-- to it in the small-company scenario. Confirmed current spending is unknown (null) until the founder enters real bills.
insert into public.finance_assumption_versions (effective_from, usd_ngn_rate, fx_source, fx_rate_date, assumptions, notes)
values ('2026-12-03T00:00:00Z', 1380, 'Committee planning rate (card payments settle above NFEM; NFEM was about 1,367 on 30 Nov 2026)', '2026-11-30',
  '{"outputVatRate":0.075,"foreignVatRate":0.075,"citRate":0.30,"devLevyRate":0.04,
    "paystackPercent":0.015,"paystackFlatNgn":100,"paystackFlatWaivedBelowNgn":2500,"paystackCapNgn":2000,
    "monthlyInfraNgn":120000,"infraForeignShare":1,"monthlyAccountingNgn":37500,"confirmedMonthlyExpenditureNgn":null,
    "illustrativeCostPerAttemptNgn":25,"illustrativeUsefulRate":0.75,
    "monthlyNewVerifiedAccounts":2000,"welcomeUtilization":0.75,"welcomeDeliveryRate":0.75,"freeToPaidConversion":0.08,
    "packsPerPayingAccount":3,"starterShare":0.6,"otherUnsuccessfulAttemptsPerNewAccount":0.5,
    "shareOfPurchasedChecksUsedSameMonth":0.6,"minSessionsForMeasured":30,"maxIncompleteShare":0.05}'::jsonb,
  'Seeded from the approved pricing report (Strategy B, base case) and tax addendum. Planning assumptions only; replace with professionally confirmed values.');
