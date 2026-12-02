import Link from "next/link";
import { PendingButton } from "@/app/admin/PendingButton";
import { requireStaff } from "@/lib/server/admin";
import { asUser } from "@/lib/server/db";
import { UUID_RE } from "@/lib/server/http";
import {
  anomalyTitle, CLUSTER_STATUS, patternTitle, day, evidenceSourceLabel, evidenceSummary, PATTERN_STATUS, relativeDay, status, VERDICT_LABEL
} from "@/lib/admin/presentation";
import { createPattern, resolveCluster, setPatternStatus } from "../../actions";
import { EmptyState, PageHeader, StatusBadge } from "../../components";
import { EvidenceSourceFields } from "../../EvidenceSourceFields";
import { PhotoCount } from "../../PhotoCount";
import { PhotoSlot } from "../../PhotoSlot";
import { EVIDENCE_FIELDS, MAX_EVIDENCE_PHOTOS } from "@/lib/intelligence/evidence-uploads";
import { Flash } from "../../Flash";
import { SubmitButton, UploadForm } from "../../UploadForm";
import { imgUrl } from "../../ui";
import styles from "../../admin.module.css";

const NEXT_STATUSES = ["under_review", "corroborated", "confirmed", "rejected"] as const;
type Cluster = { id: string; signature: string; scan_count: number; independent_users: number; status: string; product: string; first_seen_at: Date; last_seen_at: Date; review_id: string | null };
type Pattern = {
  id: string; title: string; description: string; status: string; product: string; created_at: Date; last_updated: Date;
  cluster_scans: number; cluster_users: number; customer_reports: number; public_sources: number; reposts: number; manual_sources: string[]; photos: number;
};
type Finding = { group?: string; field?: string; description?: string; source?: string };
type SearchParams = Promise<{ ok?: string; error?: string; investigate?: string; pattern?: string; add?: string }>;

/**
 * Intelligence: suspicious differences detected across customer scans (the existing anomaly clusters) first, then known
 * counterfeit patterns, with manual evidence entry as a secondary action. Intelligence informs verification but never
 * decides it: only Corroborated or Confirmed patterns are used, and promotion from scans is always Under review.
 */
