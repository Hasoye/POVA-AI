import Link from "next/link";
import { requireStaff } from "@/lib/server/admin";
import { asUser } from "@/lib/server/db";
import { Flash, type SP } from "../../Flash";
import { Badge, fmt } from "../../ui";
import styles from "../../admin.module.css";

const LABEL: Record<string, string> = { scan: "AI-escalated scan", user_report: "User report", anomaly_cluster: "Anomaly cluster", genuine_reference: "Reference", counterfeit_pattern: "Pattern", public_source: "Public source" };

/** Human review queue (PRD §55): AI escalations, user reports, anomaly clusters. */
export default async function Reviews({ searchParams }: { searchParams: SP }) {
  const staff = await requireStaff();
  const rows = await asUser(staff.userId, (tx) => tx<{ id: string; subject_type: string; reasons: string[]; status: string; created_at: Date }[]>`
    select id, subject_type, reasons, status::text as status, created_at from public.admin_reviews
    order by (status = 'closed'), created_at desc limit 200`);
  return (
    <>
      <h1 className={styles.h1}>Review queue</h1>
      <Flash sp={await searchParams} />
      <section className={styles.panel}>
        {rows.length === 0 ? <p className={styles.muted}>Nothing in the queue.</p> : (
          <table className={styles.table}><thead><tr><th>Type</th><th>Why</th><th>Opened</th><th>Status</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id} data-testid="review-row">
                <td><Link href={`/admin/reviews/${r.id}`} style={{ color: "var(--purple)" }}>{LABEL[r.subject_type] ?? r.subject_type}</Link></td>
                <td className={styles.muted}>{r.reasons.join("; ")}</td><td>{fmt(r.created_at)}</td><td><Badge v={r.status} /></td>
              </tr>))}</tbody></table>
        )}
      </section>
    </>
  );
}
