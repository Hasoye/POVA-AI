import Link from "next/link";
import { requireStaff } from "@/lib/server/admin";
import { asUser } from "@/lib/server/db";
import { Flash, type SP } from "../../Flash";
import { ReviewControls } from "../../ReviewControls";
import { Badge, fmt, imgUrl } from "../../ui";
import styles from "../../admin.module.css";

/** Reference review queue across all products (PRD §40 "review candidate public references", §43). */
export default async function References({ searchParams }: { searchParams: SP }) {
  const staff = await requireStaff();
  const refs = await asUser(staff.userId, (tx) => tx<{ id: string; status: string; product: string; variant_id: string; version: string; source_type: string; source_name: string; created_at: Date; assets: string[] }[]>`
    select r.id, r.status::text as status, p.brand || ' ' || p.name || ' · ' || v.net_content as product, v.id as variant_id, pv.label as version,
           s.source_type::text as source_type, s.name as source_name, r.created_at,
           coalesce((select array_agg(a.storage_path) from public.reference_assets a where a.reference_id = r.id), '{}') as assets
    from public.genuine_references r join public.packaging_versions pv on pv.id = r.packaging_version_id
    join public.product_variants v on v.id = pv.variant_id join public.products p on p.id = v.product_id
    join public.reference_sources s on s.id = r.source_id
    where r.status in ('pending', 'reviewed') order by r.created_at`);
  return (
    <>
      <h1 className={styles.h1}>References awaiting review</h1>
      <Flash sp={await searchParams} />
      <p className={styles.muted}>Nothing becomes a trusted reference automatically. Verifying records you as the verifier in the audit log.</p>
      <section className={styles.panel}>
        {refs.length === 0 ? <p className={styles.muted}>Nothing to review.</p> : (
          <table className={styles.table}><thead><tr><th>Images</th><th>Product / version</th><th>Source</th><th>Added</th><th>Status</th><th>Review</th></tr></thead>
            <tbody>{refs.map((r) => (
              <tr key={r.id} data-testid="pending-reference">
                <td><div className={styles.thumbs}>{r.assets.map((a) => <img key={a} src={imgUrl("reference-assets", a)} alt="Reference" />)}</div></td>
                <td><Link href={`/admin/variants/${r.variant_id}`} style={{ color: "var(--purple)" }}>{r.product}</Link><br /><span className={styles.muted}>{r.version}</span></td>
                <td>{r.source_type}<br /><span className={styles.muted}>{r.source_name}</span></td><td>{fmt(r.created_at)}</td>
                <td><Badge v={r.status} /></td><td><ReviewControls id={r.id} back="/admin/references" status={r.status} /></td>
              </tr>))}</tbody></table>
        )}
      </section>
    </>
  );
}
