import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { validateImageUpload } from "@/lib/security/upload";
import { asService, asUser } from "./db";
import { processImage } from "./image";
import { storage } from "./storage";

/** PRD §37 scan history — runs as the user, so RLS returns only their own scans. */
export interface HistoryItem {
  scanId: string;
  createdAt: string;
  productName: string | null;
  verdict: string | null;
  confidence: string | null;
  thumbnailId: string | null;
}

export async function listHistory(userId: string): Promise<HistoryItem[]> {
  return asUser(userId, async (tx) => {
    const rows = await tx<{ id: string; created_at: Date; verdict: string | null; confidence: string | null; product: string | null; thumb: string | null }[]>`
      select s.id, s.created_at, r.verdict, r.confidence,
             (select p.brand || ' ' || p.name || ' · ' || v.net_content from public.product_variants v
                join public.products p on p.id = v.product_id where v.id = s.variant_id) as product,
             (select i.id from public.scan_images i where i.scan_id = s.id and i.usable and i.purged_at is null order by i.created_at limit 1) as thumb
      from public.scans s left join public.verification_results r on r.scan_id = s.id
      where s.user_id = ${userId} and s.status = 'completed'
      order by s.created_at desc limit 100`;
    return rows.map((r) => ({ scanId: r.id, createdAt: r.created_at.toISOString(), productName: r.product, verdict: r.verdict, confidence: r.confidence, thumbnailId: r.thumb }));
  });
}

// ---------------------------------------------------------------- PRD §38 report a product
export const ReportInput = z.object({
  whereBought: z.string().trim().max(200).optional(),
  generalLocation: z.string().trim().max(120).optional(),
  purchaseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  notes: z.string().trim().max(2000).optional()
});
const MAX_REPORT_IMAGES = 4;

export type ReportResult = { ok: true } | { ok: false; reason: "not_found" | "already_reported" | "invalid_image" | "invalid_input" };

/**
 * A report enters as UNVERIFIED intelligence (status forced by RLS) and is queued for human review.
 * It never changes a verdict and never publicly names a store (PRD §38, §44).
 */
export async function submitReport(userId: string, scanId: string, input: z.infer<typeof ReportInput>, images: Uint8Array[]): Promise<ReportResult> {
  if (images.length > MAX_REPORT_IMAGES) return { ok: false, reason: "invalid_input" };
  for (const img of images) if (!validateImageUpload(img).ok) return { ok: false, reason: "invalid_image" };
  const today = new Date().toISOString().slice(0, 10);
  if (input.purchaseDate && input.purchaseDate > today) return { ok: false, reason: "invalid_input" };

  let reportId: string;
  try {
    reportId = await asUser(userId, async (tx) => {
      const [owned] = await tx<{ id: string }[]>`select id from public.scans where id = ${scanId} and user_id = ${userId}`;
      if (!owned) throw new Error("not_found");
      const [r] = await tx<{ id: string }[]>`
        insert into public.user_product_reports (user_id, scan_id, where_bought, general_location, purchase_date, notes)
        values (${userId}, ${scanId}, ${input.whereBought || null}, ${input.generalLocation || null}, ${input.purchaseDate || null}, ${input.notes || null})
        returning id`;
      if (!r) throw new Error("insert_failed");
      return r.id;
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg === "not_found") return { ok: false, reason: "not_found" };
    if (msg.includes("upr_one_per_scan")) return { ok: false, reason: "already_reported" };
    throw e;
  }

  const stored: string[] = [];
  for (const img of images) {
    const processed = await processImage(img);
    const p = `${reportId}/${randomUUID()}.jpg`;
    await storage().put("report-images", p, processed.bytes, "image/jpeg");
    stored.push(p);
  }
  await asService(async (tx) => {
    for (const p of stored) await tx`insert into public.user_report_images (report_id, storage_path, mime_type) values (${reportId}, ${p}, 'image/jpeg')`;
    await tx`insert into public.counterfeit_reports (user_report_id, summary) values (${reportId}, 'User report (unverified)')`;
    await tx`insert into public.admin_reviews (subject_type, subject_id, reasons) values ('user_report', ${reportId}, ${["New user report — unverified"]})`;
  });
  return { ok: true };
}

// ---------------------------------------------------------------- PRD §39 request product verification
export const MAX_REQUEST_IMAGES = 3;
export const RequestInput = z.object({
  productName: z.string().trim().min(2).max(160),
  manufacturerName: z.string().trim().max(160).optional(),
  description: z.string().trim().max(1000).optional(),
  /** Where to notify the person once the product is added (prefilled from an email-verified account). */
  notifyEmail: z.string().trim().toLowerCase().max(254).regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/).optional()
});
export type RequestResult =
  | { ok: true; requestId: string }
  | { ok: false; reason: "not_found" | "already_requested" | "invalid_image" | "invalid_input" | "storage_unavailable" | "database_unavailable"
      | "scan_photo_unavailable" | "outcome_unknown" };

