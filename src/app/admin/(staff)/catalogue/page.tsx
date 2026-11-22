import Link from "next/link";
import { requireStaff } from "@/lib/server/admin";
import { asUser } from "@/lib/server/db";
import { createManufacturer, createProduct, createVariant, setManufacturerVerified } from "../../actions";
import { Flash, type SP } from "../../Flash";
import { Badge } from "../../ui";
import styles from "../../admin.module.css";

/** PRD §40: manufacturers → products → variants (packaging versions on the variant page). */
export default async function Catalogue({ searchParams }: { searchParams: SP }) {
  const staff = await requireStaff();
  const data = await asUser(staff.userId, async (tx) => ({
    manufacturers: await tx<{ id: string; name: string; country: string | null; is_verified: boolean }[]>`select id, name, country, is_verified from public.manufacturers order by name`,
    variants: await tx<{ id: string; product_id: string; brand: string; product: string; category: string; manufacturer: string; name: string; net_content: string; is_supported: boolean; versions: number; refs: number }[]>`
      select v.id, p.id as product_id, p.brand, p.name as product, p.category::text as category, m.name as manufacturer, v.name, v.net_content, v.is_supported,
        (select count(*)::int from public.packaging_versions pv where pv.variant_id = v.id) as versions,
        (select count(*)::int from public.genuine_references r join public.packaging_versions pv on pv.id = r.packaging_version_id where pv.variant_id = v.id and r.status = 'verified') as refs
      from public.product_variants v join public.products p on p.id = v.product_id join public.manufacturers m on m.id = p.manufacturer_id
      order by p.brand, p.name, v.name`,
    products: await tx<{ id: string; label: string }[]>`select p.id, p.brand || ' ' || p.name as label from public.products p order by 2`
  }));
  return (
    <>
      <h1 className={styles.h1}>Catalogue</h1>
      <Flash sp={await searchParams} />
      {!staff.isAdmin && <p className={styles.muted}>Reviewers can view the catalogue; only admins can change it.</p>}

      <section className={styles.panel}>
        <h2 className={styles.h2}>Variants</h2>
        <table className={styles.table}>
          <thead><tr><th>Product</th><th>Variant</th><th>Manufacturer</th><th>Category</th><th>Packaging versions</th><th>Verified refs</th><th>Scanning</th></tr></thead>
          <tbody>{data.variants.map((v) => (
            <tr key={v.id}>
              <td><Link href={`/admin/variants/${v.id}`} style={{ color: "var(--purple)" }} data-testid="variant-link">{v.brand} {v.product}</Link></td>
              <td>{v.name} · {v.net_content}</td><td>{v.manufacturer}</td><td>{v.category}</td><td>{v.versions}</td><td>{v.refs}</td>
              <td>{v.is_supported ? <Badge v="verified" /> : <span className={styles.badge}>not supported</span>}</td>
            </tr>))}</tbody>
        </table>
      </section>

      {staff.isAdmin && (
        <section className={styles.panel}>
          <h2 className={styles.h2}>Add variant</h2>
          <form action={createVariant} className={styles.form}>
            <label className={styles.field}>Product<select name="productId" className={styles.select} required>{data.products.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
            <label className={styles.field}>Variant name<input name="name" className={styles.input} required placeholder="Original" /></label>
            <label className={styles.field}>Net content<input name="netContent" className={styles.input} required placeholder="500 ml" /></label>
            <label className={styles.field}>Packaging type<select name="packagingType" className={styles.select}>{["box_carton", "bottle", "jar", "can", "tube", "sachet_pouch", "blister_flat", "other_unknown"].map((t) => <option key={t}>{t}</option>)}</select></label>
            <label className={styles.field}>Region<input name="region" className={styles.input} placeholder="NG" /></label>
            <button className={styles.btn}>Add variant</button>
          </form>
        </section>
      )}

      <section className={styles.panel}>
        <h2 className={styles.h2}>Manufacturers</h2>
        <table className={styles.table}>
          <thead><tr><th>Name</th><th>Country</th><th>Status</th><th /></tr></thead>
          <tbody>{data.manufacturers.map((m) => (
            <tr key={m.id}><td>{m.name}</td><td>{m.country ?? "—"}</td><td>{m.is_verified ? <Badge v="verified" /> : <span className={styles.badge}>unverified</span>}</td>
              <td>{staff.isAdmin && <form action={setManufacturerVerified}><input type="hidden" name="id" value={m.id} /><input type="hidden" name="verified" value={String(!m.is_verified)} /><button className={styles.btnGhost}>{m.is_verified ? "Remove verification" : "Mark verified"}</button></form>}</td></tr>
          ))}</tbody>
        </table>
        {staff.isAdmin && (
          <>
            <h2 className={styles.h2} style={{ marginTop: 20 }}>Add manufacturer</h2>
            <form action={createManufacturer} className={styles.form}>
              <label className={styles.field}>Name<input name="name" className={styles.input} required data-testid="mfr-name" /></label>
              <label className={styles.field}>Country<input name="country" className={styles.input} placeholder="NG" /></label>
              <label className={styles.field}>Website<input name="website" type="url" className={styles.input} placeholder="https://" /></label>
              <button className={styles.btn} data-testid="mfr-add">Add manufacturer</button>
            </form>
            <h2 className={styles.h2} style={{ marginTop: 20 }}>Add product</h2>
            <form action={createProduct} className={styles.form}>
              <label className={styles.field}>Manufacturer<select name="manufacturerId" className={styles.select} required>{data.manufacturers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
              <label className={styles.field}>Brand<input name="brand" className={styles.input} required /></label>
              <label className={styles.field}>Product name<input name="name" className={styles.input} required /></label>
              <label className={styles.field}>Category<select name="category" className={styles.select}>{["packaged_food", "cosmetics", "personal_care", "consumer_goods", "medicine", "other"].map((c) => <option key={c}>{c}</option>)}</select></label>
              <button className={styles.btn}>Add product</button>
            </form>
          </>
        )}
      </section>
    </>
  );
}
