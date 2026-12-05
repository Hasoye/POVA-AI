-- Phase 40A: private AI cost analytics and financial monitoring (final security remediation revision).
--
-- FOR REVIEW. Not applied to any database outside local tests. It does not depend on migration 13 (game scores) and
-- can be applied with or without it (see docs/cost-analytics.md, "Applying migration 14 on its own").
--
-- What this migration changes: it ADDS six tables (four analytics tables, one governance row, one anonymisation log),
-- their functions, triggers, grants and policies, and two seed rows. It does not alter, re-grant or re-police any
-- table, function or record created by migrations 1–13. Seeding inserts two rows into the new rate/assumption tables,
-- and the existing audit trigger (public.audit_row) copies those two inserts and the governance row into
-- public.audit_logs with actor_id NULL and actor_role 'none' (the migration session) — three audit rows that record
-- the migration itself, not an administrator's action.
--
-- What is stored (and what is not):
--  * ai_usage_events: one row per AI generation attempt that reached the usage guard (ai-guard.ts) — the original
--    attempt and every retry, consumer and admin alike — plus attempts the guard refused before anything was sent
--    (sent=false, never billable). Token counts are copied from the provider's usageMetadata; a field the provider did
--    not report is NULL (unknown), never 0. No prompt, response, image, key, email or phone is stored. scan_id (a
--    random uuid) is stored for consumer attempts; while the scan row exists it can be joined to the scan's owner, so
--    it is treated as PSEUDONYMISED PERSONAL DATA and can be unlinked (set to NULL) by the owner-only retention
--    function below. The estimated cost is a snapshot taken at write time with the pricing version and exchange rate
--    then in force (both recorded on the row); later rate changes never re-price history.
--  * Collection is OFF by default (ai_usage_governance.collection_enabled = false) and the database refuses usage
--    rows from application roles while it is off. It can only be switched on by the database owner, and only together
--    with an approved retention period and an approval reference (see the governance section).
--  * ai_pricing_versions / finance_assumption_versions: versioned rates and planning assumptions. A change is a NEW
--    row (admins only, audited); the latest row whose effective time has arrived is the one in force.
--  * ai_billed_amounts: amounts an admin confirmed from the provider's own billing. The only source of an "actual
--    billed" figure; everything else is an estimate.
--
-- Security model and its limits:
--  * RLS is enabled and forced on every new table. anon gets nothing. authenticated users get nothing unless they are
--    admins (reviewers get nothing). Admins may READ and INSERT new rate/assumption/billing versions as themselves.
--    The app server (service_role) may only INSERT usage events, READ the rate tables it prices with and READ the
--    governance row. No application role may UPDATE, DELETE or TRUNCATE any of these rows.
--  * Timestamps on rows written by application roles are set by the database (created_at / recorded_at = now();
--    supplied values that differ are rejected), effective times cannot be backdated, and usage occurrence times must
--    be close to the database clock. Rows written by the database OWNER (this migration, an owner-run restore, the
--    owner-only retention function) keep their values. "Owner" is decided from the identity the statement runs as
--    (current_user must be the table owner, a member of it, or a superuser) — never from a setting or flag a session
--    can change. The trigger functions are SECURITY INVOKER for exactly this reason: inside them current_user is the
--    role the application switched to (anon / authenticated / service_role). Those roles are not members of the owner
--    role, so SET ROLE to the owner is refused for any session that logs in as Supabase's API role (authenticator).
--  * What this does NOT protect against: the database owner or a superuser can disable triggers or change any row; a
--    server process that logs in as the owner and runs arbitrary SQL can do the same (the app logs in as the owner and
--    switches role per transaction, so its own code — parameterised queries only — is part of the trusted base). These
--    tables are tamper-resistant for application users, administrators and the service role, not tamper-proof.

