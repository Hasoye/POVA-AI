-- Phase 40A cost analytics (migration 20261203000014). SELF-CONTAINED: creates its own helpers (if absent) and its own
-- fixtures (ids beginning c...), so it passes on migrations 1–12 + 14 alone, after 10_security_tests.sql, and with or
-- without migration 13. Run on a throwaway local database only (scripts/test-db.sh).
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- ---------------------------------------------------------------- helpers (same as 10_security_tests.sql)
create schema if not exists t;
grant usage on schema t to anon, authenticated, service_role;
create or replace function t.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if cond is not true then raise exception 'FAIL: %', msg; end if; raise notice 'ok - %', msg; end $$;
create or replace function t.throws(sql text, msg text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then raise notice 'ok - % (%)', msg, sqlerrm; return; end;
  raise exception 'FAIL (no error): %', msg;
end $$;
create or replace function t.count(sql text) returns bigint language plpgsql as $$
declare n bigint; begin execute 'select count(*) from (' || sql || ') q' into n; return n; end $$;
grant execute on all functions in schema t to anon, authenticated, service_role;

-- ---------------------------------------------------------------- own fixtures (as database owner)
insert into auth.users (id, email) values
  ('c0000000-0000-4000-8000-00000000000a', 'cost-admin@example.test'),
  ('c0000000-0000-4000-8000-00000000000d', 'cost-admin-2@example.test'),
  ('c0000000-0000-4000-8000-00000000000b', 'cost-reviewer@example.test'),
  ('c0000000-0000-4000-8000-000000000001', 'cost-u1@example.test'),
  ('c0000000-0000-4000-8000-000000000002', 'cost-u2@example.test');
insert into public.user_roles (user_id, role, granted_by) values
  ('c0000000-0000-4000-8000-00000000000a', 'admin', 'c0000000-0000-4000-8000-00000000000a'),
  ('c0000000-0000-4000-8000-00000000000d', 'admin', 'c0000000-0000-4000-8000-00000000000a'),
  ('c0000000-0000-4000-8000-00000000000b', 'reviewer', 'c0000000-0000-4000-8000-00000000000a');
insert into public.scans (id, user_id, status) values
  ('c7000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'completed'),
  ('c7000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000002', 'completed'),
  ('c7000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000002', 'completed');
-- A login role shaped like Supabase's API role: it may switch to anon/authenticated/service_role and nothing else.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'pova_test_authenticator') then
    create role pova_test_authenticator login noinherit;
  end if;
end $$;
grant anon, authenticated, service_role to pova_test_authenticator;
grant usage on schema t to pova_test_authenticator;
grant execute on all functions in schema t to pova_test_authenticator;
-- A copy of the seeded (valid) assumptions document that every role can read, for negative tests.
create table t.fixture_doc as select assumptions from public.finance_assumption_versions where created_by is null;
grant select on t.fixture_doc to anon, authenticated, service_role;

-- ---------------------------------------------------------------- seeds: date independence (R1)
select t.ok((select count(*) from public.ai_pricing_versions where provider = 'gemini' and model = 'gemini-3.5-flash-lite'
             and input_usd_per_mtok = 0.30 and output_usd_per_mtok = 2.50 and cached_input_usd_per_mtok = 0.03 and thinking_usd_per_mtok is null
             and researched_on = date '2026-12-03' and created_by is null) = 1,
            'seeded Gemini 3.5 Flash-Lite paid-tier rates, research date kept separately (3 Dec 2026)');
select t.ok((select bool_and(effective_from = created_at and effective_from <= now()) from public.ai_pricing_versions where created_by is null),
            'seeded rates take effect at the migration''s own execution time (no hard-coded date)');
select t.ok((select bool_and(effective_from = created_at and effective_from <= now() and public.finance_assumptions_valid(assumptions))
             from public.finance_assumption_versions where created_by is null), 'seeded assumptions take effect at execution time and pass full validation');
select t.ok((select count(*) from public.finance_assumption_versions where created_by is null and (assumptions->>'monthlyInfraNgn')::numeric = 120000
  and (assumptions->>'infraForeignShare')::numeric = 1 and (assumptions->>'monthlyAccountingNgn')::numeric = 37500
  and assumptions->'confirmedMonthlyExpenditureNgn' = 'null'::jsonb and usd_ngn_rate = 1380) = 1, 'seeded fixed costs match the executive report, confirmed spend unknown');
select t.ok((select count(*) from public.audit_logs where actor_id is null and object_type in ('ai_pricing_versions', 'finance_assumption_versions', 'ai_usage_governance')) = 3,
            'the migration''s own seed rows appear in the Activity Log with no actor (documented)');

-- ---------------------------------------------------------------- governance: collection off until approved (R6)
select t.ok((select not collection_enabled and retention_months is null from public.ai_usage_governance), 'usage collection is OFF by default, no retention period assumed');
set role service_role;
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, sent, outcome, usage_reported, cost_status, occurred_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'admin_probe', 'gemini', 'm', false, 'refused_budget', false, 'not_billable', now())$$,
  'the app server cannot record usage while collection is disabled');
