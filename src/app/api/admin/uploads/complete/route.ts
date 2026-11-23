import { requireStaffApi } from "@/lib/server/admin-api";
import { assertSameOrigin, fail, json } from "@/lib/server/http";
import { finishUpload } from "@/lib/server/reference-uploads";

/** Staff only: validate and re-encode one uploaded photo; returns the grant the form submits for that slot. */
export async function POST(req: Request) {
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  const staff = await requireStaffApi();
  if (!staff) return fail(401, "unauthorized");
  const body = (await req.json().catch(() => null)) as { token?: unknown } | null;
  const r = await finishUpload(staff, body?.token);
  return r.ok ? json({ token: r.token, bytes: r.bytes }) : fail(r.status, r.error, { message: r.message });
}