/**
 * True when a database error proves the transaction did NOT commit: the server itself rejected a statement (an error
 * with a SQLSTATE), other than a connection-class error. A lost connection (postgres.js CONNECTION_* / socket errors,
 * SQLSTATE class 08, or a server shutdown during the commit) is AMBIGUOUS: the commit may have succeeded on the server
 * before the reply was lost.
 */
export function provesRollback(e: unknown): boolean {
  if (e instanceof RequestNotSaved) return true;
  const err = e as { severity?: unknown; code?: unknown } | null;
  if (!err || typeof err.severity !== "string" || typeof err.code !== "string") return false;
  return !err.code.startsWith("08") && !["40003", "57P01", "57P02", "57P03"].includes(err.code);
}
/** Thrown inside the transaction before commit, so it always means "rolled back". */
class RequestNotSaved extends Error {}

// ---------------------------------------------------------------- Product not found: prefill from the scan
export interface RequestPrefill {
  /** Product name as read from the packaging (brand + name + size), or "" when it wasn't read. Never a category. */
  productName: string;
  /** The legal manufacturer as printed ("Manufactured by …"), or "" when it wasn't read. Never the brand. */
  manufacturerName: string;
  /** The clearest usable photo from the scan (a confirmed front first), served only to its owner. */
  image: { id: string } | null;
}

const norm = (v: string) => v.replace(/\s+/g, " ").trim();
/** The value most photos agree on (ties: the latest), from usable photos only. */
function consensus(values: string[]): string {
  const counts = new Map<string, { n: number; v: string }>();
  for (const v of values.map(norm).filter(Boolean)) {
    const k = v.toLowerCase();
    const c = counts.get(k);
    counts.set(k, { n: (c?.n ?? 0) + 1, v });
  }
  let best: { n: number; v: string } | null = null;
  for (const c of counts.values()) if (!best || c.n >= best.n) best = c;
  return best?.v ?? "";
}

/** Usable, not-yet-purged photos of an owned scan, best product-identifying photo first. */
async function scanPhotosByQuality(scanId: string) {
  return asService((tx) => tx<{ id: string }[]>`
    select i.id from public.scan_images i
    where i.scan_id = ${scanId} and i.usable and i.purged_at is null
    order by
      exists (select 1 from public.extracted_features f where f.image_id = i.id and f.feature_key = 'surface_observation'
              and f.value->>'surface' = 'front' and f.value->>'confidence' = 'high') desc,
      exists (select 1 from public.extracted_features f where f.image_id = i.id and f.feature_key = 'surface_observation'
              and f.value->>'surface' = 'front' and f.value->>'confidence' = 'medium') desc,
      exists (select 1 from public.scan_evidence e where e.image_id = i.id and e.item = 'product_identity') desc,
      i.created_at`);
}

/**
 * What the scan already read, for the "Product not found" request form. Reuses the stored extraction (no AI call);
 * owner-only: the scan must belong to this user (checked under RLS) before anything is read.
 */
export async function requestPrefill(userId: string, scanId: string): Promise<RequestPrefill> {
  const owned = await asUser(userId, async (tx) => (await tx`select id from public.scans where id = ${scanId} and user_id = ${userId}`).length > 0);
  if (!owned) return { productName: "", manufacturerName: "", image: null };
  const rows = await asService((tx) => tx<{ feature_key: string; value: unknown }[]>`
    select f.feature_key, f.value from public.extracted_features f join public.scan_images i on i.id = f.image_id and i.usable
    where f.scan_id = ${scanId} and f.feature_key in ('observed_brand', 'observed_product_name', 'observed_net_content', 'observed_manufacturer')
    order by f.created_at`);
  const [best] = await scanPhotosByQuality(scanId);
  return { ...composePrefill(rows), image: best ? { id: best.id } : null };
}

/**
 * Product name + manufacturer from the observations of usable photos (pure). The name is what the packaging
 * says (brand + product name + size), only when a product NAME was read — a brand or size alone isn't a name.
 * The manufacturer is only the legal manufacturer field (never the brand). Unknown → "".
 */
