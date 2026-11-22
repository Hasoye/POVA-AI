import { auth } from "@/lib/server/auth";
import { assertSameOrigin, fail, json, limit } from "@/lib/server/http";
import { OtpSendBody, targetKey, toTarget, validUsername } from "@/lib/server/otp-input";

/** Step 1 of "Verify to see your result": phone|email + username → 6-digit code (PRD §6). */
export async function POST(req: Request) {
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  const body = OtpSendBody.safeParse(await req.json().catch(() => null));
  if (!body.success) return fail(400, "invalid_input");
  const target = toTarget(body.data.channel, body.data.value);
  if (!target) return fail(400, body.data.channel === "phone" ? "invalid_phone" : "invalid_email");
  if (!validUsername(body.data.username)) return fail(400, "invalid_username");
  // OTP abuse protection: per destination and per client (PRD §52).
  if (!(await limit("otp_send_target", 3, 600, targetKey(target))) || !(await limit("otp_send_client", 10, 3600))) {
    return fail(429, "rate_limited");
  }
  const sent = await auth().sendOtp(target);
  if (!sent.ok) return fail(502, "otp_send_failed");
  return json({ ok: true, destination: target.value });
}
