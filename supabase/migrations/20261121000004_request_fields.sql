-- PRD §39: verification requests capture what the user believes the product is (Figma "Notify us about this product").
alter table public.product_verification_requests
  add column product_name text check (char_length(product_name) <= 160),
  add column manufacturer_name text check (char_length(manufacturer_name) <= 160);

-- One open request per user per scan.
create unique index pvr_one_per_scan on public.product_verification_requests (user_id, scan_id) where scan_id is not null;
create unique index upr_one_per_scan on public.user_product_reports (user_id, scan_id) where scan_id is not null;
