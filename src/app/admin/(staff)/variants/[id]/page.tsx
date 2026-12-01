import Link from "next/link";
import { PendingButton } from "@/app/admin/PendingButton";
import { notFound } from "next/navigation";
import { requireStaff } from "@/lib/server/admin";
import { asUser } from "@/lib/server/db";
import { UUID_RE } from "@/lib/server/http";
import { CATEGORY_LABEL, day, isTrustedSource, label, SOURCE_NOT_RECORDED, sourceText, productReadiness, referenceCompleteness, REFERENCE_STATUS, status, VERSION_STATE_LABEL } from "@/lib/admin/presentation";
import { provenanceLabel, REFERENCE_VIEWS, uploadField } from "@/lib/references/intake";
import { formatPackDate, type DatePrecision } from "@/lib/references/dates";
import { addExpectedFeature, addIdentifier, addReferencePhotos, addUpdatedVersion, createReference, setVariantSupported, updatePackagingVersionState, updateProduct } from "../../../actions";
import { ProductNameFields } from "../../../ProductNameFields";
import { imgUrl } from "../../../ui";
import { StatusBadge, TechnicalDetails } from "../../../components";
import { Flash, type SP } from "../../../Flash";
import { PhotoSlot } from "../../../PhotoSlot";
import { ReferenceFields } from "../../../ReferenceFields";
import { ReferenceMedia, type RefAsset, type RefProvenance } from "../../../ReferenceMedia";
import { ReviewControls } from "../../../ReviewControls";
import { ConsistencyPanel } from "../../../ConsistencyPanel";
import { consistencyFor, correctionsFor } from "@/lib/server/reference-ai";
import { adminAiStatus } from "@/lib/server/ai-guard";
import type { ConsistencyReport, CorrectableField, Correction } from "@/lib/references/consistency";
import { SubmitButton, UploadForm } from "../../../UploadForm";
import styles from "../../../admin.module.css";

const STATES = ["current", "previous_in_circulation", "retired", "pending_unknown"];
const OPEN = new Set(["pending", "reviewed"]);
type Version = { id: string; label: string; state: string; valid_from: Date | null; created_at: Date };
type Ref = {
  id: string; status: string; packaging_version_id: string; source_type: string; source_name: string; batch_lot: string | null; manufactured_on: Date | null;
  expires_on: Date | null; verification_method: string | null; verified_at: Date | null; assets: RefAsset[]; provenance: RefProvenance[];
  made_precision: DatePrecision | null; expiry_precision: DatePrecision | null;
};

/** The version shown as "current": the newest Current one, otherwise the newest version of any state. */
function currentVersion(versions: Version[]): Version | undefined {
  const byNewest = [...versions].sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at));
  return byNewest.find((v) => v.state === "current") ?? byNewest[0];
}