-- ---------------------------------------------------------------- planning-assumption validation (mirrors zod)
-- Exactly the 24 keys of src/lib/finance/assumptions.ts (`Assumptions`, strict): every key present, no other key, every
-- value a JSON number in the same range as the zod schema, integers where zod requires .int(), JSON null allowed ONLY
-- for confirmedMonthlyExpenditureNgn, document at most 8 KiB. tests/server/finance-assumptions-sql.test.ts checks
-- that this key list and these ranges match the zod schema.
create or replace function public.finance_assumptions_valid(a jsonb) returns boolean
language sql immutable parallel safe set search_path = '' as $$
  with spec (k, lo, hi, is_int, nullable) as (values
    ('outputVatRate', 0::numeric, 0.5::numeric, false, false),
    ('foreignVatRate', 0, 0.5, false, false),
    ('citRate', 0, 0.6, false, false),
    ('devLevyRate', 0, 0.2, false, false),
    ('paystackPercent', 0, 0.2, false, false),
    ('paystackFlatNgn', 0, 10000, false, false),
    ('paystackFlatWaivedBelowNgn', 0, 1000000, false, false),
    ('paystackCapNgn', 0, 1000000, false, false),
    ('monthlyInfraNgn', 0, 1000000000, false, false),
    ('infraForeignShare', 0, 1, false, false),
    ('monthlyAccountingNgn', 0, 1000000000, false, false),
    ('confirmedMonthlyExpenditureNgn', 0, 1000000000, false, true),
    ('illustrativeCostPerAttemptNgn', 0, 100000, false, false),
    ('illustrativeUsefulRate', 0.01, 1, false, false),
    ('monthlyNewVerifiedAccounts', 0, 100000000, true, false),
    ('welcomeUtilization', 0, 1, false, false),
    ('welcomeDeliveryRate', 0.01, 1, false, false),
    ('freeToPaidConversion', 0, 1, false, false),
    ('packsPerPayingAccount', 0, 100, false, false),
    ('starterShare', 0, 1, false, false),
    ('otherUnsuccessfulAttemptsPerNewAccount', 0, 100, false, false),
    ('shareOfPurchasedChecksUsedSameMonth', 0, 1, false, false),
    ('minSessionsForMeasured', 1, 100000, true, false),
    ('maxIncompleteShare', 0, 0.5, false, false)
  )
  -- CASE (not AND/OR) guards every step, because SQL does not guarantee left-to-right evaluation: key functions run
  -- only on an object, and the numeric cast only on a JSON number.
  select case
    when a is null or jsonb_typeof(a) <> 'object' then false
    when octet_length(a::text) > 8192 then false
    when exists (select 1 from jsonb_object_keys(a) as key where key not in (select k from spec)) then false
    else not exists (
      select 1 from spec s
      where case
        when not (a ? s.k) then true
        when jsonb_typeof(a -> s.k) = 'null' then not s.nullable
        when jsonb_typeof(a -> s.k) <> 'number' then true
        else (a ->> s.k)::numeric < s.lo or (a ->> s.k)::numeric > s.hi
             or (s.is_int and (a ->> s.k)::numeric <> trunc((a ->> s.k)::numeric))
      end)
  end
$$;
-- A CHECK constraint runs its function with the privileges of the role inserting the row, so admins (authenticated)
-- need EXECUTE. The function only inspects its argument.
revoke execute on function public.finance_assumptions_valid(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.finance_assumptions_valid(jsonb) to authenticated;

-- ---------------------------------------------------------------- pricing versions (per provider + model)
create table public.ai_pricing_versions (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider ~ '^[a-z0-9_-]{2,32}$'),
  model text not null check (model ~ '^[a-z0-9][a-z0-9.-]{0,79}$'),
  -- The instant from which these rates price new attempts. Never earlier than the moment the row was written when an
  -- application role writes it (trigger below); there is no time-zone-dependent CHECK.
  effective_from timestamptz not null,
  -- The calendar date on which the published rates were checked at source_url. Separate from effective_from (when
  -- they apply) and created_at (when they were entered).
  researched_on date not null check (researched_on >= date '2020-01-01'),
  -- USD per 1,000,000 tokens, paid tier, standard (not batch/flex/priority) processing.
  input_usd_per_mtok numeric(12,6) not null check (input_usd_per_mtok >= 0),
  output_usd_per_mtok numeric(12,6) not null check (output_usd_per_mtok >= 0),
  -- NULL: cached input is not separately priced (charged at the input rate).
  cached_input_usd_per_mtok numeric(12,6) check (cached_input_usd_per_mtok >= 0),
  -- NULL: thinking tokens are billed at the output rate (Gemini: "output price includes thinking tokens").
  thinking_usd_per_mtok numeric(12,6) check (thinking_usd_per_mtok >= 0),
  source_url text not null check (source_url ~ '^https://[^[:space:]]+$' and length(source_url) <= 300),
  source_note text not null check (length(source_note) between 3 and 500),
  -- The admin who entered the row (auth user id), NULL for rows written by the migration. Deliberately NOT a foreign
  -- key: deleting a staff account must neither be blocked by nor erase this accountability record (same pattern as
  -- audit_logs.actor_id). A uuid on its own names no one; the mapping lives in auth.users while the account exists.
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (provider, model, effective_from)
);
create index ai_pricing_versions_lookup on public.ai_pricing_versions (provider, model, effective_from desc);

