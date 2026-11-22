// LOCAL DEV/TEST ONLY: copies the fictional trusted reference images into local storage and records them.
// Usage: node scripts/seed-local-references.ts <DATABASE_URL> <LOCAL_STORAGE_DIR>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import postgres from "postgres";

const [url, dir] = process.argv.slice(2);
if (!url || !dir) throw new Error("usage: seed-local-references.ts <DATABASE_URL> <LOCAL_STORAGE_DIR>");
const sql = postgres(url, { onnotice: () => undefined });
const ref = "d6000000-0000-4000-8000-000000000001";
const [{ n } = { n: 0 }] = await sql<{ n: number }[]>`select count(*)::int as n from public.reference_assets where reference_id = ${ref}`;
if (n === 0) {
  for (const [i, file] of ["reference-front.jpg", "reference-back.jpg"].entries()) {
    const bytes = readFileSync(`tests/e2e/fixtures/real/${file}`);
    const p = `${ref}/${randomUUID()}.jpg`;
    const full = path.resolve(dir, "reference-assets", p);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, bytes);
    await sql`insert into public.reference_assets (reference_id, storage_path, view, mime_type, bytes)
              values (${ref}, ${p}, ${i === 0 ? "front" : "back"}, 'image/jpeg', ${bytes.length})`;
  }
}
await sql.end();
console.log("local reference images ready");
