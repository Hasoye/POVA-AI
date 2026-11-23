import Link from "next/link";
import { requireStaff } from "@/lib/server/admin";
import { asUser } from "@/lib/server/db";
import { CONFIDENCE_LABEL, dayTime, label, REVIEW_STATUS, REVIEW_SUBJECT, status, VERDICT_LABEL } from "@/lib/admin/presentation";
import { EmptyState, PageHeader, StatusBadge } from "../../components";
import { Flash } from "../../Flash";
import styles from "../../admin.module.css";

type Row = {
  id: string; subject_type: string; reasons: string[]; status: string; created_at: Date;
  product: string | null; verdict: string | null; confidence: string | null; open_conflicts: number | null; where_bought: string | null;
};

/**
 * Scan Reviews (route /admin/reviews): CUSTOMER scans and reports that need a person's judgement.
 * Not trusted-reference verification. Anomaly-cluster reviews are handled in Intelligence.
 */
export default async function Reviews({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; show?: string }> }) {
  const staff = await requireStaff();
  const sp = await searchParams;
  const closed = sp.show === "closed";
  const rows = await asUser(staff.userId, (tx) => tx<Row[]>`
    select ar.id, ar.subject_type, ar.reasons, ar.status::text as status, ar.created_at,
      (select p.brand || ' ' || p.name || ' · ' || v.net_content from public.scans s join public.product_variants v on v.id = s.variant_id join public.products p on p.id = v.product_id
        where s.id = case when ar.subject_type = 'scan' then ar.subject_id else (select scan_id from public.user_product_reports where id = ar.subject_id) end) as product,
      vr.verdict::text as verdict, vr.confidence::text as confidence,
      (select count(*)::int from jsonb_array_elements(coalesce(vr.audit->'conflicts', '[]'::jsonb)) c where c->>'resolution' is distinct from 'resolved') as open_conflicts,
      (select where_bought from public.user_product_reports where id = ar.subject_id) as where_bought
    from public.admin_reviews ar
    left join public.verification_results vr on ar.subject_type = 'scan' and vr.scan_id = ar.subject_id
    where ar.subject_type in ('scan', 'user_report') and ${closed ? "closed" : "open"} = case when ar.status = 'closed' then 'closed' else 'open' end
    order by ar.created_at desc limit 200`);
  // Oldest first while waiting (fairness); newest first once closed.
  rows.sort((a, b) => (closed ? b.created_at.getTime() - a.created_at.getTime() : a.created_at.getTime() - b.created_at.getTime()));

  return (
    <>
      <PageHeader title="Scan Reviews" intro="Customer scans and reports that need a person's decision." />
      <Flash sp={sp} />
      <nav className={styles.tabs} aria-label="Review status">
        <Link href="/admin/reviews" className={styles.tab} aria-current={!closed ? "page" : undefined}>Needs review</Link>
        <Link href="/admin/reviews?show=closed" className={styles.tab} aria-current={closed ? "page" : undefined}>Closed</Link>
      </nav>
      <section className={styles.panel} aria-label={closed ? "Closed reviews" : "Scans needing review"}>
        {rows.length === 0 ? (
          closed
            ? <EmptyState title="No closed reviews yet." />
            : <EmptyState title="You're all caught up." />
        ) : (
          <ul className={styles.rows}>
            {rows.map((r) => {
              const v = r.verdict ? status(VERDICT_LABEL, r.verdict) : null;
              const st = status(REVIEW_STATUS, r.status);
              return (
                <li key={r.id} className={styles.row} data-testid="review-row">
                  <div className={styles.rowMain}>
                    <p className={styles.rowTitle}>{r.product ?? "Product not identified"}</p>
                    <p className={styles.inline}>
                      <span className={styles.badge}>{label(REVIEW_SUBJECT, r.subject_type)}</span>
                      {v && <StatusBadge label={v.label} tone={v.tone} />}
                      {r.confidence && <span className={styles.muted}>{label(CONFIDENCE_LABEL, r.confidence)}</span>}
                    </p>
                    <p className={styles.meta}>
                      {[
                        r.subject_type === "scan"
                          ? (r.open_conflicts ? `${r.open_conflicts} conflicting evidence ${r.open_conflicts === 1 ? "check" : "checks"}` : null)
                          : `Bought at: ${r.where_bought ?? "not stated"}`,
                        r.reasons.length ? r.reasons.join("; ") : null,
                        dayTime(r.created_at)
                      ].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <div className={styles.rowSide}>
                    <StatusBadge label={st.label} tone={st.tone} />
                    <Link href={`/admin/reviews/${r.id}`} className={styles.btnGhost}>{r.subject_type === "scan" ? "Review scan" : "Review report"}</Link>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
