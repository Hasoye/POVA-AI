// (Re)creates the LOCAL development database: Supabase-compatible shim + migrations + dev accounts + rules.
// Clean by default — no products, references, scans, requests or intelligence (a brand-new installation).
// --demo adds the fictional demo dataset and its reference photos (used by the end-to-end/storage tests).
// Works on Windows, macOS and Linux. Uses DATABASE_URL from the environment or .env.local.
// Usage: npm run db:dev                 (database name taken from DATABASE_URL, default pova_dev)
//        npm run db:dev:demo
//        node scripts/dev-db.ts <db-name> [storage-dir] [--demo]
import { copyFileSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import postgres from "postgres";
import { loadEnvFile } from "./lib/envfile.ts";
import { applySqlFiles, recreateDatabase } from "./lib/pg.ts";

const env = loadEnvFile(".env.local");
const base = env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/pova_dev";
const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const demo = process.argv.includes("--demo");
const name = args[0] ?? (new URL(base).pathname.slice(1) || "pova_dev");
const storage = args[1] ?? env.LOCAL_STORAGE_DIR ?? ".data/storage";

const url = await recreateDatabase(base, name);
const migrations = readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql")).sort().map((f) => `supabase/migrations/${f}`);
const seed = demo ? ["supabase/seed/dev_accounts.sql", "supabase/seed/dev_seed.sql"] : ["supabase/seed/dev_accounts.sql"];
await applySqlFiles(url, ["supabase/tests/00_supabase_shim.sql", ...migrations, ...seed, "supabase/seed/dev_rules.sql",
  "supabase/seed/dev_usage_collection.sql"]); // local only: usage collection on, labelled "LOCAL TEST ONLY — not an approval"
if (!demo) {
  console.log(`dev database ${name} ready — clean (staff accounts and rules only)`);
  process.exit(0);
}

// Demo only: fictional trusted reference images for the seeded 2026 design.
const sql = postgres(url, { onnotice: () => undefined, max: 1 });
const ref = "d6000000-0000-4000-8000-000000000001";
for (const [i, file] of ["reference-front.jpg", "reference-back.jpg"].entries()) {
  const p = `${ref}/${randomUUID()}.jpg`;
  const full = path.resolve(storage, "reference-assets", p);
  mkdirSync(path.dirname(full), { recursive: true });
  copyFileSync(`tests/e2e/fixtures/real/${file}`, full);
  await sql`insert into public.reference_assets (reference_id, storage_path, view, mime_type, bytes)
            values (${ref}, ${p}, ${i === 0 ? "front" : "back"}, 'image/jpeg', ${statSync(full).size})`;
}
await sql.end();
console.log(`dev database ${name} ready with demo data (storage: ${storage})`);
