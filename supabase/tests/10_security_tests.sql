-- Database/RLS security tests (PRD §56, §58). Run by scripts/test-db.sh on a throwaway database.
\set ON_ERROR_STOP on
set client_min_messages = notice;

create schema t;
grant usage on schema t to anon, authenticated, service_role;
create function t.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if cond is not true then raise exception 'FAIL: %', msg; end if; raise notice 'ok - %', msg; end $$;
-- Runs SQL as the current role; passes only if it raises.
create function t.throws(sql text, msg text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then raise notice 'ok - % (%)', msg, sqlerrm; return; end;
  raise exception 'FAIL (no error): %', msg;
end $$;
create function t.count(sql text) returns bigint language plpgsql as $$
declare n bigint; begin execute 'select count(*) from (' || sql || ') q' into n; return n; end $$;
grant execute on all functions in schema t to anon, authenticated, service_role;

-- ---------------------------------------------------------------- fixtures (as database owner)
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000000a', 'admin@example.test'),
  ('00000000-0000-4000-8000-00000000000b', 'reviewer@example.test'),
  ('00000000-0000-4000-8000-000000000001', 'u1@example.test'),
  ('00000000-0000-4000-8000-000000000002', 'u2@example.test'),
  ('00000000-0000-4000-8000-00000000000c', 'mfr@example.test');
insert into public.user_roles (user_id, role, granted_by) values
  ('00000000-0000-4000-8000-00000000000a', 'admin', '00000000-0000-4000-8000-00000000000a'),
  ('00000000-0000-4000-8000-00000000000b', 'reviewer', '00000000-0000-4000-8000-00000000000a');
insert into public.manufacturers (id, name) values
  ('10000000-0000-4000-8000-000000000001', 'Maker One'), ('10000000-0000-4000-8000-000000000002', 'Maker Two');
insert into public.manufacturer_members (user_id, manufacturer_id, status, approved_by) values
  ('00000000-0000-4000-8000-00000000000c', '10000000-0000-4000-8000-000000000001', 'approved', '00000000-0000-4000-8000-00000000000a');
insert into public.user_roles (user_id, role, granted_by) values
  ('00000000-0000-4000-8000-00000000000c', 'manufacturer', '00000000-0000-4000-8000-00000000000a');
insert into public.products (id, manufacturer_id, brand, name, category) values
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'Brand', 'Juice', 'packaged_food'),
  ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', 'Other', 'Soap', 'personal_care');
