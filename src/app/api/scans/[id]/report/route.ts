import { isDemoMode } from "@/lib/server/demo";
import { demoUnavailable } from "@/lib/server/demo-routes";
import { auth } from "@/lib/server/auth";
import { assertSameOrigin, fail, json, limit, UUID_RE } from "@/lib/server/http";
import { MAX_UPLOAD_BYTES } from "@/lib/security/upload";
import { ReportInput, submitReport } from "@/lib/server/user-actions";

/** PRD §38: report a concerning product. Enters as unverified intelligence. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (isDemoMode()) return demoUnavailable(); // demo scans have no stored result and nothing is persisted
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail(404, "not_found");
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  const userId = await auth().currentUserId();
  if (!userId) return fail(401, "verification_required");
  if (!(await limit("product_report", 5, 3600, userId))) return fail(429, "rate_limited");
  if (Number(req.headers.get("content-length") ?? "0") > 4 * MAX_UPLOAD_BYTES + 64 * 1024) return fail(413, "too_large");
  const form = await req.formData().catch(() => null);
  if (!form) return fail(400, "invalid_input");
  const str = (k: string) => (typeof form.get(k) === "string" && String(form.get(k)).trim() ? String(form.get(k)) : undefined);
  const input = ReportInput.safeParse({ whereBought: str("whereBought"), generalLocation: str("generalLocation"), purchaseDate: str("purchaseDate"), notes: str("notes") });
  if (!input.success) return fail(400, "invalid_input");
  const files = form.getAll("images").filter((f): f is File => f instanceof File && f.size > 0);
  if (files.some((f) => f.size > MAX_UPLOAD_BYTES)) return fail(413, "too_large");
  const images = await Promise.all(files.map(async (f) => new Uint8Array(await f.arrayBuffer())));
  const r = await submitReport(userId, id, input.data, images);
  if (r.ok) return json({ ok: true }, 201);
  return fail({ not_found: 404, already_reported: 409, invalid_image: 400, invalid_input: 400 }[r.reason], r.reason);
}