export function composePrefill(rows: { feature_key: string; value: unknown }[]): { productName: string; manufacturerName: string } {
  const pick = (k: string) => consensus(rows.filter((r) => r.feature_key === k && typeof r.value === "string").map((r) => r.value as string));
  const brand = pick("observed_brand");
  const name = pick("observed_product_name");
  const size = pick("observed_net_content");
  const withBrand = brand && !name.toLowerCase().startsWith(brand.toLowerCase()) ? `${brand} ${name}` : name;
  const productName = name ? norm(size && !withBrand.toLowerCase().includes(size.toLowerCase()) ? `${withBrand} ${size}` : withBrand).slice(0, 160) : "";
  return { productName, manufacturerName: pick("observed_manufacturer").slice(0, 160) };
}

/**
 * PRD §39 request. The scan's own photos stay linked via scan_id (never re-uploaded by the person). `scanImageId`
 * (optional) is the scan photo the person kept attached in the form: it's copied server-side from the private scan
 * store into the request's private store (scan photos are purged after the retention period; the request keeps its
 * copy). `images` are OPTIONAL extra photos; scan photo + extras ≤ 3, validated and re-encoded, stored privately.
 *
 * Reliability (Phase 40A final remediation, Product Not Found investigation):
 *  1. Everything that can fail on bad input (image validation, re-encoding) happens BEFORE anything is stored.
 *  2. Ownership and "already requested" are checked first, as the signed-in user (row-level security applies).
 *  3. The request id is generated here and the photos are stored under request-images/<request id>/ FIRST.
 *  4. ONE database transaction then inserts the request — as the signed-in user, so the insert policy (own scan, own
 *     user id, status 'unverified') still applies — and its photo rows (as the server's service role, the only role
 *     allowed to write them, exactly as before). Either both commit or neither does.
 *  5. If storing a photo or the transaction fails, every photo already stored for this attempt is removed and the
 *     caller gets an explicit failure — never a success, never a request without the photos it was sent with.
 *  6. A second submission for the same scan (double click, retry after a lost response, a concurrent tab) is answered
 *     "already_requested": the unique index pvr_one_per_scan makes that race-free, and the losing attempt's photos are
 *     removed. Only a confirmed commit returns ok with the request id.
 *  7. A lost database connection during the transaction is ambiguous (the commit may have happened). The server then
 *     looks the request up by its generated id: found → it WAS saved (ok, photos kept); not found or the lookup fails →
 *     "outcome_unknown" (the person is told it couldn't be confirmed, never success and never failure), and the photos
 *     are NOT removed — a commit could still be landing. A retry is safe: if the first attempt was saved, the pre-check
 *     answers "already_requested". Photos of an attempt that really did not commit are removed later by the bounded
 *     orphan cleanup (scripts/cleanup-request-photos.ts), which never touches a folder whose request id exists.
 *  8. A kept scan photo that is no longer available (purged, unusable or missing) is refused with
 *     "scan_photo_unavailable" BEFORE anything is stored, so the form never implies it was sent; the person can submit
 *     again without it.
 * Residual: if the server process dies between step 3 and the end of step 4, the photos of that attempt remain in the
 * private bucket without a request row until the orphan cleanup's grace period passes. No request row can exist
 * without its photos.
 */
