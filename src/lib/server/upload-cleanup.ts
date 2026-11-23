import "server-only";
import { STAGING_MAX_AGE_MS, STAGING_PREFIX, UPLOAD_BUCKETS, type UploadBucket } from "@/lib/references/upload-token";
import { db } from "./db";
import { storage } from "./storage";

/** The table whose rows point at attached objects in each upload bucket. */
const TABLE: Record<UploadBucket, string> = {
  "reference-assets": "reference_assets",
  "reference-provenance": "reference_provenance_assets",
  "counterfeit-assets": "counterfeit_pattern_assets"
};

export interface CleanupCounts { scanned: number; expired: number; keptAttached: number; deleted: number }

/**
 * Removes staff uploads that were never saved. Only objects under staging/ are ever considered — attached photos live
 * at their final path outside staging/ — and only once they are older than STAGING_MAX_AGE_MS (48 h, twice the longest
 * grant lifetime), so nothing a valid grant could still attach is touched. As a final guard, any path that a database
 * row points at is kept. Objects of unknown age count as fresh. Re-running is harmless: deleted objects are no longer
 * listed. Returns counts only.
 */
export async function cleanupStagingUploads(opts: { now?: number; dryRun?: boolean } = {}): Promise<Record<UploadBucket, CleanupCounts>> {
  const cutoff = (opts.now ?? Date.now()) - STAGING_MAX_AGE_MS;
  const out = {} as Record<UploadBucket, CleanupCounts>;
  for (const bucket of UPLOAD_BUCKETS) {
    const listed = await storage().listStaging(bucket);
    const expired = listed.filter((o) => o.path.startsWith(STAGING_PREFIX) && Number.isFinite(o.createdAt) && o.createdAt < cutoff).map((o) => o.path);
    let referenced = new Set<string>();
    if (expired.length) {
      const sql = db();
      referenced = new Set((await sql<{ storage_path: string }[]>`select storage_path from ${sql(TABLE[bucket])} where storage_path = any(${expired})`).map((r) => r.storage_path));
    }
    const doomed = expired.filter((p) => !referenced.has(p));
    if (doomed.length && !opts.dryRun) await storage().remove(bucket, doomed);
    out[bucket] = { scanned: listed.length, expired: expired.length, keptAttached: referenced.size, deleted: opts.dryRun ? 0 : doomed.length };
  }
  return out;
}
