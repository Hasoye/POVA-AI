import Link from "next/link";
import { requireAdmin } from "@/lib/server/admin";
import { asUser } from "@/lib/server/db";
import { actorLabel, dayTime, describeActivity } from "@/lib/admin/presentation";
import { EmptyState, PageHeader, TechnicalDetails } from "../../components";
import { activity } from "../../queries";
import styles from "../../admin.module.css";

const AREAS: [string, string][] = [
  ["", "Everything"], ["product_variants", "Products"], ["manufacturers", "Manufacturers"], ["packaging_versions", "Packaging versions"],
  ["genuine_references", "Trusted references"], ["counterfeit_patterns", "Counterfeit patterns"], ["emerging_anomaly_clusters", "Scan anomalies"],
  ["verification_rule_versions", "Verification rules"], ["user_roles", "Staff roles"]
];

/**
 * Activity Log (route /admin/audit). The immutable audit trail, described in plain language.
 * Every stored field (table, object id, actor role, before/after state) stays available under "View technical details".
 */
export default async function Audit({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  const staff = await requireAdmin();
  const { type } = await searchParams;
  const data = await asUser(staff.userId, (tx) => activity(tx, 200, type || null));
  return (
    <>
      <PageHeader title="Activity Log" intro="Who changed what, and when." />
      <nav className={styles.tabs} aria-label="Filter activity">
        {AREAS.map(([key, name]) => (
          <Link key={key || "all"} href={key ? `/admin/audit?type=${key}` : "/admin/audit"} className={styles.tab} aria-current={(type ?? "") === key ? "page" : undefined}>{name}</Link>
        ))}
      </nav>
      <section className={styles.panel} aria-label="Activity">
        {data.rows.length === 0 ? <EmptyState title="No activity yet." /> : (
          <ul className={styles.rows}>
            {data.rows.map((r) => {
              const a = describeActivity(r, data.look);
              return (
                <li key={r.id} className={styles.activity} data-testid="audit-row">
                  <div className={styles.rowMain}>
                    <p className={styles.rowTitle}>{a.title}</p>
                    {a.subject && <p className={styles.body}>{a.subject}</p>}
                    <p className={styles.muted}>by {actorLabel(r.actor, data.names, r.actor_role)} · {dayTime(r.created_at)}</p>
                  </div>
                  <TechnicalDetails>
                    <dl className={styles.facts}>
                      <div><dt>Table</dt><dd><code>{r.object_type}</code></dd></div>
                      <div><dt>Action</dt><dd><code>{r.action}</code></dd></div>
                      <div><dt>Object ID</dt><dd><code>{r.object_id ?? "—"}</code></dd></div>
                      <div><dt>Actor role</dt><dd><code>{r.actor_role}</code></dd></div>
                    </dl>
                    <pre className={styles.pre}>{JSON.stringify({ before: r.before_state, after: r.after_state }, null, 2)}</pre>
                  </TechnicalDetails>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
