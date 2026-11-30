"use client";
/**
 * The active scanning session, remembered for THIS browser tab only (sessionStorage), so a page reload — or an
 * unexpected development reload — resumes the same scan instead of starting (and rate-limiting) a new one.
 *
 * Only non-sensitive identifiers are stored: the scan id and the session's idempotency key. Neither grants access:
 * the server authorises every request with the httpOnly pre-auth cookie or the signed-in session, so a copied id
 * or key is useless on another device. Nothing is stored before the person taps Start (an unused scanner leaves no
 * trace), entries expire after SESSION_TTL_MS, and they are removed when the scan completes, is closed or turns
 * out to be gone.
 */
const STORAGE_KEY = "pova:scan-session";
export const SESSION_TTL_MS = 2 * 60 * 60_000; // well inside the 24 h pre-auth cookie
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface StoredSession { scanId: string; key: string; createdAt: number }

function store(): Storage | null {
  try { return typeof window !== "undefined" ? window.sessionStorage : null; } catch { return null; } // blocked storage
}

export function loadSession(now = Date.now()): StoredSession | null {
  const s = store();
  if (!s) return null;
  try {
    const raw = s.getItem(STORAGE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<StoredSession>;
    const valid = typeof v.scanId === "string" && UUID.test(v.scanId) && typeof v.key === "string" && UUID.test(v.key)
      && typeof v.createdAt === "number" && now - v.createdAt >= 0 && now - v.createdAt < SESSION_TTL_MS;
    if (!valid) { s.removeItem(STORAGE_KEY); return null; }
    return { scanId: v.scanId as string, key: v.key as string, createdAt: v.createdAt as number };
  } catch {
    return null;
  }
}

export function saveSession(v: StoredSession) {
  try { store()?.setItem(STORAGE_KEY, JSON.stringify({ scanId: v.scanId, key: v.key, createdAt: v.createdAt })); } catch { /* storage full / blocked: resume just won't happen */ }
}

export function clearSession() {
  try { store()?.removeItem(STORAGE_KEY); } catch { /* ignore */ }
}
