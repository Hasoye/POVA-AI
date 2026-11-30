import { requireStaffApi } from "@/lib/server/admin-api";
import { fail, json } from "@/lib/server/http";
import { aiUsageReport } from "@/lib/server/ai-guard";

export const dynamic = "force-dynamic";

/** Admin-only JSON view of application-tracked AI usage (no keys, images or personal data). */
export async function GET() {
  const staff = await requireStaffApi();
  if (!staff?.isAdmin) return fail(401, "unauthorized");
  return json(await aiUsageReport());
}
