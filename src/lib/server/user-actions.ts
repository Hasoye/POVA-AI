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

/**
 * PRD §39 request. The scan's own photos stay linked via scan_id (never re-uploaded); `images` are OPTIONAL
 * extra photos only (max 3), validated and re-encoded like every other upload, stored privately.
 */
export async function requestVerification(userId: string, scanId: string, input: z.infer<typeof RequestInput>, images: Uint8Array[] = []): Promise<RequestResult> {
  if (images.length > MAX_REQUEST_IMAGES) return { ok: false, reason: "invalid_input" };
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
