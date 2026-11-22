import { devPeekOtp } from "@/lib/server/auth";
import { serverEnv } from "@/lib/server/env";
import { fail, json } from "@/lib/server/http";
import { toTarget } from "@/lib/server/otp-input";

/** DEVELOPMENT/TEST ONLY: exposes the stand-in OTP so automated tests can sign in. 404 in production. */
export async function GET(req: Request) {
  const env = serverEnv();
  if (env.APP_ENV === "production" || env.AUTH_PROVIDER !== "dev") return fail(404, "not_found");
  const url = new URL(req.url);
  const channel = url.searchParams.get("channel") === "email" ? "email" : "phone";
  const target = toTarget(channel, url.searchParams.get("value") ?? "");
  const code = target ? devPeekOtp(target) : null;
  return code ? json({ code }) : fail(404, "not_found");
}
