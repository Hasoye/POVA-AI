-- Authorization helpers, integrity guards, audit triggers and RLS (PRD §47, §48, §53, §54).
-- Defence in depth: integrity guards are triggers, so they hold even for the service role.

-- ---------------------------------------------------------------- helpers
-- The role the request is running as. Inside SECURITY DEFINER functions current_user is the owner,
-- so guards must read the session role instead. 'none' = direct owner session (migrations / SQL editor).
create or replace function public.caller_role() returns text
language sql stable as $$ select current_setting('role') $$;

create or replace function public.is_owner_session() returns boolean
language sql stable as $$ select current_setting('role') in ('none', 'postgres') $$;

create or replace function public.user_has_role(_uid uuid, _role public.app_role)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.user_roles r where r.user_id = _uid and r.role = _role);
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select public.user_has_role(auth.uid(), 'admin');
$$;

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select public.user_has_role(auth.uid(), 'admin') or public.user_has_role(auth.uid(), 'reviewer');
$$;

create or replace function public.user_is_staff(_uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.user_has_role(_uid, 'admin') or public.user_has_role(_uid, 'reviewer');
$$;

create or replace function public.is_manufacturer_member(_mfr uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.user_has_role(auth.uid(), 'manufacturer') and exists (
    select 1 from public.manufacturer_members m
    where m.user_id = auth.uid() and m.manufacturer_id = _mfr and m.status = 'approved');
$$;

create or replace function public.manufacturer_of_variant(_variant uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select p.manufacturer_id from public.product_variants v join public.products p on p.id = v.product_id where v.id = _variant;
$$;

create or replace function public.manufacturer_of_version(_version uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select public.manufacturer_of_variant(pv.variant_id) from public.packaging_versions pv where pv.id = _version;
$$;

create or replace function public.owns_scan(_scan uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.scans s where s.id = _scan and s.user_id = auth.uid());
$$;

-- The actor recorded must be the caller when called with a user JWT.
create or replace function public.assert_actor(_actor uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is not null and _actor is distinct from auth.uid() then
    raise exception 'actor must be the authenticated user' using errcode = '42501';
  end if;
end $$;

-- ---------------------------------------------------------------- timestamps
create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

do $$ declare t text; begin
  foreach t in array array['profiles','manufacturers','products','product_variants','packaging_versions',
                           'expected_features','genuine_references','counterfeit_patterns'] loop
    execute format('create trigger %I_touch before update on public.%I for each row execute function public.touch_updated_at()', t, t);
  end loop;
end $$;

-- ---------------------------------------------------------------- integrity guards
-- Roles can only be granted by an admin (bootstrap: database owner only). AI/service code cannot self-grant.
create or replace function public.guard_user_roles() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if public.is_owner_session() then return new; end if;
  perform public.assert_actor(new.granted_by);
  if not public.user_has_role(new.granted_by, 'admin') then
    raise exception 'only an admin can grant roles' using errcode = '42501';
  end if;
  if new.role = 'manufacturer' and not exists (
       select 1 from public.manufacturer_members m where m.user_id = new.user_id and m.status = 'approved') then
    raise exception 'manufacturer role requires an approved manufacturer membership' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger user_roles_guard before insert or update on public.user_roles
  for each row execute function public.guard_user_roles();

create or replace function public.guard_membership() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if public.is_owner_session() then return new; end if;
  if new.status = 'approved' and (tg_op = 'INSERT' or old.status is distinct from 'approved') then
    if new.approved_by is null or not public.user_has_role(new.approved_by, 'admin') then
      raise exception 'manufacturer membership must be approved by an admin' using errcode = '42501';
    end if;
    perform public.assert_actor(new.approved_by);
    new.approved_at := now();
  end if;
  return new;
end $$;
create trigger membership_guard before insert or update on public.manufacturer_members
  for each row execute function public.guard_membership();

-- PRD §43, §50: nothing becomes a trusted reference automatically.
create or replace function public.guard_reference_status() returns trigger
language plpgsql security definer set search_path = '' as $$
declare trusted boolean;
begin
  if new.status = 'verified' and (tg_op = 'INSERT' or old.status is distinct from 'verified') then
    if new.verified_by is null or not public.user_is_staff(new.verified_by) then
      raise exception 'a reference can only be verified by a reviewer or admin' using errcode = '42501';
    end if;
    perform public.assert_actor(new.verified_by);
    select counts_as_trusted into trusted
      from public.source_trust_levels l join public.reference_sources s on s.source_type = l.source_type
      where s.id = new.source_id;
    if not coalesce(trusted, false) then
      raise exception 'social-media/user/other sources cannot be verified directly; re-source as internal_verified after physical verification'
        using errcode = '42501';
    end if;
    new.verified_at := coalesce(new.verified_at, now());
  end if;
  if tg_op = 'UPDATE' and new.status is distinct from old.status then
    insert into public.reference_reviews (reference_id, reviewer_id, from_status, to_status, notes)
    values (new.id, coalesce(auth.uid(), new.verified_by, old.verified_by), old.status, new.status, null);
  end if;
  return new;
end $$;
create trigger genuine_references_guard before insert or update on public.genuine_references
  for each row execute function public.guard_reference_status();
-- reference_reviews.reviewer_id must be not null; when no actor is known the update fails, by design.

-- PRD §19, §21: only a human reviewer can corroborate/confirm a pattern.
create or replace function public.guard_pattern_status() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    if new.status in ('corroborated', 'confirmed', 'rejected', 'under_review') then
      if new.status_changed_by is null or not public.user_is_staff(new.status_changed_by) then
        raise exception 'pattern status % requires a reviewer or admin', new.status using errcode = '42501';
      end if;
      perform public.assert_actor(new.status_changed_by);
    end if;
    new.status_changed_at := now();
  end if;
  return new;
end $$;
create trigger counterfeit_patterns_guard before insert or update on public.counterfeit_patterns
  for each row execute function public.guard_pattern_status();

create or replace function public.guard_rule_versions() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and (new.rules is distinct from old.rules or new.version is distinct from old.version
                           or new.created_by is distinct from old.created_by) then
    raise exception 'rule versions are immutable; create a new version' using errcode = '42501';
  end if;
  if public.is_owner_session() then return new; end if;
  if not public.user_has_role(coalesce(auth.uid(), new.created_by), 'admin') then
    raise exception 'only an admin can manage verification rules' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then perform public.assert_actor(new.created_by); end if;
  return new;
end $$;
create trigger rule_versions_guard before insert or update on public.verification_rule_versions
  for each row execute function public.guard_rule_versions();

-- Protect trusted evidence, verification history and audit logs from deletion (PRD §53).
create or replace function public.forbid_delete() returns trigger language plpgsql as $$
begin
  -- Allow FK cascades (e.g. a user deleting their account removes their scans' results).
  if tg_table_name = 'verification_results' and pg_trigger_depth() > 1 then return old; end if;
  raise exception '% rows cannot be deleted; archive instead', tg_table_name using errcode = '42501';
end $$;
do $$ declare t text; begin
  foreach t in array array['genuine_references','reference_assets','reference_reviews','counterfeit_patterns',
                           'verification_rule_versions','verification_results','review_decisions','audit_logs'] loop
    execute format('create trigger %I_no_delete before delete on public.%I for each row execute function public.forbid_delete()', t, t);
  end loop;
end $$;

create or replace function public.forbid_update() returns trigger language plpgsql as $$
begin raise exception '% rows are immutable', tg_table_name using errcode = '42501'; end $$;
create trigger audit_logs_immutable before update on public.audit_logs for each row execute function public.forbid_update();
create trigger verification_results_immutable before update on public.verification_results for each row execute function public.forbid_update();
create trigger review_decisions_immutable before update on public.review_decisions for each row execute function public.forbid_update();

-- ---------------------------------------------------------------- audit trail of privileged actions
create or replace function public.audit_row() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.audit_logs (actor_id, actor_role, action, object_type, object_id, before_state, after_state)
  values (auth.uid(), public.caller_role(), lower(tg_op), tg_table_name,
          coalesce((case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end)->>'id', null),
          case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end,
          case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) end);
  return coalesce(new, old);
end $$;
do $$ declare t text; begin
  foreach t in array array['manufacturers','products','product_variants','packaging_versions','product_identifiers',
                           'expected_features','reference_sources','genuine_references','reference_feature_values',
                           'counterfeit_patterns','counterfeit_pattern_features','emerging_anomaly_clusters',
                           'user_roles','manufacturer_members','verification_rule_versions','source_trust_levels',
                           'system_config','admin_reviews','review_decisions'] loop
    execute format('create trigger %I_audit after insert or update or delete on public.%I for each row execute function public.audit_row()', t, t);
  end loop;
end $$;

-- ---------------------------------------------------------------- app functions
-- Attach a pre-auth scan to the now-authenticated user (PRD §5 step 9).
create or replace function public.claim_scan(p_scan_id uuid, p_token text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  update public.scans
     set user_id = auth.uid(), pre_auth_token_hash = null, pre_auth_expires_at = null, claimed_at = now()
   where id = p_scan_id and user_id is null
     and pre_auth_token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
     and pre_auth_expires_at > now();
  get diagnostics n = row_count;
  return n = 1;
end $$;

-- Username is reserved only after OTP verification succeeds.
create or replace function public.complete_profile(p_username text) returns public.profiles
language plpgsql security definer set search_path = '' as $$
declare p public.profiles;
begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  select * into p from public.profiles where id = auth.uid();
  if found then return p; end if;   -- returning user: existing identity kept
  insert into public.profiles (id, username) values (auth.uid(), p_username) returning * into p;
  return p;
exception when unique_violation then
  raise exception 'username_taken' using errcode = '23505';
end $$;

create or replace function public.username_available(p_username text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_username ~ '^[A-Za-z0-9_.]{3,30}$'
     and not exists (select 1 from public.profiles where lower(username) = lower(p_username));
$$;

-- Fixed-window rate limiter for API routes (PRD §52). Returns true when allowed.
create or replace function public.check_rate_limit(p_bucket text, p_max int, p_window_seconds int) returns boolean
language plpgsql security definer set search_path = '' as $$
declare w timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
        h int;
begin
  insert into public.rate_limits (bucket, window_start, hits) values (p_bucket, w, 1)
  on conflict (bucket, window_start) do update set hits = public.rate_limits.hits + 1
  returning hits into h;
  return h <= p_max;
end $$;

-- Lock down function execution: least privilege.
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.caller_role(), public.is_owner_session() to anon, authenticated, service_role;
grant execute on function public.user_has_role(uuid, public.app_role), public.is_admin(), public.is_staff(),
  public.user_is_staff(uuid), public.is_manufacturer_member(uuid), public.manufacturer_of_variant(uuid),
  public.manufacturer_of_version(uuid), public.owns_scan(uuid), public.assert_actor(uuid)
  to authenticated, service_role;
grant execute on function public.claim_scan(uuid, text), public.complete_profile(text) to authenticated;
grant execute on function public.username_available(text), public.check_rate_limit(text, int, int) to service_role;

-- ---------------------------------------------------------------- RLS
do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
  end loop;
end $$;

-- profiles: own row only; email/phone live in auth.users and are never exposed.
create policy profiles_own on public.profiles for select to authenticated using (id = auth.uid());
create policy profiles_staff on public.profiles for select to authenticated using (public.is_staff());

create policy roles_own on public.user_roles for select to authenticated using (user_id = auth.uid() or public.is_admin());
create policy roles_admin_write on public.user_roles for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy members_read on public.manufacturer_members for select to authenticated using (user_id = auth.uid() or public.is_admin());
create policy members_request on public.manufacturer_members for insert to authenticated with check (user_id = auth.uid() and status = 'pending');
create policy members_admin on public.manufacturer_members for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- catalogue: readable by signed-in users; written by admins; manufacturers edit only their own.
create policy mfr_read on public.manufacturers for select to authenticated using (true);
create policy mfr_admin on public.manufacturers for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy mfr_self on public.manufacturers for update to authenticated
  using (public.is_manufacturer_member(id)) with check (public.is_manufacturer_member(id));

-- Only admins can change a manufacturer's verified flag.
create or replace function public.guard_manufacturer_verified() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.is_verified is distinct from old.is_verified and not public.is_owner_session() and not public.is_admin() then
    raise exception 'only an admin can verify a manufacturer' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger manufacturers_verified_guard before update on public.manufacturers
  for each row execute function public.guard_manufacturer_verified();

create policy products_read on public.products for select to authenticated using (true);
create policy products_admin on public.products for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy variants_read on public.product_variants for select to authenticated using (true);
create policy variants_admin on public.product_variants for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy versions_read on public.packaging_versions for select to authenticated using (true);
create policy versions_admin on public.packaging_versions for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy identifiers_read on public.product_identifiers for select to authenticated using (true);
create policy identifiers_admin on public.product_identifiers for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- expected features, references, intelligence: staff only (manufacturers see/submit their own references).
create policy features_staff on public.expected_features for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy trust_read on public.source_trust_levels for select to authenticated using (public.is_staff());
create policy trust_admin on public.source_trust_levels for update to authenticated using (public.is_admin()) with check (public.is_admin());

create policy sources_staff on public.reference_sources for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy refs_staff on public.genuine_references for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy refs_mfr_read on public.genuine_references for select to authenticated
  using (public.is_manufacturer_member(public.manufacturer_of_version(packaging_version_id)));
create policy refs_mfr_submit on public.genuine_references for insert to authenticated
  with check (status = 'pending' and uploaded_by = auth.uid()
              and public.is_manufacturer_member(public.manufacturer_of_version(packaging_version_id)));
create policy ref_assets_staff on public.reference_assets for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy ref_reviews_staff on public.reference_reviews for select to authenticated using (public.is_staff());
create policy ref_features_staff on public.reference_feature_values for all to authenticated using (public.is_staff()) with check (public.is_staff());

create policy pis_staff on public.public_intelligence_sources for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy cp_staff on public.counterfeit_patterns for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy cpa_staff on public.counterfeit_pattern_assets for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy cpf_staff on public.counterfeit_pattern_features for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy clusters_staff on public.emerging_anomaly_clusters for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy cr_staff on public.counterfeit_reports for all to authenticated using (public.is_staff()) with check (public.is_staff());

-- scans: users read only their own; all writes go through the server pipeline.
create policy scans_own on public.scans for select to authenticated using (user_id = auth.uid() or public.is_staff());
create policy scan_images_own on public.scan_images for select to authenticated using (public.owns_scan(scan_id) or public.is_staff());
create policy scan_evidence_own on public.scan_evidence for select to authenticated using (public.owns_scan(scan_id) or public.is_staff());
create policy extracted_staff on public.extracted_features for select to authenticated using (public.is_staff());
create policy barcode_own on public.barcode_results for select to authenticated using (public.owns_scan(scan_id) or public.is_staff());
create policy ai_runs_staff on public.ai_analysis_runs for select to authenticated using (public.is_staff());
create policy results_own on public.verification_results for select to authenticated using (public.owns_scan(scan_id) or public.is_staff());
create policy checks_own on public.verification_checks for select to authenticated
  using (exists (select 1 from public.verification_results r where r.id = result_id and (public.owns_scan(r.scan_id) or public.is_staff())));
create policy conflicts_staff on public.evidence_conflicts for select to authenticated using (public.is_staff());

-- human review
create policy reviews_staff on public.admin_reviews for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy decisions_staff_read on public.review_decisions for select to authenticated using (public.is_staff());
create policy decisions_staff_insert on public.review_decisions for insert to authenticated with check (public.is_staff() and decided_by = auth.uid());

-- user requests / reports: own rows; always enter as unverified.
create policy pvr_own_read on public.product_verification_requests for select to authenticated using (user_id = auth.uid() or public.is_staff());
create policy pvr_own_insert on public.product_verification_requests for insert to authenticated
  with check (user_id = auth.uid() and status = 'unverified' and (scan_id is null or public.owns_scan(scan_id)));
create policy pvr_staff on public.product_verification_requests for update to authenticated using (public.is_staff()) with check (public.is_staff());
create policy upr_own_read on public.user_product_reports for select to authenticated using (user_id = auth.uid() or public.is_staff());
create policy upr_own_insert on public.user_product_reports for insert to authenticated
  with check (user_id = auth.uid() and status = 'unverified' and (scan_id is null or public.owns_scan(scan_id)));
create policy upr_staff on public.user_product_reports for update to authenticated using (public.is_staff()) with check (public.is_staff());
create policy uri_read on public.user_report_images for select to authenticated
  using (public.is_staff() or exists (select 1 from public.user_product_reports r where r.id = report_id and r.user_id = auth.uid()));

-- rules / config / audit
create policy rules_staff_read on public.verification_rule_versions for select to authenticated using (public.is_staff());
create policy rules_admin_insert on public.verification_rule_versions for insert to authenticated with check (public.is_admin());
create policy rules_admin_activate on public.verification_rule_versions for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy config_admin on public.system_config for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy audit_admin_read on public.audit_logs for select to authenticated using (public.is_admin());
create policy security_admin_read on public.security_events for select to authenticated using (public.is_admin());
-- rate_limits: no policies → no client access at all.

-- anon gets nothing on any table; pre-auth scans are handled server-side.
revoke all on all tables in schema public from anon;
