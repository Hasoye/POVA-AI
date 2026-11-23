-- DEVELOPMENT/TEST ONLY — the two local staff accounts. Never load into production.
-- This is the whole default local seed (with dev_rules.sql): no products, references, scans, requests or intelligence.
-- Sign in at /admin/login with dev-admin@pova.test (admin) or dev-reviewer@pova.test (reviewer).
insert into auth.users (id, email) values
  ('d0000000-0000-4000-8000-0000000000ad', 'dev-admin@pova.test'),
  ('d0000000-0000-4000-8000-0000000000be', 'dev-reviewer@pova.test')
on conflict do nothing;
insert into public.user_roles (user_id, role, granted_by) values
  ('d0000000-0000-4000-8000-0000000000ad', 'admin', 'd0000000-0000-4000-8000-0000000000ad'),
  ('d0000000-0000-4000-8000-0000000000be', 'reviewer', 'd0000000-0000-4000-8000-0000000000ad')
on conflict do nothing;
