import { requireAdmin } from "@/lib/server/admin";
import { asUser, db } from "@/lib/server/db";
import { fmt } from "../../ui";
import styles from "../../admin.module.css";

/** PRD §54: privileged actions with actor, action, object, time and before/after state. Append-only. */
export default async function Audit({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  const staff = await requireAdmin();
  const { type } = await searchParams;
  const rows = await asUser(staff.userId, (tx) => tx<{ id: number; actor: string | null; actor_role: string; action: string; object_type: string; object_id: string | null; before_state: unknown; after_state: unknown; created_at: Date }[]>`
    select a.id, a.actor_id::text as actor, a.actor_role, a.action, a.object_type, a.object_id, a.before_state, a.after_state, a.created_at
    from public.audit_logs a
    where (${type ?? null}::text is null or a.object_type = ${type ?? null}) order by a.id desc limit 200`);
  // Staff identities (emails live in the auth schema, not readable by the session role) resolved server-side.
  const ids = [...new Set(rows.map((r) => r.actor).filter((x): x is string => !!x))];
  const names = new Map((ids.length ? await db()<{ id: string; label: string }[]>`
    select u.id::text as id, coalesce(p.username, u.email) as label from auth.users u left join public.profiles p on p.id = u.id where u.id = any(${ids}::uuid[])` : []).map((r) => [r.id, r.label]));
  return (
    <>
      <h1 className={styles.h1}>Audit log</h1>
      <section className={styles.panel}>
        <table className={styles.table}><thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Object</th><th>Change</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id} data-testid="audit-row"><td>{fmt(r.created_at)}</td><td>{r.actor ? names.get(r.actor) ?? r.actor.slice(0, 8) : "system"}<br /><span className={styles.muted}>{r.actor_role}</span></td><td>{r.action}</td>
              <td>{r.object_type}<br /><span className={styles.muted}>{r.object_id?.slice(0, 8)}</span></td>
              <td><details><summary className={styles.muted}>before / after</summary><pre className={styles.pre}>{JSON.stringify({ before: r.before_state, after: r.after_state }, null, 2)}</pre></details></td></tr>))}</tbody></table>
      </section>
    </>
  );
}