select t.throws($$update public.ai_usage_governance set collection_enabled = true, retention_months = 1, approved_reference = 'self', approved_on = current_date$$,
  'the service role cannot switch collection on');
reset role;
set role authenticated;
set request.jwt.claim.sub = 'c0000000-0000-4000-8000-00000000000a';
select t.ok(t.count($$select * from public.ai_usage_governance$$) = 1, 'an admin can see the governance state');
select t.throws($$update public.ai_usage_governance set collection_enabled = true, retention_months = 1, approved_reference = 'self', approved_on = current_date$$,
  'an admin cannot switch collection on');
select t.throws($$select public.ai_usage_anonymise('orphaned', 'admin attempt')$$, 'an admin cannot run the anonymisation function');
reset role; reset request.jwt.claim.sub;
select t.throws($$update public.ai_usage_governance set collection_enabled = true$$, 'even the owner cannot enable collection without an approved retention period and reference');
update public.ai_usage_governance set collection_enabled = true, retention_months = 24, approved_reference = 'LOCAL TEST ONLY — not an approval', approved_on = current_date;
select t.ok((select count(*) from public.audit_logs where object_type = 'ai_usage_governance' and action = 'update') = 1, 'the governance change is in the Activity Log');

-- ---------------------------------------------------------------- browsers / users / reviewers: nothing
set role anon;
select t.throws($$select * from public.ai_usage_events$$, 'anon cannot read usage events');
select t.throws($$select * from public.ai_pricing_versions$$, 'anon cannot read pricing');
select t.throws($$select * from public.finance_assumption_versions$$, 'anon cannot read assumptions');
select t.throws($$select * from public.ai_billed_amounts$$, 'anon cannot read billing');
select t.throws($$select * from public.ai_usage_governance$$, 'anon cannot read governance');
select t.throws($$select * from public.ai_usage_anonymisation_log$$, 'anon cannot read the anonymisation log');
reset role;

set role authenticated;
set request.jwt.claim.sub = 'c0000000-0000-4000-8000-000000000001';
select t.ok(t.count($$select * from public.ai_usage_events$$) = 0, 'a consumer sees no usage events');
select t.ok(t.count($$select * from public.ai_pricing_versions$$) = 0, 'a consumer sees no pricing');
select t.ok(t.count($$select * from public.finance_assumption_versions$$) = 0, 'a consumer sees no assumptions');
select t.ok(t.count($$select * from public.ai_usage_governance$$) = 0, 'a consumer sees no governance state');
select t.throws($$insert into public.ai_pricing_versions (provider, model, effective_from, researched_on, input_usd_per_mtok, output_usd_per_mtok, source_url, source_note, created_by)
  values ('gemini', 'gemini-3.5-flash-lite', now() + interval '1 day', current_date, 0, 0, 'https://example.test/x', 'zero it', 'c0000000-0000-4000-8000-000000000001')$$, 'a consumer cannot add a pricing version');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, sent, outcome, usage_reported, cost_status, occurred_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'admin_probe', 'gemini', 'm', false, 'refused_budget', false, 'not_billable', now())$$, 'a consumer cannot write usage events');
set request.jwt.claim.sub = 'c0000000-0000-4000-8000-00000000000b';
select t.ok(t.count($$select * from public.ai_usage_events$$) = 0, 'a reviewer (staff, not admin) sees no usage events');
select t.ok(t.count($$select * from public.finance_assumption_versions$$) = 0, 'a reviewer sees no financial assumptions');
select t.throws($$insert into public.finance_assumption_versions (effective_from, usd_ngn_rate, fx_source, fx_rate_date, assumptions, created_by)
  select now(), 9999, 'x rate', current_date, assumptions, 'c0000000-0000-4000-8000-00000000000b' from t.fixture_doc$$, 'a reviewer cannot change assumptions');
reset role; reset request.jwt.claim.sub;

-- ---------------------------------------------------------------- the app server (service role): insert usage only
set role service_role;
insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, scan_id, sent, outcome, duration_ms,
  usage_reported, prompt_tokens, cached_tokens, output_tokens, thinking_tokens, tool_use_tokens, total_tokens,
  cost_status, cost_basis, pricing_version_id, assumption_version_id, estimated_usd, usd_ngn_rate, estimated_ngn, occurred_at)
select 'ca000000-0000-4000-8000-000000000001', 'cb000000-0000-4000-8000-000000000001', 1, false, 'consumer_frame', 'gemini', 'gemini-3.5-flash-lite',
  'c7000000-0000-4000-8000-000000000001', true, 'success', 900, true, 1000, null, 200, null, null, 1200,
  'estimated', 'reported', p.id, a.id, 0.0008, 1380, 1.104, now()
