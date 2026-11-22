import { z } from "zod";
import { auth, normaliseEmail } from "@/lib/server/auth";
import { isStaffEmail } from "@/lib/server/admin";
import { assertSameOrigin, fail, json, limit } from "@/lib/server/http";
import { asService } from "@/lib/server/db";

const Body = z.object({ email: z.string().max(254), code: z.string().regex(/^\d{6}$/) }).strict();

/** Staff sign-in step 2. Non-staff can never obtain an admin session. */
export async function POST(req: Request) {
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  const body = Body.safeParse(await req.json().catch(() => null));
  const email = body.success ? normaliseEmail(body.data.email) : null;
  if (!body.success || !email) return fail(400, "invalid_input");
  if (!(await limit("admin_otp_verify", 6, 900, email))) return fail(429, "rate_limited");
  if (!(await isStaffEmail(email))) return fail(400, "invalid_code");
  const v = await auth().verifyOtp({ channel: "email", value: email }, body.data.code);
  if (!v.ok) return fail(400, "invalid_code");
  await asService((tx) => tx`insert into public.security_events (kind, user_id) values ('admin_sign_in', ${v.userId})`);
  return json({ ok: true });
}
