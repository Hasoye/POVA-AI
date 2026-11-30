import "server-only";
import { createHash } from "node:crypto";
import { cookies, headers } from "next/headers";
import { NextResponse } from "next/server";
import { auth } from "./auth";
import { rateLimit } from "./db";
import { isProduction, serverEnv } from "./env";
import { ScanError, type Access } from "./scans";

export const PRE_AUTH_COOKIE = "pova_pre";

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "cache-control": "no-store" } });
}
export const fail = (status: number, error: string, extra: Record<string, unknown> = {}) => json({ error, ...extra }, status);

/** CSRF defence for state-changing routes: same-origin requests only. */
export async function assertSameOrigin(): Promise<boolean> {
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

/**
 * Hashed client key for rate limiting; raw IPs are never stored (PRD §51).
 * Forwarding headers are client-controlled unless a trusted proxy overwrites them, so they are only
 * used when TRUST_PROXY_HEADERS=1 (set when deployed behind a proxy that sets them). Otherwise all
 * callers share one key — stricter, never bypassable.
 */
export async function clientKey(): Promise<string> {
  const h = await headers();
  const trusted = process.env.TRUST_PROXY_HEADERS === "1";
  const ip = trusted ? h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown" : "untrusted-shared";
  return createHash("sha256").update(`${serverEnv().SESSION_SECRET}:${ip}`).digest("hex").slice(0, 32);
}

export async function limit(name: string, max: number, windowSeconds: number, subject?: string): Promise<boolean> {
  return rateLimit(`${name}:${subject ?? (await clientKey())}`, max, windowSeconds);
}

/**
 * Seconds until the current fixed rate-limit window ends. check_rate_limit uses epoch-aligned windows
 * (window_start = floor(epoch / window) * window), so the allowance is restored exactly at the next boundary —
 * the person can be told the real time instead of "a few minutes".
 */
export function windowResetSeconds(windowSeconds: number, nowMs = Date.now()): number {
  const elapsed = Math.floor(nowMs / 1000) % windowSeconds;
  return Math.max(1, windowSeconds - elapsed);
}

export async function readPreAuth(): Promise<{ scanId: string; token: string } | null> {
  const raw = (await cookies()).get(PRE_AUTH_COOKIE)?.value;
  if (!raw) return null;
  const [scanId, token] = raw.split(":");
  return scanId && token ? { scanId, token } : null;
}

export async function setPreAuth(scanId: string, token: string) {
  (await cookies()).set(PRE_AUTH_COOKIE, `${scanId}:${token}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: isProduction(),
    path: "/",
    maxAge: 60 * 60 * 24
  });
}

export async function clearPreAuth() {
  (await cookies()).delete(PRE_AUTH_COOKIE);
}

export async function accessFor(scanId: string): Promise<Access> {
  const userId = await auth().currentUserId();
  const pre = await readPreAuth();
  return { userId, token: pre && pre.scanId === scanId ? pre.token : null };
}

export function scanErrorResponse(e: unknown) {
  if (e instanceof ScanError) {
    const status = {
      not_found: 404, forbidden: 403, bad_state: 409, invalid_upload: 400, too_many_images: 429, evidence_required: 409,
      frame_unreadable: 503, ai_unavailable: 503, ai_rate_limited: 429, ai_temporarily_unavailable: 503, ai_budget_exhausted: 429, analysis_in_progress: 409
    }[e.code];
    if (e.code === "evidence_required") return fail(status, e.code, { required: e.required });
    // AI failures: a safe diagnostic code and when to try again — never provider messages, URLs or keys.
    if (e.ai) return fail(status, e.code, { diag: e.ai.diag, retryAfterSeconds: e.ai.retryAfterSeconds });
    return fail(status, e.code, { detail: e.message });
  }
  console.error("[api] unexpected error", e instanceof Error ? e.message : e);
  return fail(500, "internal_error");
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
