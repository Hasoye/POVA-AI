"use client";
import { forwardRef } from "react";
import { CHECK_LABELS, type EvidenceItem } from "@/lib/scan/evidence";
import type { Progress } from "./api";
import { CheckIcon } from "../Icons";
import styles from "./Capture.module.css";

const DEFAULT_SURFACES: Progress["surfaces"] = [
  { surface: "front", label: "Front", required: true, confirmed: false },
  { surface: "back", label: "Back", required: true, confirmed: false }
];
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
 * Physical surfaces are tracked by the server but never shown (no Front/Back checkmarks): they are rendered hidden,
 * as a mirror for tests. On the mobile scanner the whole list is a hidden mirror (`mirror`).
 */
export const AiChecks = forwardRef<HTMLUListElement, { progress: Progress | null; current?: EvidenceItem[]; layout?: "wrap" | "row"; mirror?: boolean }>(
  function AiChecks({ progress, current = [], layout = "wrap", mirror = false }, ref) {
  const items = (progress?.items ?? DEFAULT).filter((i) => i.required || i.captured);
  const surfaces = (progress?.surfaces ?? DEFAULT_SURFACES).filter((x) => x.required || x.confirmed);
  const next = progress?.next?.view;
  const currentSurface = next === "front" || next === "back" ? next : next === "side" ? "another_view" : null;
  return (
    // mirror: never displayed (the mobile scanner keeps inspection progress internal); kept for tests/diagnostics.
    <div className={`${styles.checks} ${layout === "row" ? styles.checksRow : ""}`} data-testid="ai-checks" hidden={mirror || undefined} aria-hidden={mirror || undefined}>
      <ul className={styles.checksList} aria-label="AI checks" ref={ref}>
        {surfaces.map((x) => {
          const isCurrent = !x.confirmed && x.surface === currentSurface;
          return (
            // Surfaces are internal inspection state on every screen: never shown as Front/Back checkmarks.
            <li key={`surface-${x.surface}`} hidden className={`${x.confirmed ? styles.checkDone : styles.checkPending} ${isCurrent ? styles.checkCurrent : ""}`}
              data-surface={x.surface} data-captured={x.confirmed} data-current={isCurrent || undefined} aria-current={isCurrent ? "step" : undefined}>
              {x.confirmed ? <CheckIcon size={14} /> : <span className={styles.ring} aria-hidden />}
              <span>{x.label}</span>
              <span className="sr-only">{x.confirmed ? ", seen" : isCurrent ? ", show this now" : ", not seen yet"}</span>
            </li>
          );
        })}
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
