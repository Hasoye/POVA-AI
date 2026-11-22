"use client";
import { forwardRef } from "react";
import { CHECK_LABELS, type EvidenceItem } from "@/lib/scan/evidence";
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
 * ONE checkpoint model for every screen (desktop upload and the mobile scanner): the items and their
 * captured state come from server progress; screens only choose a presentation.
 * - current: evidence the current step is collecting (from progress.next.targets) — emphasised, never a side.
 * - layout "row": single line that scrolls sideways (mobile camera), instead of wrapping.
 */
export const AiChecks = forwardRef<HTMLUListElement, { progress: Progress | null; current?: EvidenceItem[]; layout?: "wrap" | "row" }>(
  function AiChecks({ progress, current = [], layout = "wrap" }, ref) {
  const items = (progress?.items ?? DEFAULT).filter((i) => i.required || i.captured);
  return (
    <div className={`${styles.checks} ${layout === "row" ? styles.checksRow : ""}`} data-testid="ai-checks">
      <ul className={styles.checksList} aria-label="AI checks" ref={ref}>
        {items.map((i) => {
          const isCurrent = !i.captured && current.includes(i.item);
          return (
          <li key={i.item} className={`${i.captured ? styles.checkDone : styles.checkPending} ${isCurrent ? styles.checkCurrent : ""}`}
            data-evidence={i.item} data-captured={i.captured} data-current={isCurrent || undefined} aria-current={isCurrent ? "step" : undefined}>
            {i.captured ? <CheckIcon size={14} /> : <span className={styles.ring} aria-hidden />}
            <span>{i.captured ? CHECK_LABELS[i.item].done : CHECK_LABELS[i.item].pending}</span>
            <span className="sr-only">{i.captured ? ", done" : isCurrent ? ", needed now" : ", not yet"}</span>
          </li>
          );
        })}
      </ul>
    </div>
  );
});
