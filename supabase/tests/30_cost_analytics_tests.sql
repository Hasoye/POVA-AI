-- Phase 40A cost analytics tables (migration 20261203000014). Runs after 10_security_tests.sql (reuses its t.* helpers
-- and fixtures: admin ...0a, reviewer ...0b, users ...01/...02, scan 7...01) on the same throwaway database.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- ---------------------------------------------------------------- seeds
select t.ok((select count(*) from public.ai_pricing_versions where provider = 'gemini' and model = 'gemini-3.5-flash-lite'
             and input_usd_per_mtok = 0.30 and output_usd_per_mtok = 2.50 and cached_input_usd_per_mtok = 0.03 and thinking_usd_per_mtok is null) = 1,
            'seeded Gemini 3.5 Flash-Lite paid-tier rates (thinking billed as output)');
select t.ok((select count(*) from public.finance_assumption_versions where usd_ngn_rate = 1380) = 1, 'seeded planning assumptions');

-- ---------------------------------------------------------------- browsers / users / reviewers: nothing
set role anon;
select t.throws($$select * from public.ai_usage_events$$, 'anon cannot read usage events');
select t.throws($$select * from public.ai_pricing_versions$$, 'anon cannot read pricing');
select t.throws($$select * from public.finance_assumption_versions$$, 'anon cannot read assumptions');
select t.throws($$select * from public.ai_billed_amounts$$, 'anon cannot read billing');
reset role;

set role authenticated;
set request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
select t.ok(t.count($$select * from public.ai_usage_events$$) = 0, 'a consumer sees no usage events');
select t.ok(t.count($$select * from public.ai_pricing_versions$$) = 0, 'a consumer sees no pricing');
select t.ok(t.count($$select * from public.finance_assumption_versions$$) = 0, 'a consumer sees no assumptions');
select t.throws($$insert into public.ai_pricing_versions (provider, model, effective_from, input_usd_per_mtok, output_usd_per_mtok, source_url, source_note, created_by)
  values ('gemini', 'gemini-3.5-flash-lite', now() + interval '1 day', 0, 0, 'https://example.test/x', 'zero it', '00000000-0000-4000-8000-000000000001')$$, 'a consumer cannot add a pricing version');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, sent, outcome, usage_reported, cost_status, occurred_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'admin_probe', 'gemini', 'm', false, 'refused_budget', false, 'not_billable', now())$$, 'a consumer cannot write usage events');

set request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000b';
select t.ok(t.count($$select * from public.ai_usage_events$$) = 0, 'a reviewer (staff, not admin) sees no usage events');
select t.ok(t.count($$select * from public.finance_assumption_versions$$) = 0, 'a reviewer sees no financial assumptions');
select t.throws($$insert into public.finance_assumption_versions (effective_from, usd_ngn_rate, fx_source, fx_rate_date, assumptions, created_by)
  values (now(), 9999, 'x rate', current_date, '{"outputVatRate":0,"foreignVatRate":0,"citRate":0,"devLevyRate":0,"paystackPercent":0,"paystackFlatNgn":0,"monthlyInfraNgn":0,"monthlyAccountingNgn":0}', '00000000-0000-4000-8000-00000000000b')$$, 'a reviewer cannot change assumptions');
reset role;
reset request.jwt.claim.sub;

-- ---------------------------------------------------------------- the app server (service role): insert usage only
set role service_role;
insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, scan_id, sent, outcome, duration_ms,
  usage_reported, prompt_tokens, cached_tokens, output_tokens, thinking_tokens, tool_use_tokens, total_tokens,
  cost_status, cost_basis, pricing_version_id, assumption_version_id, estimated_usd, usd_ngn_rate, estimated_ngn, occurred_at)
select 'a0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', 1, false, 'consumer_frame', 'gemini', 'gemini-3.5-flash-lite',
  '70000000-0000-4000-8000-000000000001', true, 'success', 900, true, 1000, null, 200, null, null, 1200,
  'estimated', 'reported', p.id, a.id, 0.0008, 1380, 1.104, now()
