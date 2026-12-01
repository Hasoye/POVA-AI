import { formatPackDate } from "@/lib/references/dates";
import type { ConsistencyReport } from "@/lib/references/consistency";
import { consistencyFor } from "@/lib/server/reference-ai";
import { adminAiStatus } from "@/lib/server/ai-guard";
import { ConsistencyPanel } from "../../ConsistencyPanel";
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
    refs: await tx<{ id: string; status: string; product: string; variant: string; region: string | null; variant_id: string; version: string; source_type: string; source_name: string; batch_lot: string | null; expires_on: Date | null; expiry_precision: "day" | "month" | null; created_at: Date; verified_at: Date | null; verification_method: string | null; assets: RefAsset[]; provenance: RefProvenance[] }[]>`
      select r.id, r.status::text as status, p.brand || ' ' || p.name as product, v.name || ' · ' || v.net_content as variant, coalesce(v.region, pv.region) as region, v.id as variant_id, pv.label as version,
             s.source_type::text as source_type, s.name as source_name, r.batch_lot, r.expires_on, r.created_at,
             (select f.value #>> '{}' from public.reference_feature_values f where f.reference_id = r.id and f.feature_key = 'expiry_precision' order by f.created_at desc limit 1) as expiry_precision, r.verified_at, r.verification_method,
             coalesce((select json_agg(json_build_object('path', a.storage_path, 'view', a.view) order by a.created_at) from public.reference_assets a where a.reference_id = r.id), '[]') as assets,
             coalesce((select json_agg(json_build_object('path', e.storage_path, 'kind', e.kind) order by e.created_at) from public.reference_provenance_assets e where e.reference_id = r.id), '[]') as provenance
      from public.genuine_references r join public.packaging_versions pv on pv.id = r.packaging_version_id
      join public.product_variants v on v.id = pv.variant_id join public.products p on p.id = v.product_id
      join public.reference_sources s on s.id = r.source_id
      where r.status::text = any(${[...tab.statuses]}::text[])
      order by r.created_at desc`
  }));
  // Same photo check as on the product page (stored readings vs current details; no new AI request here).
  // Only needed when something awaits approval; started now so it runs alongside the photo-check reads.
  const aiStatus = d.refs.some((x) => ["pending", "reviewed"].includes(x.status)) ? adminAiStatus().catch(() => ({ state: "unavailable" as const })) : Promise.resolve({ state: "available" as const });
  const checks = new Map<string, { report: ConsistencyReport | null; stale: boolean; checked: boolean }>();
  await asUser(staff.userId, async (tx) => {
    // All references at once (queries pipeline on the one connection) instead of one after another.
    await Promise.all(d.refs.filter((x) => ["pending", "reviewed"].includes(x.status)).map(async (r) => {
      const c = await consistencyFor(tx, r.id);
      checks.set(r.id, { report: c.report, stale: c.stale, checked: !!c.check });
    }));
  });
  const aiAvailable = (await aiStatus).state === "available";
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
                    <div><dt>Batch</dt><dd>{r.batch_lot ?? "Not recorded"}{r.expires_on ? <span className={styles.muted}> · expires {formatPackDate(r.expires_on, r.expiry_precision ?? "day")}</span> : null}</dd></div>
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
                  {open && checks.get(r.id) && (() => {
                    const c = checks.get(r.id) as { report: ConsistencyReport | null; stale: boolean; checked: boolean };
                    return <ConsistencyPanel referenceId={r.id} back={back} editHref={`/admin/variants/${r.variant_id}?edit=1&fix=${r.id}`} report={c.report} stale={c.stale} checked={c.checked} isAdmin={staff.isAdmin} aiAvailable={aiAvailable} />;
                  })()}
                  {open && (
                    <div className={styles.cardFoot}>
                      <ReviewControls id={r.id} back={back} status={r.status} missingRequired={comp.missingRequired} sourceTrusted={isTrustedSource(r.source_type)}
                        consistency={(() => { const c = checks.get(r.id); return !c || !c.checked || c.stale ? (aiAvailable ? "needs_check" : "manual") : c.report?.blocked ? "blocked" : "ok"; })()} />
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
