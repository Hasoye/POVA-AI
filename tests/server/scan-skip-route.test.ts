import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** POST /api/scans/[id]/skip — the same protections as every scan route; only the barcode; never an AI request. */
vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({ origin: true, limitOk: true, calls: [] as string[], access: { userId: null as string | null, token: null as string | null } }));
const MOCKED = ["@/lib/server/demo", "@/lib/server/http", "@/lib/server/scans", "@/lib/server/ai"];
beforeAll(() => {
  vi.resetModules();
  vi.doMock("@/lib/server/demo", () => ({ isDemoMode: () => false }));
  vi.doMock("@/lib/server/ai", () => ({ ai: () => { throw new Error("no AI here"); } }));
  vi.doMock("@/lib/server/http", () => ({
    UUID_RE: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    json: (d: unknown, status = 200) => Response.json(d, { status }),
    fail: (status: number, error: string) => Response.json({ error }, { status }),
    assertSameOrigin: async () => state.origin,
    limit: async () => state.limitOk,
    accessFor: async () => state.access,
    scanErrorResponse: (e: { code?: string }) => Response.json({ error: e.code ?? "x" }, { status: e.code === "not_found" ? 404 : 409 })
  }));
  vi.doMock("@/lib/server/scans", () => ({
    skipObjective: async (id: string, access: { token: string | null }, objective: string) => {
      state.calls.push(objective);
      if (!access.token) throw Object.assign(new Error("nf"), { code: "not_found" }); // authorise(): not yours
      return { scanId: id, ok: true };
    }
  }));
});
afterAll(() => { for (const m of MOCKED) vi.doUnmock(m); vi.resetModules(); });
beforeEach(() => { Object.assign(state, { origin: true, limitOk: true, calls: [], access: { userId: null, token: "t" } }); });

const ID = "00000000-0000-4000-8000-000000000009";
const call = async (body: unknown, id = ID) => {
  const { POST } = await import("@/app/api/scans/[id]/skip/route");
  return POST(new Request(`http://localhost/api/scans/${id}/skip`, { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
};

describe("POST /api/scans/[id]/skip", () => {
  it("skips the barcode for the scan's owner", async () => {
    expect((await call({ objective: "barcode" })).status).toBe(200);
    expect(state.calls).toEqual(["barcode"]);
  });
  it("only the barcode can be skipped (identity, manufacturer, batch/expiry: never)", async () => {
    for (const objective of ["front", "back", "manufacturer", "batch_expiry", "product_identity", null]) {
      expect((await call({ objective })).status).toBe(400);
    }
    expect(state.calls).toEqual([]);
  });
  it("same-origin, rate limit and ownership are enforced", async () => {
    state.origin = false;
    expect((await call({ objective: "barcode" })).status).toBe(403);
    state.origin = true; state.limitOk = false;
    expect((await call({ objective: "barcode" })).status).toBe(429);
    state.limitOk = true; state.access = { userId: null, token: null };
    expect((await call({ objective: "barcode" })).status).toBe(404);
    expect((await call({ objective: "barcode" }, "not-a-uuid")).status).toBe(404);
  });
});
