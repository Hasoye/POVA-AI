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
export type RequestResult = { ok: true } | { ok: false; reason: "not_found" | "already_requested" | "invalid_image" | "invalid_input" };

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
 */
export async function requestVerification(userId: string, scanId: string, input: z.infer<typeof RequestInput>, images: Uint8Array[] = [], scanImageId: string | null = null): Promise<RequestResult> {
  if (images.length + (scanImageId ? 1 : 0) > MAX_REQUEST_IMAGES) return { ok: false, reason: "invalid_input" };
  for (const img of images) if (!validateImageUpload(img).ok) return { ok: false, reason: "invalid_image" };
  let requestId: string;
  try {
    requestId = await asUser(userId, async (tx) => {
      const [owned] = await tx<{ id: string; variant_id: string | null }[]>`select id, variant_id from public.scans where id = ${scanId} and user_id = ${userId}`;
      if (!owned) throw new Error("not_found");
      const [r] = await tx<{ id: string }[]>`
        insert into public.product_verification_requests (user_id, scan_id, variant_id, product_name, manufacturer_name, description, notify_email)
        values (${userId}, ${scanId}, ${owned.variant_id}, ${input.productName}, ${input.manufacturerName || null}, ${input.description || null}, ${input.notifyEmail || null})
        returning id`;
      if (!r) throw new Error("insert_failed");
      return r.id;
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg === "not_found") return { ok: false, reason: "not_found" };
    if (msg.includes("pvr_one_per_scan")) return { ok: false, reason: "already_requested" };
    throw e;
  }
  const stored: string[] = [];
  if (scanImageId) {
    // Only a usable, unpurged photo of THIS (owned) scan; anything else is ignored, never an error that leaks existence.
    const [row] = await asService((tx) => tx<{ storage_path: string }[]>`
      select storage_path from public.scan_images where id = ${scanImageId} and scan_id = ${scanId} and usable and purged_at is null`);
    const bytes = row ? await storage().get("scan-images", row.storage_path) : null;
    if (bytes) {
      const p = `${requestId}/${randomUUID()}.jpg`;
      await storage().put("request-images", p, bytes, "image/jpeg"); // already validated + re-encoded when it was scanned
      stored.push(p);
    }
  }
  for (const img of images) {
    const processed = await processImage(img);
    const p = `${requestId}/${randomUUID()}.jpg`;
    await storage().put("request-images", p, processed.bytes, "image/jpeg");
    stored.push(p);
  }
  if (stored.length) {
    await asService(async (tx) => {
      for (const p of stored) await tx`insert into public.product_verification_request_images (request_id, storage_path, mime_type) values (${requestId}, ${p}, 'image/jpeg')`;
    });
  }
  return { ok: true };
}

export async function scanFlags(userId: string, scanId: string): Promise<{ reported: boolean; requested: boolean }> {
  return asUser(userId, async (tx) => {
    const [r] = await tx<{ reported: boolean; requested: boolean }[]>`
      select exists (select 1 from public.user_product_reports where scan_id = ${scanId} and user_id = ${userId}) as reported,
             exists (select 1 from public.product_verification_requests where scan_id = ${scanId} and user_id = ${userId}) as requested`;
    return r ?? { reported: false, requested: false };
  });
}
