import { provenanceLabel, REFERENCE_VIEWS, viewLabel } from "@/lib/references/intake";
import { imgUrl } from "./ui";
import styles from "./admin.module.css";

export type RefAsset = { path: string; view: string | null };
export type RefProvenance = { path: string; kind: string };

const ORDER = new Map<string, number>(REFERENCE_VIEWS.map((v, i) => [v.view, i]));

/**
 * Reference photos labelled with their stored view (Front, Back, Barcode, Batch / expiry, …), and — visually
 * separated — any proof-of-purchase evidence, which is never used for product comparison.
 */
export function ReferenceMedia({ assets, provenance }: { assets: RefAsset[]; provenance: RefProvenance[] }) {
  const sorted = [...assets].sort((a, b) => (ORDER.get(a.view ?? "") ?? 99) - (ORDER.get(b.view ?? "") ?? 99));
  return (
    <div className={styles.refMedia}>
      <div className={styles.thumbs} data-testid="reference-photos">
        {sorted.length === 0 && <span className={styles.muted}>No photos</span>}
        {sorted.map((a) => (
          <figure key={a.path} className={styles.refThumb} data-view={a.view ?? ""}>
            <img src={imgUrl("reference-assets", a.path)} alt={`Reference photo: ${viewLabel(a.view)}`} />
            <figcaption>{viewLabel(a.view)}</figcaption>
          </figure>
        ))}
      </div>
      {provenance.length > 0 && (
        <div className={styles.provenance} data-testid="reference-provenance">
          <p className={styles.provenanceTitle}>Proof of purchase · not used for comparison</p>
          <div className={styles.thumbs}>
            {provenance.map((p) => (
              <figure key={p.path} className={styles.refThumb}>
                <img src={imgUrl("reference-provenance", p.path)} alt={`Source evidence: ${provenanceLabel(p.kind)}`} />
                <figcaption>{provenanceLabel(p.kind)}</figcaption>
              </figure>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
