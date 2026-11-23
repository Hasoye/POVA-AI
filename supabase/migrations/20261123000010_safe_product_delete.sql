-- Safe product deletion (admin only).
--
-- References, reference photos, proof of purchase and reference reviews are protected from deletion (PRD §53) so
-- evidence behind past verifications can never disappear. A product that was set up but never used — no customer
-- scan, barcode match, verification result, product request, counterfeit intelligence, anomaly cluster or review —
-- has no such history, so its setup may be removed. This migration adds ONE narrow way to do that:
--
--   public.delete_unused_product_variant(variant uuid) → the storage objects to remove (bucket, path)
--
-- It refuses (and changes nothing) unless the caller is an admin and the product has no history at all. Audit logs
-- are never deleted: deleting audited rows (products, variants, packaging versions, references, …) is itself logged.
-- The general rule is unchanged everywhere else: forbid_delete only lets these rows go while this function runs.

create or replace function public.forbid_delete() returns trigger language plpgsql as $$
begin
  -- Allow FK cascades (e.g. a user deleting their account removes their scans' results).
  if tg_table_name = 'verification_results' and pg_trigger_depth() > 1 then return old; end if;
  -- Unused product setup, only inside delete_unused_product_variant(): it sets this transaction-local flag and runs
  -- as the function owner. Client roles can never pass this check, even if they set the flag themselves.
  if tg_table_name in ('genuine_references', 'reference_assets', 'reference_reviews', 'reference_provenance_assets')
     and current_setting('pova.unused_product_delete', true) = 'on'
     and current_user not in ('authenticated', 'anon', 'service_role') then
    return old;
  end if;
  raise exception '% rows cannot be deleted; archive instead', tg_table_name using errcode = '42501';
end $$;

create or replace function public.delete_unused_product_variant(p_variant uuid)
returns table (bucket text, storage_path text)
language plpgsql security definer set search_path = '' as $$
declare
  v_product uuid;
  v_manufacturer uuid;
  v_versions uuid[];
  v_refs uuid[];
  v_sources uuid[];
begin
  if not public.is_admin() then
    raise exception 'only an admin can delete a product' using errcode = '42501';
  end if;
  select v.product_id into v_product from public.product_variants v where v.id = p_variant for update;
  if v_product is null then
    raise exception 'product_not_found' using errcode = 'P0002';
  end if;
  select coalesce(array_agg(id), '{}') into v_versions from public.packaging_versions where variant_id = p_variant;
  select coalesce(array_agg(id), '{}') into v_refs from public.genuine_references where packaging_version_id = any (v_versions);

  -- Any history at all → refuse. Nothing is cascaded away.
  if exists (select 1 from public.scans where variant_id = p_variant)
     or exists (select 1 from public.barcode_results where matched_variant_id = p_variant)
     or exists (select 1 from public.product_verification_requests where variant_id = p_variant)
     or exists (select 1 from public.counterfeit_patterns where variant_id = p_variant or observed_against_version_id = any (v_versions))
     or exists (select 1 from public.emerging_anomaly_clusters where variant_id = p_variant)
     or exists (select 1 from public.admin_reviews where subject_type = 'genuine_reference' and subject_id = any (v_refs)) then
    raise exception 'product_has_history' using errcode = 'P0001';
  end if;

  perform set_config('pova.unused_product_delete', 'on', true);

  return query
    select 'reference-assets'::text, a.storage_path from public.reference_assets a where a.reference_id = any (v_refs)
    union all
    select 'reference-provenance'::text, p.storage_path from public.reference_provenance_assets p where p.reference_id = any (v_refs);

  select coalesce(array_agg(distinct source_id), '{}') into v_sources from public.genuine_references where id = any (v_refs);
  delete from public.reference_feature_values where reference_id = any (v_refs);
  delete from public.reference_reviews where reference_id = any (v_refs);
  delete from public.reference_provenance_assets where reference_id = any (v_refs);
  delete from public.reference_assets where reference_id = any (v_refs);
  delete from public.genuine_references where id = any (v_refs);
  delete from public.reference_sources s where s.id = any (v_sources)
    and not exists (select 1 from public.genuine_references r where r.source_id = s.id);
  delete from public.expected_features where variant_id = p_variant or packaging_version_id = any (v_versions);
  delete from public.product_identifiers where variant_id = p_variant;
  delete from public.packaging_versions where variant_id = p_variant;
  delete from public.product_variants where id = p_variant;

  -- The product (and a manufacturer left with nothing) go too, unless something else still uses them.
  if not exists (select 1 from public.product_variants where product_id = v_product) then
    select manufacturer_id into v_manufacturer from public.products where id = v_product;
    delete from public.products where id = v_product;
    if not exists (select 1 from public.products where manufacturer_id = v_manufacturer)
       and not exists (select 1 from public.manufacturer_members where manufacturer_id = v_manufacturer) then
      delete from public.manufacturers where id = v_manufacturer;
    end if;
  end if;

  perform set_config('pova.unused_product_delete', 'off', true);
end $$;

revoke execute on function public.delete_unused_product_variant(uuid) from public, anon;
grant execute on function public.delete_unused_product_variant(uuid) to authenticated;
