import { isDemoMode } from "@/lib/server/demo";
import { demoUnavailable } from "@/lib/server/demo-routes";
import { auth } from "@/lib/server/auth";
import { assertSameOrigin, fail, json, limit, UUID_RE } from "@/lib/server/http";
import { MAX_UPLOAD_BYTES } from "@/lib/security/upload";
import { MAX_REQUEST_IMAGES, RequestInput, requestVerification } from "@/lib/server/user-actions";

/**
 * PRD §39: request product verification when trusted references are unavailable ("Product not found").
 * multipart/form-data: productName, manufacturerName?, notifyEmail?, scanImageId? (a photo from this scan, kept from the
 * prefill), images[] (optional extra photos; scan photo + extras ≤ 3).
 * application/json is still accepted (no images).
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (isDemoMode()) return demoUnavailable(); // demo scans have no stored result and nothing is persisted
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail(404, "not_found");
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  const userId = await auth().currentUserId();
  if (!userId) return fail(401, "verification_required");
  if (!(await limit("verification_request", 10, 3600, userId))) return fail(429, "rate_limited");
  if (Number(req.headers.get("content-length") ?? "0") > MAX_REQUEST_IMAGES * MAX_UPLOAD_BYTES + 64 * 1024) return fail(413, "too_large");

  let fields: Record<string, string | undefined>;
  let images: Uint8Array[] = [];
  let scanImageId: string | null = null;
  if ((req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    if (!form) return fail(400, "invalid_input");
    const str = (k: string) => (typeof form.get(k) === "string" && String(form.get(k)).trim() ? String(form.get(k)) : undefined);
    fields = { productName: str("productName"), manufacturerName: str("manufacturerName"), notifyEmail: str("notifyEmail") };
    const files = form.getAll("images").filter((f): f is File => f instanceof File && f.size > 0);
    // The scan photo the person kept attached (prefilled): referenced by id, copied server-side — never re-uploaded.
    const kept = str("scanImageId");
    if (kept !== undefined && !UUID_RE.test(kept)) return fail(400, "invalid_input");
    scanImageId = kept ?? null;
    if (files.length + (scanImageId ? 1 : 0) > MAX_REQUEST_IMAGES) return fail(400, "invalid_input");
    if (files.some((f) => f.size > MAX_UPLOAD_BYTES)) return fail(413, "too_large");
    images = await Promise.all(files.map(async (f) => new Uint8Array(await f.arrayBuffer())));
  } else {
    fields = ((await req.json().catch(() => null)) ?? {}) as Record<string, string | undefined>;
  }
  const body = RequestInput.safeParse(fields);
  if (!body.success) return fail(400, body.error.issues.some((i) => i.path[0] === "notifyEmail") ? "invalid_email" : "invalid_input");
  const r = await requestVerification(userId, id, body.data, images, scanImageId);
  // 201 + the new request's id ONLY after the request and its photos are committed; the form shows success only then.
  if (r.ok) return json({ ok: true, requestId: r.requestId }, 201);
  return fail({ not_found: 404, already_requested: 409, invalid_image: 400, invalid_input: 400, storage_unavailable: 503, database_unavailable: 503,
    scan_photo_unavailable: 422, outcome_unknown: 503 }[r.reason], r.reason);
}
