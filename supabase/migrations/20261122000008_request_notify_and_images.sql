-- Product not found (PRD §39) — product owner decision 2026-11-22:
--  * notify_email: where to tell the person once the product is added. Prefilled from an email-verified account,
--    typed by phone-verified users. Optional.
--  * product_verification_request_images: OPTIONAL extra photos. The scan's own photos stay linked through scan_id,
--    so nothing is uploaded twice; these are only additional pictures (max 3, enforced server-side).

alter table public.product_verification_requests
  add column notify_email text check (
    notify_email is null or (char_length(notify_email) <= 254 and notify_email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')
  );

create table public.product_verification_request_images (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.product_verification_requests (id) on delete cascade,
  storage_path text not null unique,
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  created_at timestamptz not null default now()
);
alter table public.product_verification_request_images enable row level security;
alter table public.product_verification_request_images force row level security;
-- Owner of the request and staff can read; writes only through the validated server route (service role).
create policy pvri_read on public.product_verification_request_images for select to authenticated
  using (public.is_staff() or exists (select 1 from public.product_verification_requests r where r.id = request_id and r.user_id = auth.uid()));
revoke all on public.product_verification_request_images from anon;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('request-images', 'request-images', false, 10485760, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;
create policy staff_read_request_images on storage.objects for select to authenticated
  using (bucket_id = 'request-images' and public.is_staff());
