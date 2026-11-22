import { z } from "zod";
import { auth } from "@/lib/server/auth";
import { assertSameOrigin, fail, json, limit } from "@/lib/server/http";
import { validUsername } from "@/lib/server/otp-input";
import { completeProfile } from "@/lib/server/profile";

const Body = z.object({ username: z.string().max(30) }).strict();

/** Only used when the username chosen before verification turned out to be taken. */
export async function POST(req: Request) {
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  const userId = await auth().currentUserId();
  if (!userId) return fail(401, "verification_required");
  if (!(await limit("username_check", 20, 600, userId))) return fail(429, "rate_limited");
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success || !validUsername(body.data.username)) return fail(400, "invalid_username");
  const r = await completeProfile(userId, body.data.username);
  return r.ok ? json({ ok: true, username: r.username }) : fail(409, r.reason);
}
