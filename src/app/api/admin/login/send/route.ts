import { z } from "zod";
import { auth, normaliseEmail } from "@/lib/server/auth";
import { isStaffEmail } from "@/lib/server/admin";
import { assertSameOrigin, fail, json, limit } from "@/lib/server/http";

const Body = z.object({ email: z.string().max(254) }).strict();

/** Staff sign-in step 1. Same response whether or not the email is staff (no account enumeration). */
export async function POST(req: Request) {
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  const body = Body.safeParse(await req.json().catch(() => null));
  const email = body.success ? normaliseEmail(body.data.email) : null;
  if (!email) return fail(400, "invalid_email");
  if (!(await limit("admin_otp_send", 5, 900, email)) || !(await limit("admin_otp_client", 10, 3600))) return fail(429, "rate_limited");
  if (await isStaffEmail(email)) await auth().sendOtp({ channel: "email", value: email });
  return json({ ok: true });
}
