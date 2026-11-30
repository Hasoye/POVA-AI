import { isDemoMode } from "@/lib/server/demo";
import { demoUnavailable } from "@/lib/server/demo-routes";
import { accessFor, assertSameOrigin, fail, json, limit, scanErrorResponse, UUID_RE } from "@/lib/server/http";
import { skipObjective } from "@/lib/server/scans";

/**
 * "Can't find it?" for an optional-to-find detail (the barcode). Same protections as every scan route: same-origin,
 * rate limit, owner / pre-auth cookie only. Never an AI request; never claims the detail is absent.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (isDemoMode()) return demoUnavailable();
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail(404, "not_found");
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  if (!(await limit("scan_skip", 10, 600))) return fail(429, "rate_limited");
  const body = (await req.json().catch(() => null)) as { objective?: unknown } | null;
  if (!body || body.objective !== "barcode") return fail(400, "invalid_input");
  try {
    return json(await skipObjective(id, await accessFor(id), body.objective));
  } catch (e) {
    return scanErrorResponse(e);
  }
}
