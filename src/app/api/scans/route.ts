import { isDemoMode } from "@/lib/server/demo";
import { demoCreateScan } from "@/lib/server/demo-routes";
import { auth } from "@/lib/server/auth";
import { assertSameOrigin, fail, json, limit, scanErrorResponse, setPreAuth } from "@/lib/server/http";
import { createScan } from "@/lib/server/scans";

/** Start a scan. Anyone may scan before verifying (PRD §5); pre-auth scans get a one-time httpOnly token. */
export async function POST() {
  if (isDemoMode()) return demoCreateScan(); // no rate-limit DB, auth, createScan or storage
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  if (!(await limit("scan_create", 20, 3600))) return fail(429, "rate_limited");
  try {
    const userId = await auth().currentUserId();
    const { scanId, token } = await createScan(userId);
    if (token) await setPreAuth(scanId, token);
    return json({ scanId, authenticated: userId !== null }, 201);
  } catch (e) {
    return scanErrorResponse(e);
  }
}