from public.ai_pricing_versions p, public.finance_assumption_versions a limit 1;
select t.ok((select count(*) from public.ai_usage_events) = 1, 'service role records a usage event once collection is approved');
select t.ok((select recorded_at between now() - interval '1 minute' and now() and anomaly = '{}' from public.ai_usage_events where id = 'ca000000-0000-4000-8000-000000000001'), 'recorded_at comes from the database clock; normal values carry no anomaly flag');
insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, scan_id, sent, outcome, usage_reported, cost_status, occurred_at)
values ('ca000000-0000-4000-8000-000000000001', 'cb000000-0000-4000-8000-000000000001', 1, false, 'consumer_frame', 'gemini', 'm', 'c7000000-0000-4000-8000-000000000001', true, 'success', false, 'unpriced', now())
on conflict do nothing;
select t.ok((select count(*) from public.ai_usage_events) = 1, 'duplicate attempt id is ignored (no double count)');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, scan_id, sent, outcome, usage_reported, cost_status, occurred_at)
  values (gen_random_uuid(), 'cb000000-0000-4000-8000-000000000001', 1, false, 'consumer_frame', 'gemini', 'm', 'c7000000-0000-4000-8000-000000000001', true, 'success', false, 'unpriced', now())$$,
  'the same call attempt cannot be recorded twice under another id');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, sent, outcome, usage_reported, cost_status, occurred_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'consumer_frame', 'gemini', 'm', false, 'refused_budget', false, 'estimated', now())$$,
  'a refused (unsent) attempt can never carry a cost');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, sent, outcome, usage_reported, cost_status, occurred_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'consumer_verify', 'gemini', 'm', true, 'success', false, 'unpriced', now())$$,
  'consumer events must name their scan session');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, scan_id, sent, outcome, usage_reported, cost_status, occurred_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'admin_extract', 'gemini', 'm', 'c7000000-0000-4000-8000-000000000001', true, 'success', false, 'unpriced', now())$$,
  'admin extraction is never attributed to a consumer scan');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, sent, outcome, usage_reported, prompt_tokens, cost_status, occurred_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'admin_probe', 'gemini', 'm', true, 'success', true, -5, 'unpriced', now())$$, 'negative token counts are refused');
-- forged / impossible values (R2, R8)
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, sent, outcome, usage_reported, cost_status, occurred_at, recorded_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'admin_probe', 'gemini', 'm', false, 'refused_budget', false, 'not_billable', now(), now() - interval '1 year')$$,
  'the app server cannot forge recorded_at (past)');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, sent, outcome, usage_reported, cost_status, occurred_at, recorded_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'admin_probe', 'gemini', 'm', false, 'refused_budget', false, 'not_billable', now(), now() + interval '1 year')$$,
  'the app server cannot forge recorded_at (future)');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, sent, outcome, usage_reported, cost_status, occurred_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'admin_probe', 'gemini', 'm', false, 'refused_budget', false, 'not_billable', now() - interval '3 days')$$,
  'usage cannot be backdated (occurred_at far before the database clock)');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, sent, outcome, usage_reported, cost_status, occurred_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'admin_probe', 'gemini', 'm', false, 'refused_budget', false, 'not_billable', now() + interval '1 hour')$$,
  'usage cannot be future-dated');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, scan_unlinked_at, sent, outcome, usage_reported, cost_status, occurred_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'consumer_frame', 'gemini', 'm', now(), true, 'success', false, 'unpriced', now())$$,
  'the app server cannot write pre-anonymised consumer rows');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, scan_id, sent, outcome, usage_reported, cost_status, occurred_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'consumer_frame', 'gemini', 'm', gen_random_uuid(), true, 'success', false, 'unpriced', now())$$,
  'usage cannot be attributed to a scan that does not exist');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, sent, outcome, usage_reported, prompt_tokens, total_tokens, cost_status, occurred_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'admin_probe', 'gemini', 'm', true, 'success', true, 20000000, 20000000, 'unpriced', now())$$,
  'impossible token counts (above 10 million for one request) are refused');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, sent, outcome, usage_reported, cost_status, pricing_version_id, estimated_usd, occurred_at)
  select gen_random_uuid(), gen_random_uuid(), 1, false, 'admin_probe', 'gemini', 'm', true, 'success', false, 'estimated', id, 5000, now() from public.ai_pricing_versions limit 1$$,
  'impossible costs (above US$1,000 for one attempt) are refused');
insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, sent, outcome, usage_reported,
  prompt_tokens, cached_tokens, output_tokens, total_tokens, cost_status, cost_basis, pricing_version_id, estimated_usd, occurred_at, anomaly)
select 'ca000000-0000-4000-8000-000000000002', gen_random_uuid(), 1, false, 'admin_probe', 'gemini', 'gemini-3.5-flash-lite', true, 'success', true,
  300000, 400000, 10, 1000, 'estimated', 'reported', id, 0.09, now(), '{}' from public.ai_pricing_versions limit 1;
select t.ok((select anomaly @> array['high_tokens', 'high_cost', 'inconsistent_counts'] and prompt_tokens = 300000 and estimated_usd = 0.09
             from public.ai_usage_events where id = 'ca000000-0000-4000-8000-000000000002'),
            'suspicious but possible values are KEPT as evidence and flagged (high tokens, high cost, inconsistent counts)');
insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, sent, outcome, usage_reported, cost_status, occurred_at, anomaly)
values ('ca000000-0000-4000-8000-000000000003', gen_random_uuid(), 1, false, 'admin_probe', 'gemini', 'm', false, 'refused_busy', false, 'not_billable', now(), array['high_cost']);
select t.ok((select anomaly = '{}' from public.ai_usage_events where id = 'ca000000-0000-4000-8000-000000000003'), 'anomaly flags are computed by the database, not supplied by the writer');
select t.throws($$update public.ai_usage_events set estimated_usd = 0$$, 'even the service role cannot rewrite recorded cost');
select t.throws($$update public.ai_usage_events set scan_id = null, scan_unlinked_at = now() where scan_id is not null$$, 'the service role cannot unlink (anonymise) rows itself');
select t.throws($$delete from public.ai_usage_events$$, 'even the service role cannot delete usage events');
select t.throws($$truncate public.ai_usage_events$$, 'the service role cannot truncate usage events');
select t.throws($$insert into public.ai_pricing_versions (provider, model, effective_from, researched_on, input_usd_per_mtok, output_usd_per_mtok, source_url, source_note)
  values ('gemini', 'gemini-3.5-flash-lite', now() + interval '1 day', current_date, 0, 0, 'https://example.test/x', 'zero it')$$, 'the service role cannot change pricing');
select t.throws($$update public.finance_assumption_versions set usd_ngn_rate = 1$$, 'the service role cannot change assumptions');
select t.throws($$select public.ai_usage_anonymise('orphaned', 'service attempt')$$, 'the service role cannot run the anonymisation function');
select t.ok(t.count($$select * from public.ai_pricing_versions$$) >= 1, 'the service role can read pricing (to price new events)');
reset role;

-- ---------------------------------------------------------------- admins: add versions as themselves, never edit (R2)
set role authenticated;
set request.jwt.claim.sub = 'c0000000-0000-4000-8000-00000000000a';
select t.ok(t.count($$select * from public.ai_usage_events$$) = 3, 'an admin can read usage events');
insert into public.ai_pricing_versions (provider, model, effective_from, researched_on, input_usd_per_mtok, output_usd_per_mtok, cached_input_usd_per_mtok, source_url, source_note, created_by)
values ('gemini', 'gemini-3.5-flash-lite', now() + interval '1 day', current_date - 1, 0.35, 2.75, 0.035, 'https://ai.google.dev/gemini-api/docs/pricing', 'test rate change', 'c0000000-0000-4000-8000-00000000000a');
select t.ok(t.count($$select * from public.ai_pricing_versions$$) = 2, 'an admin can add a future pricing version');
insert into public.ai_pricing_versions (provider, model, effective_from, researched_on, input_usd_per_mtok, output_usd_per_mtok, source_url, source_note, created_by)
values ('gemini', 'other-model', now(), current_date, 1, 1, 'https://example.test/x', 'applies from now', 'c0000000-0000-4000-8000-00000000000a');
select t.ok(t.count($$select * from public.ai_pricing_versions$$) = 3, 'an admin can add a version effective immediately (from the database clock)');
select t.throws($$insert into public.ai_pricing_versions (provider, model, effective_from, researched_on, input_usd_per_mtok, output_usd_per_mtok, source_url, source_note, created_by)
  values ('gemini', 'gemini-3.5-flash-lite', now() - interval '30 days', current_date, 0.01, 0.01, 'https://example.test/x', 'backdated', 'c0000000-0000-4000-8000-00000000000a')$$, 'pricing cannot be backdated');
select t.throws($$insert into public.ai_pricing_versions (provider, model, effective_from, researched_on, input_usd_per_mtok, output_usd_per_mtok, source_url, source_note, created_by, created_at)
  values ('gemini', 'gemini-3.5-flash-lite', now() - interval '30 days', current_date, 0.01, 0.01, 'https://example.test/x', 'forged', 'c0000000-0000-4000-8000-00000000000a', now() - interval '31 days')$$,
  'a forged (past) created_at cannot be used to backdate pricing');
select t.throws($$insert into public.ai_pricing_versions (provider, model, effective_from, researched_on, input_usd_per_mtok, output_usd_per_mtok, source_url, source_note, created_by, created_at)
  values ('gemini', 'gemini-3.5-flash-lite', now() + interval '2 days', current_date, 0.01, 0.01, 'https://example.test/x', 'forged', 'c0000000-0000-4000-8000-00000000000a', now() + interval '1 day')$$,
  'a forged (future) created_at is refused');
select t.throws($$insert into public.ai_pricing_versions (provider, model, effective_from, researched_on, input_usd_per_mtok, output_usd_per_mtok, source_url, source_note, created_by)
  values ('gemini', 'gemini-3.5-flash-lite', now() + interval '3 days', current_date + 10, 0.01, 0.01, 'https://example.test/x', 'research from the future', 'c0000000-0000-4000-8000-00000000000a')$$,
  'a research date in the future is refused');
select t.throws($$insert into public.ai_pricing_versions (provider, model, effective_from, researched_on, input_usd_per_mtok, output_usd_per_mtok, source_url, source_note, created_by)
  values ('gemini', 'other', now() + interval '1 day', current_date, 1, 1, 'https://example.test/x', 'as someone else', 'c0000000-0000-4000-8000-000000000001')$$, 'an admin cannot record a change as another person');
