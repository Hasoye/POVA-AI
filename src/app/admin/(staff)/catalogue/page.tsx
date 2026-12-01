import Link from "next/link";
import { PendingButton } from "@/app/admin/PendingButton";
import { requireStaff } from "@/lib/server/admin";
import { asUser } from "@/lib/server/db";
import { CATEGORY_LABEL, label, productReadiness, referenceCompleteness } from "@/lib/admin/presentation";
import { addProduct, setManufacturerVerified, setVariantSupported } from "../../actions";
import { DeleteProductButton } from "../../DeleteProductButton";
import { EmptyState, PageHeader, Section, StatusBadge, TechnicalDetails } from "../../components";
import { Flash } from "../../Flash";
import { ProductNameFields } from "../../ProductNameFields";
import { AiAssist } from "../../AiAssist";
import { ReferenceFields } from "../../ReferenceFields";
import { SubmitButton, UploadForm } from "../../UploadForm";
import styles from "../../admin.module.css";

const CATEGORIES = Object.keys(CATEGORY_LABEL);

/**
 * Products (route /admin/catalogue): a simple library of the products P.O.V.A supports. The manufacturer → product →
 * variant → packaging version → reference model is unchanged underneath; the operator sees one row per product and
 * one "Add product" form that creates those records together.
 */
