import { isDemoMode } from "@/lib/server/demo";
import { demoAnalyze } from "@/lib/server/demo-routes";
import { accessFor, assertSameOrigin, fail, json, limit, scanErrorResponse, UUID_RE } from "@/lib/server/http";
import { analyze } from "@/lib/server/scans";

export const maxDuration = 120;

/** Runs verification. The verdict is stored but NOT returned: it is revealed only to the verified owner (PRD §5). */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (isDemoMode()) return demoAnalyze(id); // no rate-limit DB, accessFor(), analyze(), DB or AI
  if (!UUID_RE.test(id)) return fail(404, "not_found");
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  if (!(await limit("scan_analyze", 10, 3600))) return fail(429, "rate_limited"); // bounds AI cost per client (PRD §52)
  try {
    return json(await analyze(id, await accessFor(id)));
  } catch (e) {
    return scanErrorResponse(e);
  }
}
