import Link from "next/link";
import { requireStaff } from "@/lib/server/admin";
import { asUser } from "@/lib/server/db";
import { day, isTrustedSource, sourceText, referenceCompleteness, REFERENCE_STATUS, status } from "@/lib/admin/presentation";
import { REFERENCE_VIEWS, uploadField } from "@/lib/references/intake";
import { addReferencePhotos } from "../../actions";
import { EmptyState, PageHeader, StatusBadge } from "../../components";
import { Flash } from "../../Flash";
import { ReferenceMedia, type RefAsset, type RefProvenance } from "../../ReferenceMedia";
import { ReviewControls } from "../../ReviewControls";
import { PhotoSlot } from "../../PhotoSlot";
import { SubmitButton, UploadForm } from "../../UploadForm";
import styles from "../../admin.module.css";

const TABS = [
  { key: "attention", label: "Needs attention", statuses: ["pending", "reviewed"] },
  { key: "trusted", label: "Trusted", statuses: ["verified"] },
  { key: "archived", label: "Archived", statuses: ["archived", "rejected"] }
] as const;

/**
 * Trusted References (route /admin/references): genuine-product references used for future comparisons.
 * This is not customer scan review. Nothing becomes trusted automatically; the one-staff MVP may verify its own captures.
 */
export default async function References({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; tab?: string }> }) {
  const staff = await requireStaff();
  const sp = await searchParams;
  const tab = TABS.find((t) => t.key === sp.tab) ?? TABS[0];
  const d = await asUser(staff.userId, async (tx) => ({
    counts: await tx<{ status: string; n: number }[]>`select status::text as status, count(*)::int as n from public.genuine_references group by 1`,
    refs: await tx<{ id: string; status: string; product: string; variant: string; region: string | null; variant_id: string; version: string; source_type: string; source_name: string; batch_lot: string | null; expires_on: Date | null; created_at: Date; verified_at: Date | null; verification_method: string | null; assets: RefAsset[]; provenance: RefProvenance[] }[]>`
      select r.id, r.status::text as status, p.brand || ' ' || p.name as product, v.name || ' · ' || v.net_content as variant, coalesce(v.region, pv.region) as region, v.id as variant_id, pv.label as version,
             s.source_type::text as source_type, s.name as source_name, r.batch_lot, r.expires_on, r.created_at, r.verified_at, r.verification_method,
             coalesce((select json_agg(json_build_object('path', a.storage_path, 'view', a.view) order by a.created_at) from public.reference_assets a where a.reference_id = r.id), '[]') as assets,
             coalesce((select json_agg(json_build_object('path', e.storage_path, 'kind', e.kind) order by e.created_at) from public.reference_provenance_assets e where e.reference_id = r.id), '[]') as provenance
      from public.genuine_references r join public.packaging_versions pv on pv.id = r.packaging_version_id
      join public.product_variants v on v.id = pv.variant_id join public.products p on p.id = v.product_id
      join public.reference_sources s on s.id = r.source_id
      where r.status::text = any(${[...tab.statuses]}::text[])
      order by r.created_at desc`
  }));
  const count = (keys: readonly string[]) => d.counts.filter((c) => keys.includes(c.status)).reduce((a, c) => a + c.n, 0);
  const back = `/admin/references?tab=${tab.key}`;

  return (
    <>
      <PageHeader
        title="Trusted References"
        intro="Genuine product photos that customer scans are compared against."
        action={<Link href="/admin/catalogue" className={styles.btnGhost}>Capture a new reference from a product</Link>}
      />
      <Flash sp={sp} />
      <nav className={styles.tabs} aria-label="Reference status">
        {TABS.map((t) => (
          <Link key={t.key} href={`/admin/references?tab=${t.key}`} className={styles.tab} aria-current={t.key === tab.key ? "page" : undefined} data-testid={`ref-tab-${t.key}`}>
            {t.label} <span className={styles.tabCount}>{count(t.statuses)}</span>
          </Link>
        ))}
      </nav>

      <section className={styles.panel} aria-label={tab.label}>
        {d.refs.length === 0 ? (
          tab.key === "attention"
            ? <EmptyState title="No references need attention." />
            : tab.key === "trusted"
              ? <EmptyState title="No trusted references yet." />
              : <EmptyState title="Nothing archived." />
        ) : (
          <ul className={styles.cards}>
            {d.refs.map((r) => {
              const comp = referenceCompleteness(r.assets.map((a) => a.view));
              const st = status(REFERENCE_STATUS, r.status);
              const missing = REFERENCE_VIEWS.filter((v) => !r.assets.some((a) => a.view === v.view));
              const open = r.status === "pending" || r.status === "reviewed";
              return (
                <li key={r.id} className={styles.card} data-testid={open ? "pending-reference" : "reference-card"}>
                  <div className={styles.cardHead}>
                    <div>
                      <Link href={`/admin/variants/${r.variant_id}`} className={styles.rowTitleLink}>{r.product}</Link>
                      <p className={styles.muted}>{r.variant}{r.region ? ` · ${r.region}` : ""}</p>
                    </div>
                    <StatusBadge label={st.label} tone={st.tone} testId="reference-status" />
                  </div>
                  <dl className={styles.facts}>
                    <div><dt>Packaging version</dt><dd>{r.version}</dd></div>
                    <div><dt>Source</dt><dd>{sourceText(r.source_name, r.source_type)}</dd></div>
                    <div><dt>Batch</dt><dd>{r.batch_lot ?? "Not recorded"}{r.expires_on ? <span className={styles.muted}> · expires {day(r.expires_on)}</span> : null}</dd></div>
                    <div><dt>Photos</dt><dd data-testid="reference-completeness">{comp.captured} / {comp.total} product views captured{comp.missingRequired.length ? <span className={styles.warnText}> · Missing required: {comp.missingRequired.join(", ")}</span> : null}</dd></div>
                    <div><dt>Proof of purchase</dt><dd>{r.provenance.length ? "Attached · not used for product comparison" : "None attached"}</dd></div>
                    <div><dt>{r.status === "verified" ? "Verified" : "Captured"}</dt><dd>{r.status === "verified" ? `${day(r.verified_at)}${r.verification_method ? ` · ${r.verification_method}` : ""}` : day(r.created_at)}</dd></div>
                  </dl>
                  <ReferenceMedia assets={r.assets} provenance={r.provenance} />
                  {open && missing.length > 0 && (
                    <details className={styles.continue} open={!comp.complete}>
                      <summary className={styles.btnGhost}>{comp.complete ? "Add optional photos" : "Continue reference"}</summary>
                      <UploadForm action={addReferencePhotos} className={styles.formStack}>
                        <input type="hidden" name="id" value={r.id} /><input type="hidden" name="back" value={back} />
                        <div className={styles.slots}>
                          {missing.map((v) => (
                            <PhotoSlot key={v.view} field={uploadField(v.view)} use="reference" view={v.view} label={v.label} hint={v.required ? "Needed to verify" : undefined} />
                          ))}
                        </div>
                        <SubmitButton className={styles.btn}>Add photos</SubmitButton>
                      </UploadForm>
                    </details>
                  )}
                  {open && (
                    <div className={styles.cardFoot}>
                      <ReviewControls id={r.id} back={back} status={r.status} missingRequired={comp.missingRequired} sourceTrusted={isTrustedSource(r.source_type)} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
