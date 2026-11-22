import { isDemoMode } from "@/lib/server/demo";
import { demoAddImage } from "@/lib/server/demo-routes";
import { accessFor, assertSameOrigin, fail, json, limit, scanErrorResponse, UUID_RE } from "@/lib/server/http";
import { MAX_UPLOAD_BYTES } from "@/lib/security/upload";
import { addImage } from "@/lib/server/scans";

const HINTS = new Set(["show_front", "show_back_label", "show_barcode", "show_manufacturer_details", "show_bottom", "move_closer_expiry", "rotate_slowly"]);

/** Add one captured frame or photo. Returns adaptive evidence progress (PRD §7–§9). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (isDemoMode()) return demoAddImage(req, id); // validate + discard bytes; metadata only
  if (!UUID_RE.test(id)) return fail(404, "not_found");
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  if (!(await limit("scan_upload", 60, 600))) return fail(429, "rate_limited");
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > MAX_UPLOAD_BYTES + 64 * 1024) return fail(413, "too_large");
  try {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof Blob)) return fail(400, "missing_file");
    if (file.size > MAX_UPLOAD_BYTES) return fail(413, "too_large");
    const source = String(form.get("source") ?? "camera");
    const hint = String(form.get("hint") ?? "");
    const replaces = form.get("replaces") ? String(form.get("replaces")) : null;
    if (replaces !== null && !UUID_RE.test(replaces)) return fail(400, "invalid_replaces");
    const progress = await addImage(id, await accessFor(id), {
      bytes: new Uint8Array(await file.arrayBuffer()),
      source: source === "gallery" ? "gallery" : source === "guided" ? "guided" : "camera",
      role: form.get("role") ? String(form.get("role")) : null,
      hint: HINTS.has(hint) ? hint : null,
      replaces
    });
    return json(progress);
  } catch (e) {
    return scanErrorResponse(e);
  }
}
