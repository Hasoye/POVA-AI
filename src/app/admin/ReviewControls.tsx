import { reviewReference } from "./actions";
import styles from "./admin.module.css";

/** Reference review actions (PRD §43 workflow: Pending → Reviewed → Verified / Rejected / Archived). */
export function ReviewControls({ id, back, status }: { id: string; back: string; status: string }) {
  if (status === "archived" || status === "rejected") return null;
  return (
    <div className={styles.formStack}>
      {status !== "verified" && (
        <form action={reviewReference} className={styles.inline}>
          <input type="hidden" name="id" value={id} /><input type="hidden" name="back" value={back} /><input type="hidden" name="to" value="verified" />
          <input name="method" className={styles.input} placeholder="How it was verified" required data-testid="ref-method" />
          <button className={styles.btn} data-testid="ref-verify">Verify</button>
        </form>
      )}
      <form action={reviewReference} className={styles.inline}>
        <input type="hidden" name="id" value={id} /><input type="hidden" name="back" value={back} />
        <select name="to" className={styles.select} defaultValue={status === "verified" ? "archived" : "rejected"}>
          {status === "pending" && <option value="reviewed">Mark reviewed</option>}
          <option value="rejected">Reject</option><option value="archived">Archive</option>
        </select>
        <button className={styles.btnGhost}>Apply</button>
      </form>
    </div>
  );
}
