import { isDemoMode } from "@/lib/server/demo";
import { demoScanProgress } from "@/lib/server/demo-routes";
import { accessFor, fail, json, limit, scanErrorResponse, UUID_RE } from "@/lib/server/http";
import { scanResume } from "@/lib/server/scans";

/**
 * Restores the scanner after a page reload: status plus (while capturing) the current progress. Read-only, no AI
 * request, owner / pre-auth cookie holder only — the same uniform not_found as every scan route for anyone else.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (isDemoMode()) return demoScanProgress(id);
  if (!UUID_RE.test(id)) return fail(404, "not_found");
  if (!(await limit("scan_progress", 60, 600))) return fail(429, "rate_limited");
  try {
    return json(await scanResume(id, await accessFor(id)));
  } catch (e) {
    return scanErrorResponse(e);
  }
}
