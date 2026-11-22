import Link from "next/link";
import { requireStaff } from "@/lib/server/admin";
import { asUser } from "@/lib/server/db";
import { Flash, type SP } from "../Flash";
import styles from "../admin.module.css";

export default async function AdminHome({ searchParams }: { searchParams: SP }) {
  const staff = await requireStaff();
  const c = await asUser(staff.userId, async (tx) => {
    const [row] = await tx<Record<string, number>[]>`select
      (select count(*)::int from public.admin_reviews where status <> 'closed') as open_reviews,
      (select count(*)::int from public.admin_reviews where status <> 'closed' and subject_type = 'scan') as escalated_scans,
      (select count(*)::int from public.user_product_reports where status = 'unverified') as new_reports,
      (select count(*)::int from public.genuine_references where status in ('pending','reviewed')) as pending_refs,
      (select count(*)::int from public.emerging_anomaly_clusters where status = 'pending_review') as clusters,
      (select count(*)::int from public.product_verification_requests where status = 'unverified') as requests,
      (select count(*)::int from public.counterfeit_patterns where status in ('reported','under_review')) as patterns_to_review`;
    return row ?? {};
  });
  const tiles: [string, number | undefined, string][] = [
    ["Open reviews", c.open_reviews, "/admin/reviews"], ["AI-escalated scans", c.escalated_scans, "/admin/reviews"],
    ["New user reports", c.new_reports, "/admin/reviews"], ["References awaiting review", c.pending_refs, "/admin/references"],
    ["Emerging anomaly clusters", c.clusters, "/admin/intelligence"], ["Patterns to review", c.patterns_to_review, "/admin/intelligence"],
    ["Verification requests", c.requests, "/admin/requests"]
  ];
  return (
    <>
      <h1 className={styles.h1}>Overview</h1>
      <Flash sp={await searchParams} />
      <div className={styles.grid}>
        {tiles.map(([label, n, href]) => (
          <Link key={label} href={href} className={styles.stat} data-testid={`tile-${label}`}><span className={styles.statValue}>{n ?? 0}</span><span className={styles.muted}>{label}</span></Link>
        ))}
      </div>
    </>
  );
}
