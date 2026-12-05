import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { serverEnv } from "@/lib/server/env";
import { updateSupabaseSession } from "@/lib/server/supabase-session";

/**
 * Next.js 16 Proxy (formerly middleware). Only job: keep the Supabase Auth session fresh before pages render
 * (BUG-02 — see src/lib/server/supabase-session.ts). The development/test OTP stand-in (AUTH_PROVIDER=dev) uses its
 * own signed cookie and needs no refresh, so the Proxy does nothing for it.
 *
 * API routes are excluded: route handlers may write cookies themselves (auth.ts refreshes there directly), and keeping
 * the Proxy out of /api avoids buffering upload bodies through it.
 */
export async function proxy(request: NextRequest) {
  // AUTH_PROVIDER is checked first (demo mode runs without any backend environment, so serverEnv() is only parsed for
  // the Supabase provider). The URL and key come from the validated runtime environment, not build-time inlining.
  if (process.env.AUTH_PROVIDER !== "supabase") return NextResponse.next();
  const env = serverEnv();
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.NEXT_PUBLIC_SUPABASE_ANON_KEY) return NextResponse.next();
  return updateSupabaseSession(request, env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

export const config = {
  matcher: ["/((?!api/|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml|webmanifest|mp3|mp4|woff2?)$).*)"]
};