select t.throws($$insert into public.ai_pricing_versions (provider, model, effective_from, researched_on, input_usd_per_mtok, output_usd_per_mtok, source_url, source_note)
  values ('gemini', 'other', now() + interval '1 day', current_date, 1, 1, 'https://example.test/x', 'anonymous change')$$, 'an admin cannot record a change with no actor');
select t.throws($$update public.ai_pricing_versions set input_usd_per_mtok = 0$$, 'an admin cannot edit a pricing version');
select t.throws($$delete from public.ai_pricing_versions$$, 'an admin cannot delete pricing history');
select t.throws($$update public.ai_usage_events set estimated_ngn = 0$$, 'an admin cannot edit usage events');
select t.throws($$delete from public.ai_usage_events$$, 'an admin cannot delete usage events');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, sent, outcome, usage_reported, cost_status, occurred_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'admin_probe', 'gemini', 'm', false, 'refused_budget', false, 'not_billable', now())$$, 'an admin cannot fabricate usage events');

-- ---------------------------------------------------------------- assumptions: full validation (R3)
insert into public.finance_assumption_versions (effective_from, usd_ngn_rate, fx_source, fx_rate_date, assumptions, created_by)
select now(), 1500, 'Test bank card rate', current_date, assumptions, 'c0000000-0000-4000-8000-00000000000a' from public.finance_assumption_versions order by created_at limit 1;
select t.ok(t.count($$select * from public.finance_assumption_versions$$) = 2, 'an admin can add a valid assumption version');
create temp table bad_assumptions (label text, doc text);
grant select on bad_assumptions to authenticated;
insert into bad_assumptions values
  ('a missing key',                  $j$ - 'citRate' $j$),
  ('an unknown key',                 $j$ || '{"surpriseRate":0.1}' $j$),
  ('a number sent as a string',      $j$ || '{"outputVatRate":"0.075"}' $j$),
  ('a boolean',                      $j$ || '{"outputVatRate":true}' $j$),
  ('an object value',                $j$ || '{"outputVatRate":{"v":0.075}}' $j$),
  ('null for a required value',      $j$ || '{"citRate":null}' $j$),
  ('an out-of-range tax rate',       $j$ || '{"outputVatRate":0.9}' $j$),
  ('a negative cost',                $j$ || '{"monthlyInfraNgn":-1}' $j$),
  ('a useful rate below 1%',         $j$ || '{"illustrativeUsefulRate":0}' $j$),
  ('a fractional account count',     $j$ || '{"monthlyNewVerifiedAccounts":2000.5}' $j$),
  ('a fractional session minimum',   $j$ || '{"minSessionsForMeasured":30.5}' $j$),
  ('a session minimum of 0',         $j$ || '{"minSessionsForMeasured":0}' $j$),
  ('an oversized document (>8 KiB)', $j$ || jsonb_build_object('outputVatRate', ('0.' || repeat('0', 9000) || '1')::numeric) $j$);
do $$ declare r record; base jsonb; begin
  select assumptions into base from public.finance_assumption_versions order by created_at limit 1;
  for r in select * from bad_assumptions loop
    perform t.throws(format($q$insert into public.finance_assumption_versions (effective_from, usd_ngn_rate, fx_source, fx_rate_date, assumptions, created_by)
      values (now(), 1500, 'bad', current_date, %L::jsonb %s, 'c0000000-0000-4000-8000-00000000000a')$q$, base, r.doc), 'assumptions with ' || r.label || ' are refused');
  end loop;
end $$;
select t.throws($$insert into public.finance_assumption_versions (effective_from, usd_ngn_rate, fx_source, fx_rate_date, assumptions, created_by)
  values (now(), 1500, 'array', current_date, '[1,2]', 'c0000000-0000-4000-8000-00000000000a')$$, 'an array is refused as assumptions');
select t.throws($$insert into public.finance_assumption_versions (effective_from, usd_ngn_rate, fx_source, fx_rate_date, assumptions, created_by)
  values (now(), 1500, 'scalar', current_date, '42', 'c0000000-0000-4000-8000-00000000000a')$$, 'a scalar is refused as assumptions');
insert into public.finance_assumption_versions (effective_from, usd_ngn_rate, fx_source, fx_rate_date, assumptions, created_by)
select now() + interval '1 hour', 1500, 'Confirmed spend entered', current_date, assumptions || '{"confirmedMonthlyExpenditureNgn":95000,"monthlyNewVerifiedAccounts":2500}',
  'c0000000-0000-4000-8000-00000000000a' from public.finance_assumption_versions order by created_at limit 1;
select t.ok(t.count($$select * from public.finance_assumption_versions$$) = 3, 'the one nullable value accepts a number; integer fields accept whole numbers');
select t.throws($$insert into public.finance_assumption_versions (effective_from, usd_ngn_rate, fx_source, fx_rate_date, assumptions, created_by)
  select now() - interval '2 days', 1500, 'backdated', current_date, assumptions, 'c0000000-0000-4000-8000-00000000000a' from public.finance_assumption_versions limit 1$$, 'assumptions cannot be backdated');
