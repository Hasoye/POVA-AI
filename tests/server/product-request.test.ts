import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Phase 40A final remediation — Product Not Found reliability. requestVerification with the database, storage and
 * image pipeline replaced by in-memory fakes, so every failure point can be forced. (The real database, policies and
 * storage are exercised end to end by tests/e2e/user-features-product-request.spec.ts.)
 */
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));

const OWNER = "00000000-0000-4000-8000-000000000001";
const SCAN = "70000000-0000-4000-8000-000000000001";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(64).fill(1)]);

const state = {
  requests: [] as { id: string; user_id: string; scan_id: string }[],
  images: [] as { request_id: string; storage_path: string }[],
  objects: new Map<string, Uint8Array>(),
  failPutAt: -1, puts: 0, failImageRows: false, failInsert: null as string | null, failPre: false, concurrentWinner: false, roles: [] as string[],
  scanPhoto: "ok" as "ok" | "no_row" | "no_bytes", lostAfterCommit: false as boolean | string, lostBeforeCommit: false, reconcileFails: false
};
/** Shaped like postgres.js PostgresError (server-side rejection: proves the transaction rolled back). */
const pgError = (message: string, code: string) => Object.assign(new Error(message), { severity: "ERROR", code });
/** Shaped like postgres.js connection loss (ambiguous: the commit may have happened). */
const connLost = () => Object.assign(new Error("write CONNECTION_CLOSED 127.0.0.1:5432"), { code: "CONNECTION_CLOSED" });

function fakeTx(role: string) {
  const pending: { requests: typeof state.requests; images: typeof state.images } = { requests: [], images: [] };
  const tx = (strings: TemplateStringsArray, ...v: unknown[]) => {
    const q = strings.join("?");
    if (q.includes("from public.scans")) return Promise.resolve(v[0] === SCAN && v[1] === OWNER ? [{ id: SCAN, variant_id: null }] : []);
    if (q.includes("select id from public.product_verification_requests where user_id")) {
      return Promise.resolve(state.requests.filter((r) => r.user_id === v[0] && r.scan_id === v[1]).map((r) => ({ id: r.id })));
    }
    if (q.includes("from public.scan_images")) return Promise.resolve(state.scanPhoto === "no_row" ? [] : [{ storage_path: state.scanPhoto === "no_bytes" ? "scan/gone.jpg" : "scan/a.jpg" }]);
    if (q.includes("select id from public.product_verification_requests where id =")) {
      if (state.reconcileFails) return Promise.reject(connLost());
      return Promise.resolve(state.requests.filter((r) => r.id === v[0]).map((r) => ({ id: r.id })));
    }
    if (q.includes("insert into public.product_verification_requests")) {
      state.roles.push(role);
      if (state.failInsert) return Promise.reject(pgError(state.failInsert, "42501"));
      if (state.concurrentWinner || state.requests.some((r) => r.user_id === v[1] && r.scan_id === v[2])) {
        return Promise.reject(pgError('duplicate key value violates unique constraint "pvr_one_per_scan"', "23505"));
      }
      pending.requests.push({ id: v[0] as string, user_id: v[1] as string, scan_id: v[2] as string });
      return Promise.resolve([{ id: v[0] }]);
    }
    if (q.includes("insert into public.product_verification_request_images")) {
      state.roles.push(role);
      if (state.failImageRows) return Promise.reject(pgError("permission denied for table product_verification_request_images", "42501"));
      pending.images.push({ request_id: v[0] as string, storage_path: v[1] as string });
      return Promise.resolve([]);
    }
    return Promise.resolve([]);
  };
  tx.unsafe = (q: string) => { const m = /set local role (\w+)/.exec(q); if (m) role = m[1] as string; return Promise.resolve([]); };
  return { tx, wrote: () => pending.requests.length > 0, commit: () => { state.requests.push(...pending.requests); state.images.push(...pending.images); } };
}