insert into public.product_variants (id, product_id, name, net_content, packaging_type, is_supported) values
  ('30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'Orange', '250 ml', 'bottle', true),
  ('30000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', 'Classic', '100 g', 'box_carton', true);
insert into public.packaging_versions (id, variant_id, label, state, valid_from) values
  ('40000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', '2026 design', 'current', '2026-03-01'),
  ('40000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000002', '2025 design', 'current', '2025-01-01');
insert into public.reference_sources (id, source_type, name) values
  ('50000000-0000-4000-8000-000000000001', 'manufacturer', 'Maker One pack shots'),
  ('50000000-0000-4000-8000-000000000002', 'social_media', 'Viral "original" post');
insert into public.genuine_references (id, packaging_version_id, source_id, status) values
  ('60000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', 'pending'),
  ('60000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002', 'pending');
insert into public.scans (id, user_id, status) values
  ('70000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'completed');
insert into public.scans (id, pre_auth_token_hash, pre_auth_expires_at, status) values
  ('70000000-0000-4000-8000-000000000002', encode(sha256(convert_to('good-token', 'UTF8')), 'hex'), now() + interval '1 hour', 'awaiting_auth'),
  ('70000000-0000-4000-8000-000000000003', encode(sha256(convert_to('old-token', 'UTF8')), 'hex'), now() - interval '1 minute', 'awaiting_auth');
insert into public.scan_images (scan_id, storage_path, source, mime_type, bytes) values
  ('70000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001/a.jpg', 'guided', 'image/jpeg', 1000);
insert into public.verification_results (id, scan_id, verdict, confidence, user_message, next_action, rule_version, initial_assessment, final_assessment, audit) values
  ('80000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001', 'strong_match', 'high', 'ok', 'none', '2026.11.1', 'strong_match', 'strong_match', '{}');
insert into storage.objects (bucket_id, name) values ('scan-images', '70000000-0000-4000-8000-000000000001/a.jpg');
insert into public.profiles (id, username) values ('00000000-0000-4000-8000-000000000002', 'Ada_Lagos');

-- ---------------------------------------------------------------- anon
set role anon;
select t.throws('select * from public.scans', 'anon cannot read scans');
select t.throws('select * from public.products', 'anon cannot read catalogue tables');
select t.ok(t.count('select * from storage.objects') = 0, 'private images are not publicly accessible');
reset role;

-- ---------------------------------------------------------------- user 1
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
select t.ok(t.count('select * from public.scans') = 1, 'user sees only own scans');
select t.ok(t.count('select * from public.verification_results') = 1, 'user sees own result');
select t.ok(t.count('select * from storage.objects') = 1, 'user can read own scan image object');
select t.ok(t.count('select * from public.genuine_references') = 0, 'user cannot read trusted references');
select t.ok(t.count('select * from public.counterfeit_patterns') = 0, 'user cannot read counterfeit intelligence');
select t.ok(t.count('select * from public.audit_logs') = 0, 'user cannot read audit logs');
select t.ok(t.count('select * from public.profiles') = 0, 'user cannot read other profiles');
select t.throws($$insert into public.user_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-000000000001','admin','00000000-0000-4000-8000-000000000001')$$, 'user cannot self-grant admin');
select t.throws($$insert into public.scans (user_id, status) values ('00000000-0000-4000-8000-000000000001','completed')$$, 'user cannot write scans directly');
select t.throws($$insert into public.verification_results (scan_id, verdict, confidence, user_message, next_action, rule_version, initial_assessment, final_assessment, audit) values ('70000000-0000-4000-8000-000000000001','verified_by_manufacturer','high','x','none','x','strong_match','strong_match','{}')$$, 'user cannot fabricate a verdict');
select t.throws($$insert into public.user_product_reports (user_id, status) values ('00000000-0000-4000-8000-000000000001','actioned')$$, 'user report cannot skip unverified status');
select t.throws($$insert into public.user_product_reports (user_id) values ('00000000-0000-4000-8000-000000000002')$$, 'user cannot file report as someone else');
insert into public.user_product_reports (user_id, scan_id, where_bought) values ('00000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001', 'Market stall');
select t.ok(t.count($$select * from public.user_product_reports where status = 'unverified'$$) = 1, 'user report enters as unverified intelligence');
select t.ok(public.claim_scan('70000000-0000-4000-8000-000000000002', 'good-token'), 'pre-auth scan claimed with valid token');
select t.ok(not public.claim_scan('70000000-0000-4000-8000-000000000002', 'good-token'), 'claim is single-use');
select t.ok(not public.claim_scan('70000000-0000-4000-8000-000000000003', 'old-token'), 'expired pre-auth token rejected');
select t.ok(t.count('select * from public.scans') = 2, 'claimed scan now in user history');
select t.throws($$select public.complete_profile('ada_lagos')$$, 'username uniqueness is case-insensitive');
select t.ok((public.complete_profile('Tunde.B')).username = 'Tunde.B', 'profile created after verification');
select t.throws($$select public.check_rate_limit('x', 1, 60)$$, 'clients cannot call the rate limiter');
reset role;

-- ---------------------------------------------------------------- user 2
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-4000-8000-000000000002';
select t.ok(t.count('select * from public.scans') = 0, 'user cannot access another user''s scans');
select t.ok(t.count('select * from public.verification_results') = 0, 'user cannot access another user''s results');
select t.ok(t.count('select * from storage.objects') = 0, 'user cannot read another user''s images');
select t.ok(not public.claim_scan('70000000-0000-4000-8000-000000000002', 'good-token'), 'cannot claim someone else''s scan');
reset role;

-- ---------------------------------------------------------------- manufacturer member
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000c';
update public.manufacturers set website = 'https://maker-one.example' where id = '10000000-0000-4000-8000-000000000001';
select t.ok(t.count($$select * from public.manufacturers where website = 'https://maker-one.example'$$) = 1, 'manufacturer can edit own record');
update public.manufacturers set website = 'https://hijack.example' where id = '10000000-0000-4000-8000-000000000002';
select t.ok(t.count($$select * from public.manufacturers where website = 'https://hijack.example'$$) = 0, 'manufacturer cannot edit another manufacturer');
select t.throws($$update public.manufacturers set is_verified = true where id = '10000000-0000-4000-8000-000000000001'$$, 'manufacturer cannot self-verify');
select t.throws($$insert into public.genuine_references (packaging_version_id, source_id, status, uploaded_by) values ('40000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000001','verified','00000000-0000-4000-8000-00000000000c')$$, 'manufacturer cannot insert pre-verified reference');
select t.throws($$insert into public.genuine_references (packaging_version_id, source_id, status, uploaded_by) values ('40000000-0000-4000-8000-000000000002','50000000-0000-4000-8000-000000000001','pending','00000000-0000-4000-8000-00000000000c')$$, 'manufacturer cannot submit references for another manufacturer');
reset role;

-- ---------------------------------------------------------------- service role (server / AI pipeline)
set role service_role;
reset request.jwt.claim.sub;
select t.throws($$update public.genuine_references set status = 'verified' where id = '60000000-0000-4000-8000-000000000001'$$, 'unverified evidence cannot become trusted automatically (no human verifier)');
select t.throws($$insert into public.user_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-000000000001','admin','00000000-0000-4000-8000-000000000001')$$, 'service/AI path cannot grant roles without an admin');
select t.throws($$insert into public.counterfeit_patterns (variant_id, title, description, status) values ('30000000-0000-4000-8000-000000000001','x','x','confirmed')$$, 'cluster/AI cannot auto-create a confirmed pattern');
insert into public.counterfeit_patterns (id, variant_id, title, description) values ('90000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', 'Emerging label difference', 'Pending review');
select t.ok((select status from public.counterfeit_patterns where id = '90000000-0000-4000-8000-000000000001') = 'reported', 'new intelligence starts as reported');
select t.throws($$delete from public.genuine_references where id = '60000000-0000-4000-8000-000000000001'$$, 'trusted evidence cannot be deleted');
select t.throws($$update public.verification_results set verdict = 'major_mismatch'$$, 'verification history is immutable');
select t.throws($$update public.audit_logs set action = 'x'$$, 'audit logs are immutable');
select t.throws($$delete from public.audit_logs$$, 'audit logs cannot be deleted');
select t.throws($$insert into public.verification_rule_versions (version, rules, created_by) values ('x','{}','00000000-0000-4000-8000-000000000001')$$, 'non-admin cannot create rule versions');
select t.ok(public.check_rate_limit('otp:test', 2, 600) and public.check_rate_limit('otp:test', 2, 600), 'rate limiter allows within limit');
select t.ok(not public.check_rate_limit('otp:test', 2, 600), 'rate limiter blocks over limit (OTP abuse)');
select t.ok(public.username_available('new_user') and not public.username_available('ADA_LAGOS') and not public.username_available('bad name!'), 'username availability check');
reset role;

-- ---------------------------------------------------------------- reviewer
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000b';
select t.throws($$update public.genuine_references set status = 'verified', verified_by = '00000000-0000-4000-8000-00000000000b' where id = '60000000-0000-4000-8000-000000000002'$$, 'social-media image cannot enter the trusted library directly');
select t.throws($$update public.genuine_references set status = 'verified', verified_by = '00000000-0000-4000-8000-00000000000a' where id = '60000000-0000-4000-8000-000000000001'$$, 'reviewer cannot verify in someone else''s name');
update public.genuine_references set status = 'verified', verified_by = '00000000-0000-4000-8000-00000000000b', verification_method = 'checked against manufacturer pack' where id = '60000000-0000-4000-8000-000000000001';
select t.ok((select status from public.genuine_references where id = '60000000-0000-4000-8000-000000000001') = 'verified', 'reviewer verifies a trusted-source reference');
select t.ok(t.count($$select * from public.reference_reviews where to_status = 'verified'$$) = 1, 'reference review history recorded');
update public.counterfeit_patterns set status = 'confirmed', status_changed_by = '00000000-0000-4000-8000-00000000000b' where id = '90000000-0000-4000-8000-000000000001';
select t.ok((select status from public.counterfeit_patterns where id = '90000000-0000-4000-8000-000000000001') = 'confirmed', 'reviewer can confirm a pattern');
select t.throws($$insert into public.verification_rule_versions (version, rules, created_by) values ('x','{}','00000000-0000-4000-8000-00000000000b')$$, 'reviewer cannot change verification rules');
select t.ok(t.count('select * from public.audit_logs') = 0, 'reviewer cannot read audit logs (admin only)');
reset role;

-- ---------------------------------------------------------------- admin
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000a';
insert into public.verification_rule_versions (version, rules, created_by, is_active) values ('2026.11.1', '{"version":"2026.11.1"}', '00000000-0000-4000-8000-00000000000a', true);
select t.throws($$update public.verification_rule_versions set rules = '{}' where version = '2026.11.1'$$, 'rule versions are immutable');
select t.ok(t.count($$select * from public.audit_logs where object_type = 'genuine_references' and actor_id = '00000000-0000-4000-8000-00000000000b'$$) >= 1, 'privileged actions are audited with actor');
select t.ok(t.count($$select * from public.audit_logs where object_type = 'manufacturers' and before_state is not null and after_state is not null$$) >= 1, 'audit stores before/after state');
reset role;


-- ---------------------------------------------------------------- retention holds (decision 2026-11-21)
insert into public.scans (id, user_id, status) values ('71000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 'completed');
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000b';
update public.scans set retention_hold = true, retention_hold_reason = 'investigation' where id = '71000000-0000-4000-8000-000000000001';
select t.throws($$update public.scans set status = 'failed' where id = '71000000-0000-4000-8000-000000000001'$$, 'staff can change only the hold fields on a scan');
reset role;
select t.ok((select retention_hold from public.scans where id = '71000000-0000-4000-8000-000000000001'), 'reviewer can place a retention hold');
select t.ok(exists (select 1 from public.audit_logs where object_type = 'scans' and actor_id = '00000000-0000-4000-8000-00000000000b'), 'retention hold is audited');
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-4000-8000-000000000002';
update public.scans set retention_hold = false where id = '71000000-0000-4000-8000-000000000001';
reset role;
select t.ok((select retention_hold from public.scans where id = '71000000-0000-4000-8000-000000000001'), 'a scan owner cannot lift a hold');

-- ---------------------------------------------------------------- photo retention eligibility
update public.scans set retention_hold = false where id = '71000000-0000-4000-8000-000000000001';
insert into public.scans (id, user_id, status, completed_at) values
  ('72000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 'completed', now() - interval '40 days'),  -- old, plain → due
  ('72000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000002', 'completed', now() - interval '10 days'),  -- recent → kept
  ('72000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000002', 'completed', now() - interval '40 days'),  -- reported → kept
  ('72000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000002', 'completed', now() - interval '40 days'),  -- open review → kept
  ('72000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000002', 'completed', now() - interval '40 days'),  -- hold → kept
  ('72000000-0000-4000-8000-000000000006', '00000000-0000-4000-8000-000000000002', 'completed', now() - interval '40 days');  -- active cluster → kept
update public.scans set retention_hold = true where id = '72000000-0000-4000-8000-000000000005';
insert into public.scan_images (scan_id, storage_path, source, mime_type, bytes)
  select id, id || '/p.jpg', 'camera', 'image/jpeg', 10 from public.scans where id::text like '72000000-%';
insert into public.user_product_reports (user_id, scan_id) values ('00000000-0000-4000-8000-000000000002', '72000000-0000-4000-8000-000000000003');
insert into public.admin_reviews (subject_type, subject_id) values ('scan', '72000000-0000-4000-8000-000000000004');
insert into public.emerging_anomaly_clusters (id, variant_id, signature) values ('73000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', 'text:spelling');
insert into public.emerging_anomaly_cluster_scans (cluster_id, scan_id) values ('73000000-0000-4000-8000-000000000001', '72000000-0000-4000-8000-000000000006');
select t.ok((select array_agg(storage_path order by storage_path) from public.scan_images_due_for_purge(30) where storage_path like '72000000-%')
            = array['72000000-0000-4000-8000-000000000001/p.jpg'], 'only old, unreported, unreviewed, unheld, uninvestigated photos are due for deletion');
select t.ok((select count(*) from public.scan_images_due_for_purge(7) where storage_path like '72000000-%') = 2, 'retention period is a parameter (configurable)');
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-4000-8000-000000000002';
select t.throws($$select * from public.scan_images_due_for_purge(30)$$, 'clients cannot call the retention function');
reset role;

-- ---------------------------------------------------------------- cluster independence (threshold 5 independent verified users)
insert into auth.users (id) select ('74000000-0000-4000-8000-00000000000' || g)::uuid from generate_series(1, 6) g;
insert into public.emerging_anomaly_clusters (id, variant_id, signature) values ('73000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000001', 'text:ingredients');
-- one user, six scans
insert into public.scans (id, user_id, status) select ('75000000-0000-4000-8000-00000000000' || g)::uuid, '74000000-0000-4000-8000-000000000001', 'completed' from generate_series(1, 6) g;
insert into public.emerging_anomaly_cluster_scans (cluster_id, scan_id) select '73000000-0000-4000-8000-000000000002', ('75000000-0000-4000-8000-00000000000' || g)::uuid from generate_series(1, 6) g;
select t.ok(public.refresh_cluster('73000000-0000-4000-8000-000000000002', 5) = 1, 'six scans by one user count as one independent user');
select t.ok(not exists (select 1 from public.admin_reviews where subject_id = '73000000-0000-4000-8000-000000000002'), 'no review queued for repeat scans by one user');
-- unverified pre-auth scans do not count
insert into public.scans (id, pre_auth_token_hash, pre_auth_expires_at, status) values ('76000000-0000-4000-8000-000000000001', 'h', now() + interval '1 hour', 'awaiting_auth');
insert into public.emerging_anomaly_cluster_scans (cluster_id, scan_id) values ('73000000-0000-4000-8000-000000000002', '76000000-0000-4000-8000-000000000001');
select t.ok(public.refresh_cluster('73000000-0000-4000-8000-000000000002', 5) = 1, 'unverified scans do not count as independent users');
-- users 2..4 → 4 independent: still below threshold
insert into public.scans (id, user_id, status) select ('77000000-0000-4000-8000-00000000000' || g)::uuid, ('74000000-0000-4000-8000-00000000000' || g)::uuid, 'completed' from generate_series(2, 5) g;
insert into public.emerging_anomaly_cluster_scans (cluster_id, scan_id) select '73000000-0000-4000-8000-000000000002', ('77000000-0000-4000-8000-00000000000' || g)::uuid from generate_series(2, 4) g;
select t.ok(public.refresh_cluster('73000000-0000-4000-8000-000000000002', 5) = 4, 'four independent users counted');
select t.ok(not exists (select 1 from public.admin_reviews where subject_id = '73000000-0000-4000-8000-000000000002'), 'below five: not queued automatically');
-- 5th independent user → exactly one review, status untouched
insert into public.emerging_anomaly_cluster_scans (cluster_id, scan_id) values ('73000000-0000-4000-8000-000000000002', '77000000-0000-4000-8000-000000000005');
select t.ok(public.refresh_cluster('73000000-0000-4000-8000-000000000002', 5) = 5, 'five independent users counted');
select public.refresh_cluster('73000000-0000-4000-8000-000000000002', 5);
select t.ok((select count(*) from public.admin_reviews where subject_type = 'anomaly_cluster' and subject_id = '73000000-0000-4000-8000-000000000002') = 1, 'reaching five queues exactly one review');
select t.ok((select status from public.emerging_anomaly_clusters where id = '73000000-0000-4000-8000-000000000002') = 'pending_review', 'threshold never confirms anything: cluster stays pending review');
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000b';
select t.ok(t.count($$select * from public.emerging_anomaly_clusters where independent_users < 5$$) >= 1, 'staff can see and investigate clusters below the threshold');
reset role;

-- ---------------------------------------------------------------- product requests: notify email + extra photos (private)
set role service_role;
insert into public.product_verification_requests (id, user_id, scan_id, description, notify_email) values
  ('7a000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001', 'Product: Test', 'u1@example.test');
insert into public.product_verification_request_images (request_id, storage_path, mime_type) values
  ('7a000000-0000-4000-8000-000000000001', '7a000000-0000-4000-8000-000000000001/x.jpg', 'image/jpeg');
select t.throws($$insert into public.product_verification_requests (user_id, notify_email) values ('00000000-0000-4000-8000-000000000001', 'not an email')$$, 'request notify email must be a valid address');
select t.throws($$insert into public.product_verification_request_images (request_id, storage_path, mime_type) values ('7a000000-0000-4000-8000-000000000001', 'y.gif', 'image/gif')$$, 'request images are jpeg/png/webp only');
reset role;
set role anon;
select t.throws($$select * from public.product_verification_request_images$$, 'anon cannot read request images');
reset role;
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
select t.ok(t.count($$select * from public.product_verification_request_images$$) = 1, 'requester sees their own request images');
select t.throws($$insert into public.product_verification_request_images (request_id, storage_path, mime_type) values ('7a000000-0000-4000-8000-000000000001', 'z.jpg', 'image/jpeg')$$, 'users cannot write request image rows directly');
select t.ok(t.count($$select * from storage.objects where bucket_id = 'request-images'$$) = 0, 'users cannot list request-image storage');
set request.jwt.claim.sub = '00000000-0000-4000-8000-000000000002';
select t.ok(t.count($$select * from public.product_verification_request_images$$) = 0, 'other users cannot see request images');
set request.jwt.claim.sub = '00000000-0000-4000-8000-00000000000b';
select t.ok(t.count($$select * from public.product_verification_request_images$$) = 1, 'staff can see request images for review');
reset role;

-- ---------------------------------------------------------------- account deletion cascades (privacy)
delete from auth.users where id = '00000000-0000-4000-8000-000000000001';
select t.ok(not exists (select 1 from public.user_product_reports where user_id = '00000000-0000-4000-8000-000000000001')
        and not exists (select 1 from public.scans where id = '70000000-0000-4000-8000-000000000001')
        and not exists (select 1 from public.verification_results where scan_id = '70000000-0000-4000-8000-000000000001'),
        'user scans, results and reports removed on account deletion');

-- locked MVP rule: no manual barcode entry — barcodes are only stored when read from a photo (holds even for service_role)
set role service_role;
select t.throws($$insert into public.barcode_results (scan_id, value, entry, status) values ('71000000-0000-4000-8000-000000000001', '6151100000017', 'manual', 'unknown_barcode')$$, 'manually entered barcodes cannot be stored');
select t.throws($$insert into public.barcode_results (scan_id, value, entry, status) values ('71000000-0000-4000-8000-000000000001', '6151100000017', 'detected', 'unknown_barcode')$$, 'a barcode must be tied to the photo it was read from');
reset role;

-- every public table has RLS on
select t.ok(not exists (select 1 from pg_tables where schemaname = 'public' and not rowsecurity), 'RLS enabled on every table');
\echo 'ALL DATABASE TESTS PASSED'
