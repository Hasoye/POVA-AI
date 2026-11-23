-- Structured genuine-reference intake (2026-11-23).
-- 1) Every reference photo records the exact physical view it shows (never inferred from upload order).
-- 2) Optional batch details on a reference; many batches can coexist under one packaging version.
-- 3) Proof of purchase / source evidence lives in its own table and private bucket, physically separate from
--    reference_assets, so comparison code (which reads only reference_assets / bucket reference-assets) can never
--    treat a receipt as packaging imagery.
-- One-staff MVP: a single staff member may upload and verify the same reference (no uploader ≠ verifier rule).
-- uploaded_by / verified_by / verified_at / verification_method and reference_reviews keep the full history, so a
-- two-person rule can be added later as one extra check in guard_reference_status().

-- ---------------------------------------------------------------- 1) structured views
-- 'detail' is the legacy catch-all used by older uploads and seed scripts; it stays readable but new intake never writes it.
alter table public.reference_assets
  add constraint reference_assets_view_known check (
    view is null or view in (
      'front', 'back', 'barcode', 'batch_expiry',
      'left_side', 'right_side', 'top', 'bottom', 'seal_cap', 'logo_detail', 'overall', 'other_detail',
      'detail'
    )
  );

-- ---------------------------------------------------------------- 2) batch details (the supplier/store name is reference_sources.name)
alter table public.genuine_references
  add column batch_lot text check (batch_lot is null or char_length(batch_lot) between 1 and 80),
  add column manufactured_on date,
  add column expires_on date,
  add constraint genuine_references_batch_dates check (expires_on is null or manufactured_on is null or expires_on >= manufactured_on);

-- ---------------------------------------------------------------- 3) provenance evidence (never comparison imagery)
create table public.reference_provenance_assets (
  id uuid primary key default gen_random_uuid(),
  reference_id uuid not null references public.genuine_references (id),
  kind text not null check (kind in ('receipt', 'invoice', 'manufacturer_delivery', 'distributor_evidence', 'other')),
  storage_path text not null unique,
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  bytes integer not null check (bytes > 0 and bytes <= 10485760),
  uploaded_by uuid references auth.users (id),
  created_at timestamptz not null default now()
);
create index reference_provenance_assets_ref on public.reference_provenance_assets (reference_id);

alter table public.reference_provenance_assets enable row level security;
alter table public.reference_provenance_assets force row level security;
create policy ref_provenance_staff on public.reference_provenance_assets for all to authenticated
  using (public.is_staff()) with check (public.is_staff() and uploaded_by = auth.uid());
revoke all on public.reference_provenance_assets from anon;

-- Same integrity as other reference records: never deleted, every change audited.
create trigger reference_provenance_assets_no_delete before delete on public.reference_provenance_assets
  for each row execute function public.forbid_delete();
create trigger reference_provenance_assets_audit after insert or update or delete on public.reference_provenance_assets
  for each row execute function public.audit_row();

-- Private bucket, staff-only read (writes go through the server's storage provider).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('reference-provenance', 'reference-provenance', false, 10485760, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;
create policy staff_read_reference_provenance on storage.objects for select to authenticated
  using (bucket_id = 'reference-provenance' and public.is_staff());