vi.mock("@/lib/server/db", () => ({
  asUser: async (_u: string, fn: (tx: unknown) => Promise<unknown>) => {
    if (state.failPre) throw new Error("connection refused");
    const t = fakeTx("authenticated");
    const out = await fn(t.tx); // throws → nothing committed (rollback)
    const wrote = t.wrote();
    if (wrote && state.lostBeforeCommit) throw connLost(); // connection lost before COMMIT reached the server: rolled back
    t.commit();
    if (wrote && state.lostAfterCommit) throw typeof state.lostAfterCommit === "string" ? pgError("commit outcome unknown", state.lostAfterCommit) : connLost(); // COMMIT succeeded, the reply was lost
    return out;
  },
  asService: async (fn: (tx: unknown) => Promise<unknown>) => { const t = fakeTx("service_role"); const out = await fn(t.tx); t.commit(); return out; }
}));
vi.mock("@/lib/server/storage", () => ({
  storage: () => ({
    get: async (_b: string, p: string) => (p === "scan/gone.jpg" ? null : JPEG),
    put: async (_b: string, p: string, bytes: Uint8Array) => { if (state.puts++ === state.failPutAt) throw new Error("storage down"); state.objects.set(p, bytes); },
    remove: async (_b: string, paths: string[]) => { for (const p of paths) state.objects.delete(p); }
  })
}));
vi.mock("@/lib/server/image", () => ({ processImage: async (b: Uint8Array) => ({ bytes: b }) }));
vi.mock("@/lib/security/upload", () => ({ validateImageUpload: (b: Uint8Array) => ({ ok: b[0] === 0xff }) }));

const { requestVerification } = await import("@/lib/server/user-actions");
const input = { productName: "Mystery Cream 50 ml", manufacturerName: "Mystery Labs", notifyEmail: "a@example.com" } as never;
const SCAN_IMG = "71000000-0000-4000-8000-000000000001";

beforeEach(() => {
  state.requests = []; state.images = []; state.objects.clear(); state.failPutAt = -1; state.puts = 0;
  state.failImageRows = false; state.failInsert = null; state.failPre = false; state.concurrentWinner = false; state.roles = [];
  state.scanPhoto = "ok"; state.lostAfterCommit = false; state.lostBeforeCommit = false; state.reconcileFails = false;
});