export default async function Intelligence({ searchParams }: { searchParams: SearchParams }) {
  const staff = await requireStaff();
  const sp = await searchParams;
  const investigate = sp.investigate && UUID_RE.test(sp.investigate) ? sp.investigate : null;
  const openPattern = sp.pattern && UUID_RE.test(sp.pattern) ? sp.pattern : null;

  const d = await asUser(staff.userId, async (tx) => ({
    clusters: await tx<Cluster[]>`
      select c.id, c.signature, c.scan_count, c.independent_users, c.status, p.brand || ' ' || p.name || ' · ' || v.net_content as product, c.first_seen_at, c.last_seen_at,
        (select ar.id from public.admin_reviews ar where ar.subject_type = 'anomaly_cluster' and ar.subject_id = c.id and ar.status <> 'closed' order by ar.created_at desc limit 1) as review_id
      from public.emerging_anomaly_clusters c join public.product_variants v on v.id = c.variant_id join public.products p on p.id = v.product_id
      order by (c.status = 'pending_review') desc, c.independent_users desc, c.scan_count desc, c.last_seen_at desc`,
    patterns: await tx<Pattern[]>`
      with linked as (
        select cp.id as pattern_id, c.id as cluster_id from public.counterfeit_patterns cp
        join public.emerging_anomaly_clusters c on c.promoted_pattern_id = cp.id
        union
        select r.pattern_id, r.cluster_id from public.counterfeit_reports r where r.cluster_id is not null and r.pattern_id is not null)
      select cp.id, cp.title, cp.description, cp.status::text as status, p.brand || ' ' || p.name || ' · ' || v.net_content as product, cp.created_at,
        greatest(cp.status_changed_at, cp.updated_at, coalesce((select max(f.created_at) from public.counterfeit_pattern_features f where f.pattern_id = cp.id), cp.created_at)) as last_updated,
        (select count(distinct cs.scan_id)::int from linked l join public.emerging_anomaly_cluster_scans cs on cs.cluster_id = l.cluster_id where l.pattern_id = cp.id) as cluster_scans,
        (select count(distinct s.user_id)::int from linked l join public.emerging_anomaly_cluster_scans cs on cs.cluster_id = l.cluster_id join public.scans s on s.id = cs.scan_id where l.pattern_id = cp.id and s.user_id is not null) as cluster_users,
        (select count(*)::int from public.counterfeit_reports r where r.pattern_id = cp.id and r.user_report_id is not null) as customer_reports,
        (select count(*)::int from public.counterfeit_reports r where r.pattern_id = cp.id and r.public_source_id is not null) as public_sources,
        (select count(*)::int from public.counterfeit_reports r join public.public_intelligence_sources s on s.id = r.public_source_id where r.pattern_id = cp.id and s.original_source_id is not null) as reposts,
        coalesce((select array_agg(f.value #>> '{}') from public.counterfeit_pattern_features f where f.pattern_id = cp.id and f.feature_key = 'evidence_source'), '{}') as manual_sources,
        (select count(*)::int from public.counterfeit_pattern_assets a where a.pattern_id = cp.id) as photos
      from public.counterfeit_patterns cp join public.product_variants v on v.id = cp.variant_id join public.products p on p.id = v.product_id
      order by (cp.status in ('reported', 'under_review')) desc, last_updated desc`,
    threshold: (await tx<{ value: unknown }[]>`select value from public.system_config where key = 'intelligence.cluster_review_threshold'`)[0]?.value,
    variants: await tx<{ id: string; label: string }[]>`select v.id, p.brand || ' ' || p.name || ' · ' || v.net_content as label from public.product_variants v join public.products p on p.id = v.product_id order by 2`,
    originals: await tx<{ id: string; url: string }[]>`select id, url from public.public_intelligence_sources where original_source_id is null order by captured_at desc limit 50`,
    // The anomaly being investigated: its contributing scans (newest first) with the matching AI finding and photos.
    scans: investigate ? await tx<{ scan_id: string; created_at: Date; counted: boolean; verdict: string | null; findings: Finding[] | null; images: string[] }[]>`
      select s.id as scan_id, coalesce(s.completed_at, s.created_at) as created_at, s.user_id is not null as counted, vr.verdict::text as verdict, vr.audit -> 'findings' as findings,
        coalesce((select array_agg(i.storage_path order by i.created_at) from public.scan_images i where i.scan_id = s.id and i.usable and i.purged_at is null), '{}') as images
      from public.emerging_anomaly_cluster_scans cs join public.scans s on s.id = cs.scan_id left join public.verification_results vr on vr.scan_id = s.id
      where cs.cluster_id = ${investigate} order by coalesce(s.completed_at, s.created_at) desc limit 12` : [],
    detail: openPattern ? {
      sources: await tx<{ platform: string; url: string; repost: boolean; summary: string; created_at: Date }[]>`
        select s.platform, s.url, s.original_source_id is not null as repost, r.summary, r.created_at from public.counterfeit_reports r join public.public_intelligence_sources s on s.id = r.public_source_id
        where r.pattern_id = ${openPattern} order by r.created_at`,
      notes: await tx<{ note: string; created_at: Date }[]>`
        select f.value #>> '{}' as note, f.created_at from public.counterfeit_pattern_features f where f.pattern_id = ${openPattern} and f.feature_key = 'review_note' order by f.created_at`,
      photos: await tx<{ storage_path: string }[]>`select storage_path from public.counterfeit_pattern_assets where pattern_id = ${openPattern} order by created_at`
    } : null
  }));
  const threshold = Number(d.threshold ?? 5) || 5;
  const open = d.clusters.filter((c) => c.status === "pending_review");
  const resolved = d.clusters.filter((c) => c.status !== "pending_review");
  const investigating = d.clusters.find((c) => c.id === investigate);

  return (
    <>
      <PageHeader title="Intelligence" intro="Suspicious patterns detected from customer scans and known counterfeit evidence." />
      <Flash sp={sp} />

      <section className={styles.panel} aria-label="Detected from scans" data-testid="anomalies">
        <div className={styles.sectionHead}>
          <h2 className={styles.h2}>Detected from scans</h2>
          <span className={styles.help} tabIndex={0} title={`Repeated differences found by the AI comparison across customer scans. Each verified user counts once; a review opens automatically at ${threshold} users. Staff can investigate earlier.`} aria-label={`How this works: each verified user counts once; a review opens at ${threshold} users.`} data-testid="anomaly-help">How this works</span>
        </div>
        {open.length === 0 ? (
          <p className={styles.emptyTitle} data-testid="anomalies-empty">No suspicious patterns detected yet.</p>
        ) : (
          <ul className={styles.rows}>
            {open.map((c) => <AnomalyRow key={c.id} c={c} threshold={threshold} active={c.id === investigate} />)}
          </ul>
        )}
        {investigating && <Investigation c={investigating} scans={d.scans} />}
        {resolved.length > 0 && (
          <details className={styles.tech} open={!!investigating && investigating.status !== "pending_review"}>
            <summary>Resolved ({resolved.length})</summary>
            <ul className={styles.rows}>{resolved.map((c) => <AnomalyRow key={c.id} c={c} threshold={threshold} active={c.id === investigate} />)}</ul>
          </details>
        )}
      </section>

      <section className={styles.panel} aria-label="Known counterfeit patterns" data-testid="patterns">
        <div className={styles.sectionHead}>
          <div>
            <h2 className={styles.h2}>Known counterfeit patterns</h2>
            <p className={styles.muted}>Only corroborated or confirmed intelligence can influence verification.</p>
          </div>
        </div>
        <details className={styles.addFlow} open={sp.add === "1"} data-testid="add-evidence">
          <summary className={styles.btnGhost}>+ Add counterfeit evidence</summary>
          <UploadForm action={createPattern} className={styles.simpleForm} testId="add-evidence-form">
            <div className={styles.form}>
              <label className={styles.field}>Product
                <select name="variantId" className={styles.select} required defaultValue="" data-testid="pattern-product">
                  <option value="" disabled>Choose…</option>
                  {d.variants.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                </select></label>
              <label className={styles.field}>What looks counterfeit?<input name="title" className={styles.input} required minLength={3} maxLength={160} placeholder="Incorrect logo spacing" data-testid="pattern-title" /></label>
              <label className={`${styles.field} ${styles.fieldWide}`}>Description<input name="description" className={styles.input} required minLength={3} maxLength={2000} placeholder="Logo letters sit closer together than on genuine packs" data-testid="pattern-description" /></label>
              <EvidenceSourceFields originals={d.originals} />
            </div>
            <fieldset className={styles.formBlock}>
              <legend>Evidence photos · optional</legend>
              <p className={styles.hint}><PhotoCount max={MAX_EVIDENCE_PHOTOS} /> · never used as genuine references</p>
              <div className={styles.slots}>
                {EVIDENCE_FIELDS.map((f, i) => <PhotoSlot key={f} field={f} use="counterfeit" label={`Photo ${i + 1}`} testId={`pattern-photo-${i + 1}`} />)}
              </div>
            </fieldset>
            <div className={styles.formFoot}>
              <SubmitButton className={styles.btn} testId="pattern-add">Record evidence</SubmitButton>
              <span className={styles.hint}>Saved as Reported — not used until investigated.</span>
            </div>
          </UploadForm>
        </details>

        {d.patterns.length === 0 ? (
          <EmptyState title="No counterfeit patterns yet." />
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Pattern</th><th>Product</th><th>Evidence</th><th>Status</th><th>Last updated</th><th><span className={styles.srOnly}>Action</span></th></tr></thead>
              <tbody>
                {d.patterns.map((p) => {
                  const st = PATTERN_STATUS[p.status] ?? { label: p.status, tone: "neutral" as const, meaning: "" };
                  const isOpen = p.id === openPattern;
                  return [
                    <tr key={p.id} data-testid="pattern-row" id={`pattern-${p.id}`}>
                      <td data-label="Pattern"><strong className={styles.rowTitle}>{patternTitle(p.title)}</strong></td>
                      <td data-label="Product">{p.product}</td>
                      <td data-label="Evidence">{evidenceSummary({ clusterScans: p.cluster_scans, clusterUsers: p.cluster_users, customerReports: p.customer_reports, publicSources: p.public_sources, reposts: p.reposts, manualSources: p.manual_sources, photos: p.photos })}</td>
                      <td data-label="Status"><StatusBadge label={st.label} tone={st.tone} testId="pattern-status-label" /></td>
                      <td data-label="Last updated">{relativeDay(p.last_updated)}</td>
                      <td className={styles.cellAction}>
                        <Link href={isOpen ? "/admin/intelligence" : `/admin/intelligence?pattern=${p.id}#pattern-${p.id}`} className={styles.btnGhost} scroll={false} data-testid="pattern-open">{isOpen ? "Close" : "Open"}</Link>
                      </td>
                    </tr>,
                    isOpen && d.detail ? (
                      <tr key={`${p.id}-detail`} className={styles.detailRow} data-testid="pattern-detail">
                        <td colSpan={6}><PatternDetail p={p} meaning={st.meaning} detail={d.detail} /></td>
                      </tr>
                    ) : null
                  ];
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function AnomalyRow({ c, threshold, active }: { c: Cluster; threshold: number; active: boolean }) {
  const st = status(CLUSTER_STATUS, c.status);
  const pending = c.status === "pending_review";
  return (
    <li className={styles.row} data-testid="anomaly-card" id={`anomaly-${c.id}`}>
      <div className={styles.rowMain}>
        <p className={styles.rowTitle}>{anomalyTitle(c.signature)}</p>
        <p className={styles.muted}>{c.product}</p>
        <p className={styles.meta}>
          {c.scan_count} {c.scan_count === 1 ? "scan" : "scans"} · {c.independent_users} independent {c.independent_users === 1 ? "user" : "users"} · First seen {relativeDay(c.first_seen_at)} · Last seen {relativeDay(c.last_seen_at)}
        </p>
      </div>
      <div className={`${styles.rowSide} ${styles.rowSideWide}`}>
        <StatusBadge label={st.label} tone={st.tone} testId="anomaly-status" />
        {pending && c.independent_users < threshold && <span className={styles.hint}>{c.independent_users} of {threshold} users for auto-review</span>}
        <div className={styles.inline}>
          <Link href={active ? "/admin/intelligence" : `/admin/intelligence?investigate=${c.id}#investigation`} className={pending ? styles.btn : styles.btnGhost} scroll={false} data-testid="anomaly-investigate">{active ? "Close" : pending ? "Investigate" : "View scans"}</Link>
          {pending && <ClusterActions id={c.id} />}
        </div>
      </div>
    </li>
  );
}

function ClusterActions({ id }: { id: string }) {
  return (
    <>
      <form action={resolveCluster}><input type="hidden" name="id" value={id} /><input type="hidden" name="action" value="promote" /><PendingButton className={styles.btnGhost} data-testid="anomaly-promote">Promote to pattern</PendingButton></form>
      <form action={resolveCluster}><input type="hidden" name="id" value={id} /><input type="hidden" name="action" value="dismiss" /><PendingButton className={styles.btnGhost} data-testid="anomaly-dismiss">Dismiss</PendingButton></form>
    </>
  );
}

/** The scans behind one detected difference: what the AI comparison found in each, and the customer's photos (while kept). */
function Investigation({ c, scans }: { c: Cluster; scans: { scan_id: string; created_at: Date; counted: boolean; verdict: string | null; findings: Finding[] | null; images: string[] }[] }) {
  const [group, field] = c.signature.includes(":") ? c.signature.split(":", 2) : ["", c.signature];
  return (
    <div className={styles.investigation} id="investigation" data-testid="investigation">
      <div className={styles.cardHead}>
        <div>
          <p className={styles.rowTitle}>Investigating: {anomalyTitle(c.signature)}</p>
          <p className={styles.muted}>{c.product} · latest {scans.length} of {c.scan_count} {c.scan_count === 1 ? "scan" : "scans"}</p>
        </div>
        {c.review_id && <Link href={`/admin/reviews/${c.review_id}`} className={styles.textLink}>Open review</Link>}
      </div>
      {scans.length === 0 ? <p className={styles.muted}>No scans are linked to this difference any more.</p> : (
        <ul className={styles.rows}>
          {scans.map((s) => {
            const finding = (s.findings ?? []).find((f) => f.source === "ai" && f.field === field && (!group || f.group === group));
            return (
              <li key={s.scan_id} className={styles.rowCompact} data-testid="investigation-scan">
                <span className={styles.rowMain}>
                  <span className={styles.body}>{finding?.description ?? "Difference recorded for this scan."}</span>
                  <span className={styles.meta}>
                    {relativeDay(s.created_at)} · {s.verdict ? status(VERDICT_LABEL, s.verdict).label : "No result"} · {s.counted ? "Verified user" : "Not signed in — not counted"}
                  </span>
                </span>
                <span className={styles.thumbs}>
                  {s.images.slice(0, 3).map((p) => <img key={p} src={imgUrl("scan-images", p)} alt="Customer scan photo" />)}
                  {s.images.length === 0 && <span className={styles.hint}>Photos no longer kept</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {c.status === "pending_review" && <p className={styles.hint}>Promote creates a pattern Under review — never Confirmed.</p>}
    </div>
  );
}

function PatternDetail({ p, meaning, detail }: { p: Pattern; meaning: string; detail: { sources: { platform: string; url: string; repost: boolean; summary: string; created_at: Date }[]; notes: { note: string; created_at: Date }[]; photos: { storage_path: string }[] } }) {
  return (
    <div className={styles.patternDetail}>
      <p className={styles.body}>{p.description}</p>
      <dl className={styles.facts}>
        <div><dt>Status</dt><dd>{meaning}</dd></div>
        <div><dt>Recorded</dt><dd>{day(p.created_at)}</dd></div>
        {p.manual_sources.length > 0 && <div><dt>Evidence source</dt><dd>{[...new Set(p.manual_sources)].map(evidenceSourceLabel).join(", ")}</dd></div>}
        {detail.sources.map((s, i) => (
          <div key={i}><dt>{s.repost ? "Repost (not independent)" : "Online source"}</dt>
            <dd>{s.platform} · <a href={s.url} className={styles.textLink} target="_blank" rel="noreferrer noopener">{s.url.replace(/^https?:\/\//, "").slice(0, 60)}</a></dd></div>
        ))}
      </dl>
      {detail.photos.length > 0 && (
        <div className={styles.thumbs} data-testid="pattern-photos-view">
          {detail.photos.map((ph) => <img key={ph.storage_path} src={imgUrl("counterfeit-assets", ph.storage_path)} alt={`Counterfeit evidence: ${patternTitle(p.title)}`} />)}
        </div>
      )}
      {detail.notes.length > 0 && (
        <ul className={styles.notes}>
          {detail.notes.map((n, i) => <li key={i}><span className={styles.meta}>{day(n.created_at)}</span> {n.note}</li>)}
        </ul>
      )}
      {p.status !== "rejected" && (
        <form action={setPatternStatus} className={styles.inline}>
          <input type="hidden" name="id" value={p.id} />
          <select name="to" className={styles.select} defaultValue={p.status === "reported" ? "under_review" : p.status} aria-label="Change status">
            {NEXT_STATUSES.map((s) => <option key={s} value={s}>{status(PATTERN_STATUS, s).label}</option>)}
          </select>
          <input name="note" className={styles.input} placeholder="Evidence or reason (recorded)" aria-label="Evidence or reason" />
          <PendingButton className={styles.btnGhost} data-testid="pattern-status">Update status</PendingButton>
        </form>
      )}
    </div>
  );
}