-- ---------------------------------------------------------------- financial planning assumptions (global)
create table public.finance_assumption_versions (
  id uuid primary key default gen_random_uuid(),
  effective_from timestamptz not null,
  usd_ngn_rate numeric(12,4) not null check (usd_ngn_rate > 0 and usd_ngn_rate < 100000),
  fx_source text not null check (length(fx_source) between 3 and 300),
  fx_rate_date date not null check (fx_rate_date >= date '2020-01-01'),
  -- Full structural validation in the database (finance_assumptions_valid above), identical to the app's zod schema.
  assumptions jsonb not null check (public.finance_assumptions_valid(assumptions)),
  notes text check (notes is null or length(notes) <= 500),
  created_by uuid, -- see ai_pricing_versions.created_by
  created_at timestamptz not null default now()
);
create index finance_assumption_versions_recent on public.finance_assumption_versions (effective_from desc, created_at desc);

-- ---------------------------------------------------------------- confirmed billing (admin-entered)
create table public.ai_billed_amounts (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider ~ '^[a-z0-9_-]{2,32}$'),
  -- The provider's billing period (calendar dates). Past periods are allowed: historical invoices remain recordable
  -- and are never re-priced. A period may not START in the future when entered by an application role (trigger).
  period_start date not null check (period_start >= date '2020-01-01'),
  period_end date not null,
  amount_usd numeric(14,4) check (amount_usd >= 0 and amount_usd <= 10000000),
  amount_ngn numeric(16,2) check (amount_ngn >= 0 and amount_ngn <= 10000000000),
  source_note text not null check (length(source_note) between 3 and 300),
  created_by uuid, -- see ai_pricing_versions.created_by; application inserts must name the signed-in admin (trigger)
  created_at timestamptz not null default now(),
  check (period_end >= period_start and period_end <= period_start + 400),
  check (amount_usd is not null or amount_ngn is not null)
);
create index ai_billed_amounts_period on public.ai_billed_amounts (period_start desc);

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
  -- must not be blocked by, or cascade into, cost history. Pseudonymised personal data while the scan exists — see
  -- ai_usage_anonymise() for how it is unlinked.
  scan_id uuid,
  -- Set (once) when scan_id was removed by ai_usage_anonymise(): the row stays as a consumer cost without a link.
  scan_unlinked_at timestamptz,
  -- true: a request was sent to the provider. false: the guard refused it before sending (budget, circuit breaker,
  -- one-at-a-time) — never billable.
  sent boolean not null,
  outcome text not null check (outcome in ('success', 'malformed', 'blocked', 'rate_limited', 'provider_error',
    'config_error', 'timeout', 'network', 'refused_budget', 'refused_circuit', 'refused_busy')),
  failure_code text check (failure_code is null or failure_code ~ '^[a-z_]{2,40}$'),
  duration_ms integer check (duration_ms is null or duration_ms between 0 and 600000),
  -- Raw provider usage metadata. NULL = not reported (unknown), never "0". The upper bound (10 million tokens for one
  -- request) is far above any model's context window: a value beyond it is corrupt, not merely unusual, and is
  -- refused. Unusual-but-possible values are kept and flagged in `anomaly` instead.
  usage_reported boolean not null,
  prompt_tokens integer check (prompt_tokens between 0 and 10000000),
  cached_tokens integer check (cached_tokens between 0 and 10000000),
  output_tokens integer check (output_tokens between 0 and 10000000),
  thinking_tokens integer check (thinking_tokens between 0 and 10000000),
  tool_use_tokens integer check (tool_use_tokens between 0 and 10000000),
  total_tokens integer check (total_tokens between 0 and 10000000),
  -- Cost snapshot at write time.
  cost_status text not null check (cost_status in ('estimated', 'unpriced', 'not_billable')),
  cost_basis text check (cost_basis is null or cost_basis in ('reported', 'reconciled_from_total', 'conservative')),
  pricing_version_id uuid references public.ai_pricing_versions (id),
  assumption_version_id uuid references public.finance_assumption_versions (id),
  -- 1,000 US dollars for ONE attempt is impossible at any published rate (10M tokens × the highest rate accepted by
  -- the admin form); values above it are corrupt and refused.
  estimated_usd numeric(16,10) check (estimated_usd between 0 and 1000),
  usd_ngn_rate numeric(12,4) check (usd_ngn_rate > 0 and usd_ngn_rate < 100000),
  estimated_ngn numeric(16,6) check (estimated_ngn between 0 and 100000000),
  -- Set by the database for rows written by application roles (trigger): suspicious but possible values, kept as
  -- evidence and shown to admins. Never used to drop or alter the recorded figures.
  anomaly text[] not null default '{}' check (anomaly <@ array['high_tokens', 'high_cost', 'inconsistent_counts']::text[]),
  -- When the attempt was dispatched (application clock; must be within a day before / five minutes after the
  -- database clock for application writes) and when the row was written (database clock, not supplied by the app).
  occurred_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  check (sent or (cost_status = 'not_billable' and not usage_reported)),
  check ((cost_status = 'estimated') = (estimated_usd is not null and pricing_version_id is not null)),
  check ((estimated_ngn is null) = (usd_ngn_rate is null)),
  check (estimated_ngn is null or estimated_usd is not null),
  check (scan_unlinked_at is null or scan_id is null),
  check (category not in ('consumer_frame', 'consumer_verify') or scan_id is not null or scan_unlinked_at is not null),
  check (category in ('consumer_frame', 'consumer_verify') or (scan_id is null and scan_unlinked_at is null))
);
create index ai_usage_events_time on public.ai_usage_events (occurred_at desc);
create index ai_usage_events_scan on public.ai_usage_events (scan_id, occurred_at) where scan_id is not null;
create index ai_usage_events_category_time on public.ai_usage_events (category, occurred_at desc);
-- The same attempt can never be recorded twice under different ids (one row per call attempt).
create unique index ai_usage_events_one_per_attempt on public.ai_usage_events (call_id, attempt_no);

