import { requireStaffApi } from "@/lib/server/admin-api";
import { assertSameOrigin, fail, json, limit } from "@/lib/server/http";
import { startUpload } from "@/lib/server/reference-uploads";

/** Staff only: start one reference / proof-of-purchase photo upload (returns where to PUT it and a signed grant). */
export async function POST(req: Request) {
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  const staff = await requireStaffApi();
  if (!staff) return fail(401, "unauthorized");
  if (!(await limit("admin_reference_upload", 600, 3600, staff.userId))) return fail(429, "rate_limited", { message: "Too many uploads. Try again later." });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const r = await startUpload(staff, body ?? {});
  return r.ok ? json({ token: r.token, upload: r.upload }) : fail(r.status, r.error, { message: r.message });
}