select t.throws($$insert into public.finance_assumption_versions (effective_from, usd_ngn_rate, fx_source, fx_rate_date, assumptions, created_by)
  select now() + interval '1 day', 1500, 'future fx', current_date + 30, assumptions, 'c0000000-0000-4000-8000-00000000000a' from public.finance_assumption_versions limit 1$$, 'an exchange-rate date in the future is refused');

-- ---------------------------------------------------------------- confirmed billing: historical invoices stay recordable
insert into public.ai_billed_amounts (provider, period_start, period_end, amount_usd, source_note, created_by)
values ('gemini', '2026-11-01', '2026-11-30', 0, 'Google AI Studio billing: free tier, no charge', 'c0000000-0000-4000-8000-00000000000a');
insert into public.ai_billed_amounts (provider, period_start, period_end, amount_ngn, source_note, created_by)
values ('gemini', '2025-01-01', '2025-01-31', 1234.56, 'Historical invoice entered late', 'c0000000-0000-4000-8000-00000000000a');
select t.ok(t.count($$select * from public.ai_billed_amounts$$) = 2, 'an admin can record current and historical confirmed billed amounts');
select t.throws($$insert into public.ai_billed_amounts (provider, period_start, period_end, source_note, created_by)
  values ('gemini', '2026-11-01', '2026-11-30', 'no amount', 'c0000000-0000-4000-8000-00000000000a')$$, 'a billing record needs an amount');
select t.throws($$insert into public.ai_billed_amounts (provider, period_start, period_end, amount_usd, source_note, created_by)
  values ('gemini', current_date + 40, current_date + 70, 1, 'future period', 'c0000000-0000-4000-8000-00000000000a')$$, 'a billing period cannot start in the future');
select t.throws($$insert into public.ai_billed_amounts (provider, period_start, period_end, amount_usd, source_note, created_by, created_at)
  values ('gemini', '2026-10-01', '2026-10-31', 1, 'forged entry time', 'c0000000-0000-4000-8000-00000000000a', '2026-10-31')$$, 'a billing record cannot carry a forged created_at');
reset role; reset request.jwt.claim.sub;

-- ---------------------------------------------------------------- identity cannot be impersonated (R2)
set session authorization pova_test_authenticator;
set role service_role;
select t.throws($$set role postgres$$, 'an API login (authenticator) acting as service_role cannot SET ROLE to the owner');
select t.throws($$select set_config('role', 'postgres', true)$$, 'nor via set_config(''role'')');
set local_test.anything = 'on';
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, sent, outcome, usage_reported, cost_status, occurred_at, recorded_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'admin_probe', 'gemini', 'm', false, 'refused_budget', false, 'not_billable', now(), now() - interval '1 year')$$,
  'session settings (custom GUCs) give the service role no owner privileges');
select t.throws($$select public.guard_usage_insert()$$, 'trigger functions cannot be called directly');
set role authenticated;
set request.jwt.claim.sub = 'c0000000-0000-4000-8000-00000000000a';
select t.throws($$set role postgres$$, 'an API login acting as an admin cannot SET ROLE to the owner');
select t.throws($$insert into public.ai_billed_amounts (provider, period_start, period_end, amount_usd, source_note, created_by, created_at)
  values ('gemini', '2026-10-01', '2026-10-31', 1, 'forged via API', 'c0000000-0000-4000-8000-00000000000a', '2026-10-31')$$, 'an admin through the API cannot forge created_at');
select t.throws($$select public.ai_usage_anonymise('orphaned', 'api attempt')$$, 'an admin through the API cannot run the anonymisation function');
reset role;
select t.throws($$set role postgres$$, 'the API login itself cannot SET ROLE to the owner');
reset session authorization;
reset request.jwt.claim.sub;
-- A mistaken future GRANT still would not let an application role anonymise (defence in depth inside the function).
grant execute on function public.ai_usage_anonymise(text, text, uuid[], integer) to service_role;
set role service_role;
select t.throws($$select public.ai_usage_anonymise('orphaned', 'mistaken grant')$$, 'even with EXECUTE granted by mistake, service_role is refused by the function itself');
reset role;
revoke execute on function public.ai_usage_anonymise(text, text, uuid[], integer) from service_role;

-- ---------------------------------------------------------------- function hardening inventory (R8)
select t.ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in ('finance_assumptions_valid', 'guard_finance_insert', 'guard_usage_insert', 'guard_usage_update',
        'guard_owner_only', 'ai_reserved_requests_for_scans', 'ai_reserved_requests_between', 'ai_usage_anonymise')
    and (has_function_privilege('service_role', p.oid, 'EXECUTE') or has_function_privilege('anon', p.oid, 'EXECUTE'))),
  'no new function is executable by service_role or anon');
select t.ok((select array_agg(p.proname::text order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in ('finance_assumptions_valid', 'guard_finance_insert', 'guard_usage_insert', 'guard_usage_update',
        'guard_owner_only', 'ai_reserved_requests_for_scans', 'ai_reserved_requests_between', 'ai_usage_anonymise')
    and has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  = array['ai_reserved_requests_between', 'ai_reserved_requests_for_scans', 'finance_assumptions_valid'],
  'authenticated may execute only the admin-checked counters and the pure validation function');
select t.ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in ('finance_assumptions_valid', 'guard_finance_insert', 'guard_usage_insert', 'guard_usage_update',
        'guard_owner_only', 'ai_reserved_requests_for_scans', 'ai_reserved_requests_between', 'ai_usage_anonymise')
    and not coalesce('search_path=""' = any (p.proconfig), false)),
  'every new function pins an empty search_path');
