import { label, SOURCE_LABEL, TRUSTED_SOURCES } from "@/lib/admin/presentation";
import { reviewReference } from "./actions";
import styles from "./admin.module.css";

/** Reference review actions (PRD §43 workflow: Pending → Reviewed → Verified / Rejected / Archived). */
export function ReviewControls({ id, back, status, missingRequired = [], sourceTrusted = true }: { id: string; back: string; status: string; missingRequired?: string[]; sourceTrusted?: boolean }) {
  if (status === "archived" || status === "rejected" || status === "verified") return null; // nothing to do on a trusted one
  const incomplete = status !== "verified" && missingRequired.length > 0;
  return (
    <div className={styles.formStack}>
      {incomplete && (
        <p className={styles.warnText} role="note" data-testid="verify-blocked">
          Can&rsquo;t verify yet — missing required photos: {missingRequired.join(", ")}. Use <strong>Continue reference</strong> to add them.
        </p>
      )}
      {status !== "verified" && !incomplete && (
        <form action={reviewReference} className={styles.inline}>
          <input type="hidden" name="id" value={id} /><input type="hidden" name="back" value={back} /><input type="hidden" name="to" value="verified" />
          <input name="method" className={styles.input} placeholder="How you checked it is genuine" aria-label="How you checked it is genuine" required data-testid="ref-method" />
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
          <button className={styles.btn} data-testid="ref-verify">Verify as trusted</button>
        </form>
      )}
      {/* No Archive control here: a trusted reference is replaced through Edit product (the old one is archived
          automatically once its replacement is verified). A capture that isn't trusted yet can simply be rejected. */}
      {status !== "verified" && (
        <form action={reviewReference}>
          <input type="hidden" name="id" value={id} /><input type="hidden" name="back" value={back} /><input type="hidden" name="to" value="rejected" />
          <button className={styles.btnLink} data-testid="ref-reject">Reject</button>
        </form>
      )}
    </div>
  );
}
