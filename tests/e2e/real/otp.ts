import type { Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

/**
 * Obtains a real OTP for automated tests without reading anyone's inbox:
 *  - Supabase Auth, email: admin generateLink (service role, test process only) issues a fresh 6-digit email OTP.
 *  - Supabase Auth, phone: a Supabase "test phone number" with a fixed OTP (E2E_TEST_PHONE / E2E_TEST_PHONE_OTP).
 *  - Dev auth provider (local hybrid runs): the dev-only endpoint.
 */
export async function realOtp(page: Page, channel: "phone" | "email", value: string): Promise<string> {
  if (process.env.AUTH_PROVIDER !== "supabase") {
    const r = await page.request.get(`/api/dev/otp?channel=${channel}&value=${encodeURIComponent(value)}`);
    if (!r.ok()) throw new Error("dev OTP unavailable");
    return ((await r.json()) as { code: string }).code;
  }
  if (channel === "phone") {
    const code = process.env.E2E_TEST_PHONE_OTP;
    if (!code) throw new Error("Set E2E_TEST_PHONE and E2E_TEST_PHONE_OTP (Supabase test phone number)");
    return code;
  }
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", process.env.SUPABASE_SERVICE_ROLE_KEY ?? "", { auth: { persistSession: false } });
  const { data, error } = await sb.auth.admin.generateLink({ type: "magiclink", email: value });
  const otp = (data?.properties as { email_otp?: string } | undefined)?.email_otp;
  if (error || !otp) throw new Error(`could not obtain email OTP: ${error?.message ?? "no otp"}`);
  return otp;
}

/** Service-role check that both scans in the session-reuse test belong to the same verified user. */
export async function scansForUsername(username: string): Promise<number | null> {
  if (process.env.AUTH_PROVIDER !== "supabase") return null;
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", process.env.SUPABASE_SERVICE_ROLE_KEY ?? "", { auth: { persistSession: false } });
  const { data: p } = await sb.from("profiles").select("id").ilike("username", username).single();
  if (!p) return 0;
  const { count } = await sb.from("scans").select("id", { count: "exact", head: true }).eq("user_id", p.id);
  return count ?? 0;
}
