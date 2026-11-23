-- DEMO DATA FOR AUTOMATED TESTS / EVALUATION ONLY — fictional brand and people. Never load into production.
-- Not part of the default local database (that is dev_accounts.sql + dev_rules.sql only): loaded by `db:dev --demo`,
-- the end-to-end and storage tests and the AI evaluation. Run as the database owner after migrations.
-- The account rows below repeat dev_accounts.sql (idempotent) so this file still works on its own.
insert into auth.users (id, email) values
  ('d0000000-0000-4000-8000-0000000000ad', 'dev-admin@pova.test'),
  ('d0000000-0000-4000-8000-0000000000be', 'dev-reviewer@pova.test')
on conflict do nothing;
insert into public.user_roles (user_id, role, granted_by) values
  ('d0000000-0000-4000-8000-0000000000ad', 'admin', 'd0000000-0000-4000-8000-0000000000ad'),
  ('d0000000-0000-4000-8000-0000000000be', 'reviewer', 'd0000000-0000-4000-8000-0000000000ad')
on conflict do nothing;

insert into public.manufacturers (id, name, country, is_verified) values
  ('d1000000-0000-4000-8000-000000000001', 'Demo Dairy Ltd (fictional)', 'NG', true) on conflict do nothing;
insert into public.products (id, manufacturer_id, brand, name, category) values
  ('d2000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', 'Demo Dairy', 'Yoghurt Drink', 'packaged_food'),
  ('d2000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000001', 'Demo Dairy', 'Strawberry Yoghurt', 'packaged_food')
on conflict do nothing;
insert into public.product_variants (id, product_id, name, net_content, packaging_type, region, is_supported) values
  ('d3000000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000000001', 'Original', '500 ml', 'box_carton', 'NG', true),
  ('d3000000-0000-4000-8000-000000000002', 'd2000000-0000-4000-8000-000000000002', 'Strawberry', '500 ml', 'box_carton', 'NG', true)
on conflict do nothing;
insert into public.packaging_versions (id, variant_id, label, state, region, valid_from, verified_at) values
  ('d4000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000001', '2025 design', 'previous_in_circulation', 'NG', '2025-01-01', now()),
  ('d4000000-0000-4000-8000-000000000002', 'd3000000-0000-4000-8000-000000000001', '2026 design', 'current', 'NG', '2026-03-01', now()),
  ('d4000000-0000-4000-8000-000000000003', 'd3000000-0000-4000-8000-000000000002', '2026 design', 'current', 'NG', '2026-03-01', now())
on conflict do nothing;
insert into public.product_identifiers (variant_id, kind, value) values
  ('d3000000-0000-4000-8000-000000000001', 'gtin', '6151100000017'),
  ('d3000000-0000-4000-8000-000000000002', 'gtin', '6151100000024')
on conflict do nothing;
insert into public.expected_features (variant_id, packaging_version_id, feature_key, value) values
  ('d3000000-0000-4000-8000-000000000001', null, 'manufacturer', '"Demo Dairy Ltd"'),
  ('d3000000-0000-4000-8000-000000000001', null, 'manufacturer_address', '"Ikeja, Lagos"'),
  ('d3000000-0000-4000-8000-000000000001', null, 'net_content', '"500 ml"'),
  ('d3000000-0000-4000-8000-000000000001', 'd4000000-0000-4000-8000-000000000002', 'packaging_colors', '["white","blue"]');
insert into public.reference_sources (id, source_type, name) values
  ('d5000000-0000-4000-8000-000000000001', 'manufacturer', 'Demo Dairy pack shots (fictional)'),
  ('d5000000-0000-4000-8000-000000000002', 'internal_verified', 'P.O.V.A purchase, Lagos (fictional)')
on conflict do nothing;
insert into public.genuine_references (id, packaging_version_id, source_id, status, verified_by, verification_method) values
  ('d6000000-0000-4000-8000-000000000001', 'd4000000-0000-4000-8000-000000000002', 'd5000000-0000-4000-8000-000000000001', 'verified', 'd0000000-0000-4000-8000-0000000000be', 'manufacturer supplied'),
  ('d6000000-0000-4000-8000-000000000002', 'd4000000-0000-4000-8000-000000000001', 'd5000000-0000-4000-8000-000000000002', 'verified', 'd0000000-0000-4000-8000-0000000000be', 'physically purchased and inspected'),
  ('d6000000-0000-4000-8000-000000000003', 'd4000000-0000-4000-8000-000000000003', 'd5000000-0000-4000-8000-000000000001', 'verified', 'd0000000-0000-4000-8000-0000000000be', 'manufacturer supplied')
on conflict do nothing;
-- Fictional medicine (category rules: batch/expiry is mandatory evidence). Dev stand-in: a cyan front photo.
insert into public.manufacturers (id, name, country, is_verified) values
  ('d1000000-0000-4000-8000-0000000000f1', 'Demo Pharma Ltd (fictional)', 'NG', true) on conflict do nothing;
insert into public.products (id, manufacturer_id, brand, name, category) values
  ('d2000000-0000-4000-8000-0000000000f1', 'd1000000-0000-4000-8000-0000000000f1', 'Demo Relief', 'Pain Tablets', 'medicine') on conflict do nothing;
insert into public.product_variants (id, product_id, name, net_content, packaging_type, region, is_supported) values
  ('d3000000-0000-4000-8000-0000000000f1', 'd2000000-0000-4000-8000-0000000000f1', 'Standard', '20 tablets', 'box_carton', 'NG', true) on conflict do nothing;
insert into public.product_identifiers (variant_id, kind, value) values
  ('d3000000-0000-4000-8000-0000000000f1', 'gtin', '6151100000031') on conflict do nothing;
-- Dev AI stand-in: the strawberry variant simulates a scan with substantial text differences.
insert into public.system_config (key, value) values
  ('dev.scenarios', '{"d3000000-0000-4000-8000-000000000002": "mismatch"}') on conflict (key) do update set value = excluded.value;
