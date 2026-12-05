import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

/**
 * BUG-02 (Phase 40A release candidate): Supabase session refresh in a context that is allowed to write cookies.
 *
 * Next.js Server Components cannot set cookies. When an access token had expired, `auth.getUser()` during an admin
 * page render refreshed it and @supabase/ssr called `setAll`, which threw "Cookies can only be modified in a Server
 * Action or Route Handler" inside the auth client's subscriber notification. The new tokens were never stored, while
 * Supabase had already rotated (spent) the browser's refresh token — so every later render failed the same way until
 * the person signed in again.
 *
 * The fix follows the official @supabase/ssr + Next.js guidance: the Proxy (Next.js 16's `proxy.ts`, formerly
 * middleware) runs before every page, validates the session with `getClaims()` (which refreshes an expiring token),
 * writes the new cookies to BOTH the forwarded request (so the page renders with the fresh token and never refreshes
 * it again) and the response (so the browser stores them), and applies the no-store cache headers @supabase/ssr hands
 * to `setAll`, so a response carrying a session can't be cached and served to someone else.
 *
 * Nothing here logs, redirects with, or returns tokens. Authorization is unchanged: pages still call
 * `auth().currentUserId()` and the staff role checks; the Proxy only keeps the session fresh.
 */
export const SESSION_CACHE_CONTROL = "private, no-cache, no-store, must-revalidate, max-age=0";

export function hasSupabaseSessionCookie(request: NextRequest): boolean {
  return request.cookies.getAll().some((c) => /^sb-.+-auth-token(\.\d+)?$/.test(c.name));
}

export async function updateSupabaseSession(request: NextRequest, url: string, anonKey: string): Promise<NextResponse> {
  // No session cookie: nothing to refresh (and no request to the auth server for anonymous visitors).
  if (!hasSupabaseSessionCookie(request)) return NextResponse.next({ request });

  let response = NextResponse.next({ request });
  let cacheHeaders: Record<string, string> = {};
  // A new client per request (never shared between requests or users).
  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (toSet, headers) => {
        for (const { name, value } of toSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of toSet) response.cookies.set(name, value, options);
        cacheHeaders = { ...cacheHeaders, ...(headers ?? {}) };
      }
    }
  });
  // Do not run code between creating the client and this call (official guidance): it validates the access token
  // and, if it is expired or about to expire, refreshes it with the refresh token. An invalid or spent refresh token
  // yields an error; @supabase/ssr then clears the session cookies via setAll, and the page treats the visitor as
  // signed out (admin pages redirect to /admin/login once — the login page does not require a session, so no loop).
  try {
    await supabase.auth.getClaims();
  } catch (e) {
    // Network failure to the auth server: keep the request going without changing cookies; the page's own check
    // decides. Only the error class is logged, never cookie or token values.
    console.warn(`[auth] session check in proxy failed: ${e instanceof Error ? e.name : "error"}`);
  }
  for (const [k, v] of Object.entries(cacheHeaders)) response.headers.set(k, v);
  // A response for a request that carries a session must never be stored by a shared cache.
  response.headers.set("Cache-Control", SESSION_CACHE_CONTROL);
  return response;
}
