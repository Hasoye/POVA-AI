import "server-only";
import { cookies, headers } from "next/headers";
import { DEMO_COOKIE, decodeDemo, encodeDemo, type DemoState } from "@/lib/scan/demo";

export { isDemoMode } from "./demo-flag";

/** Same-origin check for demo routes (same rule as http.assertSameOrigin, without importing DB/auth modules). */
export async function demoSameOrigin(): Promise<boolean> {
  const h = await headers();
  const origin = h.get("origin");
  const host = h.get("x-forwarded-host") ?? h.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** Demo scan metadata for this browser (never image bytes). Null if absent, malformed or for another scan. */
export async function readDemo(scanId: string): Promise<DemoState | null> {
  const s = decodeDemo((await cookies()).get(DEMO_COOKIE)?.value);
  return s && s.id === scanId ? s : null;
}

export async function writeDemo(state: DemoState): Promise<void> {
  (await cookies()).set(DEMO_COOKIE, encodeDemo(state), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/api/scans",
    maxAge: 60 * 60
  });
}

export function demoJson(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}
export const demoFail = (status: number, error: string) => demoJson({ error }, status);
