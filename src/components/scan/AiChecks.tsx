"use client";
import { CHECK_LABELS } from "@/lib/scan/evidence";
import type { Progress } from "./api";
import { CheckIcon } from "../Icons";
import styles from "./Capture.module.css";

const DEFAULT: Progress["items"] = [
  { item: "product_identity", label: "Product identity", captured: false, required: true },
  { item: "packaging", label: "Packaging", captured: false, required: true },
  { item: "barcode", label: "Barcode", captured: false, required: true },
  { item: "manufacturer", label: "Manufacturer", captured: false, required: true }
];

/**
 * PRD §8: evidence progress instead of "Side 2 of 4". A compact, read-only status line — deliberately
 * not navigation and not clickable, so attention stays on the product and the next action.
 */
export function AiChecks({ progress }: { progress: Progress | null }) {
  const items = (progress?.items ?? DEFAULT).filter((i) => i.required || i.captured);
  return (
    <div className={styles.checks} data-testid="ai-checks">
      <ul className={styles.checksList} aria-label="AI checks">
        {items.map((i) => (
          <li key={i.item} className={i.captured ? styles.checkDone : styles.checkPending} data-evidence={i.item} data-captured={i.captured}>
            {i.captured ? <CheckIcon size={14} /> : <span className={styles.ring} aria-hidden />}
            <span>{i.captured ? CHECK_LABELS[i.item].done : CHECK_LABELS[i.item].pending}</span>
            <span className="sr-only">{i.captured ? ", done" : ", not yet"}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
