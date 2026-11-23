import { requireStaffApi } from "@/lib/server/admin-api";
import { serverEnv } from "@/lib/server/env";
import { assertSameOrigin, fail, json } from "@/lib/server/http";
import { acceptLocalUpload } from "@/lib/server/reference-uploads";
import { MAX_UPLOAD_BYTES } from "@/lib/security/upload";

/**
 * Development/test stand-in for a Supabase signed upload URL (STORAGE_PROVIDER=local only): one raw photo per request,
 * staff session + signed grant required, size-capped, written once to the grant's staging path.
 */
export async function PUT(req: Request) {
  if (serverEnv().STORAGE_PROVIDER !== "local") return fail(404, "not_found");
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  const staff = await requireStaffApi();
  if (!staff) return fail(401, "unauthorized");
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_UPLOAD_BYTES) return fail(413, "too_large", { message: "The image must be 10 MB or smaller." });
  const bytes = new Uint8Array(await req.arrayBuffer());
  const r = await acceptLocalUpload(staff, new URL(req.url).searchParams.get("token") ?? "", bytes);
  return r.ok ? json({ ok: true }, 201) : fail(r.status, r.error, { message: r.message });
}
