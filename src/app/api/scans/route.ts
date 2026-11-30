import { isDemoMode } from "@/lib/server/demo";
import { demoCreateScan } from "@/lib/server/demo-routes";
import { auth } from "@/lib/server/auth";
import { accessFor, assertSameOrigin, fail, json, limit, scanErrorResponse, setPreAuth, UUID_RE, windowResetSeconds } from "@/lib/server/http";
import { canAccessScan, createScan } from "@/lib/server/scans";

/**
 * Start a scan. Anyone may scan before verifying (PRD §5); pre-auth scans get a one-time httpOnly token.
 *
 * Called when the person taps Start scan (or adds their first gallery photo) — never merely by opening or
 * reloading the scanner. One logical scanning session = one scan: the client sends one idempotency key per
 * session, and a repeat of that key (a network retry, a duplicate request) never creates a second scan.
 *
 * The key is NOT a credential. A repeat only gets the scan back when the requester already holds access to it
 * through the normal rules (signed-in owner, or the pre-auth cookie for that scan) — checked by the same
 * authorise() as every other scan route. Otherwise the answer is 409 session_pending with no scan id and no
 * cookie, so knowing (or guessing) someone else's key gives nothing. A repeat for a scan that is no longer
 * capturing (completed, analysing, expired) is 409 session_closed: a finished session is never reused.
 *
 * The in-memory map is per server process and short-lived (10 minutes). It only prevents duplicates; nothing
 * depends on it for security or correctness (see docs/decisions.md — "Scan session idempotency").
 */
type Created = { scanId: string; token: string | null; userId: string | null };
const sessions = new Map<string, { at: number; result: Promise<Created> }>();
const TTL_MS = 10 * 60_000;
const MAX_SESSIONS = 5_000; // bounded memory even under abuse
const SCAN_CREATE = { max: 20, window: 3600 } as const; // unchanged allowance: 20 new scans per hour per client
class RateLimited extends Error {}

const devLog = (event: string) => { if (process.env.NODE_ENV !== "production") console.info(`[scan:create] ${event}`); }; // no ids, cookies or keys

function rateLimited() {
  devLog("rate_limited");
  // When the fixed window ends, the allowance is back: an exact time, not "a few minutes". Never retried automatically.
  return fail(429, "rate_limited", { scope: "scan_create", retryAfterSeconds: windowResetSeconds(SCAN_CREATE.window) });
}

export async function POST(req: Request) {
  if (isDemoMode()) return demoCreateScan(); // no rate-limit DB, auth, createScan or storage
  if (!(await assertSameOrigin())) return fail(403, "bad_origin");
  try {
    const userId = await auth().currentUserId();
    const rawKey = req?.headers.get("idempotency-key") ?? null;
    const key = rawKey && UUID_RE.test(rawKey) ? `${userId ?? "anon"}:${rawKey}` : null;
    const now = Date.now();
    for (const [k, v] of sessions) if (now - v.at > TTL_MS) sessions.delete(k);
    const seen = key ? sessions.get(key) : undefined;

    if (seen) {
      let created: Created;
      try {
        created = await seen.result; // still running: wait for it — never a second insert, never a second limit hit
      } catch (e) {
        if (e instanceof RateLimited) return rateLimited();
        throw e;
      }
      if (created.userId !== userId) return fail(409, "session_changed"); // signed in/out in between: start afresh
      // Ownership, not possession of the key: the same authorise() rule as every scan route.
      const owned = await canAccessScan(created.scanId, await accessFor(created.scanId));
      if (!owned.ok) { devLog("pending"); return fail(409, "session_pending"); }
      if (owned.status !== "capturing") {
        if (key) sessions.delete(key);
        devLog("closed");
        return fail(409, "session_closed");
      }
      devLog("reused");
      return json({ scanId: created.scanId, authenticated: userId !== null, reused: true }, 200); // no cookie re-issued
    }

    // Registered synchronously (before any await), so a concurrent repeat finds it and waits for the same scan.
    const result = (async () => {
      if (!(await limit("scan_create", SCAN_CREATE.max, SCAN_CREATE.window))) throw new RateLimited();
      return { ...(await createScan(userId)), userId };
    })();
    if (key) {
      if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value as string);
      sessions.set(key, { at: now, result });
    }
    let created: Created;
    try {
      created = await result;
    } catch (e) {
      if (key) sessions.delete(key);
      if (e instanceof RateLimited) return rateLimited();
      throw e;
    }
    if (created.token) await setPreAuth(created.scanId, created.token);
    devLog("created");
    return json({ scanId: created.scanId, authenticated: userId !== null }, 201);
  } catch (e) {
    return scanErrorResponse(e);
  }
}
