import Link from "next/link";
import { PendingButton } from "@/app/admin/PendingButton";
import { requireStaff } from "@/lib/server/admin";
import { asUser } from "@/lib/server/db";
import { actorLabel, describeActivity, greeting, overviewRange, RANGE_OPTIONS, referenceCompleteness, relativeDay, status, VERDICT_LABEL, type OverviewRange } from "@/lib/admin/presentation";
import { EmptyState, MetricCard, PageHeader, Section } from "../components";
import { AiServicePanel } from "../AiServicePanel";
import { Flash } from "../Flash";
import { activity, openRequestGroups, type ActivityData } from "../queries";
import styles from "../admin.module.css";

type Action = { key: string; title: string; detail: string; cta: string; href: string; tone: "warn" | "bad" | "info" };

/**
 * Operational overview: what needs attention, what to do next, what changed.
 * The time range (Daily / Weekly / Monthly / Custom) applies to the summary cards; Priority actions always show the
 * current backlog, because outstanding work doesn't go away when the range changes.
 */
export default async function AdminHome({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; range?: string; from?: string; to?: string }> }) {
  const staff = await requireStaff();
  const sp = await searchParams;
  const range = overviewRange(sp);
  const d = await asUser(staff.userId, async (tx) => {
    const { start, end } = range;
    // Phase 33: the overview's independent reads are issued together (pipelined on the one connection) instead of
    // one after another — same queries, same transaction and role, fewer round trips.
    const [[c], openRefs, scans, clusters, groups, recent] = await Promise.all([tx<{ completed: number; scans: number; refs: number; requests: number; trusted: number; patterns: number }[]>`select
      (select count(*)::int from public.scans where status = 'completed' and completed_at >= ${start} and completed_at < ${end}) as completed,
      (select count(*)::int from public.admin_reviews where status <> 'closed' and subject_type in ('scan', 'user_report') and created_at >= ${start} and created_at < ${end}) as scans,
      (select count(*)::int from public.genuine_references where status in ('pending', 'reviewed') and created_at >= ${start} and created_at < ${end}) as refs,
      (select count(*)::int from public.product_verification_requests where status in ('unverified', 'under_review') and created_at >= ${start} and created_at < ${end}) as requests,
      (select count(*)::int from public.product_variants v where v.is_supported and exists (
        select 1 from public.genuine_references r join public.packaging_versions pv on pv.id = r.packaging_version_id
        where pv.variant_id = v.id and r.status = 'verified' and r.verified_at < ${end})) as trusted,
      (select count(*)::int from public.counterfeit_patterns where status in ('reported', 'under_review')) as patterns`,
    tx<{ id: string; product: string; status: string; views: (string | null)[] }[]>`
      select r.id, p.brand || ' ' || p.name || ' · ' || v.net_content as product, r.status::text as status,
        coalesce((select array_agg(a.view) from public.reference_assets a where a.reference_id = r.id), '{}') as views
      from public.genuine_references r join public.packaging_versions pv on pv.id = r.packaging_version_id
      join public.product_variants v on v.id = pv.variant_id join public.products p on p.id = v.product_id
      where r.status in ('pending', 'reviewed') order by r.created_at limit 20`,
    tx<{ id: string; subject_type: string; created_at: Date; product: string | null; verdict: string | null }[]>`
      select ar.id, ar.subject_type, ar.created_at,
        (select p.brand || ' ' || p.name || ' · ' || v.net_content from public.scans s join public.product_variants v on v.id = s.variant_id join public.products p on p.id = v.product_id
          where s.id = case when ar.subject_type = 'scan' then ar.subject_id else (select scan_id from public.user_product_reports where id = ar.subject_id) end) as product,
        (select vr.verdict::text from public.verification_results vr where vr.scan_id = ar.subject_id) as verdict
      from public.admin_reviews ar where ar.status <> 'closed' and ar.subject_type in ('scan', 'user_report') order by ar.created_at limit 3`,
    tx<{ id: string; signature: string; scan_count: number; independent_users: number; product: string; status: string }[]>`
      select c.id, c.signature, c.scan_count, c.independent_users, p.brand || ' ' || p.name || ' · ' || v.net_content as product, c.status
      from public.emerging_anomaly_clusters c join public.product_variants v on v.id = c.variant_id join public.products p on p.id = v.product_id
      where c.status = 'pending_review' order by c.independent_users desc, c.scan_count desc limit 2`,
    openRequestGroups(tx),
    staff.isAdmin ? activity(tx, 6) : Promise.resolve(null)]);
    const requests = groups.filter((g) => !g.match || !g.match.isSupported).slice(0, 2);
    return { c: c ?? { completed: 0, scans: 0, refs: 0, requests: 0, trusted: 0, patterns: 0 }, openRefs, scans, clusters, requests, recent };
  });

  const actions: Action[] = [];
  for (const r of d.openRefs) {
    const comp = referenceCompleteness(r.views);
    if (!comp.complete) actions.push({ key: `ref-${r.id}`, title: `${r.product} reference is incomplete`, detail: `Missing: ${comp.missingRequired.join(", ")}`, cta: "Continue reference", href: "/admin/references", tone: "warn" });
  }
  const readyRefs = d.openRefs.filter((r) => referenceCompleteness(r.views).complete);
  if (readyRefs.length) actions.push({ key: "refs-ready", title: readyRefs.length === 1 ? `${readyRefs[0]?.product} reference is ready to approve` : `${readyRefs.length} references are ready to approve`, detail: "All required photos captured. Check them and verify.", cta: "Review references", href: "/admin/references", tone: "info" });
  for (const s of d.scans) {
    const v = s.verdict ? status(VERDICT_LABEL, s.verdict).label : null;
    actions.push({ key: `scan-${s.id}`, title: s.subject_type === "scan" ? `Scan of ${s.product ?? "an unidentified product"} needs review` : `Customer report about ${s.product ?? "a product"}`, detail: [v, `opened ${relativeDay(s.created_at)}`].filter(Boolean).join(" · "), cta: s.subject_type === "scan" ? "Review scan" : "Review report", href: `/admin/reviews/${s.id}`, tone: "warn" });
  }
  for (const g of d.requests) {
    actions.push({ key: `req-${g.key}`, title: `${g.count} ${g.count === 1 ? "user" : "users"} requested ${g.name}`, detail: g.match ? "Product exists but customers can't verify it yet" : "Not in Products yet", cta: g.match ? "Open product" : "Add product", href: g.match ? `/admin/variants/${g.match.variantId}` : `/admin/catalogue?add=1&name=${encodeURIComponent(g.name)}`, tone: "info" });
  }
  for (const c of d.clusters) {
    actions.push({ key: `cl-${c.id}`, title: `Repeated difference: ${c.signature}`, detail: `${c.product} · seen across ${c.scan_count} scans from ${c.independent_users} independent ${c.independent_users === 1 ? "user" : "users"}`, cta: "Investigate", href: "/admin/intelligence#anomalies", tone: "bad" });
  }
  if (d.c.patterns > 0) actions.push({ key: "patterns", title: `${d.c.patterns} counterfeit ${d.c.patterns === 1 ? "pattern needs" : "patterns need"} a decision`, detail: "Reported or under review — they don't affect results until corroborated or confirmed.", cta: "Open Intelligence", href: "/admin/intelligence", tone: "info" });

  const role = staff.isAdmin ? "Admin" : "Reviewer";
  return (
    <>
      <PageHeader title={`${greeting()}, ${role}`} intro="Here's what needs your attention." />
      <Flash sp={sp} />
      <RangeFilter range={range} />
      <div className={styles.metrics} data-testid="overview-metrics">
        <MetricCard value={d.c.completed} label="Completed scans" help="Results delivered in this period" testId="metric-completed" />
        <MetricCard value={d.c.scans} label="Scans needing review" help="Raised in this period, still open" href="/admin/reviews" testId="metric-scans" />
        <MetricCard value={d.c.refs} label="References awaiting approval" help="Captured in this period, not verified" href="/admin/references" testId="metric-references" />
        <MetricCard value={d.c.requests} label="Product requests" help="Received in this period, still open" href="/admin/requests" testId="metric-requests" />
        <MetricCard value={d.c.trusted} label="Active trusted products" help="Verifiable by customers at period end" href="/admin/catalogue" testId="metric-trusted" />
      </div>

      <Section title="Priority actions" testId="priority-actions">
        {actions.length === 0 ? (
          <p className={styles.muted} data-testid="priority-empty">No priority actions right now.</p>
        ) : (
          <ul className={styles.rows}>
            {actions.slice(0, 7).map((a) => (
              <li key={a.key} className={styles.row} data-testid="priority-action">
                <div className={styles.rowMain}>
                  <p className={styles.rowTitle}>{a.title}</p>
                  <p className={styles.muted}>{a.detail}</p>
                </div>
                <Link href={a.href} className={styles.btnGhost}>{a.cta}</Link>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {d.recent && <RecentActivity data={d.recent} />}
      {staff.isAdmin && <AiServicePanel />}
    </>
  );
}

function RecentActivity({ data }: { data: ActivityData }) {
  return (
    <Section title="Recent activity" action={<Link href="/admin/audit" className={styles.textLink}>View all activity</Link>}>
      {data.rows.length === 0 ? <EmptyState title="No activity yet." /> : (
        <ul className={styles.rows}>
          {data.rows.map((r) => {
            const a = describeActivity(r, data.look);
            return (
              <li key={r.id} className={styles.rowCompact}>
                <span><strong className={styles.rowTitle}>{a.title}</strong>{a.subject ? <span className={styles.muted}> · {a.subject}</span> : null}</span>
                <span className={styles.muted}>{actorLabel(r.actor, data.names, r.actor_role)} · {relativeDay(r.created_at)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

/** Time-range control for the summary cards. Plain links and a GET form: works without client-side JavaScript. */
function RangeFilter({ range }: { range: OverviewRange }) {
  return (
    <div className={styles.rangeBar} data-testid="overview-range">
      <nav className={styles.segmented} aria-label="Time range for summary cards">
        {RANGE_OPTIONS.map((o) => (
          <Link key={o.key} href={o.key === "weekly" ? "/admin" : `/admin?range=${o.key}`} className={styles.segment} aria-current={range.key === o.key ? "page" : undefined} data-testid={`range-${o.key}`}>
            {o.label}
          </Link>
        ))}
      </nav>
      {range.key === "custom" && (
        <form method="get" action="/admin" className={styles.rangeCustom} data-testid="range-custom-form">
          <input type="hidden" name="range" value="custom" />
          <label className={styles.rangeField}>From<input type="date" name="from" defaultValue={range.from} className={styles.input} required data-testid="range-from" /></label>
          <label className={styles.rangeField}>To<input type="date" name="to" defaultValue={range.to} className={styles.input} required data-testid="range-to" /></label>
          <PendingButton className={styles.btnGhost} data-testid="range-apply">Apply</PendingButton>
        </form>
      )}
      <p className={styles.rangeLabel} aria-live="polite" data-testid="range-label">Showing {range.label}</p>
      {range.error && <p className={styles.warnText} role="alert" data-testid="range-error">{range.error} Showing the last 7 days instead.</p>}
    </div>
  );
}