from public.ai_pricing_versions p, public.finance_assumption_versions a limit 1;
select t.ok((select count(*) from public.ai_usage_events) = 1, 'service role records a usage event');
-- a repeated write of the same attempt is a no-op
insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, scan_id, sent, outcome, usage_reported, cost_status, occurred_at)
values ('a0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', 1, false, 'consumer_frame', 'gemini', 'm', '70000000-0000-4000-8000-000000000001', true, 'success', false, 'unpriced', now())
on conflict do nothing;
select t.ok((select count(*) from public.ai_usage_events) = 1, 'duplicate attempt id is ignored (no double count)');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, scan_id, sent, outcome, usage_reported, cost_status, occurred_at)
  values (gen_random_uuid(), 'b0000000-0000-4000-8000-000000000001', 1, false, 'consumer_frame', 'gemini', 'm', '70000000-0000-4000-8000-000000000001', true, 'success', false, 'unpriced', now())$$,
  'the same call attempt cannot be recorded twice under another id');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, sent, outcome, usage_reported, cost_status, occurred_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'consumer_frame', 'gemini', 'm', false, 'refused_budget', false, 'estimated', now())$$,
  'a refused (unsent) attempt can never carry a cost');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, sent, outcome, usage_reported, cost_status, occurred_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'consumer_verify', 'gemini', 'm', true, 'success', false, 'unpriced', now())$$,
  'consumer events must name their scan session');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, scan_id, sent, outcome, usage_reported, cost_status, occurred_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'admin_extract', 'gemini', 'm', '70000000-0000-4000-8000-000000000001', true, 'success', false, 'unpriced', now())$$,
  'admin extraction is never attributed to a consumer scan');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, sent, outcome, usage_reported, prompt_tokens, cost_status, occurred_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'admin_probe', 'gemini', 'm', true, 'success', true, -5, 'unpriced', now())$$, 'negative token counts are refused');
select t.throws($$update public.ai_usage_events set estimated_usd = 0$$, 'even the service role cannot rewrite recorded cost');
select t.throws($$delete from public.ai_usage_events$$, 'even the service role cannot delete usage events');
select t.throws($$truncate public.ai_usage_events$$, 'the service role cannot truncate usage events');
select t.throws($$insert into public.ai_pricing_versions (provider, model, effective_from, input_usd_per_mtok, output_usd_per_mtok, source_url, source_note)
  values ('gemini', 'gemini-3.5-flash-lite', now() + interval '1 day', 0, 0, 'https://example.test/x', 'zero it')$$, 'the service role cannot change pricing');
select t.throws($$update public.finance_assumption_versions set usd_ngn_rate = 1$$, 'the service role cannot change assumptions');
select t.ok(t.count($$select * from public.ai_pricing_versions$$) >= 1, 'the service role can read pricing (to price new events)');
reset role;

-- ---------------------------------------------------------------- admins: read all, add versions as themselves, never edit
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000a';
select t.ok(t.count($$select * from public.ai_usage_events$$) = 1, 'an admin can read usage events');
insert into public.ai_pricing_versions (provider, model, effective_from, input_usd_per_mtok, output_usd_per_mtok, cached_input_usd_per_mtok, source_url, source_note, created_by)
values ('gemini', 'gemini-3.5-flash-lite', date_trunc('day', now()) + interval '1 day', 0.35, 2.75, 0.035, 'https://ai.google.dev/gemini-api/docs/pricing', 'test rate change', '00000000-0000-4000-8000-00000000000a');
select t.ok(t.count($$select * from public.ai_pricing_versions$$) = 2, 'an admin can add a pricing version');
select t.throws($$insert into public.ai_pricing_versions (provider, model, effective_from, input_usd_per_mtok, output_usd_per_mtok, source_url, source_note, created_by)
  values ('gemini', 'gemini-3.5-flash-lite', now() - interval '30 days', 0.01, 0.01, 'https://example.test/x', 'backdated', '00000000-0000-4000-8000-00000000000a')$$, 'pricing cannot be backdated');
select t.throws($$insert into public.ai_pricing_versions (provider, model, effective_from, input_usd_per_mtok, output_usd_per_mtok, source_url, source_note, created_by)
  values ('gemini', 'other', now() + interval '1 day', 1, 1, 'https://example.test/x', 'as someone else', '00000000-0000-4000-8000-000000000001')$$, 'an admin cannot record a change as another person');
select t.throws($$update public.ai_pricing_versions set input_usd_per_mtok = 0$$, 'an admin cannot edit a pricing version');
select t.throws($$delete from public.ai_pricing_versions$$, 'an admin cannot delete pricing history');
select t.throws($$update public.ai_usage_events set estimated_ngn = 0$$, 'an admin cannot edit usage events');
select t.throws($$delete from public.ai_usage_events$$, 'an admin cannot delete usage events');
select t.throws($$insert into public.ai_usage_events (id, call_id, attempt_no, is_retry, category, provider, model, sent, outcome, usage_reported, cost_status, occurred_at)
  values (gen_random_uuid(), gen_random_uuid(), 1, false, 'admin_probe', 'gemini', 'm', false, 'refused_budget', false, 'not_billable', now())$$, 'an admin cannot fabricate usage events');
