// Copies the evaluation reference pack shots into local private storage and records them. Usage:
// node scripts/seed-eval-references.ts <DATABASE_URL> <LOCAL_STORAGE_DIR>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import postgres from "postgres";

const [url, dir] = process.argv.slice(2);
if (!url || !dir) throw new Error("usage");
const sql = postgres(url, { onnotice: () => undefined });
const MAP: Record<string, string[]> = {
  "d6000000-0000-4000-8000-000000000001": ["ref-orig-2026-front", "ref-orig-2026-back", "ref-orig-2026sticker-front"], // 2026 current (manufacturer)
  "d6000000-0000-4000-8000-000000000002": ["ref-orig-2025-front", "ref-orig-2025-back"],                               // 2025 previous (internal verified)
  "d6000000-0000-4000-8000-000000000004": ["ref-choc-2026-front", "ref-choc-2026-back"],
  "d6000000-0000-4000-8000-000000000005": ["ref-choc-2027-front", "ref-choc-2027-back"],
  "d6000000-0000-4000-8000-000000000006": ["ref-greek-front"]                                                           // pending → never used
};
for (const [ref, files] of Object.entries(MAP)) {
  for (const [i, f] of files.entries()) {
    const bytes = readFileSync(`tests/ai-eval/fixtures/${f}.jpg`);
    const p = `${ref}/${randomUUID()}.jpg`;
    const full = path.resolve(dir, "reference-assets", p);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, bytes);
    await sql`insert into public.reference_assets (reference_id, storage_path, view, mime_type, bytes) values (${ref}, ${p}, ${i === 0 ? "front" : "detail"}, 'image/jpeg', ${bytes.length})`;
  }
}
await sql.end();
console.log("eval references ready");
