import "server-only";
import { randomUUID } from "node:crypto";
import { ALLOWED_IMAGE_TYPES, MAX_UPLOAD_BYTES } from "@/lib/security/upload";
import { imageProblem, REFERENCE_VIEWS, type ReferenceView, type VerifiedUpload } from "@/lib/references/intake";
import { BUCKET_FOR, finalPathFor, RAW_TTL_MS, READY_TTL_MS, signGrant, STAGING_PREFIX, verifyGrant, type UploadBucket, type UploadUse } from "@/lib/references/upload-token";
import type { Staff } from "./admin";
import { serverEnv } from "./env";
import { processImage } from "./image";
import { storage } from "./storage";

/**
 * Per-image staff uploads — genuine-reference photos, proof of purchase and counterfeit evidence. Each photo travels
 * in its own request, straight to private storage, so no request ever carries a form's photos — safe under hosting
 * body limits (e.g. Vercel's 4.5 MB). Each use has its own bucket, and its grants only work for that use.
 *
 *  1. start  — staff asks to upload one image for one slot; the server picks a staging path and returns where to put
 *              it (a Supabase signed upload URL, path-scoped and non-overwriting) plus a signed raw grant.
 *  2. upload — the browser PUTs the bytes to that URL (never through a Server Action).
 *  3. finish — the server re-reads the bytes, checks size and real type (magic bytes), re-encodes (strip metadata,
 *              bound size) to a new path, deletes the raw file, and returns a signed ready grant for that slot.
 *  4. submit — the form sends only grants; the action verifies each one and attaches it (attachUploads): the staged
 *              object is copied to its final path, outside staging/, before the rows that point to it are committed.
 * Anything left under staging/ was never attached and is removed by the cleanup job once no grant can still use it.
 * A failed image affects only its own slot and can be retried on its own.
 */
export type UploadFailure = { ok: false; status: number; error: string; message: string };
const failure = (status: number, error: string, message: string): UploadFailure => ({ ok: false, status, error, message });

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const VIEWS = new Map<string, (typeof REFERENCE_VIEWS)[number]>(REFERENCE_VIEWS.map((v) => [v.view, v]));
const secret = () => serverEnv().SESSION_SECRET;
const labelFor = (use: UploadUse, view?: string) =>
  use === "provenance" ? "Proof of purchase" : use === "counterfeit" ? "Evidence photo" : VIEWS.get(view ?? "")?.label ?? "Photo";
const USES: readonly UploadUse[] = ["reference", "provenance", "counterfeit"];

export async function startUpload(staff: Staff, input: { use?: unknown; view?: unknown; type?: unknown; size?: unknown }, now = Date.now()) {
  const use = USES.find((u) => u === input.use) ?? null;
  if (!use) return failure(400, "bad_use", "Unknown upload.");
  const view = use === "reference" ? (typeof input.view === "string" && VIEWS.has(input.view) ? (input.view as ReferenceView) : null) : undefined;
  if (view === null) return failure(400, "bad_view", "Unknown photo slot.");
  const type = typeof input.type === "string" ? input.type : "";
  if (!(ALLOWED_IMAGE_TYPES as readonly string[]).includes(type)) return failure(415, "bad_type", `${labelFor(use, view)}: use a JPEG, PNG or WebP image.`);
  const size = typeof input.size === "number" ? input.size : -1;
  if (size <= 0 || size > MAX_UPLOAD_BYTES) return failure(413, "too_large", `${labelFor(use, view)}: the image must be 10 MB or smaller.`);

  const bucket = BUCKET_FOR[use];
  const path = `staging/${staff.userId}/${randomUUID()}.${EXT[type]}`;
  const token = signGrant({ t: "raw", use, ...(view ? { view } : {}), s: staff.userId, p: path, e: now + RAW_TTL_MS }, secret());
  const direct = await storage().directUpload(bucket, path, type);
  const target = direct ?? { url: `/api/admin/uploads/local?token=${encodeURIComponent(token)}`, headers: { "content-type": type } };
  return { ok: true as const, token, upload: { method: "PUT" as const, ...target } };
}