insert into public.finance_assumption_versions (effective_from, usd_ngn_rate, fx_source, fx_rate_date, assumptions, created_by)
select now(), 1500, 'Test bank card rate', current_date, assumptions, '00000000-0000-4000-8000-00000000000a' from public.finance_assumption_versions order by created_at limit 1;
select t.ok(t.count($$select * from public.finance_assumption_versions$$) = 2, 'an admin can add an assumption version');
select t.throws($$insert into public.finance_assumption_versions (effective_from, usd_ngn_rate, fx_source, fx_rate_date, assumptions, created_by)
  select now(), 1500, 'bad vat', current_date, jsonb_set(assumptions, '{outputVatRate}', '0.9'), '00000000-0000-4000-8000-00000000000a' from public.finance_assumption_versions limit 1$$, 'out-of-range tax rates are refused');
insert into public.ai_billed_amounts (provider, period_start, period_end, amount_usd, source_note, created_by)
values ('gemini', '2026-11-01', '2026-11-30', 0, 'Google AI Studio billing: free tier, no charge', '00000000-0000-4000-8000-00000000000a');
select t.ok(t.count($$select * from public.ai_billed_amounts$$) = 1, 'an admin can record a confirmed billed amount');
select t.throws($$insert into public.ai_billed_amounts (provider, period_start, period_end, source_note, created_by)
  values ('gemini', '2026-11-01', '2026-11-30', 'no amount', '00000000-0000-4000-8000-00000000000a')$$, 'a billing record needs an amount');
reset role;
reset request.jwt.claim.sub;

-- ---------------------------------------------------------------- reconciliation counters (admin only, counts only)
insert into public.scans (id, user_id, status) values ('70000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'completed') on conflict (id) do nothing;
insert into public.rate_limits (bucket, window_start, hits) values
  ('ai:scan:70000000-0000-4000-8000-000000000001', to_timestamp(0), 3),
  ('ai:gen', to_timestamp(floor(extract(epoch from now()) / 10) * 10), 2)
on conflict (bucket, window_start) do update set hits = excluded.hits;
set role anon;
select t.throws($$select * from public.ai_reserved_requests_for_scans(now() - interval '1 day')$$, 'anon cannot read the request counters');
reset role;
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000b';
select t.throws($$select * from public.ai_reserved_requests_for_scans(now() - interval '1 day')$$, 'a reviewer cannot read the request counters');
select t.throws($$select * from public.ai_reserved_requests_between(now() - interval '1 day', now())$$, 'a reviewer cannot read the global counters');
select t.ok(t.count($$select * from public.rate_limits$$) = 0, 'rate_limits itself stays unreadable to signed-in users');
set request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000a';
select t.ok((select reserved from public.ai_reserved_requests_for_scans('2000-01-01') where scan_id = '70000000-0000-4000-8000-000000000001') = 3,
  'admin reads the durable per-scan request counter (3 reserved vs 1 usage record = a detectable recording gap)');
select t.ok((select reserved from public.ai_reserved_requests_between(now() - interval '1 hour', now() + interval '1 minute')) = 2, 'admin reads the global request counter for a window');
select t.ok(t.count($$select * from public.rate_limits$$) = 0, 'even an admin reads counters only through the functions (counts only)');
reset role;
reset request.jwt.claim.sub;
select t.ok((select count(*) from public.finance_assumption_versions where created_by is null and (assumptions->>'monthlyInfraNgn')::numeric = 120000
  and (assumptions->>'infraForeignShare')::numeric = 1 and (assumptions->>'monthlyAccountingNgn')::numeric = 37500
  and assumptions->'confirmedMonthlyExpenditureNgn' = 'null'::jsonb) = 1, 'seeded fixed costs match the executive report (₦120k projected infra + accountant), confirmed spend unknown');

-- ---------------------------------------------------------------- historical preservation + audit trail
select t.ok((select estimated_usd = 0.0008 and usd_ngn_rate = 1380 and estimated_ngn = 1.104 from public.ai_usage_events
             where id = 'a0000000-0000-4000-8000-000000000001'), 'adding new rates did not re-price the recorded event');
select t.ok((select count(*) from public.audit_logs where object_type in ('ai_pricing_versions', 'finance_assumption_versions', 'ai_billed_amounts')
             and actor_id = '00000000-0000-4000-8000-00000000000a') = 3, 'every admin rate/assumption/billing change is in the Activity Log');
select t.ok((select count(*) from public.audit_logs where object_type = 'ai_usage_events') = 0, 'usage events (high volume) are not copied into the Activity Log');
\echo 'ALL COST ANALYTICS DATABASE TESTS PASSED'
