import { isDemoMode } from "@/lib/server/demo";
import { demoUnavailable } from "@/lib/server/demo-routes";
import { accessFor, assertSameOrigin, fail, json, limit, scanErrorResponse, UUID_RE } from "@/lib/server/http";
import { noteHeldView } from "@/lib/server/scans";

/**
 * The scanner has shown views it already captured for a while (it sent nothing). The server may count that as an
 * idle inspection attempt so the inspection can move past a detail that isn't there. Never an AI request.
 */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (isDemoMode()) return demoUnavailable();
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail(404, "not_found");
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  if (!(await limit("scan_held", 30, 600))) return fail(429, "rate_limited");
  try {
    return json(await noteHeldView(id, await accessFor(id)));
  } catch (e) {
    return scanErrorResponse(e);
  }
}