describe("Product Not Found: success only after the request and its photos are saved", () => {
  it("saves the request and its photos together and returns the new request id", async () => {
    const r = await requestVerification(OWNER, SCAN, input, [JPEG], SCAN_IMG);
    expect(r).toEqual({ ok: true, requestId: expect.any(String) });
    expect(state.requests).toHaveLength(1);
    expect(state.images).toHaveLength(2);
    expect([...state.objects.keys()].every((k) => r.ok && k.startsWith(`${r.requestId}/`))).toBe(true);
    expect(state.roles).toEqual(["authenticated", "service_role", "service_role"]); // request under the user's policy; photo rows as before
  });
  it("name only (no photos) is saved", async () => {
    const r = await requestVerification(OWNER, SCAN, { productName: "Plain name" } as never);
    expect(r.ok).toBe(true);
    expect(state.requests).toHaveLength(1);
    expect(state.images).toHaveLength(0);
  });
  it("storage failure: nothing saved, photos already stored are removed, explicit failure", async () => {
    state.failPutAt = 1; // the second photo fails
    const r = await requestVerification(OWNER, SCAN, input, [JPEG], SCAN_IMG);
    expect(r).toEqual({ ok: false, reason: "storage_unavailable" });
    expect(state.requests).toHaveLength(0);
    expect(state.objects.size).toBe(0);
  });
  it("photo rows fail after the request insert: the whole transaction rolls back and the photos are removed", async () => {
    state.failImageRows = true;
    const r = await requestVerification(OWNER, SCAN, input, [JPEG], SCAN_IMG);
    expect(r).toEqual({ ok: false, reason: "database_unavailable" });
    expect(state.requests).toHaveLength(0);
    expect(state.images).toHaveLength(0);
    expect(state.objects.size).toBe(0);
  });
  it("database unavailable before anything is stored: explicit failure, nothing stored", async () => {
    state.failPre = true;
    expect(await requestVerification(OWNER, SCAN, input, [JPEG], SCAN_IMG)).toEqual({ ok: false, reason: "database_unavailable" });
    expect(state.objects.size).toBe(0);
  });
  it("request insert refused (e.g. policy): explicit failure, photos removed", async () => {
    state.failInsert = "new row violates row-level security policy";
    expect(await requestVerification(OWNER, SCAN, input, [JPEG])).toEqual({ ok: false, reason: "database_unavailable" });
    expect(state.objects.size).toBe(0);
  });
  it("a second submission for the same scan is 'already requested' and stores nothing more", async () => {
    expect((await requestVerification(OWNER, SCAN, input, [JPEG])).ok).toBe(true);
    const objects = state.objects.size;
    expect(await requestVerification(OWNER, SCAN, input, [JPEG])).toEqual({ ok: false, reason: "already_requested" });
    expect(state.requests).toHaveLength(1);
    expect(state.objects.size).toBe(objects);
  });
  it("losing a concurrent race (unique index) is 'already requested' and its photos are removed", async () => {
    state.concurrentWinner = true;
    expect(await requestVerification(OWNER, SCAN, input, [JPEG], SCAN_IMG)).toEqual({ ok: false, reason: "already_requested" });
    expect(state.objects.size).toBe(0);
  });
  it("someone else's scan: not found, nothing stored", async () => {
    expect(await requestVerification("00000000-0000-4000-8000-000000000002", SCAN, input, [JPEG])).toEqual({ ok: false, reason: "not_found" });
    expect(state.objects.size).toBe(0);
  });
  it("an invalid photo is refused before anything is stored", async () => {
    expect(await requestVerification(OWNER, SCAN, input, [new Uint8Array([1, 2, 3])])).toEqual({ ok: false, reason: "invalid_image" });
    expect(state.objects.size).toBe(0);
    expect(state.requests).toHaveLength(0);
  });

  it.each([true, "40003", "08007", "57P01"])("ambiguous commit (%s): reconcile saved request and preserve photos", async (failure) => {
    state.lostAfterCommit = failure;
    const r = await requestVerification(OWNER, SCAN, input, [JPEG], SCAN_IMG);
    expect(r).toEqual({ ok: true, requestId: expect.any(String) });
    expect(state.requests).toHaveLength(1);
    expect(state.images).toHaveLength(2);
    expect(state.objects.size).toBe(2); // NOT cleaned up: they belong to the committed request
  });
  it("ambiguous — connection lost before the commit: 'outcome_unknown' (never success, never failure), photos kept for the grace-period cleanup", async () => {
    state.lostBeforeCommit = true;
    expect(await requestVerification(OWNER, SCAN, input, [JPEG])).toEqual({ ok: false, reason: "outcome_unknown" });
    expect(state.requests).toHaveLength(0);
    expect(state.objects.size).toBe(1);
  });
  it("ambiguous and the reconciliation lookup itself fails: 'outcome_unknown', photos kept", async () => {
    state.lostAfterCommit = true; state.reconcileFails = true;
    expect(await requestVerification(OWNER, SCAN, input, [JPEG])).toEqual({ ok: false, reason: "outcome_unknown" });
    expect(state.objects.size).toBe(1);
  });
  it("a retry after an unconfirmed outcome is idempotent: already saved → 'already_requested', nothing new stored", async () => {
    state.lostAfterCommit = true; state.reconcileFails = true;
    await requestVerification(OWNER, SCAN, input, [JPEG]);
    state.lostAfterCommit = false; state.reconcileFails = false;
    const objects = state.objects.size;
    expect(await requestVerification(OWNER, SCAN, input, [JPEG])).toEqual({ ok: false, reason: "already_requested" });
    expect(state.requests).toHaveLength(1);
    expect(state.objects.size).toBe(objects);
  });
  it("the kept scan photo was purged (no row): refused BEFORE anything is stored", async () => {
    state.scanPhoto = "no_row";
    expect(await requestVerification(OWNER, SCAN, input, [JPEG], SCAN_IMG)).toEqual({ ok: false, reason: "scan_photo_unavailable" });
    expect(state.objects.size).toBe(0);
    expect(state.requests).toHaveLength(0);
  });
  it("the kept scan photo's file is missing: refused before anything is stored; without it the request saves", async () => {
    state.scanPhoto = "no_bytes";
    expect(await requestVerification(OWNER, SCAN, input, [JPEG], SCAN_IMG)).toEqual({ ok: false, reason: "scan_photo_unavailable" });
    expect(state.objects.size).toBe(0);
    expect((await requestVerification(OWNER, SCAN, input, [JPEG], null)).ok).toBe(true);
    expect(state.images).toHaveLength(1);
  });
});
