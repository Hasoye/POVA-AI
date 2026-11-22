import { notFound } from "next/navigation";
import { requireStaff } from "@/lib/server/admin";
import { asUser } from "@/lib/server/db";
import { UUID_RE } from "@/lib/server/http";
import { addExpectedFeature, addIdentifier, createPackagingVersion, createReference, setVariantSupported, updatePackagingVersionState } from "../../../actions";
import { ReviewControls } from "../../../ReviewControls";
import { Flash, type SP } from "../../../Flash";
import { Badge, fmt, imgUrl } from "../../../ui";
import styles from "../../../admin.module.css";

const STATES = ["current", "previous_in_circulation", "retired", "pending_unknown"];
const SOURCES = ["manufacturer", "manufacturer_security", "internal_verified", "official_brand", "authorized_distributor", "product_database", "social_media", "user_submission", "other"];

/** Variant workspace: packaging versions (PRD §16), identifiers, structured features (§17), references + provenance (§12, §15, §42). */
export default async function VariantPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();
  const staff = await requireStaff();
  const d = await asUser(staff.userId, async (tx) => {
    const [variant] = await tx<{ id: string; brand: string; product: string; name: string; net_content: string; is_supported: boolean; category: string }[]>`
      select v.id, p.brand, p.name as product, v.name, v.net_content, v.is_supported, p.category::text as category
      from public.product_variants v join public.products p on p.id = v.product_id where v.id = ${id}`;
    if (!variant) return null;
    return {
      variant,
      versions: await tx<{ id: string; label: string; state: string; region: string | null; valid_from: Date | null; valid_to: Date | null; last_reviewed_at: Date | null }[]>`
        select id, label, state::text as state, region, valid_from, valid_to, last_reviewed_at from public.packaging_versions where variant_id = ${id} order by valid_from desc nulls last`,
      identifiers: await tx<{ kind: string; value: string }[]>`select kind, value from public.product_identifiers where variant_id = ${id}`,
      features: await tx<{ feature_key: string; value: unknown; label: string | null }[]>`
        select f.feature_key, f.value, pv.label from public.expected_features f left join public.packaging_versions pv on pv.id = f.packaging_version_id where f.variant_id = ${id} order by f.feature_key`,
      refs: await tx<{ id: string; status: string; version: string; source_type: string; source_name: string; url: string | null; acquisition_method: string | null; acquired_at: Date | null; verification_method: string | null; verified_at: Date | null; created_at: Date; assets: string[] }[]>`
        select r.id, r.status::text as status, pv.label as version, s.source_type::text as source_type, s.name as source_name, s.url, r.acquisition_method, r.acquired_at,
               r.verification_method, r.verified_at, r.created_at,
               coalesce((select array_agg(a.storage_path order by a.created_at) from public.reference_assets a where a.reference_id = r.id), '{}') as assets
        from public.genuine_references r join public.packaging_versions pv on pv.id = r.packaging_version_id join public.reference_sources s on s.id = r.source_id
        where pv.variant_id = ${id} order by r.created_at desc`
    };
  });
  if (!d) notFound();
  const sp = await searchParams;
  const back = `/admin/variants/${id}`;
  return (
    <>
      <h1 className={styles.h1}>{d.variant.brand} {d.variant.product} · {d.variant.name} · {d.variant.net_content}</h1>
      <Flash sp={sp} />
      <div className={styles.inline}>
        {d.variant.is_supported ? <Badge v="verified" /> : <span className={styles.badge}>not supported for scanning</span>}
        <span className={styles.badge}>{d.variant.category}</span>
        {staff.isAdmin && <form action={setVariantSupported}><input type="hidden" name="id" value={id} /><input type="hidden" name="supported" value={String(!d.variant.is_supported)} /><button className={styles.btnGhost}>{d.variant.is_supported ? "Stop supporting" : "Mark supported"}</button></form>}
      </div>

      <section className={styles.panel}>
        <h2 className={styles.h2}>Packaging versions</h2>
        <p className={styles.muted}>A legitimate redesign or an older version still in circulation must never be flagged as counterfeit.</p>
        <table className={styles.table}><thead><tr><th>Label</th><th>State</th><th>Region</th><th>Valid</th><th>Last reviewed</th><th /></tr></thead>
          <tbody>{d.versions.map((v) => (
            <tr key={v.id}><td>{v.label}</td><td><Badge v={v.state} /></td><td>{v.region ?? "—"}</td>
              <td>{v.valid_from ? new Date(v.valid_from).toISOString().slice(0, 10) : "?"} → {v.valid_to ? new Date(v.valid_to).toISOString().slice(0, 10) : "now"}</td><td>{fmt(v.last_reviewed_at)}</td>
              <td>{staff.isAdmin && <form action={updatePackagingVersionState} className={styles.inline}><input type="hidden" name="id" value={v.id} /><input type="hidden" name="variantId" value={id} />
                <select name="state" defaultValue={v.state} className={styles.select}>{STATES.map((s) => <option key={s}>{s}</option>)}</select><button className={styles.btnGhost}>Update</button></form>}</td></tr>))}</tbody></table>
        {staff.isAdmin && (
          <form action={createPackagingVersion} className={styles.form} style={{ marginTop: 16 }}>
            <input type="hidden" name="variantId" value={id} />
            <label className={styles.field}>Label<input name="label" className={styles.input} required placeholder="2027 design" /></label>
            <label className={styles.field}>State<select name="state" className={styles.select}>{STATES.map((s) => <option key={s}>{s}</option>)}</select></label>
            <label className={styles.field}>Region<input name="region" className={styles.input} placeholder="NG" /></label>
            <label className={styles.field}>Valid from<input name="validFrom" type="date" className={styles.input} /></label>
            <label className={styles.field}>Valid to<input name="validTo" type="date" className={styles.input} /></label>
            <button className={styles.btn}>Add version</button>
          </form>
        )}
      </section>

      <section className={styles.panel}>
        <h2 className={styles.h2}>Trusted genuine references</h2>
        <p className={styles.muted}>New references start as Pending. Only a reviewer can verify one, and social-media or user images can&rsquo;t be verified under that source: re-record them as internally verified after physical verification.</p>
        <table className={styles.table}><thead><tr><th>Images</th><th>Version</th><th>Source (tier)</th><th>Provenance</th><th>Status</th><th>Review</th></tr></thead>
          <tbody>{d.refs.map((r) => (
            <tr key={r.id} data-testid="reference-row">
              <td><div className={styles.thumbs}>{r.assets.map((a) => <img key={a} src={imgUrl("reference-assets", a)} alt="Reference" />)}</div></td>
              <td>{r.version}</td><td>{r.source_type}<br /><span className={styles.muted}>{r.source_name}</span></td>
              <td className={styles.muted}>{r.acquisition_method ?? "—"}{r.acquired_at ? ` · acquired ${new Date(r.acquired_at).toISOString().slice(0, 10)}` : ""}{r.url ? <><br />{r.url}</> : null}{r.verification_method ? <><br />Verified: {r.verification_method} ({fmt(r.verified_at)})</> : null}</td>
              <td><Badge v={r.status} /></td>
              <td><ReviewControls id={r.id} back={back} status={r.status} /></td>
            </tr>))}</tbody></table>
        <h2 className={styles.h2} style={{ marginTop: 20 }}>Add reference</h2>
        <form action={createReference} className={styles.form} encType="multipart/form-data">
          <input type="hidden" name="variantId" value={id} />
          <label className={styles.field}>Packaging version<select name="packagingVersionId" className={styles.select} required>{d.versions.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}</select></label>
          <label className={styles.field}>Source type<select name="sourceType" className={styles.select}>{SOURCES.map((s) => <option key={s}>{s}</option>)}</select></label>
          <label className={styles.field}>Source name<input name="sourceName" className={styles.input} required placeholder="Who supplied it" data-testid="ref-source-name" /></label>
          <label className={styles.field}>Source URL<input name="sourceUrl" type="url" className={styles.input} /></label>
          <label className={styles.field}>Acquisition method<input name="acquisitionMethod" className={styles.input} placeholder="Bought from authorised distributor, Ikeja" /></label>
          <label className={styles.field}>Acquired on<input name="acquiredAt" type="date" className={styles.input} /></label>
          <label className={styles.field}>Region<input name="region" className={styles.input} /></label>
          <label className={styles.field}>Images<input name="images" type="file" accept="image/jpeg,image/png,image/webp" multiple className={styles.input} data-testid="ref-images" /></label>
          <label className={styles.field}>Notes<input name="notes" className={styles.input} /></label>
          <button className={styles.btn} data-testid="ref-add">Add reference</button>
        </form>
      </section>

      <section className={styles.panel}>
        <h2 className={styles.h2}>Identifiers & structured features</h2>
        <p className={styles.muted}>{d.identifiers.map((i) => `${i.kind.toUpperCase()} ${i.value}`).join(" · ") || "No identifiers yet."}</p>
        {staff.isAdmin && (
          <form action={addIdentifier} className={styles.form} style={{ marginTop: 10 }}>
            <input type="hidden" name="variantId" value={id} />
            <label className={styles.field}>Kind<select name="kind" className={styles.select}>{["gtin", "ean13", "ean8", "upc", "other"].map((k) => <option key={k}>{k}</option>)}</select></label>
            <label className={styles.field}>Value<input name="value" className={styles.input} required /></label>
            <button className={styles.btn}>Add identifier</button>
          </form>
        )}
        <table className={styles.table} style={{ marginTop: 16 }}><thead><tr><th>Feature</th><th>Applies to</th><th>Expected value</th></tr></thead>
          <tbody>{d.features.map((f, i) => <tr key={i}><td>{f.feature_key}</td><td>{f.label ?? "All versions"}</td><td className={styles.muted}>{JSON.stringify(f.value)}</td></tr>)}</tbody></table>
        <form action={addExpectedFeature} className={styles.form} style={{ marginTop: 10 }}>
          <input type="hidden" name="variantId" value={id} />
          <label className={styles.field}>Feature key<input name="key" className={styles.input} required placeholder="manufacturer_address" pattern="[a-z_]{2,48}" /></label>
          <label className={styles.field}>Applies to<select name="packagingVersionId" className={styles.select}><option value="">All versions</option>{d.versions.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}</select></label>
          <label className={styles.field}>Value (text or JSON)<input name="value" className={styles.input} required /></label>
          <button className={styles.btn}>Add feature</button>
        </form>
      </section>
    </>
  );
}

