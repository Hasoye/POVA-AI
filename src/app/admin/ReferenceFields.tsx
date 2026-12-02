import { label, SOURCE_LABEL } from "@/lib/admin/presentation";
import { PROVENANCE_KIND_FIELD, PROVENANCE_KINDS, PROVENANCE_UPLOAD_FIELD, REFERENCE_VIEWS, uploadField } from "@/lib/references/intake";
import { PhotoCount } from "./PhotoCount";
import { PhotoSlot } from "./PhotoSlot";
import styles from "./admin.module.css";

/** Most trusted first, so the usual choices are at the top. Trust rules are enforced by the database, not by this list. */
const SOURCES = ["internal_verified", "manufacturer", "manufacturer_security", "official_brand", "authorized_distributor", "product_database", "social_media", "user_submission", "other"];
const SOURCE_HINT: Record<string, string> = { internal_verified: "Bought and checked by P.O.V.A" };

/**
 * Packaging photos, batch / expiry and source / evidence — the fields every genuine-reference form shares.
 * Each photo has its own slot and is uploaded on its own as soon as it's chosen (the stored view comes from the slot,
 * never from upload order). Proof of purchase has a separate slot and is stored apart from the comparison photos.
 */
export interface ReferenceDefaults {
  /** Dates as shown to staff: "08/2026" (month precision) or "15/08/2026". */
  batchLot?: string | null; manufacturedOn?: string | null; expiresOn?: string | null; sourceName?: string | null; sourceType?: string | null;
  /** Edit product: current photo per view (kept unless replaced) and current proof of purchase. */
  photos?: Partial<Record<string, string>>; proof?: string | null;
}

export function ReferenceFields({ idPrefix = "", defaults }: { idPrefix?: string; defaults?: ReferenceDefaults }) {
  const t = (id: string) => `${idPrefix}${id}`;
  const current = (view: string) => (defaults?.photos?.[view] ? { src: defaults.photos[view] as string } : undefined);
  const hasOptional = REFERENCE_VIEWS.some((v) => !v.primary && defaults?.photos?.[v.view]);
  return (
    <>
      <fieldset className={styles.formBlock}>
        <legend>Packaging photos</legend>
        <PhotoCount />
        <div className={styles.slots}>
          {REFERENCE_VIEWS.filter((v) => v.primary).map((v) => (
            <PhotoSlot key={v.view} field={uploadField(v.view)} use="reference" view={v.view} label={v.label} required={v.required} markOptional={!v.required} existing={current(v.view)} removable={!v.required} testId={t(`ref-photo-${v.view}`)} />
          ))}
        </div>
        <details className={styles.moreSlots} open={hasOptional}>
          <summary>Optional photos — sides, top, bottom, seal, logo, overall, other</summary>
          <div className={styles.slots}>
            {REFERENCE_VIEWS.filter((v) => !v.primary).map((v) => (
              <PhotoSlot key={v.view} field={uploadField(v.view)} use="reference" view={v.view} label={v.label} existing={current(v.view)} removable testId={t(`ref-photo-${v.view}`)} />
            ))}
          </div>
        </details>
      </fieldset>

      {/* Typed batch details are optional, like the Batch / expiry photo. Only Front and Back photos are required. */}
      <fieldset className={styles.formBlock}>
        <legend>Batch details · optional</legend>
        <div className={styles.form}>
          <label className={styles.field}>Batch / lot<input name="batchLot" className={styles.input} maxLength={80} defaultValue={defaults?.batchLot ?? ""} data-testid={t("ref-batch")} /></label>
          {/* As printed: most packs give month and year (MFG 08/2026); a full date is accepted too. No day is invented. */}
          <label className={styles.field}>Manufacture date<span className={styles.hint}>As printed — MM/YYYY or DD/MM/YYYY</span>
            <input name="manufacturedOn" type="text" inputMode="numeric" autoComplete="off" className={styles.input} maxLength={20} placeholder="08/2026" defaultValue={defaults?.manufacturedOn ?? ""} data-testid={t("ref-made")} /></label>
          <label className={styles.field}>Expiry date<span className={styles.hint}>As printed — MM/YYYY or DD/MM/YYYY</span>
            <input name="expiresOn" type="text" inputMode="numeric" autoComplete="off" className={styles.input} maxLength={20} placeholder="08/2028" defaultValue={defaults?.expiresOn ?? ""} data-testid={t("ref-expiry")} /></label>
        </div>
      </fieldset>

      <fieldset className={styles.formBlock}>
        <legend>Source &amp; evidence · optional</legend>
        <div className={styles.form}>
          <label className={styles.field}>Source / store / distributor
            <input name="sourceName" className={styles.input} maxLength={160} placeholder="Shoprite Lekki" defaultValue={defaults?.sourceName ?? ""} data-testid={t("ref-source-name")} /></label>
          <label className={styles.field}>Source type
            <select name="sourceType" className={styles.select} defaultValue={defaults?.sourceType ?? ""} data-testid={t("ref-source-type")}>
              <option value="">Not recorded</option>
              {SOURCES.map((s) => <option key={s} value={s}>{SOURCE_HINT[s] ? `${label(SOURCE_LABEL, s)} — ${SOURCE_HINT[s]}` : label(SOURCE_LABEL, s)}</option>)}
            </select></label>
          <PhotoSlot field={PROVENANCE_UPLOAD_FIELD} use="provenance" label="Proof of purchase" existing={defaults?.proof ? { src: defaults.proof } : undefined} testId={t("ref-provenance")} />
          <label className={styles.field}>Evidence type
            <select name={PROVENANCE_KIND_FIELD} className={styles.select} defaultValue="receipt">{PROVENANCE_KINDS.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}</select></label>
        </div>
        <p className={styles.hint}>Proof of purchase is never used for product comparison.</p>
      </fieldset>
    </>
  );
}