/** Local provider only: the browser's PUT for a raw grant (writes once; never overwrites). */
export async function acceptLocalUpload(staff: Staff, token: string, bytes: Uint8Array, now = Date.now()) {
  const g = verifyGrant(token, secret(), { t: "raw", staffId: staff.userId, now });
  if (!g) return failure(403, "bad_grant", "This upload link is not valid any more. Choose the photo again.");
  if (bytes.length === 0 || bytes.length > MAX_UPLOAD_BYTES) return failure(413, "too_large", `${labelFor(g.use, g.view)}: the image must be 10 MB or smaller.`);
  try {
    await storage().put(BUCKET_FOR[g.use], g.p, bytes, "application/octet-stream");
  } catch {
    return failure(409, "exists", "This photo was already uploaded. Choose it again to retry.");
  }
  return { ok: true as const };
}

export async function finishUpload(staff: Staff, token: unknown, now = Date.now()) {
  const g = typeof token === "string" ? verifyGrant(token, secret(), { t: "raw", staffId: staff.userId, now }) : null;
  if (!g) return failure(403, "bad_grant", "This upload is not valid any more. Choose the photo again.");
  const label = labelFor(g.use, g.view);
  const bucket = BUCKET_FOR[g.use];
  const raw = await storage().get(bucket, g.p);
  if (!raw) return failure(409, "not_uploaded", `${label}: the upload didn't finish. Try again.`);
  try {
    const problem = imageProblem(label, raw.length, raw);
    if (problem) return failure(415, "bad_image", problem);
    let processed: Uint8Array;
    try {
      processed = (await processImage(raw)).bytes; // auto-orient, strip all metadata, bound size, re-encode JPEG
    } catch {
      return failure(422, "unreadable", `${label}: this image couldn't be read. Try another photo.`);
    }
    const path = `${STAGING_PREFIX}${staff.userId}/${randomUUID()}.jpg`; // still unattached: stays in staging/
    await storage().put(bucket, path, processed, "image/jpeg");
    const ready = signGrant({ t: "ready", use: g.use, ...(g.view ? { view: g.view } : {}), s: staff.userId, p: path, n: processed.length, e: now + READY_TTL_MS }, secret());
    return { ok: true as const, token: ready, bytes: processed.length };
  } finally {
    await storage().remove(bucket, [g.p]).catch(() => undefined); // raw bytes never kept
  }
}

/** Verifier for submitted ready grants, bound to the submitting staff member. */
export function readyVerifier(staffId: string, now = Date.now()): (token: string) => VerifiedUpload | null {
  return (token) => {
    const g = verifyGrant(token, secret(), { t: "ready", staffId, now });
    return g ? { use: g.use, ...(g.view ? { view: g.view } : {}), path: g.p, bytes: g.n ?? 0 } : null;
  };
}

/**
 * Attaches verified staged uploads: copies each to its final path (never overwriting) so the database rows can point
 * outside staging/. Returns the final paths plus hooks for the caller's transaction:
 *  - onError: removes the copies this attempt made (staged originals stay, so staff can simply save again);
 *  - afterCommit: removes the staged originals (best effort — the cleanup job removes any left behind).
 * A final object that already exists is refused (never reused): callers have already checked that no row points at it,
 * so it can only belong to a concurrent save of the same grants or an earlier save that failed — neither may be shared.
 */
export async function attachUploads(items: { bucket: UploadBucket; stagingPath: string }[]) {
  const created: { bucket: UploadBucket; path: string }[] = [];
  const finals: string[] = [];
  const rollback = async () => {
    for (const c of created) await storage().remove(c.bucket, [c.path]).catch(() => undefined);
  };
  for (const it of items) {
    if (!it.stagingPath.startsWith(STAGING_PREFIX)) { await rollback(); return { ok: false as const }; }
    const to = finalPathFor(it.stagingPath);
    const r = await storage().copy(it.bucket, it.stagingPath, to);
    if (r !== "copied") { await rollback(); return { ok: false as const }; }
    created.push({ bucket: it.bucket, path: to });
    finals.push(to);
  }
  return {
    ok: true as const,
    finals,
    onError: rollback,
    afterCommit: async () => {
      for (const it of items) await storage().remove(it.bucket, [it.stagingPath]).catch(() => undefined);
    }
  };
}
