import { auth } from "@/lib/server/auth";
import { assertSameOrigin, fail, json, limit, UUID_RE } from "@/lib/server/http";
import { RequestInput, requestVerification } from "@/lib/server/user-actions";

/** PRD §39: request product verification when trusted references are unavailable. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID_RE.test(id)) return fail(404, "not_found");
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  const userId = await auth().currentUserId();
  if (!userId) return fail(401, "verification_required");
  if (!(await limit("verification_request", 10, 3600, userId))) return fail(429, "rate_limited");
  const body = RequestInput.safeParse(await req.json().catch(() => null));
  if (!body.success) return fail(400, "invalid_input");
  const r = await requestVerification(userId, id, body.data);
  return r.ok ? json({ ok: true }, 201) : fail(r.reason === "not_found" ? 404 : 409, r.reason);
}
