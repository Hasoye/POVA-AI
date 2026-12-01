import { CheckIcon, InfoIcon } from "@/components/Icons";
import { limitationText } from "@/lib/scan/inspection";
import styles from "./result.module.css";

/**
 * What the inspection collected and could not establish — shown on the result page and on Product not found.
 * Only the categories relevant to this product (the inspection decides), neutral styling for anything unavailable:
 * a missing or unreadable detail is a limitation of the inspection, never a finding against the product.
 */
export function InspectionSummary({ inspection, title = "Product inspection summary", note, hideTitle = false }: {
  inspection: { summary: { detail: string; label: string; state: string; stateLabel: string }[]; limitations: { code: string; text: string }[] };
  title?: string;
  note?: string;
  /** The page's own status already introduces it (Product not found): no visible heading, still a labelled region. */
  hideTitle?: boolean;
}) {
  if (inspection.summary.length === 0) return null;
  return (
    <section className={hideTitle ? `${styles.stack24} ${styles.summaryFull}` : styles.stack24} {...(hideTitle ? { "aria-label": title } : { "aria-labelledby": "inspection-title" })} data-testid="inspection-summary">
      {!hideTitle && <h2 id="inspection-title" className={styles.h2}>{title}</h2>}
      {note && <p className={styles.para} data-testid="inspection-note">{note}</p>}
      <div className={styles.summary}>
        <ul className={styles.list}>
          {inspection.summary.map((i) => (
            <li key={i.detail} data-detail={i.detail} data-state={i.state} className={i.state === "captured" ? undefined : styles.listMutedItem}>
              {i.state === "captured" ? <CheckIcon color="#6d28d9" /> : <span className={styles.ring} aria-hidden />}
              <span>{i.label} — {i.stateLabel}</span>
            </li>
          ))}
        </ul>
        {inspection.limitations.length > 0 && (
          <div className={styles.group} data-testid="inspection-limitations">
            <h3 className={styles.groupTitle}>Assessment limitations</h3>
            <ul className={`${styles.list} ${styles.listMuted}`}>
              {/* Short form by code (also for results stored before it); unknown codes keep their stored text. */}
              {inspection.limitations.map((l) => <li key={l.code} data-code={l.code}><InfoIcon size={16} color="#6e6a6a" /><span>{limitationText(l.code) ?? l.text}</span></li>)}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