/** Open product (route /admin/variants/[id]): the product, its current packaging reference, then its packaging versions. */
export default async function ProductPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Awaited<SP> & { edit?: string; fix?: string }> }) {
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();
  const staff = await requireStaff();
  const d = await asUser(staff.userId, async (tx) => {
    const [variant] = await tx<{ brand: string; product: string; name: string; net_content: string; region: string | null; is_supported: boolean; category: string; manufacturer: string }[]>`
      select p.brand, p.name as product, v.name, v.net_content, v.region, v.is_supported, p.category::text as category, m.name as manufacturer
      from public.product_variants v join public.products p on p.id = v.product_id join public.manufacturers m on m.id = p.manufacturer_id where v.id = ${id}`;
    if (!variant) return null;
    return {
      variant,
      versions: await tx<Version[]>`
        select id, label, state::text as state, valid_from, created_at from public.packaging_versions where variant_id = ${id} order by created_at desc`,
      refs: await tx<Ref[]>`
        select r.id, r.status::text as status, r.packaging_version_id, s.source_type::text as source_type, s.name as source_name, r.batch_lot, r.manufactured_on, r.expires_on,
               r.verification_method, r.verified_at,
               (select f.value #>> '{}' from public.reference_feature_values f where f.reference_id = r.id and f.feature_key = 'manufactured_precision' order by f.created_at desc limit 1) as made_precision,
               (select f.value #>> '{}' from public.reference_feature_values f where f.reference_id = r.id and f.feature_key = 'expiry_precision' order by f.created_at desc limit 1) as expiry_precision,
               coalesce((select json_agg(json_build_object('path', a.storage_path, 'view', a.view) order by a.created_at) from public.reference_assets a where a.reference_id = r.id), '[]') as assets,
               coalesce((select json_agg(json_build_object('path', e.storage_path, 'kind', e.kind) order by e.created_at) from public.reference_provenance_assets e where e.reference_id = r.id), '[]') as provenance
        from public.genuine_references r join public.packaging_versions pv on pv.id = r.packaging_version_id join public.reference_sources s on s.id = r.source_id
        where pv.variant_id = ${id} order by r.created_at desc`,
      identifiers: await tx<{ kind: string; value: string }[]>`select kind, value from public.product_identifiers where variant_id = ${id}`,
      features: await tx<{ feature_key: string; value: unknown; label: string | null }[]>`
        select f.feature_key, f.value, pv.label from public.expected_features f left join public.packaging_versions pv on pv.id = f.packaging_version_id where f.variant_id = ${id} order by f.feature_key`
    };
  });
  if (!d) notFound();
  // Photo check for references awaiting approval (stored AI reading vs the CURRENT details; reads no new AI request).
  // Only needed when something awaits approval; started now so it runs alongside the photo-check reads.
  const aiStatus = d.refs.some((x) => OPEN.has(x.status)) ? adminAiStatus().catch(() => ({ state: "unavailable" as const })) : Promise.resolve({ state: "available" as const });
  const checks = new Map<string, { report: ConsistencyReport | null; stale: boolean; checked: boolean }>();
  await asUser(staff.userId, async (tx) => {
    // All references at once (queries pipeline on the one connection) instead of one after another.
    await Promise.all(d.refs.filter((x) => OPEN.has(x.status)).map(async (r) => {
      const c = await consistencyFor(tx, r.id);
      checks.set(r.id, { report: c.report, stale: c.stale, checked: !!c.check });
    }));
  });
  const aiAvailable = (await aiStatus).state === "available";
  const sp = await searchParams;
  const back = `/admin/variants/${id}`;
  const editing = staff.isAdmin && sp.edit === "1";
  // "Correct the product details": pre-fill the edit form from the stored photo reading of one of THIS product's
  // references (no AI request, nothing saved until the administrator saves the form).
  const fixId = editing && typeof sp.fix === "string" && d.refs.some((r) => r.id === sp.fix) ? sp.fix : null;
  const fix = fixId ? await asUser(staff.userId, (tx) => correctionsFor(tx, fixId)) : null;
  const v = d.variant;

  const openRefs = d.refs.filter((r) => OPEN.has(r.status));
  const ready = productReadiness({
    isSupported: v.is_supported, versions: d.versions.length, trustedRefs: d.refs.filter((r) => r.status === "verified").length,
    openRefs: openRefs.length, incompleteOpenRefs: openRefs.filter((r) => !referenceCompleteness(r.assets.map((a) => a.view)).complete).length
  });
  const current = currentVersion(d.versions);
  const currentRefs = current ? d.refs.filter((r) => r.packaging_version_id === current.id && (OPEN.has(r.status) || r.status === "verified")) : [];
  const refsByVersion = (vid: string) => d.refs.filter((r) => r.packaging_version_id === vid);

  return (
    <>
      <p className={styles.muted}><Link href="/admin/catalogue" className={styles.textLink}>← Products</Link></p>
      <header className={styles.productHead}>
        <div>
          <h1 className={styles.h1}>{v.brand} {v.product}</h1>
          <p className={styles.intro}>{v.name === "Standard" ? v.net_content : `${v.name} · ${v.net_content}`} · {v.manufacturer}{v.region ? ` · ${v.region}` : ""} · {label(CATEGORY_LABEL, v.category)}</p>
        </div>
        <div className={styles.inline}>
          <StatusBadge label={ready.label} tone={ready.tone} testId="product-status" />
          {staff.isAdmin && (
            <form action={setVariantSupported}><input type="hidden" name="id" value={id} /><input type="hidden" name="supported" value={String(!v.is_supported)} />
              <PendingButton className={styles.btnGhost} data-testid="toggle-scanning">{v.is_supported ? "Disable scanning" : "Enable scanning"}</PendingButton></form>
          )}
          {staff.isAdmin && !editing && <Link href={`${back}?edit=1`} className={styles.btn} data-testid="edit-product">Edit product</Link>}
        </div>
      </header>
      <Flash sp={sp} />

      {editing && <EditProduct variantId={id} v={v} r={currentRefs[0]} fix={fix} />}

      <section className={styles.panel} aria-label="Current packaging reference" data-testid="current-reference">
        <div className={styles.sectionHead}>
          <div>
            <h2 className={styles.h2}>Current packaging reference</h2>
            {current && <p className={styles.muted}>{current.label} · {label(VERSION_STATE_LABEL, current.state)}</p>}
          </div>
        </div>
        {!current && <p className={styles.muted}>No packaging yet.</p>}
        {current && currentRefs.length === 0 && (
          <details className={styles.continue} open>
            <summary className={styles.btnGhost}>Add reference photos</summary>
            <UploadForm action={createReference} className={styles.simpleForm} testId="reference-intake">
              <input type="hidden" name="variantId" value={id} /><input type="hidden" name="packagingVersionId" value={current.id} />
              <input type="hidden" name="region" value={v.region ?? ""} />
              <ReferenceFields />
              <div className={styles.formFoot}><SubmitButton className={styles.btn} testId="ref-add">Save reference</SubmitButton><span className={styles.hint}>Saved as Pending until you verify it.</span></div>
            </UploadForm>
          </details>
        )}
        <ul className={styles.refList}>
          {currentRefs.map((r) => <ReferenceCard key={r.id} r={r} back={back} check={checks.get(r.id)} aiAvailable={aiAvailable} isAdmin={staff.isAdmin} />)}
        </ul>
      </section>

      <section className={styles.panel} aria-label="Packaging versions" data-testid="packaging-versions">
        <div className={styles.sectionHead}>
          <div>
            <h2 className={styles.h2}>Packaging versions</h2>
          </div>
        </div>
        {d.versions.length > 0 && (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Version</th><th>Status</th><th>Since</th><th>Trusted reference</th>{staff.isAdmin && <th><span className={styles.srOnly}>Change status</span></th>}</tr></thead>
              <tbody>
                {d.versions.map((pv) => {
                  const refs = refsByVersion(pv.id);
                  const trusted = refs.some((r) => r.status === "verified");
                  return (
                    <tr key={pv.id} data-testid="version-row">
                      <td data-label="Version">{pv.label}</td>
                      <td data-label="Status"><StatusBadge label={label(VERSION_STATE_LABEL, pv.state)} tone={pv.state === "current" ? "good" : pv.state === "previous_in_circulation" ? "info" : "neutral"} /></td>
                      <td data-label="Since">{pv.valid_from ? day(pv.valid_from) : day(pv.created_at)}</td>
                      <td data-label="Trusted reference">{trusted ? "Yes" : refs.some((r) => OPEN.has(r.status)) ? "Pending" : "None"}</td>
                      {staff.isAdmin && (
                        <td className={styles.cellAction}>
                          <form action={updatePackagingVersionState} className={styles.inline}><input type="hidden" name="id" value={pv.id} /><input type="hidden" name="variantId" value={id} />
                            <select name="state" defaultValue={pv.state} className={styles.select} aria-label={`Status of ${pv.label}`}>{STATES.map((s) => <option key={s} value={s}>{label(VERSION_STATE_LABEL, s)}</option>)}</select>
                            <PendingButton className={styles.btnGhost}>Update</PendingButton></form>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {staff.isAdmin && (
          <details className={styles.addFlow} data-testid="add-version">
            <summary className={styles.btn}>{d.versions.length ? "+ Add updated version" : "+ Add packaging"}</summary>
            <UploadForm action={addUpdatedVersion} className={styles.simpleForm} testId="add-version-form">
              <input type="hidden" name="variantId" value={id} />
              <fieldset className={styles.formBlock}>
                <legend>Version</legend>
                <div className={styles.form}>
                  <label className={styles.field}>Version name<input name="versionLabel" className={styles.input} required maxLength={120} placeholder={d.versions.length ? "2027 redesign" : "Current design"} data-testid="upd-version-label" /></label>
                  <label className={styles.field}>In shops since · optional<input name="validFrom" type="date" className={styles.input} /></label>
                </div>
                {d.versions.length > 0 && <p className={styles.hint}>The current version stays recognised as previous packaging.</p>}
              </fieldset>
              <ReferenceFields idPrefix="upd-" />
              <div className={styles.formFoot}><SubmitButton className={styles.btn} testId="upd-save">Save version</SubmitButton><span className={styles.hint}>Saved as Pending until you verify it.</span></div>
            </UploadForm>
          </details>
        )}
      </section>

      <TechnicalDetails summary="Barcode numbers and expected features">
        <p className={styles.muted}>{d.identifiers.map((i) => `${i.kind.toUpperCase()} ${i.value}`).join(" · ") || "No barcode numbers yet."}</p>
        {staff.isAdmin && (
          <form action={addIdentifier} className={styles.form}>
            <input type="hidden" name="variantId" value={id} />
            <label className={styles.field}>Kind<select name="kind" className={styles.select}>{["gtin", "ean13", "ean8", "upc", "other"].map((k) => <option key={k} value={k}>{k.toUpperCase()}</option>)}</select></label>
            <label className={styles.field}>Value<input name="value" className={styles.input} required /></label>
            <PendingButton className={styles.btnGhost}>Add barcode number</PendingButton>
          </form>
        )}
        {d.features.length > 0 && (
          <table className={styles.table}><thead><tr><th>Feature</th><th>Applies to</th><th>Expected value</th></tr></thead>
            <tbody>{d.features.map((f, i) => <tr key={i}><td>{f.feature_key}</td><td>{f.label ?? "All versions"}</td><td className={styles.muted}>{JSON.stringify(f.value)}</td></tr>)}</tbody></table>
        )}
        <form action={addExpectedFeature} className={styles.form}>
          <input type="hidden" name="variantId" value={id} />
          <label className={styles.field}>Feature key<input name="key" className={styles.input} required placeholder="manufacturer_address" pattern="[a-z_]{2,48}" /></label>
          <label className={styles.field}>Applies to<select name="packagingVersionId" className={styles.select}><option value="">All versions</option>{d.versions.map((pv) => <option key={pv.id} value={pv.id}>{pv.label}</option>)}</select></label>
          <label className={styles.field}>Value (text or JSON)<input name="value" className={styles.input} required /></label>
          <PendingButton className={styles.btnGhost}>Add feature</PendingButton>
        </form>
      </TechnicalDetails>
    </>
  );
}

/** One reference: labelled photos, batch / expiry, source, proof-of-purchase status, verification status and actions. */
function ReferenceCard({ r, back, check, aiAvailable, isAdmin }: { r: Ref; back: string; check?: { report: ConsistencyReport | null; stale: boolean; checked: boolean }; aiAvailable: boolean; isAdmin: boolean }) {
  const comp = referenceCompleteness(r.assets.map((a) => a.view));
  const open = OPEN.has(r.status);
  const have = new Set(r.assets.map((a) => a.view));
  const missing = REFERENCE_VIEWS.filter((x) => !have.has(x.view));
  const missingRequired = missing.filter((x) => x.required);
  return (
    <li className={styles.refCard} data-testid="reference-row">
      <div className={styles.cardHead}>
        <StatusBadge {...status(REFERENCE_STATUS, r.status)} testId="reference-status" />
        <span className={styles.hint}>{comp.captured} of {comp.total} photos</span>
      </div>
      <ReferenceMedia assets={r.assets} provenance={r.provenance} />
      <dl className={styles.facts}>
        <div><dt>Batch / lot</dt><dd data-testid="reference-batch">{r.batch_lot ?? "—"}</dd></div>
        <div><dt>Expiry</dt><dd data-testid="reference-dates">{r.expires_on ? formatPackDate(r.expires_on, r.expiry_precision ?? "day") : "—"}{r.manufactured_on ? ` · made ${formatPackDate(r.manufactured_on, r.made_precision ?? "day")}` : ""}</dd></div>
        <div><dt>Source</dt><dd>{sourceText(r.source_name, r.source_type)}</dd></div>
        <div><dt>Proof of purchase</dt><dd>{r.provenance.length ? `On file · ${r.provenance.map((p) => provenanceLabel(p.kind)).join(", ")}` : "None"}</dd></div>
        {r.verification_method && <div><dt>Verified</dt><dd>{r.verification_method}{r.verified_at ? ` · ${day(r.verified_at)}` : ""}</dd></div>}
      </dl>
      {open && missingRequired.length > 0 && <p className={styles.warnText} data-testid="missing-required">Missing required: {missingRequired.map((x) => x.label).join(", ")}</p>}
      {open && missing.length > 0 && (
        <details className={styles.continue} open={missingRequired.length > 0}>
          <summary className={styles.btnGhost}>{missingRequired.length ? "Continue reference" : "Add optional photos"}</summary>
          <UploadForm action={addReferencePhotos} className={styles.formStack} testId="continue-form">
            <input type="hidden" name="id" value={r.id} /><input type="hidden" name="back" value={back} />
            <div className={styles.slots}>
              {missing.map((x) => (
                <PhotoSlot key={x.view} field={uploadField(x.view)} use="reference" view={x.view} label={x.label} hint={x.required ? "Needed to verify" : undefined} testId={`continue-photo-${x.view}`} />
              ))}
            </div>
            <SubmitButton className={styles.btn} testId="continue-save">Add photos</SubmitButton>
          </UploadForm>
        </details>
      )}
      {open && check && (
        <ConsistencyPanel referenceId={r.id} back={back} editHref={`${back}?edit=1&fix=${r.id}`} report={check.report} stale={check.stale} checked={check.checked} isAdmin={isAdmin} aiAvailable={aiAvailable} />
      )}
      {open && (
        <div className={styles.cardFoot}>
          <ReviewControls id={r.id} back={back} status={r.status} missingRequired={comp.missingRequired} sourceTrusted={isTrustedSource(r.source_type)}
            consistency={!check || !check.checked || check.stale ? (aiAvailable ? "needs_check" : "manual") : check.report?.blocked ? "blocked" : "ok"} />
        </div>
      )}
    </li>
  );
}


/** Edit product: the Add product form, prefilled. Photos already attached are kept unless replaced in their slot. */
function EditProduct({ variantId, v, r, fix }: {
  variantId: string;
  v: { brand: string; product: string; name: string; net_content: string; region: string | null; category: string; manufacturer: string };
  r?: Ref;
  fix?: { state: "none" | "stale" | "ready"; corrections: Correction[] } | null;
}) {
  const fixed = new Map((fix?.state === "ready" ? fix.corrections : []).map((c) => [c.field, c]));
  const val = (f: CorrectableField, current: string) => fixed.get(f)?.value ?? current;
  const was = (f: CorrectableField) => fixed.has(f) ? <span className={styles.corrected} data-testid={`corrected-${f}`}>Corrected from photos{fixed.get(f)?.was ? ` (was ${fixed.get(f)?.was})` : ""}</span> : null;
  const photos: Record<string, string> = {};
  for (const a of r?.assets ?? []) if (a.view && !photos[a.view]) photos[a.view] = imgUrl("reference-assets", a.path);
  const proof = r?.provenance[0] ? imgUrl("reference-provenance", r.provenance[0].path) : null;
  const notRecorded = r?.source_type === "other" && r.source_name === SOURCE_NOT_RECORDED;
  return (
    <section className={styles.panel} aria-label="Edit product" data-testid="edit-product-form">
      <div className={styles.sectionHead}><h2 className={styles.h2}>Edit product</h2></div>
      {fix && (
        <p className={fix.state === "ready" && fixed.size ? styles.correctedNote : styles.hint} role="status" data-testid="correction-note">
          {fix.state === "stale" ? "The photos changed since they were read — check them again to get corrections."
            : fix.state === "none" ? "These photos haven't been read yet — check them first to get corrections."
            : fixed.size ? `Updated from the photos: ${[...fixed.values()].map((c) => c.label).join(", ")}. Review, then save — nothing is saved yet.`
            : "The photo reading has no clear correction for the editable details. Check the photos yourself."}
        </p>
      )}
      <UploadForm action={updateProduct} className={styles.formStack} testId="edit-form">
        <input type="hidden" name="variantId" value={variantId} />
        {r && <input type="hidden" name="refId" value={r.id} />}
        <fieldset className={styles.formBlock}>
          <legend>Product</legend>
          <div className={styles.form}>
            <ProductNameFields defaultName={val("productName", `${v.brand} ${v.product} ${v.net_content}`)} defaultBrand={val("brand", v.brand)} defaultSize={val("size", v.net_content)}
              marks={{ name: was("productName"), brand: was("brand"), size: was("size") }} />
            <label className={styles.field}>Category
              <select name="category" className={styles.select} required defaultValue={v.category} data-testid="edit-category">
                {Object.keys(CATEGORY_LABEL).map((c) => <option key={c} value={c}>{label(CATEGORY_LABEL, c)}</option>)}
              </select></label>
            <label className={styles.field}>Manufacturer{was("manufacturer")}
              <input name="manufacturer" type="text" className={styles.input} required minLength={2} maxLength={160} autoComplete="off" placeholder="Enter manufacturer" defaultValue={val("manufacturer", v.manufacturer)} data-testid="edit-manufacturer" data-corrected={fixed.has("manufacturer") || undefined} /></label>
            <label className={styles.field}>Market · optional<input name="market" className={styles.input} maxLength={60} defaultValue={v.region ?? ""} data-testid="edit-market" /></label>
            <label className={styles.field}>Variant / flavour · optional{was("variantName") ?? <span className={styles.hint}>Changing it reopens trusted references</span>}
              <input name="variantName" className={styles.input} maxLength={80} defaultValue={val("variantName", v.name === "Standard" ? "" : v.name)} data-testid="edit-variant" data-corrected={fixed.has("variantName") || undefined} /></label>
          </div>
        </fieldset>
        {r && (
          <>
            {r.status === "verified" && <p className={styles.hint}>Photo or source changes create a new reference to verify.</p>}
            <ReferenceFields idPrefix="edit-" defaults={{
              batchLot: r.batch_lot, manufacturedOn: formatPackDate(r.manufactured_on, r.made_precision ?? "day"), expiresOn: formatPackDate(r.expires_on, r.expiry_precision ?? "day"),
              sourceName: notRecorded ? "" : r.source_name, sourceType: notRecorded ? "" : r.source_type, photos, proof
            }} />
          </>
        )}
        <div className={styles.formFoot}>
          <SubmitButton className={styles.btn} testId="edit-save">Save changes</SubmitButton>
          <Link href={`/admin/variants/${variantId}`} className={styles.textLink} data-testid="edit-cancel">Cancel</Link>
        </div>
      </UploadForm>
    </section>
  );
}
