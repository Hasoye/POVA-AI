// Operator command: Product Not Found orphan-photo inventory.
// DRY RUN ONLY. Destructive --apply is temporarily disabled.
// Database and storage environment pairing must be verified before enabling deletion.
// Dry runs list counts and up to 20 object names.
// A completed dry run writes a count-only security event.
// Do not run against production without an approved change.
// Options: --grace-hours=N (>= 1), --max=N (<= 5000).
import { readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import postgres from "postgres";
import { createClient } from "@supabase/supabase-js";
import { cleanupOrphanRequestPhotos, type StoredPhoto } from "../src/lib/request-photo-cleanup.ts";

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const num = (n: string) => { const a = args.find((x) => x.startsWith(`--${n}=`)); return a ? Number(a.split("=")[1]) : undefined; };
const apply = flag("apply");
if (apply) throw new Error("Destructive cleanup temporarily disabled pending database and storage environment verification.");
if (process.env.APP_ENV === "production" && !flag("confirm-production")) throw new Error("refusing: APP_ENV=production needs --confirm-production (and an approved change)");
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
const sql = postgres(url, { max: 2, onnotice: () => undefined });
const BUCKET = "request-images";

let list: () => Promise<StoredPhoto[]>;
let remove: (paths: string[]) => Promise<void>;
if (process.env.STORAGE_PROVIDER === "supabase") {
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", process.env.SUPABASE_SERVICE_ROLE_KEY ?? "", { auth: { persistSession: false } });
  const page = async (prefix: string) => {
    const out: { name: string; id: string | null; created_at?: string | null }[] = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await sb.storage.from(BUCKET).list(prefix, { limit: 1000, offset, sortBy: { column: "name", order: "asc" } });
      if (error) throw new Error(`storage list failed: ${error.message}`);
      out.push(...(data ?? []));
      if (!data || data.length < 1000) return out;
    }
  };
  list = async () => {
    const out: StoredPhoto[] = [];
    for (const dir of await page("")) {
      if (dir.id !== null) { out.push({ path: dir.name, createdAt: null }); continue; } // a file at the root: reported only
      for (const f of await page(dir.name)) out.push({ path: `${dir.name}/${f.name}`, createdAt: f.created_at ? Date.parse(f.created_at) : null });
    }
    return out;
  };
  remove = async (paths) => {
    for (let i = 0; i < paths.length; i += 100) {
      const { error } = await sb.storage.from(BUCKET).remove(paths.slice(i, i + 100));
      if (error) throw new Error(`storage remove failed: ${error.message}`);
    }
  };
} else {
  const root = path.resolve(process.env.LOCAL_STORAGE_DIR ?? ".data/storage", BUCKET);
  list = async () => {
    const out: StoredPhoto[] = [];
    for (const d of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (!d.isDirectory()) { out.push({ path: d.name, createdAt: null }); continue; }
      for (const f of await readdir(path.join(root, d.name)).catch(() => [])) {
        const st = await stat(path.join(root, d.name, f)).catch(() => null);
        out.push({ path: `${d.name}/${f}`, createdAt: st ? st.mtimeMs : null });
      }
    }
    return out;
  };
  remove = async (paths) => { for (const p of paths) await rm(path.join(root, ...p.split("/")), { force: true }); };
}

const result = await cleanupOrphanRequestPhotos({
  list,
  remove,
  committed: async (ids, paths) => ({
    requestIds: new Set((await sql<{ id: string }[]>`select id::text as id from public.product_verification_requests where id::text = any(${ids})`).map((r) => r.id)),
    paths: new Set((await sql<{ p: string }[]>`select storage_path as p from public.product_verification_request_images where storage_path = any(${paths})`).map((r) => r.p))
  })
}, { apply, graceMs: num("grace-hours") !== undefined ? Number(num("grace-hours")) * 3_600_000 : undefined, maxDeletes: num("max") });

const { sample, ...counts } = result;
await sql`insert into public.security_events (kind, details) values (${apply ? "request_photo_cleanup" : "request_photo_cleanup_dry_run"}, ${sql.json(counts)})`;
await sql.end();
console.log(JSON.stringify({ ...counts, sample }, null, 2));
