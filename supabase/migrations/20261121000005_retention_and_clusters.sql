-- Product decisions 2026-11-21:
--  (1) raw scan photos kept 30 days by default (configurable), with exemptions;
--  (3) emerging-pattern review threshold = 5 INDEPENDENT verified users (configurable); review only, never confirmation.

insert into public.system_config (key, value) values
  ('retention.raw_scan_image_days', '30'),
  ('intelligence.cluster_review_threshold', '5')
on conflict (key) do nothing;

-- ---------------------------------------------------------------- retention
alter table public.scan_images add column purged_at timestamptz;
alter table public.scans
  add column retention_hold boolean not null default false,
  add column retention_hold_reason text check (char_length(retention_hold_reason) <= 300);

-- Staff may place/lift an investigation hold — and change nothing else on a scan.
revoke update on public.scans from authenticated;
grant update (retention_hold, retention_hold_reason) on public.scans to authenticated;
create policy scans_staff_hold on public.scans for update to authenticated using (public.is_staff()) with check (public.is_staff());

-- ---------------------------------------------------------------- cluster membership (independence)
create table public.emerging_anomaly_cluster_scans (
  cluster_id uuid not null references public.emerging_anomaly_clusters (id) on delete cascade,
  scan_id uuid not null references public.scans (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (cluster_id, scan_id)
);
alter table public.emerging_anomaly_cluster_scans enable row level security;
alter table public.emerging_anomaly_cluster_scans force row level security;
create policy cluster_scans_staff on public.emerging_anomaly_cluster_scans for select to authenticated using (public.is_staff());
revoke all on public.emerging_anomaly_cluster_scans from anon;

alter table public.emerging_anomaly_clusters add column independent_users integer not null default 0;

/**
 * Recomputes a cluster's counts. Only scans attached to a VERIFIED account count, and each account counts
 * once, so one user rescanning cannot manufacture "independent" evidence. Reaching the threshold queues ONE
 * human review; it never changes pattern status. Returns the independent-user count.
 */
create or replace function public.refresh_cluster(p_cluster uuid, p_threshold int) returns int
language plpgsql security definer set search_path = '' as $$
declare n int; total int; st text;
begin
  select count(distinct s.user_id) filter (where s.user_id is not null), count(*)
    into n, total
    from public.emerging_anomaly_cluster_scans cs join public.scans s on s.id = cs.scan_id
   where cs.cluster_id = p_cluster;
  update public.emerging_anomaly_clusters set independent_users = n, scan_count = total, last_seen_at = now()
   where id = p_cluster returning status into st;
  if st = 'pending_review' and n >= p_threshold
     and not exists (select 1 from public.admin_reviews where subject_type = 'anomaly_cluster' and subject_id = p_cluster) then
    insert into public.admin_reviews (subject_type, subject_id, reasons)
    values ('anomaly_cluster', p_cluster, array[format('The same difference appeared in scans from %s independent verified users', n)]);
  end if;
  return n;
end $$;

/**
 * Single definition of which raw scan photos may be deleted automatically. Kept when:
 * the scan is reported (report not dismissed), has an open review, is on an investigation hold,
 * or contributes to a cluster still under investigation. Structured evidence, verdicts and audit are untouched.
 */
create or replace function public.scan_images_due_for_purge(p_days int)
returns table (image_id uuid, storage_path text)
language sql stable security definer set search_path = '' as $$
  select i.id, i.storage_path
  from public.scan_images i join public.scans s on s.id = i.scan_id
  where i.purged_at is null
    and s.user_id is not null
    and s.status in ('completed', 'failed')
    and coalesce(s.completed_at, s.created_at) < now() - make_interval(days => p_days)
    and not s.retention_hold
    and not exists (select 1 from public.user_product_reports r where r.scan_id = s.id and r.status <> 'dismissed')
    and not exists (select 1 from public.admin_reviews a where a.subject_type = 'scan' and a.subject_id = s.id and a.status <> 'closed')
    and not exists (
      select 1 from public.emerging_anomaly_cluster_scans cs join public.emerging_anomaly_clusters c on c.id = cs.cluster_id
      left join public.counterfeit_patterns p on p.id = c.promoted_pattern_id
      where cs.scan_id = s.id
        and (c.status = 'pending_review' or (c.status = 'promoted' and p.status in ('reported', 'under_review', 'corroborated'))));
$$;

revoke execute on function public.refresh_cluster(uuid, int), public.scan_images_due_for_purge(int) from public, anon, authenticated;
grant execute on function public.refresh_cluster(uuid, int), public.scan_images_due_for_purge(int) to service_role;

-- Investigation holds are privileged actions: audit them.
create trigger scans_hold_audit after update of retention_hold, retention_hold_reason on public.scans
  for each row execute function public.audit_row();
