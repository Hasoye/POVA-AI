import { label, SOURCE_LABEL, TRUSTED_SOURCES } from "@/lib/admin/presentation";
import { PendingButton } from "./PendingButton";
import { reviewReference } from "./actions";
import styles from "./admin.module.css";

/** Reference review actions (PRD §43 workflow: Pending → Reviewed → Verified / Rejected / Archived). */
export function ReviewControls({ id, back, status, missingRequired = [], sourceTrusted = true, consistency = "ok" }: {
  id: string; back: string; status: string; missingRequired?: string[]; sourceTrusted?: boolean;
  /** Photo check: ok · blocked (material conflict) · needs_check (none or stale; AI available) · manual (none or stale; AI unavailable). */
  consistency?: "ok" | "blocked" | "needs_check" | "manual";
}) {
  if (status === "archived" || status === "rejected" || status === "verified") return null; // nothing to do on a trusted one
  const incomplete = status !== "verified" && missingRequired.length > 0;
  // Only a current, conflicting reading blocks. Without a current reading staff may still verify by confirming their
  // own comparison (Phase 33) — whether or not the AI could run; the server records it as a manual comparison.
  const gated = consistency === "blocked";
  const manual = consistency === "needs_check" || consistency === "manual";
  return (
    <div className={styles.formStack}>
      {incomplete && (
        <p className={styles.warnText} role="note" data-testid="verify-blocked">
          Can&rsquo;t verify yet — missing required photos: {missingRequired.join(", ")}. Use <strong>Continue reference</strong> to add them.
        </p>
      )}
      {!incomplete && consistency === "blocked" && (
        <p className={styles.warnText} role="note" data-testid="verify-blocked-consistency">Can&rsquo;t verify: the photos don&rsquo;t match the product details (see Photo check).</p>
      )}
      {!incomplete && consistency === "needs_check" && (
        <p className={styles.hint} role="note" data-testid="verify-needs-check">Run the photo check, or compare the details yourself and confirm below.</p>
      )}
      {!incomplete && consistency === "manual" && (
        <p className={styles.hint} role="note" data-testid="verify-manual">AI check unavailable. You can review the details manually.</p>
      )}
      {status !== "verified" && !incomplete && !gated && (
        <form action={reviewReference} className={styles.inline}>
          <input type="hidden" name="id" value={id} /><input type="hidden" name="back" value={back} /><input type="hidden" name="to" value="verified" />
          <input name="method" className={styles.input} placeholder="How you checked it is genuine" aria-label="How you checked it is genuine" required data-testid="ref-method" />
          {manual && (
            // The AI reading isn't available: staff may record their own field-by-field comparison (audited).
            <label className={styles.hint}><input type="checkbox" name="manualCheck" value="confirmed" required data-testid="ref-manual-check" /> I compared the brand, name, size, variant, manufacturer and barcode in every photo with the product details</label>
          )}
          {!sourceTrusted && (
            // No trusted source recorded yet: state it to verify (the database still checks its trust tier).
            <>
              <select name="sourceType" className={styles.select} required defaultValue="" aria-label="Source type" data-testid="ref-verify-source">
                <option value="" disabled>Source…</option>
                {TRUSTED_SOURCES.map((t) => <option key={t} value={t}>{label(SOURCE_LABEL, t)}</option>)}
              </select>
              <input name="sourceName" className={styles.input} maxLength={160} placeholder="Store / distributor (optional)" aria-label="Store or distributor" />
            </>
          )}
          <PendingButton className={styles.btn} data-testid="ref-verify" pendingLabel="Verifying…">Verify as trusted</PendingButton>
        </form>
      )}
      {/* No Archive control here: a trusted reference is replaced through Edit product (the old one is archived
          automatically once its replacement is verified). A capture that isn't trusted yet can simply be rejected. */}
      {status !== "verified" && (
        <form action={reviewReference}>
          <input type="hidden" name="id" value={id} /><input type="hidden" name="back" value={back} /><input type="hidden" name="to" value="rejected" />
          <PendingButton className={styles.btnLink} data-testid="ref-reject" pendingLabel="Rejecting…">Reject</PendingButton>
        </form>
      )}
    </div>
  );
}
