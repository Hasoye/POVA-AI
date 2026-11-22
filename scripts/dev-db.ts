// (Re)creates the LOCAL development database: Supabase-compatible shim + migrations + fictional seed + references.
// Works on Windows, macOS and Linux. Uses DATABASE_URL from the environment or .env.local.
// Usage: npm run db:dev            (database name taken from DATABASE_URL, default pova_dev)
//        node scripts/dev-db.ts <db-name> [storage-dir]
import { copyFileSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import postgres from "postgres";
import { loadEnvFile } from "./lib/envfile.ts";
import { applySqlFiles, recreateDatabase } from "./lib/pg.ts";

const env = loadEnvFile(".env.local");
const base = env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/pova_dev";
const name = process.argv[2] ?? (new URL(base).pathname.slice(1) || "pova_dev");
const storage = process.argv[3] ?? env.LOCAL_STORAGE_DIR ?? ".data/storage";

const url = await recreateDatabase(base, name);
const migrations = readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql")).sort().map((f) => `supabase/migrations/${f}`);
await applySqlFiles(url, ["supabase/tests/00_supabase_shim.sql", ...migrations, "supabase/seed/dev_seed.sql", "supabase/seed/dev_rules.sql"]);

// Fictional trusted reference images for the seeded 2026 design.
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
console.log(`dev database ${name} ready (storage: ${storage})`);
