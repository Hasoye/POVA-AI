-- REAL-AI EVALUATION SEED (local/dev only; fictional). Run after migrations + dev_seed.sql + dev_rules.sql.
-- Adds: chocolate milk (2026 previous + 2027 current), greek yoghurt (reference pending → no trusted reference),
-- expected features, and two CONFIRMED counterfeit patterns on the original yoghurt drink.
insert into public.products (id, manufacturer_id, brand, name, category) values
  ('d2000000-0000-4000-8000-000000000003', 'd1000000-0000-4000-8000-000000000001', 'Demo Dairy', 'Chocolate Milk', 'packaged_food'),
  ('d2000000-0000-4000-8000-000000000004', 'd1000000-0000-4000-8000-000000000001', 'Demo Dairy', 'Greek Yoghurt', 'packaged_food');
insert into public.product_variants (id, product_id, name, net_content, packaging_type, region, is_supported) values
  ('d3000000-0000-4000-8000-000000000003', 'd2000000-0000-4000-8000-000000000003', 'Chocolate', '330 ml', 'box_carton', 'NG', true),
  ('d3000000-0000-4000-8000-000000000004', 'd2000000-0000-4000-8000-000000000004', 'Plain', '400 g', 'box_carton', 'NG', true);
insert into public.packaging_versions (id, variant_id, label, state, region, valid_from, verified_at) values
  ('d4000000-0000-4000-8000-000000000004', 'd3000000-0000-4000-8000-000000000003', '2026 design', 'previous_in_circulation', 'NG', '2026-01-01', now()),
  ('d4000000-0000-4000-8000-000000000005', 'd3000000-0000-4000-8000-000000000003', '2027 design', 'current', 'NG', '2026-10-01', now()),
  ('d4000000-0000-4000-8000-000000000006', 'd3000000-0000-4000-8000-000000000004', '2026 design', 'current', 'NG', '2026-03-01', now());
insert into public.product_identifiers (variant_id, kind, value) values
  ('d3000000-0000-4000-8000-000000000003', 'gtin', '6151100000048'),
  ('d3000000-0000-4000-8000-000000000004', 'gtin', '6151100000055');
insert into public.genuine_references (id, packaging_version_id, source_id, status, verified_by, verification_method) values
  ('d6000000-0000-4000-8000-000000000004', 'd4000000-0000-4000-8000-000000000004', 'd5000000-0000-4000-8000-000000000001', 'verified', 'd0000000-0000-4000-8000-0000000000be', 'manufacturer supplied'),
  ('d6000000-0000-4000-8000-000000000005', 'd4000000-0000-4000-8000-000000000005', 'd5000000-0000-4000-8000-000000000001', 'verified', 'd0000000-0000-4000-8000-0000000000be', 'manufacturer supplied');
insert into public.genuine_references (id, packaging_version_id, source_id, status) values
  ('d6000000-0000-4000-8000-000000000006', 'd4000000-0000-4000-8000-000000000006', 'd5000000-0000-4000-8000-000000000001', 'pending');
insert into public.expected_features (variant_id, packaging_version_id, feature_key, value) values
  ('d3000000-0000-4000-8000-000000000001', null, 'ingredients', '"Pasteurised milk, sugar, live yoghurt cultures, stabiliser (pectin)."'),
  ('d3000000-0000-4000-8000-000000000001', 'd4000000-0000-4000-8000-000000000001', 'packaging_colors', '["white","green"]'),
  ('d3000000-0000-4000-8000-000000000001', 'd4000000-0000-4000-8000-000000000002', 'promotional_sticker', '"A yellow NEW RECIPE starburst is a legitimate optional promotion on the 2026 design."'),
  ('d3000000-0000-4000-8000-000000000003', null, 'manufacturer', '"Demo Dairy Ltd"'),
  ('d3000000-0000-4000-8000-000000000003', null, 'manufacturer_address', '"12 Allen Avenue, Ikeja, Lagos"'),
  ('d3000000-0000-4000-8000-000000000003', null, 'ingredients', '"Pasteurised milk, sugar, cocoa powder (2%), stabiliser (carrageenan)."'),
  ('d3000000-0000-4000-8000-000000000003', 'd4000000-0000-4000-8000-000000000005', 'packaging_colors', '["white","purple"]'),
  ('d3000000-0000-4000-8000-000000000003', 'd4000000-0000-4000-8000-000000000004', 'packaging_colors', '["white","blue"]');
update public.expected_features set value = '"Demo Dairy Ltd, 12 Allen Avenue, Ikeja, Lagos"' where feature_key = 'manufacturer_address' and variant_id = 'd3000000-0000-4000-8000-000000000001';

insert into public.counterfeit_patterns (id, variant_id, observed_against_version_id, title, description, status, status_changed_by, created_by) values
  ('d7000000-0000-4000-8000-000000000001', 'd3000000-0000-4000-8000-000000000001', 'd4000000-0000-4000-8000-000000000002',
   'Misspelled brand and foreign manufacturer', 'Brand printed as "Demo Dairi"; manufacturer given as "Demo Foods Intl, Accra"; ingredients start with water and milk powder.',
   'confirmed', 'd0000000-0000-4000-8000-0000000000be', 'd0000000-0000-4000-8000-0000000000be'),
  ('d7000000-0000-4000-8000-000000000002', 'd3000000-0000-4000-8000-000000000001', 'd4000000-0000-4000-8000-000000000001',
   'Yellow "NEW RECIPE" starburst sticker', 'Packs with a yellow "NEW RECIPE" starburst on the front were counterfeit in May 2025 (no genuine pack used it then).',
   'confirmed', 'd0000000-0000-4000-8000-0000000000be', 'd0000000-0000-4000-8000-0000000000be');
-- Status dates are historical facts for the scenario (the guard only resets them when status changes).
update public.counterfeit_patterns set status_changed_at = '2026-06-01' where id = 'd7000000-0000-4000-8000-000000000001';
update public.counterfeit_patterns set status_changed_at = '2025-05-01' where id = 'd7000000-0000-4000-8000-000000000002';
