import { requireStaffApi } from "@/lib/server/admin-api";
import { assertSameOrigin, fail, json, limit } from "@/lib/server/http";
import { extractFromUploads } from "@/lib/server/reference-ai";

/**
 * Admin only: read the printed details from the reference photos just uploaded to an Add / Edit product form (their
 * signed upload grants). ONE AI request for all photos, reused for the same photos; suggestions only — nothing is saved.
 */
export async function POST(req: Request) {
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  const staff = await requireStaffApi();
  if (!staff) return fail(401, "unauthorized");
  if (!staff.isAdmin) return fail(403, "admin_only", { message: "Only an admin can do this." });
  if (!(await limit("admin_extract", 30, 3600, staff.userId))) return fail(429, "rate_limited", { message: "Too many requests. Try again later." });
  const body = (await req.json().catch(() => null)) as { tokens?: unknown } | null;
  const r = await extractFromUploads(staff, body?.tokens);
  return r.ok ? json(r) : fail(r.status, r.error, { message: r.message, diag: r.diag ?? null });
}
