// Retention / cleanup for the temporary local backend (PRD §51 minimise retention).
//  1. Deletes pre-auth scans that were never verified and whose 24h token expired (rows cascade).
//  2. Deletes raw photos of completed scans older than system_config 'retention.raw_scan_image_days' (default 30),
//     except where public.scan_images_due_for_purge() exempts them (reported, open review, hold, active cluster).
//     Rows are kept with purged_at set, so evidence, verdicts and audit remain intact.
//  3. Deletes local image files no longer referenced by any database row (deleted scans, deleted users), and staff
//     photo uploads under staging/ that were never saved, once older than 48 h (same rule as production).
// Usage: node scripts/purge-storage.ts <DATABASE_URL> <LOCAL_STORAGE_DIR> [--dry-run]
import { readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import postgres from "postgres";

const [url, dir, flag] = process.argv.slice(2);
if (!url || !dir) throw new Error("usage: purge-storage.ts <DATABASE_URL> <LOCAL_STORAGE_DIR> [--dry-run]");
const dry = flag === "--dry-run";
/** Must equal STAGING_MAX_AGE_MS in src/lib/references/upload-token.ts (a test checks they match). */
const STAGING_MAX_AGE_MS = 48 * 60 * 60 * 1000;
const sql = postgres(url, { onnotice: () => undefined });
const root = path.resolve(dir);

const expired = dry
  ? await sql`select id from public.scans where user_id is null and pre_auth_expires_at < now()`
  : await sql.begin(async (tx) => {
      await tx.unsafe("set local role service_role");
      return tx`delete from public.scans where user_id is null and pre_auth_expires_at < now() returning id`;
    });

const [cfg] = await sql<{ value: unknown }[]>`select value from public.system_config where key = 'retention.raw_scan_image_days'`;
const days = Number(cfg?.value) > 0 ? Number(cfg?.value) : 30;
const due = await sql<{ image_id: string; storage_path: string }[]>`select * from public.scan_images_due_for_purge(${days})`;
if (!dry) {
  for (const d of due) await rm(path.join(root, "scan-images", d.storage_path), { force: true });
  if (due.length) {
    await sql.begin(async (tx) => {
      await tx.unsafe("set local role service_role");
      await tx`update public.scan_images set purged_at = now() where id = any(${due.map((d) => d.image_id)}::uuid[])`;
    });
  }
}

const referenced: Record<string, Set<string>> = {
  "scan-images": new Set((await sql<{ p: string }[]>`select storage_path as p from public.scan_images where purged_at is null`).map((r) => r.p)),
  "report-images": new Set((await sql<{ p: string }[]>`select storage_path as p from public.user_report_images`).map((r) => r.p)),
  "request-images": new Set((await sql<{ p: string }[]>`select storage_path as p from public.product_verification_request_images`).map((r) => r.p)),
  "reference-assets": new Set((await sql<{ p: string }[]>`select storage_path as p from public.reference_assets`).map((r) => r.p)),
  "reference-provenance": new Set((await sql<{ p: string }[]>`select storage_path as p from public.reference_provenance_assets`).map((r) => r.p)),
  "counterfeit-assets": new Set((await sql<{ p: string }[]>`select storage_path as p from public.counterfeit_pattern_assets`).map((r) => r.p))
};
// Product Not Found photos are stored BEFORE their request commits: a folder named after an existing request id is
// always kept (even without photo rows), and other request photos only go after the same 24 h grace as
// scripts/cleanup-request-photos.ts (src/lib/request-photo-cleanup.ts).
const committedRequests = new Set((await sql<{ id: string }[]>`select id::text as id from public.product_verification_requests`).map((r) => r.id));
await sql.end();
const REQUEST_PHOTO_GRACE_MS = 24 * 60 * 60 * 1000;

async function walk(d: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
    const f = path.join(d, e.name);
    if (e.isDirectory()) out.push(...(await walk(f)));
    else out.push(f);
  }
  return out;
}
let removed = 0;
for (const [bucket, keep] of Object.entries(referenced)) {
  const base = path.join(root, bucket);
  for (const f of await walk(base)) {
    const rel = path.relative(base, f).split(path.sep).join("/");
    // Grace period: never delete files younger than 10 minutes (upload in progress). Staff photos waiting to be saved
    // live under staging/ and are kept for STAGING_MAX_AGE_MS (48 h) — the same rule as the production cleanup job
    // (src/lib/server/upload-cleanup.ts), so nothing a valid upload grant could still attach is removed.
    const grace = rel.startsWith("staging/") ? STAGING_MAX_AGE_MS : bucket === "request-images" ? REQUEST_PHOTO_GRACE_MS : 10 * 60_000;
    if (keep.has(rel) || (bucket === "request-images" && committedRequests.has(rel.split("/")[0] ?? ""))) continue;
    if (Date.now() - (await stat(f)).mtimeMs < grace) continue;
    if (!dry) await rm(f, { force: true });
    removed++;
  }
}
console.log(JSON.stringify({ retentionDays: days, expiredPreAuthScans: expired.length, rawPhotosPurged: due.length, orphanFilesRemoved: removed, dryRun: dry }));