select t.ok((select array_agg(p.proname::text order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef and p.proname in ('finance_assumptions_valid', 'guard_finance_insert', 'guard_usage_insert',
        'guard_usage_update', 'guard_owner_only', 'ai_reserved_requests_for_scans', 'ai_reserved_requests_between', 'ai_usage_anonymise'))
  = array['ai_reserved_requests_between', 'ai_reserved_requests_for_scans', 'ai_usage_anonymise'],
  'only the admin-checked counters and the owner-only anonymiser are SECURITY DEFINER; the guards run as the caller');
select t.ok(not exists (select 1 from pg_proc where proname = 'guard_finance_actor'), 'the v2 service-role-executable actor trigger function no longer exists');

-- ---------------------------------------------------------------- reconciliation counters (admin only, counts only)
insert into public.rate_limits (bucket, window_start, hits) values
  ('ai:scan:c7000000-0000-4000-8000-000000000001', to_timestamp(0), 3),
  ('ai:gen', to_timestamp(floor(extract(epoch from now()) / 10) * 10), 2)
on conflict (bucket, window_start) do update set hits = excluded.hits;
set role anon;
select t.throws($$select * from public.ai_reserved_requests_for_scans(now() - interval '1 day')$$, 'anon cannot read the request counters');
reset role;
set role authenticated;
set request.jwt.claim.sub = 'c0000000-0000-4000-8000-00000000000b';
select t.throws($$select * from public.ai_reserved_requests_for_scans(now() - interval '1 day')$$, 'a reviewer cannot read the request counters');
select t.throws($$select * from public.ai_reserved_requests_between(now() - interval '1 day', now())$$, 'a reviewer cannot read the global counters');
select t.ok(t.count($$select * from public.rate_limits$$) = 0, 'rate_limits itself stays unreadable to signed-in users');
set request.jwt.claim.sub = 'c0000000-0000-4000-8000-00000000000a';
select t.ok((select reserved from public.ai_reserved_requests_for_scans(now() - interval '1 day') where scan_id = 'c7000000-0000-4000-8000-000000000001') = 3,
  'admin reads the durable per-scan request counter (3 reserved vs 1 usage record = a detectable recording gap)');
select t.throws($$select * from public.ai_reserved_requests_for_scans('2000-01-01')$$, 'the per-scan counter window is bounded');
select t.ok((select reserved from public.ai_reserved_requests_between(now() - interval '1 hour', now() + interval '1 minute')) >= 2, 'admin reads the global request counter for a window');
select t.ok(t.count($$select * from public.rate_limits$$) = 0, 'even an admin reads counters only through the functions (counts only)');
reset role; reset request.jwt.claim.sub;

-- ---------------------------------------------------------------- staff erasure (R5): accountability survives
set role authenticated;
set request.jwt.claim.sub = 'c0000000-0000-4000-8000-00000000000d';
insert into public.ai_billed_amounts (provider, period_start, period_end, amount_usd, source_note, created_by)
values ('gemini', '2026-10-01', '2026-10-31', 2.5, 'Entered by the second admin', 'c0000000-0000-4000-8000-00000000000d');
reset role; reset request.jwt.claim.sub;
delete from auth.users where id = 'c0000000-0000-4000-8000-00000000000d';
select t.ok(not exists (select 1 from auth.users where id = 'c0000000-0000-4000-8000-00000000000d'), 'a staff account that entered finance records can be deleted');
select t.ok((select count(*) from public.ai_billed_amounts where created_by = 'c0000000-0000-4000-8000-00000000000d' and amount_usd = 2.5) = 1,
  'the record keeps the former admin''s id (accountability) and its amount');
select t.ok((select count(*) from public.audit_logs where object_type = 'ai_billed_amounts' and actor_id = 'c0000000-0000-4000-8000-00000000000d') = 1,
  'the Activity Log entry for it is preserved');

-- ---------------------------------------------------------------- consumer erasure and retention (R6)
set role service_role;
insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, scan_id, sent, outcome, usage_reported, total_tokens,
  cost_status, pricing_version_id, estimated_usd, occurred_at)
select ('ca000000-0000-4000-8000-00000000001' || g)::uuid, gen_random_uuid(), 1, false, 'consumer_verify', 'gemini', 'gemini-3.5-flash-lite',
  case when g < 3 then 'c7000000-0000-4000-8000-000000000002'::uuid else 'c7000000-0000-4000-8000-000000000003'::uuid end,
  true, 'success', true, 1500, 'estimated', p.id, 0.001 * g, now()
from generate_series(1, 4) g, (select id from public.ai_pricing_versions limit 1) p;
reset role;
-- A row older than the approved retention period, as it would exist after 25 months (written by the owner for the test).
insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, scan_id, sent, outcome, usage_reported, cost_status, occurred_at, recorded_at)
values ('ca000000-0000-4000-8000-000000000020', gen_random_uuid(), 1, false, 'consumer_frame', 'gemini', 'm', 'c7000000-0000-4000-8000-000000000001',
  true, 'success', false, 'unpriced', now() - interval '25 months', now() - interval '25 months');
