/**
 * Signed upload grants for staff reference photos (per-image uploads, never one large multipart request).
 *
 * A grant is an HMAC-signed, expiring statement made by the server: "staff member S may upload / has uploaded the
 * image at PATH in BUCKET, for USE (reference view V, proof of purchase, or counterfeit evidence)". The client only
 * carries grants; it never chooses a path, bucket, view or owner. Every grant is verified server-side before use, and
 * a grant for one use can never be used for another (each use has its own bucket and form fields).
 *
 *  raw   — issued before upload: where the browser may put the unprocessed bytes.
 *  ready — issued after the server validated and re-encoded the image: the processed object a form may attach.
 *
 * Both live under "staging/" until a save attaches them; attaching copies the object to its final path (the same path
 * without the "staging/" prefix). Anything still under "staging/" is therefore unattached by construction.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { REFERENCE_VIEWS, type ReferenceView } from "./intake";

export type UploadUse = "reference" | "provenance" | "counterfeit";
export type UploadBucket = "reference-assets" | "reference-provenance" | "counterfeit-assets";
export const BUCKET_FOR: Record<UploadUse, UploadBucket> = {
  reference: "reference-assets",
  provenance: "reference-provenance",
  counterfeit: "counterfeit-assets"
};
export const UPLOAD_BUCKETS: readonly UploadBucket[] = Object.values(BUCKET_FOR);
export interface UploadGrant {
  t: "raw" | "ready";
  use: UploadUse;
  /** Reference view (exact, from the slot it was uploaded in); absent for provenance. */
  view?: ReferenceView;
  /** Staff user the grant belongs to. */
  s: string;
  /** Object path in BUCKET_FOR[use], chosen by the server. */
  p: string;
  /** Processed size in bytes (ready grants). */
  n?: number;
  /** Expiry, epoch milliseconds. */
  e: number;
}

export const RAW_TTL_MS = 2 * 60 * 60 * 1000; // matches Supabase signed upload URLs (2 h)
export const READY_TTL_MS = 24 * 60 * 60 * 1000; // a form can be finished later the same day
/**
 * Unattached staging objects older than this are deleted by the cleanup job. It is twice the longest grant lifetime,
 * so no object can be removed while a grant that could still attach it is valid (a ready grant is minted when its
 * object is written and expires 24 h later; clock skew of hours is still covered).
 */
export const STAGING_MAX_AGE_MS = 48 * 60 * 60 * 1000;
export const STAGING_PREFIX = "staging/";
/** Where an attached upload lives: its staging path without the prefix (deterministic, so reuse is detectable). */
export const finalPathFor = (stagingPath: string) => stagingPath.slice(STAGING_PREFIX.length);

const VIEWS = new Set<string>(REFERENCE_VIEWS.map((v) => v.view));
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const RAW_PATH = new RegExp(`^staging/${UUID}/${UUID}\\.(jpg|png|webp)$`);
const READY_PATH = new RegExp(`^staging/${UUID}/${UUID}\\.jpg$`);

const key = (secret: string) => createHash("sha256").update(`pova-reference-upload:${secret}`).digest();
const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export function signGrant(g: UploadGrant, secret: string): string {
  const body = b64(JSON.stringify(g));
  return `${body}.${b64(createHmac("sha256", key(secret)).update(body).digest())}`;
}

/** Returns the grant only if the signature, shape, expiry and owner all check out. */
export function verifyGrant(token: string, secret: string, expect: { t: UploadGrant["t"]; staffId: string; now?: number }): UploadGrant | null {
  if (typeof token !== "string" || token.length > 2048) return null;
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return null;
  const want = createHmac("sha256", key(secret)).update(body).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let g: UploadGrant;
  try { g = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as UploadGrant; } catch { return null; }
  if (g.t !== expect.t || g.s !== expect.staffId || typeof g.e !== "number" || g.e < (expect.now ?? Date.now())) return null;
  if (g.use !== "reference" && g.use !== "provenance" && g.use !== "counterfeit") return null;
  if (g.use === "reference" ? !g.view || !VIEWS.has(g.view) : g.view !== undefined) return null;
  if (!(g.t === "raw" ? RAW_PATH : READY_PATH).test(g.p) || !g.p.startsWith(`staging/${g.s}/`)) return null;
  return g;
}