export default async function Products({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; add?: string; name?: string }> }) {
  const staff = await requireStaff();
  const sp = await searchParams;
  const data = await asUser(staff.userId, async (tx) => ({
    manufacturers: await tx<{ id: string; name: string; country: string | null; is_verified: boolean; products: number }[]>`
      select m.id, m.name, m.country, m.is_verified, (select count(*)::int from public.products p where p.manufacturer_id = m.id) as products
      from public.manufacturers m order by m.name`,
    variants: await tx<{ id: string; brand: string; product: string; manufacturer: string; name: string; net_content: string; region: string | null; is_supported: boolean; versions: number; trusted: number }[]>`
      select v.id, p.brand, p.name as product, m.name as manufacturer, v.name, v.net_content, v.region, v.is_supported,
        (select count(*)::int from public.packaging_versions pv where pv.variant_id = v.id) as versions,
        (select count(*)::int from public.genuine_references r join public.packaging_versions pv on pv.id = r.packaging_version_id where pv.variant_id = v.id and r.status = 'verified') as trusted
      from public.product_variants v join public.products p on p.id = v.product_id join public.manufacturers m on m.id = p.manufacturer_id
      order by p.brand, p.name, v.net_content, v.name`,
    openRefs: await tx<{ variant_id: string; views: (string | null)[] }[]>`
      select pv.variant_id, coalesce((select array_agg(a.view) from public.reference_assets a where a.reference_id = r.id), '{}') as views
      from public.genuine_references r join public.packaging_versions pv on pv.id = r.packaging_version_id where r.status in ('pending', 'reviewed')`
  }));
  const open = new Map<string, { open: number; incomplete: number }>();
  for (const r of data.openRefs) {
    const o = open.get(r.variant_id) ?? { open: 0, incomplete: 0 };
    o.open++;
    if (!referenceCompleteness(r.views).complete) o.incomplete++;
    open.set(r.variant_id, o);
  }
  const prefill = sp.name?.slice(0, 160) ?? "";
  const adding = sp.add === "1"; // the header's "+ Add product" (and error returns, request links) open the form

  return (
    <>
      <PageHeader
        title="Products"
        intro="Products currently supported by P.O.V.A."
        action={staff.isAdmin && <Link href="/admin/catalogue?add=1#add-product" className={styles.btn} data-testid="add-product-open">+ Add product</Link>}
      />
      <Flash sp={sp} />

      {staff.isAdmin && adding && (
        <section id="add-product" aria-label="Add product" data-testid="add-product">
          <UploadForm action={addProduct} className={styles.simpleForm} testId="add-product-form">
            <AiAssist />
            <fieldset className={styles.formBlock}>
              <legend>Product</legend>
              <div className={styles.form}>
                <ProductNameFields defaultName={prefill} />
                <label className={styles.field}>Category
                  <select name="category" className={styles.select} required defaultValue="" data-testid="new-category">
                    <option value="" disabled>Choose…</option>
                    {CATEGORIES.map((c) => <option key={c} value={c}>{label(CATEGORY_LABEL, c)}</option>)}
                  </select></label>
                <label className={styles.field}>Manufacturer
                  <input name="manufacturer" type="text" className={styles.input} required minLength={2} maxLength={160} autoComplete="off" placeholder="Enter manufacturer" data-testid="new-manufacturer" /></label>
                <label className={styles.field}>Market · optional<input name="market" className={styles.input} maxLength={60} placeholder="Nigeria" data-testid="new-market" /></label>
                <label className={styles.field}>Variant / flavour · optional<span className={styles.hint}>e.g. Vanilla — part of the product&rsquo;s identity</span>
                  <input name="variantName" className={styles.input} maxLength={80} autoComplete="off" data-testid="new-variant" /></label>
                <label className={styles.field}>Barcode number · optional<span className={styles.hint}>Not required to identify the product</span>
                  <input name="barcode" className={styles.input} inputMode="numeric" maxLength={14} pattern="[0-9 ]{8,16}" autoComplete="off" data-testid="new-barcode" /></label>
              </div>
            </fieldset>
            <ReferenceFields />
            <div className={styles.formFoot}>
              <SubmitButton className={styles.btn} testId="add-product-submit">Save product</SubmitButton>
              <span className={styles.hint}>Saved as Pending until you verify it.</span>
              <Link href="/admin/catalogue" className={styles.textLink} data-testid="add-product-cancel">Cancel</Link>
            </div>
          </UploadForm>
        </section>
      )}

      <section className={styles.panel} aria-label="All products" data-testid="product-list">
        {data.variants.length === 0 ? (
          <EmptyState title="No products yet." />
        ) : (
          <div className={styles.tableWrap}>
            <table className={`${styles.table} ${styles.productTable}`}>
              <thead><tr><th>Product</th><th>Manufacturer</th><th>Market</th><th>Trusted reference</th><th>Scanning</th><th>Status</th><th><span className={styles.srOnly}>Actions</span></th></tr></thead>
              <tbody>
                {data.variants.map((v) => {
                  const o = open.get(v.id) ?? { open: 0, incomplete: 0 };
                  const ready = productReadiness({ isSupported: v.is_supported, versions: v.versions, trustedRefs: v.trusted, openRefs: o.open, incompleteOpenRefs: o.incomplete });
                  return (
                    <tr key={v.id} data-testid="product-row">
                      <td data-label="Product">
                        <Link href={`/admin/variants/${v.id}`} className={styles.rowTitleLink} data-testid="variant-link">{v.brand} {v.product}</Link>
                        <span className={styles.cellSub}>{v.name === "Standard" ? v.net_content : `${v.name} · ${v.net_content}`}</span>
                      </td>
                      <td data-label="Manufacturer">{v.manufacturer}</td>
                      <td data-label="Market">{v.region ?? "—"}</td>
                      <td data-label="Trusted reference">{v.trusted > 0 ? "Yes" : o.open > 0 ? "Pending" : "None"}</td>
                      <td data-label="Scanning"><StatusBadge label={v.is_supported ? "Enabled" : "Disabled"} tone={v.is_supported ? "good" : "neutral"} testId="product-scanning" /></td>
                      <td data-label="Status"><StatusBadge label={ready.label} tone={ready.tone} testId="product-status" /></td>
                      <td className={styles.cellAction}>
                        <span className={styles.rowActions}>
                          <Link href={`/admin/variants/${v.id}`} className={styles.btnGhost}>Open</Link>
                          {staff.isAdmin && (
                            <form action={setVariantSupported}>
                              <input type="hidden" name="id" value={v.id} /><input type="hidden" name="supported" value={String(!v.is_supported)} /><input type="hidden" name="back" value="/admin/catalogue" />
                              <PendingButton className={styles.btnLink} data-testid="product-toggle-scanning">{v.is_supported ? "Disable" : "Enable"}</PendingButton>
                            </form>
                          )}
                          {staff.isAdmin && <DeleteProductButton variantId={v.id} name={`${v.brand} ${v.product}`} />}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {data.manufacturers.length > 0 && (
        <Section title="Manufacturers">
          <TechnicalDetails summary={`Show manufacturers (${data.manufacturers.length})`}>
            <ul className={styles.rows}>
              {data.manufacturers.map((m) => (
                <li key={m.id} className={styles.rowCompact} data-testid="manufacturer-row">
                  <span><strong className={styles.rowTitle}>{m.name}</strong><span className={styles.muted}> · {m.products} {m.products === 1 ? "product" : "products"}</span></span>
                  <span className={styles.inline}>
                    <StatusBadge label={m.is_verified ? "Verified manufacturer" : "Not verified"} tone={m.is_verified ? "good" : "neutral"} />
                    {staff.isAdmin && <form action={setManufacturerVerified}><input type="hidden" name="id" value={m.id} /><input type="hidden" name="verified" value={String(!m.is_verified)} /><PendingButton className={styles.btnGhost}>{m.is_verified ? "Remove verification" : "Mark verified"}</PendingButton></form>}
                  </span>
                </li>
              ))}
            </ul>
          </TechnicalDetails>
        </Section>
      )}
    </>
  );
}
