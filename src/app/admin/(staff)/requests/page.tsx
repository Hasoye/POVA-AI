import { requireStaff } from "@/lib/server/admin";
import { asUser } from "@/lib/server/db";
import { setRequestStatus } from "../../actions";
import { Flash, type SP } from "../../Flash";
import { Badge, fmt } from "../../ui";
import styles from "../../admin.module.css";

/** PRD §39: requests help prioritise which products need trusted references. */
export default async function Requests({ searchParams }: { searchParams: SP }) {
  const staff = await requireStaff();
  const d = await asUser(staff.userId, async (tx) => ({
    rows: await tx<{ id: string; product_name: string | null; manufacturer_name: string | null; status: string; created_at: Date }[]>`
      select id, product_name, manufacturer_name, status::text as status, created_at from public.product_verification_requests order by (status = 'unverified') desc, created_at desc limit 200`,
    top: await tx<{ name: string; n: number }[]>`select lower(product_name) as name, count(*)::int as n from public.product_verification_requests where product_name is not null and status in ('unverified','under_review') group by 1 order by n desc limit 10`
  }));
  return (
    <>
      <h1 className={styles.h1}>Verification requests</h1>
      <Flash sp={await searchParams} />
      <section className={styles.panel}><h2 className={styles.h2}>Most requested</h2>
        <p className={styles.muted}>{d.top.map((t) => `${t.name} (${t.n})`).join(" · ") || "No open requests."}</p></section>
      <section className={styles.panel}>
        <table className={styles.table}><thead><tr><th>Product</th><th>Manufacturer</th><th>Requested</th><th>Status</th><th /></tr></thead>
          <tbody>{d.rows.map((r) => (
            <tr key={r.id} data-testid="request-row"><td>{r.product_name ?? "—"}</td><td>{r.manufacturer_name ?? "—"}</td><td>{fmt(r.created_at)}</td><td><Badge v={r.status} /></td>
              <td><form action={setRequestStatus} className={styles.inline}><input type="hidden" name="id" value={r.id} />
                <select name="status" className={styles.select}><option value="under_review">Under review</option><option value="actioned">Actioned (references added)</option><option value="dismissed">Dismissed</option></select>
                <button className={styles.btnGhost}>Update</button></form></td></tr>))}</tbody></table>
      </section>
    </>
  );
}