export async function requestVerification(userId: string, scanId: string, input: z.infer<typeof RequestInput>, images: Uint8Array[] = [], scanImageId: string | null = null): Promise<RequestResult> {
  if (images.length + (scanImageId ? 1 : 0) > MAX_REQUEST_IMAGES) return { ok: false, reason: "invalid_input" };
  for (const img of images) if (!validateImageUpload(img).ok) return { ok: false, reason: "invalid_image" };

  // 1–2. Ownership + existing request, as the user (RLS).
  let pre: { variantId: string | null; existing: string | null } | null;
  try {
    pre = await asUser(userId, async (tx) => {
      const [owned] = await tx<{ id: string; variant_id: string | null }[]>`select id, variant_id from public.scans where id = ${scanId} and user_id = ${userId}`;
      if (!owned) return null;
      const [existing] = await tx<{ id: string }[]>`select id from public.product_verification_requests where user_id = ${userId} and scan_id = ${scanId}`;
      return { variantId: owned.variant_id, existing: existing?.id ?? null };
    });
  } catch (e) {
    console.error(`[request] could not check the scan; nothing saved: ${e instanceof Error ? e.message.slice(0, 200) : "error"}`);
    return { ok: false, reason: "database_unavailable" };
  }
  if (!pre) return { ok: false, reason: "not_found" };
  if (pre.existing) return { ok: false, reason: "already_requested" };
  const variantId = pre.variantId;

  // 1. Prepare every photo before storing anything.
  const photos: Uint8Array[] = [];
  if (scanImageId) {
    // Only a usable, unpurged photo of THIS scan (ownership was checked above). If it is gone, say so before anything is
    // stored — never save the request as if the photo had been sent.
    let row: { storage_path: string } | undefined;
    try {
      [row] = await asService((tx) => tx<{ storage_path: string }[]>`
        select storage_path from public.scan_images where id = ${scanImageId} and scan_id = ${scanId} and usable and purged_at is null`);
    } catch {
      return { ok: false, reason: "database_unavailable" };
    }
    if (!row) return { ok: false, reason: "scan_photo_unavailable" };
    let bytes: Uint8Array | null;
    try {
      bytes = await storage().get("scan-images", row.storage_path);
    } catch {
      return { ok: false, reason: "storage_unavailable" }; // temporary: the photo may be readable on retry
    }
    if (!bytes) return { ok: false, reason: "scan_photo_unavailable" };
    photos.push(bytes); // already validated + re-encoded when it was scanned
  }
  for (const img of images) {
    try {
      photos.push((await processImage(img)).bytes);
    } catch {
      return { ok: false, reason: "invalid_image" };
    }
  }

  // 3. Store the photos under the new request's id.
  const requestId = randomUUID();
  const stored: string[] = [];
  const discard = async () => {
    if (!stored.length) return;
    await storage().remove("request-images", stored).catch((e: unknown) => {
      console.error(`[request] could not remove ${stored.length} photo(s) of an unsaved request ${requestId}: ${e instanceof Error ? e.message : "error"}`);
    });
  };
  try {
    for (const bytes of photos) {
      const p = `${requestId}/${randomUUID()}.jpg`;
      await storage().put("request-images", p, bytes, "image/jpeg");
      stored.push(p);
    }
  } catch (e) {
    console.error(`[request] photo storage failed; nothing saved: ${e instanceof Error ? e.message : "error"}`);
    await discard();
    return { ok: false, reason: "storage_unavailable" };
  }

  // 4. One transaction: the request (as the user, under RLS) and its photo rows (service role), or nothing.
  try {
    await asUser(userId, async (tx) => {
      const [r] = await tx<{ id: string }[]>`
        insert into public.product_verification_requests (id, user_id, scan_id, variant_id, product_name, manufacturer_name, description, notify_email)
        values (${requestId}, ${userId}, ${scanId}, ${variantId}, ${input.productName}, ${input.manufacturerName || null}, ${input.description || null}, ${input.notifyEmail || null})
        returning id`;
      if (r?.id !== requestId) throw new RequestNotSaved("insert_failed");
      if (stored.length) {
        // Photo rows are written by the service role only (policy); switching role inside the SAME transaction keeps
        // the request and its photos atomic. The request row above was already checked against the user's policy.
        await tx.unsafe("set local role service_role");
        for (const p of stored) await tx`insert into public.product_verification_request_images (request_id, storage_path, mime_type) values (${requestId}, ${p}, 'image/jpeg')`;
      }
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (provesRollback(e)) {
      await discard(); // the server rejected it: nothing was committed, so these photos belong to nothing
      if (msg.includes("pvr_one_per_scan")) return { ok: false, reason: "already_requested" };
      console.error(`[request] could not save the request; nothing saved: ${msg.slice(0, 200)}`);
      return { ok: false, reason: "database_unavailable" };
    }
    // 7. Ambiguous: the connection was lost; the commit may or may not have happened. Reconcile by the request id.
    const saved = await reconcileRequest(requestId);
    if (saved === true) {
      console.warn(`[request] connection lost after commit; request ${requestId} confirmed saved`);
      return { ok: true, requestId };
    }
    console.error(`[request] outcome of request ${requestId} could not be confirmed (${saved === false ? "not found yet" : "lookup failed"}); photos kept for the orphan cleanup`);
    return { ok: false, reason: "outcome_unknown" };
  }
  return { ok: true, requestId };
}

/** Looks the request up by id on a fresh connection: true (saved), false (not found), null (lookup failed). */
async function reconcileRequest(requestId: string): Promise<boolean | null> {
  for (const wait of [0, 250, 1000]) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    try {
      const [row] = await asService((tx) => tx<{ id: string }[]>`select id from public.product_verification_requests where id = ${requestId}`);
      if (row) return true;
    } catch {
      if (wait === 1000) return null;
      continue;
    }
  }
  return false;
}

export async function scanFlags(userId: string, scanId: string): Promise<{ reported: boolean; requested: boolean }> {
  return asUser(userId, async (tx) => {
    const [r] = await tx<{ reported: boolean; requested: boolean }[]>`
      select exists (select 1 from public.user_product_reports where scan_id = ${scanId} and user_id = ${userId}) as reported,
             exists (select 1 from public.product_verification_requests where scan_id = ${scanId} and user_id = ${userId}) as requested`;
    return r ?? { reported: false, requested: false };
  });
}
