/**
 * Orphaned Product Not Found photos (Phase 40A release candidate, BUG-01).
 *
 * A request's photos are stored under request-images/<request id>/<uuid>.jpg BEFORE the request is committed (so a
 * request never exists without its photos). If the server process dies — or the database connection is lost and the
 * outcome cannot be confirmed — between storing and committing, those photos have no request. This finds and removes
 * them, safely:
 *  - only objects shaped exactly <uuid>/<uuid>.jpg are considered (anything else is reported, never touched);
 *  - only objects older than the grace period (default 24 h, minimum 1 h; unknown age = too young) — an active
 *    submission commits within seconds, so nothing in flight is touched;
 *  - never an object whose folder's request id EXISTS (a committed request — including requests saved by older code
 *    without photo rows) or whose path a photo row references;
 *  - the database is checked again immediately before deleting, so a request that committed meanwhile keeps its photos;
 *  - at most `maxDeletes` objects per run (default 200); dry run unless `apply` is true.
 * Returns counts and up to 20 object names (random ids, no personal data). Never reads, returns or links to image
 * contents. Used by scripts/cleanup-request-photos.ts (an operator command — no HTTP route exposes it).
 */
export const REQUEST_PHOTO_GRACE_MS = 24 * 60 * 60 * 1000;
export const REQUEST_PHOTO_MIN_GRACE_MS = 60 * 60 * 1000;
export const REQUEST_PHOTO_MAX_DELETES = 200;
const SHAPE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/i;

export interface StoredPhoto { path: string; createdAt: number | null }
export interface CleanupDeps {
  list(): Promise<StoredPhoto[]>;
  /** Which of these request ids exist, and which of these paths a photo row references. */
  committed(requestIds: string[], paths: string[]): Promise<{ requestIds: Set<string>; paths: Set<string> }>;
  remove(paths: string[]): Promise<void>;
}
export interface CleanupResult {
  apply: boolean; graceHours: number; scanned: number; unrecognised: number; tooRecent: number; keptCommitted: number;
  orphaned: number; deleted: number; savedMeanwhile: number; deferred: number; sample: string[];
}

export async function cleanupOrphanRequestPhotos(deps: CleanupDeps, opts: { now?: number; graceMs?: number; maxDeletes?: number; apply?: boolean } = {}): Promise<CleanupResult> {
  const graceMs = opts.graceMs ?? REQUEST_PHOTO_GRACE_MS;
  if (!(graceMs >= REQUEST_PHOTO_MIN_GRACE_MS)) throw new Error(`grace period must be at least ${REQUEST_PHOTO_MIN_GRACE_MS / 3_600_000} hour`);
  const maxDeletes = Math.min(Math.max(1, Math.floor(opts.maxDeletes ?? REQUEST_PHOTO_MAX_DELETES)), 5000);
  const cutoff = (opts.now ?? Date.now()) - graceMs;
  const listed = await deps.list();
  const shaped = listed.filter((o) => SHAPE.test(o.path));
  const old = shaped.filter((o) => o.createdAt !== null && Number.isFinite(o.createdAt) && o.createdAt < cutoff);
  const folder = (p: string) => (SHAPE.exec(p)?.[1] ?? "").toLowerCase();
  const isKept = (c: { requestIds: Set<string>; paths: Set<string> }, p: string) => c.requestIds.has(folder(p)) || c.paths.has(p);
  const first = old.length ? await deps.committed([...new Set(old.map((o) => folder(o.path)))], old.map((o) => o.path)) : { requestIds: new Set<string>(), paths: new Set<string>() };
  const orphans = old.filter((o) => !isKept(first, o.path)).map((o) => o.path);
  const batch = orphans.slice(0, maxDeletes);
  let deleted = 0, savedMeanwhile = 0;
  if (opts.apply && batch.length) {
    const again = await deps.committed([...new Set(batch.map(folder))], batch); // a request may have committed meanwhile
    const doomed = batch.filter((p) => !isKept(again, p));
    savedMeanwhile = batch.length - doomed.length;
    if (doomed.length) await deps.remove(doomed);
    deleted = doomed.length;
  }
  return {
    apply: Boolean(opts.apply), graceHours: graceMs / 3_600_000, scanned: listed.length, unrecognised: listed.length - shaped.length,
    tooRecent: shaped.length - old.length, keptCommitted: old.length - orphans.length, orphaned: orphans.length,
    deleted, savedMeanwhile, deferred: Math.max(0, orphans.length - batch.length), sample: orphans.slice(0, 20)
  };
}