-- ---------------------------------------------------------------- governance (collection switch + retention period)
-- One row. Collection of usage events stays OFF until the owner records BOTH a professionally approved retention
-- period and a reference to that approval (e.g. a DPIA / legitimate-interest assessment id). No application role can
-- change this row; admins can read it, the app server reads it to decide whether to record.
create table public.ai_usage_governance (
  id boolean primary key default true check (id),
  collection_enabled boolean not null default false,
  -- Months after which consumer usage rows are unlinked from their scan (ai_usage_anonymise mode 'retention').
  -- NULL = not yet decided. No default period is assumed.
  retention_months smallint check (retention_months between 1 and 120),
  -- Reference to the approval (document id / decision record). Must not contain personal data.
  approved_reference text check (approved_reference is null or length(approved_reference) between 3 and 300),
  approved_on date,
  updated_at timestamptz not null default now(),
  check (not collection_enabled or (retention_months is not null and approved_reference is not null and approved_on is not null))
);

-- ---------------------------------------------------------------- anonymisation log (append-only, counts only)
create table public.ai_usage_anonymisation_log (
  id uuid primary key default gen_random_uuid(),
  mode text not null check (mode in ('retention', 'orphaned', 'scans')),
  -- Reference to the ticket / erasure request / schedule run. Must not contain personal data (no email, no name).
  reference text not null check (length(reference) between 3 and 300),
  cutoff timestamptz,
  requested_scans integer check (requested_scans >= 0),
  rows_unlinked integer not null check (rows_unlinked >= 0),
  performed_by text not null, -- database role name (e.g. postgres), never a person
  performed_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- integrity triggers
-- Identity test used by every trigger below (inlined, so no helper function has to be granted to application roles):
--   trusted := current_user owns the table (or is a member of the owning role) OR current_user is a superuser.
-- current_user inside a SECURITY INVOKER trigger is the role the statement runs as, which a session can only change
-- with SET ROLE to a role its LOGIN identity is a member of.

-- Rate, assumption and billing inserts: database-controlled timestamps, no backdating, actor = signed-in user.
create or replace function public.guard_finance_insert() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  trusted boolean := exists (select 1 from pg_catalog.pg_class c where c.oid = tg_relid
                              and pg_catalog.pg_has_role(current_user, c.relowner, 'MEMBER'))
                  or exists (select 1 from pg_catalog.pg_roles r where r.rolname = current_user and r.rolsuper);
begin
  if trusted then return new; end if;
  if new.created_at is distinct from now() then
    raise exception '%.created_at is set by the database', tg_table_name using errcode = '42501';
  end if;
  if new.created_by is null or new.created_by is distinct from auth.uid() then
    raise exception 'actor must be the authenticated user' using errcode = '42501';
  end if;
  -- Table-specific checks are nested IFs: a PL/pgSQL expression may only name columns the firing table has.
  if tg_table_name in ('ai_pricing_versions', 'finance_assumption_versions') then
    if new.effective_from < now() - interval '5 minutes' then
      raise exception '% cannot be backdated (effective_from before now)', tg_table_name using errcode = '22023';
    end if;
    if new.effective_from > now() + interval '400 days' then
      raise exception '% effective_from is too far in the future', tg_table_name using errcode = '22023';
    end if;
  end if;
  if tg_table_name = 'ai_pricing_versions' then
    if new.researched_on > (now() at time zone 'UTC')::date + 1 then
      raise exception 'researched_on cannot be in the future' using errcode = '22023';
    end if;
  elsif tg_table_name = 'finance_assumption_versions' then
    if new.fx_rate_date > (now() at time zone 'UTC')::date + 1 then
      raise exception 'fx_rate_date cannot be in the future' using errcode = '22023';
    end if;
  elsif tg_table_name = 'ai_billed_amounts' then
    if new.period_start > (now() at time zone 'UTC')::date + 1 then
      raise exception 'a billing period cannot start in the future' using errcode = '22023';
    end if;
  end if;
  return new;
end $$;

-- Usage inserts: only while collection is enabled; database-controlled recorded_at; occurrence time near the database
-- clock; a named scan must exist; anomaly flags computed here (supplied flags are replaced).
create or replace function public.guard_usage_insert() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  trusted boolean := exists (select 1 from pg_catalog.pg_class c where c.oid = tg_relid
                              and pg_catalog.pg_has_role(current_user, c.relowner, 'MEMBER'))
                  or exists (select 1 from pg_catalog.pg_roles r where r.rolname = current_user and r.rolsuper);
  flags text[] := '{}';
  parts bigint;
begin
  if trusted then return new; end if;
  if not coalesce((select g.collection_enabled from public.ai_usage_governance g where g.id), false) then
    raise exception 'AI usage collection is disabled pending governance approval' using errcode = '42501';
  end if;
  if new.recorded_at is distinct from now() then
    raise exception 'ai_usage_events.recorded_at is set by the database' using errcode = '42501';
  end if;
  if new.occurred_at < now() - interval '1 day' or new.occurred_at > now() + interval '5 minutes' then
    raise exception 'ai_usage_events.occurred_at is not close to the database clock' using errcode = '22023';
  end if;
  if new.scan_unlinked_at is not null then
    raise exception 'scan_unlinked_at is set only by ai_usage_anonymise()' using errcode = '42501';
  end if;
  -- No foreign key (deleting a scan must not touch cost history), but a NEW row may only name a scan that exists, so
  -- usage can't be attributed to an invented session. One primary-key lookup.
  if new.scan_id is not null and not exists (select 1 from public.scans s where s.id = new.scan_id) then
    raise exception 'ai_usage_events.scan_id must name an existing scan' using errcode = '23503';
  end if;
  if greatest(new.prompt_tokens, new.output_tokens, new.thinking_tokens, new.total_tokens) > 200000 then
    flags := flags || 'high_tokens'::text;
  end if;
  if new.estimated_usd > 0.05 then flags := flags || 'high_cost'::text; end if;
  parts := coalesce(new.prompt_tokens, 0)::bigint + coalesce(new.output_tokens, 0) + coalesce(new.thinking_tokens, 0)
         + coalesce(new.tool_use_tokens, 0);
  if (new.total_tokens is not null and parts > new.total_tokens)
     or (new.cached_tokens is not null and new.prompt_tokens is not null and new.cached_tokens > new.prompt_tokens)
     or (not new.usage_reported and coalesce(new.prompt_tokens, new.cached_tokens, new.output_tokens, new.thinking_tokens,
                                             new.tool_use_tokens, new.total_tokens) is not null) then
    flags := flags || 'inconsistent_counts'::text;
  end if;
  new.anomaly := flags;
  return new;
end $$;

-- Usage updates: refused for everyone except the owner identity, and even then only the unlinking of scan_id (every
-- other column must stay identical). ai_usage_anonymise() is the supported way to do it.
create or replace function public.guard_usage_update() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  trusted boolean := exists (select 1 from pg_catalog.pg_class c where c.oid = tg_relid
                              and pg_catalog.pg_has_role(current_user, c.relowner, 'MEMBER'))
                  or exists (select 1 from pg_catalog.pg_roles r where r.rolname = current_user and r.rolsuper);
begin
  if trusted and old.scan_id is not null and new.scan_id is null and new.scan_unlinked_at is not null
     and (to_jsonb(new) - 'scan_id' - 'scan_unlinked_at') = (to_jsonb(old) - 'scan_id' - 'scan_unlinked_at') then
    return new;
  end if;
  raise exception '% rows are immutable', tg_table_name using errcode = '42501';
end $$;

-- Governance row and anonymisation log: owner identity only (application roles also lack the grants).
create or replace function public.guard_owner_only() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  trusted boolean := exists (select 1 from pg_catalog.pg_class c where c.oid = tg_relid
                              and pg_catalog.pg_has_role(current_user, c.relowner, 'MEMBER'))
                  or exists (select 1 from pg_catalog.pg_roles r where r.rolname = current_user and r.rolsuper);
begin
  if not trusted then raise exception '% can only be changed by the database owner', tg_table_name using errcode = '42501'; end if;
  if tg_op = 'UPDATE' then new.updated_at := now(); end if;
  return coalesce(new, old);
end $$;

-- Trigger functions are fired by the database, never called; nobody needs EXECUTE on them.
revoke execute on function public.guard_finance_insert(), public.guard_usage_insert(), public.guard_usage_update(),
  public.guard_owner_only() from public, anon, authenticated, service_role;

do $$ declare t text; begin
  foreach t in array array['ai_pricing_versions', 'finance_assumption_versions', 'ai_billed_amounts'] loop
    execute format('create trigger %I_immutable before update on public.%I for each row execute function public.forbid_update()', t, t);
    execute format('create trigger %I_no_delete before delete on public.%I for each row execute function public.forbid_delete()', t, t);
    execute format('create trigger %I_guard before insert on public.%I for each row execute function public.guard_finance_insert()', t, t);
    -- Every change to rates, assumptions or confirmed billing appears in the Activity Log.
    execute format('create trigger %I_audit after insert or update or delete on public.%I for each row execute function public.audit_row()', t, t);
  end loop;
end $$;
create trigger ai_usage_events_guard before insert on public.ai_usage_events for each row execute function public.guard_usage_insert();
create trigger ai_usage_events_immutable before update on public.ai_usage_events for each row execute function public.guard_usage_update();
create trigger ai_usage_events_no_delete before delete on public.ai_usage_events for each row execute function public.forbid_delete();

create trigger ai_usage_governance_owner before insert or update or delete on public.ai_usage_governance
  for each row execute function public.guard_owner_only();
create trigger ai_usage_governance_audit after insert or update or delete on public.ai_usage_governance
  for each row execute function public.audit_row();
create trigger ai_usage_anonymisation_log_owner before insert on public.ai_usage_anonymisation_log
  for each row execute function public.guard_owner_only();
create trigger ai_usage_anonymisation_log_immutable before update on public.ai_usage_anonymisation_log
  for each row execute function public.forbid_update();
create trigger ai_usage_anonymisation_log_no_delete before delete on public.ai_usage_anonymisation_log
  for each row execute function public.forbid_delete();
create trigger ai_usage_anonymisation_log_audit after insert on public.ai_usage_anonymisation_log
  for each row execute function public.audit_row();
-- TRUNCATE does not fire row triggers; it is refused by the grants below (no application role holds TRUNCATE).

-- ---------------------------------------------------------------- RLS and least privilege
do $$ declare t text; begin
  foreach t in array array['ai_pricing_versions', 'finance_assumption_versions', 'ai_usage_events', 'ai_billed_amounts',
                           'ai_usage_governance', 'ai_usage_anonymisation_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', t);
  end loop;
end $$;
-- Admins (checked by policy): read everything here; add rate/assumption/billing versions. Never update/delete.
grant select on table public.ai_pricing_versions, public.finance_assumption_versions, public.ai_usage_events,
  public.ai_billed_amounts, public.ai_usage_governance, public.ai_usage_anonymisation_log to authenticated;
grant insert on table public.ai_pricing_versions, public.finance_assumption_versions, public.ai_billed_amounts to authenticated;
-- The app server: record usage (only while enabled), read the rates it prices with and the governance switch.
grant select, insert on table public.ai_usage_events to service_role;
grant select on table public.ai_pricing_versions, public.finance_assumption_versions, public.ai_usage_governance to service_role;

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
create policy ai_governance_admin_read on public.ai_usage_governance for select to authenticated using (public.is_admin());
create policy ai_anonymisation_admin_read on public.ai_usage_anonymisation_log for select to authenticated using (public.is_admin());
-- service_role: Supabase's service role has BYPASSRLS; its reach is limited by the grants above and the triggers.
-- These policies keep the same reach where it does not bypass RLS (e.g. the local test shim).
create policy ai_usage_service_insert on public.ai_usage_events for insert to service_role with check (true);
create policy ai_usage_service_read on public.ai_usage_events for select to service_role using (true);
create policy ai_pricing_service_read on public.ai_pricing_versions for select to service_role using (true);
create policy finance_assumptions_service_read on public.finance_assumption_versions for select to service_role using (true);
create policy ai_governance_service_read on public.ai_usage_governance for select to service_role using (true);

-- ---------------------------------------------------------------- reconciliation with the usage guard's durable counters
-- The usage guard (ai-guard.ts reserveAttempt) commits, BEFORE every request it lets through to the provider:
--   ai:scan:<scan id>  (window 0)          +1 per consumer request for that scan — never deleted;
--   ai:gen             (10-second windows) +1 per request of any kind — kept 3 days;
--   ai:admin           (UTC day)           +1 per admin reference extraction.
-- Comparing these with ai_usage_events finds missing usage records across instances and restarts. rate_limits stays
-- invisible to browsers and users: these read-only SECURITY DEFINER functions (owner privileges, empty search_path)
-- check is_admin() first and return counts only. EXECUTE: authenticated only (the admin check is inside). Resource
-- use: one indexed scan of rate_limits bounded by the window the admin page asks for (at most 90 days).
create or replace function public.ai_reserved_requests_for_scans(p_since timestamptz)
returns table (scan_id uuid, reserved integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'admins only' using errcode = '42501'; end if;
  if p_since is null or p_since < now() - interval '400 days' then raise exception 'window too large' using errcode = '22023'; end if;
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

-- ---------------------------------------------------------------- retention / anonymisation (owner only)
-- Removes the link between usage rows and scan sessions (scan_id := NULL, scan_unlinked_at := now()). Amounts, token
-- counts, pricing snapshots, categories and timestamps are untouched, so totals and aggregates are preserved. Nothing
-- is deleted. Modes:
--   'retention' — rows older than the approved ai_usage_governance.retention_months (refused while it is NULL);
--   'orphaned'  — rows whose scan no longer exists (account or scan deleted);
--   'scans'     — the scans named in p_scan_ids (an erasure request; up to 10,000 ids per call).
-- At most p_max_rows rows per call (default 50,000) to bound lock time; call again until it returns 0. Each call
-- appends one row to ai_usage_anonymisation_log (mode, reference, counts — never the scan ids) and that row is copied
-- to the Activity Log. Who can run it: EXECUTE is revoked from every application role; in addition the function body
-- refuses unless BOTH the login identity (session_user) and the role the caller switched to are the owner (or a
-- superuser), so a mistaken future GRANT still could not let anon, authenticated or service_role run it.
create or replace function public.ai_usage_anonymise(p_mode text, p_reference text, p_scan_ids uuid[] default null,
  p_max_rows integer default 50000)
returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
  owner_oid oid := (select c.relowner from pg_catalog.pg_class c where c.oid = 'public.ai_usage_events'::regclass);
  caller_role text := nullif(current_setting('role', true), 'none');
  months smallint;
  cut timestamptz;
  n integer := 0;
begin
  if not (pg_catalog.pg_has_role(session_user, owner_oid, 'MEMBER')
          or exists (select 1 from pg_catalog.pg_roles r where r.rolname = session_user and r.rolsuper))
     or (caller_role is not null and not (pg_catalog.pg_has_role(caller_role, owner_oid, 'MEMBER')
          or exists (select 1 from pg_catalog.pg_roles r where r.rolname = caller_role and r.rolsuper))) then
    raise exception 'ai_usage_anonymise is restricted to the database owner' using errcode = '42501';
  end if;
  if not exists (select 1 from pg_catalog.pg_roles r where r.rolname = current_user and (r.rolbypassrls or r.rolsuper)) then
    raise exception 'function owner must bypass row-level security to anonymise' using errcode = '42501';
  end if;
  if p_reference is null or length(p_reference) not between 3 and 300 then
    raise exception 'a reference (3–300 characters, no personal data) is required' using errcode = '22023';
  end if;
  if p_max_rows is null or p_max_rows not between 1 and 1000000 then
    raise exception 'p_max_rows must be between 1 and 1,000,000' using errcode = '22023';
  end if;
  if p_mode = 'retention' then
    select g.retention_months into months from public.ai_usage_governance g where g.id;
    if months is null then raise exception 'no approved retention period is recorded' using errcode = '22023'; end if;
    cut := now() - pg_catalog.make_interval(months => months);
    update public.ai_usage_events e set scan_id = null, scan_unlinked_at = now()
     where e.id in (select x.id from public.ai_usage_events x where x.scan_id is not null and x.occurred_at < cut limit p_max_rows);
  elsif p_mode = 'orphaned' then
    update public.ai_usage_events e set scan_id = null, scan_unlinked_at = now()
     where e.id in (select x.id from public.ai_usage_events x where x.scan_id is not null
                     and not exists (select 1 from public.scans s where s.id = x.scan_id) limit p_max_rows);
  elsif p_mode = 'scans' then
    if p_scan_ids is null or cardinality(p_scan_ids) not between 1 and 10000 then
      raise exception 'p_scan_ids must name between 1 and 10,000 scans' using errcode = '22023';
    end if;
    update public.ai_usage_events e set scan_id = null, scan_unlinked_at = now()
     where e.id in (select x.id from public.ai_usage_events x where x.scan_id = any (p_scan_ids) limit p_max_rows);
  else
    raise exception 'unknown mode %', p_mode using errcode = '22023';
  end if;
  get diagnostics n = row_count;
  insert into public.ai_usage_anonymisation_log (mode, reference, cutoff, requested_scans, rows_unlinked, performed_by)
  values (p_mode, p_reference, cut, case when p_mode = 'scans' then cardinality(p_scan_ids) end, n, session_user);
  return n;
end $$;
revoke execute on function public.ai_usage_anonymise(text, text, uuid[], integer) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- seeds (written by the migration, created_by NULL)
-- Collection stays OFF until the owner records an approved retention period and approval reference.
insert into public.ai_usage_governance (id) values (true);

-- Gemini 3.5 Flash-Lite, Gemini Developer API, Standard paid tier, as published on 3 Dec 2026 (researched_on):
-- input $0.30 / 1M tokens (text, image, video, audio), output $2.50 / 1M tokens INCLUDING thinking tokens,
-- context-cache input $0.03 / 1M. The free tier is "no charge" but is not assumed to continue. The rates take effect
-- when this migration runs (effective_from = the migration's transaction time), whatever date and time zone that is.
insert into public.ai_pricing_versions (provider, model, effective_from, researched_on, input_usd_per_mtok, output_usd_per_mtok,
  cached_input_usd_per_mtok, thinking_usd_per_mtok, source_url, source_note)
values ('gemini', 'gemini-3.5-flash-lite', now(), date '2026-12-03', 0.30, 2.50, 0.03, null,
  'https://ai.google.dev/gemini-api/docs/pricing',
  'Gemini API pricing page, Standard paid tier, checked 3 Dec 2026. Output price includes thinking tokens. Free-tier usage is not billed but is not assumed to continue.');

-- Planning assumptions from the Executive Pricing Report and its Nigerian taxation addendum. Not legal or tax advice.
-- Fixed costs are PROJECTED commercial operating expenses, reconciled with the report: hosting, email and domain about
-- ₦120,000 a month (₦150,000 in its adverse case), plus an accountant at the midpoint of the addendum's ₦300k–₦600k a
-- year (₦37,500 a month). Infrastructure is treated as 100% foreign-billed (conservative). Confirmed current spending is
-- unknown (null) until the founder enters real bills. Effective from the migration's transaction time.
insert into public.finance_assumption_versions (effective_from, usd_ngn_rate, fx_source, fx_rate_date, assumptions, notes)
values (now(), 1380, 'Committee planning rate (card payments settle above NFEM; NFEM was about 1,367 on 30 Nov 2026)', date '2026-11-30',
  '{"outputVatRate":0.075,"foreignVatRate":0.075,"citRate":0.30,"devLevyRate":0.04,
    "paystackPercent":0.015,"paystackFlatNgn":100,"paystackFlatWaivedBelowNgn":2500,"paystackCapNgn":2000,
    "monthlyInfraNgn":120000,"infraForeignShare":1,"monthlyAccountingNgn":37500,"confirmedMonthlyExpenditureNgn":null,
    "illustrativeCostPerAttemptNgn":25,"illustrativeUsefulRate":0.75,
    "monthlyNewVerifiedAccounts":2000,"welcomeUtilization":0.75,"welcomeDeliveryRate":0.75,"freeToPaidConversion":0.08,
    "packsPerPayingAccount":3,"starterShare":0.6,"otherUnsuccessfulAttemptsPerNewAccount":0.5,
    "shareOfPurchasedChecksUsedSameMonth":0.6,"minSessionsForMeasured":30,"maxIncompleteShare":0.05}'::jsonb,
  'Seeded from the approved pricing report (Strategy B, base case) and tax addendum. Planning assumptions only; replace with professionally confirmed values.');
