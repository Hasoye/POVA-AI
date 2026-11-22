import { requireAdmin } from "@/lib/server/admin";
import { asUser } from "@/lib/server/db";
import { activateRuleVersion, createRuleVersion } from "../../actions";
import { Flash, type SP } from "../../Flash";
import { fmt } from "../../ui";
import styles from "../../admin.module.css";

/** PRD §45: versioned rules. Versions are immutable; historical scans keep the version they used. */
export default async function Rules({ searchParams }: { searchParams: SP }) {
  const staff = await requireAdmin();
  const rows = await asUser(staff.userId, (tx) => tx<{ id: string; version: string; is_active: boolean; notes: string | null; created_at: Date; rules: unknown; used: number }[]>`
    select v.id, v.version, v.is_active, v.notes, v.created_at, v.rules,
      (select count(*)::int from public.verification_results r where r.rule_version = v.version) as used
    from public.verification_rule_versions v order by v.created_at desc`);
  const active = rows.find((r) => r.is_active);
  return (
    <>
      <h1 className={styles.h1}>Verification rules</h1>
      <Flash sp={await searchParams} />
      <section className={styles.panel}>
        <table className={styles.table}><thead><tr><th>Version</th><th>Created</th><th>Scans using it</th><th>Notes</th><th /></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id} data-testid="rule-row"><td><strong>{r.version}</strong> {r.is_active && <span className={`${styles.badge} ${styles.badgeGood}`}>active</span>}</td><td>{fmt(r.created_at)}</td><td>{r.used}</td><td className={styles.muted}>{r.notes}</td>
              <td>{!r.is_active && <form action={activateRuleVersion}><input type="hidden" name="id" value={r.id} /><button className={styles.btnGhost}>Activate</button></form>}</td></tr>))}</tbody></table>
      </section>
      <section className={styles.panel}>
        <h2 className={styles.h2}>Create a new version</h2>
        <p className={styles.muted}>Edit a copy of the active rules, give it a new &ldquo;version&rdquo;, and save. It is validated against the rules schema and won&rsquo;t affect scans until activated.</p>
        <form action={createRuleVersion} className={styles.formStack}>
          <textarea name="rules" className={`${styles.textarea} ${styles.code}`} defaultValue={JSON.stringify(active?.rules ?? {}, null, 2)} data-testid="rules-json" />
          <input name="notes" className={styles.input} placeholder="What changed and why" />
          <button className={styles.btn} data-testid="rules-save">Save new version</button>
        </form>
      </section>
    </>
  );
}
