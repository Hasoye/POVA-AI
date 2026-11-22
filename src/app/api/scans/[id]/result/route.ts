import { auth } from "@/lib/server/auth";
import { fail, json, UUID_RE } from "@/lib/server/http";
import { getResult } from "@/lib/server/scans";

/** Owner-only (RLS). Unauthenticated callers never receive a verdict. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail(404, "not_found");
  const userId = await auth().currentUserId();
  if (!userId) return fail(401, "verification_required");
  const result = await getResult(userId, id);
  return result ? json(result) : fail(404, "not_found");
}
