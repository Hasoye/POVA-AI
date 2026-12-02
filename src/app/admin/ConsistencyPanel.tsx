import type { ConsistencyReport } from "@/lib/references/consistency";
import { PendingButton } from "./PendingButton";
import { checkReferenceConsistency } from "./actions";
import styles from "./admin.module.css";

const STATE_LABEL = { consistent: "Matches", conflict: "Doesn't match", uncertain: "Check", unreadable: "Unreadable", missing: "Not visible" } as const;

/**
 * "Do these photos show THIS product?" — the AI reading of the reference photos compared with the product details.
 * Shows each detail with its evidence, and how to fix a mismatch (correct the details, or replace the photos).
 * The check never approves anything: verification stays a deliberate admin action, refused while a conflict remains.
 */
export function ConsistencyPanel({ referenceId, back, editHref, report, stale, checked, isAdmin, aiAvailable = true }: {
  referenceId: string; back: string; editHref: string; report: ConsistencyReport | null; stale: boolean; checked: boolean; isAdmin: boolean;
  /** Whether an AI photo reading could run now (service up, admin and global limits not reached). */
  aiAvailable?: boolean;
}) {
  const needsCheck = !checked || stale;
  return (
    <div className={styles.check} data-testid="consistency" data-state={!checked ? "unchecked" : stale ? "stale" : report?.summary ?? "unchecked"}>
      <div className={styles.inline}>
        <strong>Photo check</strong>
        <span className={styles.hint}>
          {needsCheck && !aiAvailable ? "AI check unavailable. You can review the details manually."
            : !checked ? "Not checked yet — compare the photos with the product details before verifying."
            : stale ? "The photos changed since they were checked."
            : report?.blocked ? "Some details in the photos don't match this product."
            : report?.summary === "nothing_readable" ? "No details could be read from these photos — compare them yourself."
            : report?.summary === "needs_attention" ? "Look at the highlighted details." : "The photos match the product details."}
        </span>
      </div>
      {checked && !stale && report && (
        <ul className={styles.checkList} data-testid="consistency-items">
          {report.items.map((i) => (
            <li key={i.key} data-key={i.key} data-state={i.state}>
              <span className={styles.aiLabel}>{i.label}</span>
              <span className={styles[`state_${i.state}`]}>{STATE_LABEL[i.state]}</span>
              {i.state !== "consistent" && <span className={styles.muted}>{i.note}{i.view ? ` (${i.view.replace(/_/g, " ")} photo)` : ""}</span>}
            </li>
          ))}
        </ul>
      )}
      {checked && !stale && report?.blocked && (
        <p className={styles.warnText} data-testid="consistency-fix">
          Can&rsquo;t verify while this differs. <a href={editHref} className={styles.textLink}>Correct the product details</a> if they are wrong,
          or replace the photos (Edit product → the photo slots) if they show another product or variant.
        </p>
      )}
      {/* Optional AI assistance (Phase 34): always shown while a check would help; disabled — never hidden — when the
          AI can't run (limit reached or unavailable). Manual review never needs it. */}
      {isAdmin && needsCheck && (
        <form action={checkReferenceConsistency} className={styles.inline}>
          <input type="hidden" name="id" value={referenceId} /><input type="hidden" name="back" value={back} />
          <PendingButton className={styles.btnGhost} data-testid="consistency-run" pendingLabel="Checking photos…" disabled={!aiAvailable}
            aria-describedby={aiAvailable ? undefined : `ai-off-${referenceId}`}>
            {stale ? "Check the new photos" : "Check photos against product details"}
          </PendingButton>
          <span className={styles.hint} id={`ai-off-${referenceId}`} data-testid="consistency-run-note">
            {aiAvailable ? "Optional — you can also review the details manually." : "AI limit reached or unavailable."}
          </span>
        </form>
      )}
    </div>
  );
}
