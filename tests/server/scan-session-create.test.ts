import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * POST /api/scans — Phase 31.1 session rules, with the database, auth and cookies replaced by small fakes:
 *   • one scan per session key, concurrent repeats included (one insert, one rate-limit hit);
 *   • a repeated key returns the scan ONLY to a requester who already has access (never because they know the key),
 *     and never re-issues the pre-auth cookie;
 *   • a finished session is never reused; the rate limit (unchanged: 20/hour) answers with the exact reset time.
 */
vi.mock("server-only", () => ({}));

const state = vi.hoisted(() => ({
  user: null as string | null,
  cookie: null as { scanId: string; token: string } | null,
  limitOk: true,
  limitHits: 0,
  creates: 0,
  cookiesSet: 0,
  status: "capturing",
  createDelay: 0
}));
const MOCKED = ["@/lib/server/demo", "@/lib/server/auth", "@/lib/server/http", "@/lib/server/scans"];
function installMocks() {
vi.doMock("@/lib/server/demo", () => ({ isDemoMode: () => false }));
vi.doMock("@/lib/server/auth", () => ({ auth: () => ({ currentUserId: async () => state.user }) }));
vi.doMock("@/lib/server/http", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@/lib/server/http");
  return {
    UUID_RE: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    windowResetSeconds: actual.windowResetSeconds,
    json: (data: unknown, status = 200) => Response.json(data, { status }),
    fail: (status: number, error: string, extra: Record<string, unknown> = {}) => Response.json({ error, ...extra }, { status }),
    assertSameOrigin: async () => true,
    scanErrorResponse: (e: unknown) => { throw e; },
    limit: async () => { state.limitHits += 1; return state.limitOk; },
    setPreAuth: async (scanId: string, token: string) => { state.cookiesSet += 1; state.cookie = { scanId, token }; },
    accessFor: async (scanId: string) => ({ userId: state.user, token: state.cookie && state.cookie.scanId === scanId ? state.cookie.token : null })
  };
});
vi.doMock("@/lib/server/scans", () => ({
  createScan: async (userId: string | null) => {
    state.creates += 1;
    if (state.createDelay) await new Promise((r) => setTimeout(r, state.createDelay));
    return { scanId: `00000000-0000-4000-8000-${String(state.creates).padStart(12, "0")}`, token: userId ? null : `tok${state.creates}` };
  },
  // The real rule (authorise): signed-in owner, or the pre-auth token for THIS scan.
  canAccessScan: async (scanId: string, access: { userId: string | null; token: string | null }) => {
    const ok = access.userId !== null || (access.token !== null && access.token === `tok${Number(scanId.slice(-12))}`);
    return { ok, status: ok ? state.status : null };
  }
}));
}

const key = () => crypto.randomUUID();
const post = async (k: string) => {
  const { POST } = await import("@/app/api/scans/route");
  return POST(new Request("http://localhost/api/scans", { method: "POST", headers: { "idempotency-key": k } }));
};

// Scoped mocks (doMock + reset): the suite runs with --isolate=false, so nothing here may leak into other files.
beforeAll(() => { vi.resetModules(); installMocks(); });
afterAll(() => { for (const m of MOCKED) vi.doUnmock(m); vi.resetModules(); });
beforeEach(() => {
  Object.assign(state, { user: null, cookie: null, limitOk: true, limitHits: 0, creates: 0, cookiesSet: 0, status: "capturing", createDelay: 0 });
});

describe("POST /api/scans — one scan per intentional session", () => {
  it("creates one scan and sets the pre-auth cookie once", async () => {
    const r = await post(key());
    expect(r.status).toBe(201);
    expect(state.creates).toBe(1);
    expect(state.limitHits).toBe(1);
    expect(state.cookiesSet).toBe(1);
  });

  it("a repeat from the owner returns the same scan: no insert, no rate-limit hit, no new cookie", async () => {
    const k = key();
    const first = (await (await post(k)).json()) as { scanId: string };
    const again = await post(k);
    expect(again.status).toBe(200);
    const body = (await again.json()) as { scanId: string; reused: boolean };
    expect(body).toMatchObject({ scanId: first.scanId, reused: true });
    expect(state.creates).toBe(1);
    expect(state.limitHits).toBe(1);
    expect(state.cookiesSet).toBe(1);
  });

  it("knowing the key is not authentication: another requester gets 409 with no scan id and no cookie", async () => {
    const k = key();
    await post(k);
    state.cookie = null; // a different browser that learned (or guessed) the key
    const stolen = await post(k);
    expect(stolen.status).toBe(409);
    const body = (await stolen.json()) as Record<string, unknown>;
    expect(body.error).toBe("session_pending");
    expect(body.scanId).toBeUndefined();
    expect(state.cookie).toBeNull();
    expect(state.cookiesSet).toBe(1);
    expect(state.creates).toBe(1);
  });

  it("concurrent requests with one key share ONE insert and ONE rate-limit hit", async () => {
    state.createDelay = 30;
    const k = key();
    const [a, b, c] = await Promise.all([post(k), post(k), post(k)]);
    expect(state.creates).toBe(1);
    expect(state.limitHits).toBe(1);
    expect([a.status, b.status, c.status].filter((s) => s === 201)).toHaveLength(1);
    // The duplicates either got the scan back (they hold the cookie by then) or 409 — never a second scan.
    for (const r of [a, b, c]) expect([200, 201, 409]).toContain(r.status);
  });

  it("a finished session is never reused", async () => {
    const k = key();
    await post(k);
    state.status = "completed";
    const r = await post(k);
    expect(r.status).toBe(409);
    expect(((await r.json()) as { error: string }).error).toBe("session_closed");
    expect(state.creates).toBe(1);
  });

  it("signed-in owners reuse by account; a sign-in change in between starts afresh", async () => {
    state.user = "user-a";
    const k = key();
    expect((await post(k)).status).toBe(201);
    expect((await post(k)).status).toBe(200);
    expect(state.cookiesSet).toBe(0);
    state.user = "user-b"; // the key is scoped per account: user-b's key space is separate
    expect((await post(k)).status).toBe(201);
  });

  it("rate limited: 429 with the exact window reset, the scope, and nothing created", async () => {
    state.limitOk = false;
    const r = await post(key());
    expect(r.status).toBe(429);
    const body = (await r.json()) as { error: string; scope: string; retryAfterSeconds: number };
    expect(body).toMatchObject({ error: "rate_limited", scope: "scan_create" });
    expect(body.retryAfterSeconds).toBeGreaterThan(0);
    expect(body.retryAfterSeconds).toBeLessThanOrEqual(3600);
    expect(state.creates).toBe(0);
    expect(state.cookiesSet).toBe(0);
  });
});

describe("windowResetSeconds", () => {
  it("counts down to the next epoch-aligned window boundary", async () => {
    const { windowResetSeconds } = await vi.importActual<typeof import("@/lib/server/http")>("@/lib/server/http");
    expect(windowResetSeconds(3600, 7200_000)).toBe(3600);
    expect(windowResetSeconds(3600, 7200_000 + 3599_000)).toBe(1);
    expect(windowResetSeconds(3600, 7200_000 + 600_500)).toBe(3000);
  });
});