create temp table totals_before as select count(*) n, sum(estimated_usd) usd, sum(total_tokens) tok, count(*) filter (where category like 'consumer%') consumer from public.ai_usage_events;

delete from auth.users where id = 'c0000000-0000-4000-8000-000000000002'; -- consumer account erasure: their scans cascade away
select t.ok(not exists (select 1 from public.scans where id in ('c7000000-0000-4000-8000-000000000002', 'c7000000-0000-4000-8000-000000000003')),
  'deleting a consumer account removes their scans (usage rows do not block it)');
select t.ok(public.ai_usage_anonymise('orphaned', 'TEST erasure request #1') = 4, 'the owner unlinks the usage rows of deleted scans');
select t.ok(public.ai_usage_anonymise('orphaned', 'TEST erasure request #1 (repeat)') = 0, 'repeating it is a no-op');
select t.ok(public.ai_usage_anonymise('retention', 'TEST retention run') = 1, 'the owner unlinks rows older than the approved retention period');
select t.ok(public.ai_usage_anonymise('scans', 'TEST erasure request #2', array['c7000000-0000-4000-8000-000000000001'::uuid]) = 1, 'the owner unlinks named scans (erasure request)');
select t.ok((select count(*) from public.ai_usage_events where scan_id is not null) = 0 and
            (select count(*) from public.ai_usage_events where scan_unlinked_at is not null) = 6, 'no consumer usage row still links to a scan');
select t.ok((select n = (select count(*) from public.ai_usage_events) and usd = (select sum(estimated_usd) from public.ai_usage_events)
               and tok = (select sum(total_tokens) from public.ai_usage_events)
               and consumer = (select count(*) from public.ai_usage_events where category like 'consumer%') from totals_before),
  'row counts, amounts, token totals and categories are unchanged by anonymisation');
select t.ok((select estimated_usd = 0.0008 and pricing_version_id is not null and usd_ngn_rate = 1380 from public.ai_usage_events where id = 'ca000000-0000-4000-8000-000000000001'),
  'pricing snapshots are preserved');
select t.ok((select count(*) from public.ai_usage_anonymisation_log) = 4 and
            (select bool_and(reference like 'TEST%' and performed_by = session_user) from public.ai_usage_anonymisation_log),
  'each run is logged with mode, reference and counts');
select t.ok(not exists (select 1 from public.ai_usage_anonymisation_log l where l::text like '%c7000000%'), 'the log holds no scan ids');
select t.ok((select count(*) from public.audit_logs where object_type = 'ai_usage_anonymisation_log') = 4, 'each run is in the Activity Log');
select t.throws($$update public.ai_usage_events set estimated_usd = 1 where id = 'ca000000-0000-4000-8000-000000000001'$$, 'even the owner cannot change amounts through the unlink path');
select t.throws($$update public.ai_usage_events set scan_id = 'c7000000-0000-4000-8000-000000000001', scan_unlinked_at = null where id = 'ca000000-0000-4000-8000-000000000020'$$,
  'an unlinked row cannot be re-linked');
select t.throws($$update public.ai_usage_anonymisation_log set rows_unlinked = 0$$, 'the anonymisation log is immutable');
select t.throws($$delete from public.ai_usage_anonymisation_log$$, 'the anonymisation log cannot be deleted');
select t.throws($$select public.ai_usage_anonymise('scans', 'TEST', '{}')$$, 'an empty erasure list is refused');
select t.throws($$select public.ai_usage_anonymise('everything', 'TEST')$$, 'an unknown mode is refused');
select t.throws($$select public.ai_usage_anonymise('orphaned', 'x')$$, 'a reference is required');
update public.ai_usage_governance set collection_enabled = false, retention_months = null, approved_reference = null, approved_on = null;
select t.throws($$select public.ai_usage_anonymise('retention', 'TEST no period')$$, 'retention mode is refused while no approved period is recorded');
update public.ai_usage_governance set collection_enabled = true, retention_months = 24, approved_reference = 'LOCAL TEST ONLY — not an approval', approved_on = current_date;

-- ---------------------------------------------------------------- historical preservation + audit trail
select t.ok((select estimated_usd = 0.0008 and usd_ngn_rate = 1380 and estimated_ngn = 1.104 from public.ai_usage_events
             where id = 'ca000000-0000-4000-8000-000000000001'), 'adding new rates did not re-price the recorded event');
select t.ok((select count(*) from public.audit_logs where object_type in ('ai_pricing_versions', 'finance_assumption_versions', 'ai_billed_amounts')
             and actor_id = 'c0000000-0000-4000-8000-00000000000a') = 6, 'every admin rate/assumption/billing change is in the Activity Log');
select t.ok((select count(*) from public.audit_logs where object_type = 'ai_usage_events') = 0, 'usage events (high volume) are not copied into the Activity Log');
\echo 'ALL COST ANALYTICS DATABASE TESTS PASSED'
