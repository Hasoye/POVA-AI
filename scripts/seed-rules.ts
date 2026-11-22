// Inserts DEFAULT_RULES as the active verification rule version (owner session). Usage: node scripts/seed-rules.ts <DATABASE_URL> <admin-uuid>
import postgres from "postgres";
import { DEFAULT_RULES } from "../src/lib/verification/rules.ts";

const [url, admin] = process.argv.slice(2);
if (!url || !admin) throw new Error("usage: seed-rules.ts <DATABASE_URL> <admin-uuid>");
const sql = postgres(url, { onnotice: () => undefined });
await sql`insert into public.verification_rule_versions (version, rules, created_by, is_active, notes)
          values (${DEFAULT_RULES.version}, ${sql.json(DEFAULT_RULES as never)}, ${admin}, true, 'seed: DEFAULT_RULES')
          on conflict (version) do nothing`;
await sql.end();
console.log(`rules ${DEFAULT_RULES.version} active`);
