import { isDemoMode } from "@/lib/server/demo";
import { demoRemoveImage, demoUnavailable } from "@/lib/server/demo-routes";
import { auth } from "@/lib/server/auth";
import { accessFor, assertSameOrigin, fail, json, limit, scanErrorResponse, UUID_RE } from "@/lib/server/http";
import { getScanImage, removeImage } from "@/lib/server/scans";

/** Streams a private scan image to its owner only. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; imageId: string }> }) {
  if (isDemoMode()) return demoUnavailable(); // demo photos are never stored, so there is nothing to stream
  const { id, imageId } = await params;
  if (!UUID_RE.test(id) || !UUID_RE.test(imageId)) return fail(404, "not_found");
  const userId = await auth().currentUserId();
  if (!userId) return fail(401, "verification_required");
  const bytes = await getScanImage(userId, id, imageId);
  if (!bytes) return fail(404, "not_found");
  return new Response(Buffer.from(bytes), {
    headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=300", "x-content-type-options": "nosniff", "content-disposition": "inline" }
  });
}

/** Removes one photo during capture (owner or pre-auth token holder). Returns recalculated evidence progress. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string; imageId: string }> }) {
  const { id, imageId } = await params;
  if (isDemoMode()) return demoRemoveImage(id, imageId);
  if (!UUID_RE.test(id) || !UUID_RE.test(imageId)) return fail(404, "not_found");
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  if (!(await limit("scan_upload", 60, 600))) return fail(429, "rate_limited");
  try {
    return json(await removeImage(id, await accessFor(id), imageId));
  } catch (e) {
    return scanErrorResponse(e);
  }
}
