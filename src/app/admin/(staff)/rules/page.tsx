import { requireAdmin } from "@/lib/server/admin";
import { PendingButton } from "@/app/admin/PendingButton";
import { asUser } from "@/lib/server/db";
import { day, dayTime } from "@/lib/admin/presentation";
import { activateRuleVersion, createRuleVersion } from "../../actions";
import { EmptyState, PageHeader, Section, StatusBadge, TechnicalDetails } from "../../components";
import { Flash, type SP } from "../../Flash";
import styles from "../../admin.module.css";

/**
 * Settings → Verification engine (route /admin/rules). Versions are immutable and validated against the rules schema;
 * historical scans keep the version they used. Raw JSON is available only under "Advanced configuration".
 */
export default async function Settings({ searchParams }: { searchParams: SP }) {
  const staff = await requireAdmin();
  const rows = await asUser(staff.userId, (tx) => tx<{ id: string; version: string; is_active: boolean; notes: string | null; created_at: Date; rules: unknown; used: number }[]>`
    select v.id, v.version, v.is_active, v.notes, v.created_at, v.rules,
      (select count(*)::int from public.verification_results r where r.rule_version = v.version) as used
    from public.verification_rule_versions v order by v.created_at desc`);
  const active = rows.find((r) => r.is_active);
  return (
    <>
      <PageHeader title="Settings" intro="How the verification engine decides verdicts." />
      <Flash sp={await searchParams} />

      <Section title="Verification engine" testId="engine-summary">
        {active ? (
          <dl className={styles.facts} data-testid="active-version">
            <div><dt>Active rule version</dt><dd><strong>{active.version}</strong></dd></div>
            <div><dt>Status</dt><dd><StatusBadge label="Active" tone="good" /></dd></div>
            <div><dt>Created</dt><dd>{day(active.created_at)}</dd></div>
            <div><dt>Scans using it</dt><dd>{active.used}</dd></div>
            <div><dt>Notes</dt><dd>{active.notes ?? "No notes"}</dd></div>
          </dl>
        ) : <EmptyState title="No active rule version — new scans can't be verified." />}
      </Section>

      <Section title="Rule versions" intro="Activating a version affects new scans only.">
        <ul className={styles.rows}>
          {rows.map((r) => (
            <li key={r.id} className={styles.row} data-testid="rule-row">
              <div className={styles.rowMain}>
                <p className={styles.rowTitle}>{r.version} {r.is_active && <StatusBadge label="active" tone="good" />}</p>
                <p className={styles.muted}>Created {dayTime(r.created_at)} · {r.used} {r.used === 1 ? "scan" : "scans"} · {r.notes ?? "No notes"}</p>
                <TechnicalDetails summary="View version"><pre className={styles.pre}>{JSON.stringify(r.rules, null, 2)}</pre></TechnicalDetails>
              </div>
              <div className={styles.rowSide}>
                {!r.is_active && <form action={activateRuleVersion}><input type="hidden" name="id" value={r.id} /><PendingButton className={styles.btnGhost}>Activate</PendingButton></form>}
              </div>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Create a new version">
        <p className={styles.muted}>New versions start from a copy of the active rules and do nothing until activated.</p>
        <details className={styles.tech} data-testid="advanced-config">
          <summary>Advanced configuration (developer JSON)</summary>
          <div className={styles.techBody}>
            <p className={styles.warnText}>Changes here alter how verdicts are decided. Give the copy a new &ldquo;version&rdquo; and describe what changed.</p>
            <form action={createRuleVersion} className={styles.formStack}>
              <label className={styles.field}>Rules (JSON)
                <textarea name="rules" className={`${styles.textarea} ${styles.code}`} defaultValue={JSON.stringify(active?.rules ?? {}, null, 2)} data-testid="rules-json" /></label>
              <label className={styles.field}>What changed and why<input name="notes" className={styles.input} /></label>
              <PendingButton className={styles.btn} data-testid="rules-save">Save as new version</PendingButton>
            </form>
          </div>
        </details>
      </Section>
    </>
  );
}
