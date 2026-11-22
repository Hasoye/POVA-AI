import { auth } from "@/lib/server/auth";
import { assertSameOrigin, clearPreAuth, fail, json, limit, readPreAuth } from "@/lib/server/http";
import { OtpVerifyBody, targetKey, toTarget, validUsername } from "@/lib/server/otp-input";
import { completeProfile } from "@/lib/server/profile";
import { claimScan } from "@/lib/server/scans";

/** Step 2: verify the code, persist the session, reserve the username, attach the pending scan (PRD §5–§6). */
export async function POST(req: Request) {
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  const body = OtpVerifyBody.safeParse(await req.json().catch(() => null));
  if (!body.success) return fail(400, "invalid_input");
  const target = toTarget(body.data.channel, body.data.value);
  if (!target || !validUsername(body.data.username)) return fail(400, "invalid_input");
  if (!(await limit("otp_verify_target", 6, 600, targetKey(target)))) return fail(429, "rate_limited");

  const v = await auth().verifyOtp(target, body.data.code);
  if (!v.ok) return fail(v.reason === "provider_error" ? 502 : 400, v.reason);

  const profile = await completeProfile(v.userId, body.data.username);
  const pre = await readPreAuth();
  let scanId: string | null = null;
  if (pre && (await claimScan(v.userId, pre.scanId, pre.token))) {
    scanId = pre.scanId;
    await clearPreAuth();
  }
  return json({ ok: true, scanId, needsUsername: !profile.ok, usernameError: profile.ok ? null : profile.reason });
}
