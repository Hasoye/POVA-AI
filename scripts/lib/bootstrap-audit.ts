// LOCAL DEVELOPMENT RESET ONLY: clears the Activity Log rows that building a fresh local database writes by itself
// (the migrations' default settings, the two staff role grants and the verification rule set), so a reset local
// install starts with an empty Activity Log. Called only by scripts/reset-local.ts, after its safety checks pass.
//
// Audit protection itself is untouched: the no-delete / immutable triggers stay in place and normal admin actions
// can't be removed. This refuses unless the database is a local "pova…" database AND every audit row is one of those
// bootstrap rows (written by the setup itself, no signed-in actor) AND no product or operational data exists — so it
// can never erase real activity.
import postgres from "postgres";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
/** Tables the local bootstrap writes audit rows for (and nothing else). */
export const BOOTSTRAP_AUDIT_TABLES = ["system_config", "user_roles", "verification_rule_versions"] as const;
/** Anything in these means the database is in use, not freshly bootstrapped. */
export const OPERATIONAL_TABLES = [
  "manufacturers", "products", "product_variants", "genuine_references", "scans", "product_verification_requests",
  "admin_reviews", "user_product_reports", "counterfeit_patterns", "emerging_anomaly_clusters"
] as const;

/** Pure guard on the connection target: local host, database named pova…. */
export function bootstrapAuditTargetProblems(databaseUrl: string): string[] {
  let url: URL;
  try { url = new URL(databaseUrl); } catch { return ["DATABASE_URL is not a valid URL."]; }
  const problems: string[] = [];
  if (!LOCAL_HOSTS.has(url.hostname)) problems.push(`database host "${url.hostname}" is not this machine.`);
  if (!/^pova[a-z0-9_]*$/.test(url.pathname.slice(1))) problems.push(`database "${url.pathname.slice(1)}" is not a local pova database.`);
  return problems;
}

/** Returns how many bootstrap audit rows were cleared. Throws (changing nothing) if any guard fails. */
export async function clearBootstrapAudit(databaseUrl: string, appEnv: string | undefined): Promise<number> {
  const problems = bootstrapAuditTargetProblems(databaseUrl);
  if (appEnv === "production") problems.push("APP_ENV is production.");
  if (problems.length) throw new Error(`Refusing to clear the bootstrap Activity Log: ${problems.join(" ")}`);
  const sql = postgres(databaseUrl, { onnotice: () => undefined, max: 1 });
  try {
    return await sql.begin(async (tx) => {
      const [db] = await tx<{ name: string }[]>`select current_database() as name`;
      if (!db || !/^pova[a-z0-9_]*$/.test(db.name)) throw new Error("Refusing: not a pova database.");
      for (const t of OPERATIONAL_TABLES) {
        const [r] = await tx.unsafe<{ n: number }[]>(`select count(*)::int as n from public.${t}`);
        if ((r?.n ?? 0) > 0) throw new Error(`Refusing to clear the Activity Log: ${t} is not empty.`);
      }
      const [other] = await tx<{ n: number }[]>`
        select count(*)::int as n from public.audit_logs
         where actor_id is not null or not (object_type = any(${[...BOOTSTRAP_AUDIT_TABLES]}::text[]))`;
      if ((other?.n ?? 0) > 0) throw new Error("Refusing to clear the Activity Log: it contains real activity.");
      const [all] = await tx<{ n: number }[]>`select count(*)::int as n from public.audit_logs`;
      // Runs on the reset's own privileged (table-owner) local connection: application roles have no TRUNCATE on the
      // audit log (migration 20261123000011), and the row-level no-delete / immutable triggers stay exactly as they are.
      await tx`truncate table public.audit_logs restart identity`;
      return all?.n ?? 0;
    });
  } finally {
    await sql.end();
  }
}
