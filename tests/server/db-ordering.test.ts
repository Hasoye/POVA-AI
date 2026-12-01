import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Phase 32 regression guard (found while measuring): postgres.js queries are LAZY — they run when awaited or
 * .execute()d. The role switch (and, for users, the JWT claims) must be queued BEFORE the caller's first query, or
 * that query would run with the connection owner's rights instead of service_role / authenticated + RLS.
 */
vi.mock("server-only", () => ({}));
const log: string[] = [];
const vals: unknown[] = [];
function fakeTx() {
  const q = (label: string) => {
    const p = { execute: () => { log.push(`${label}:execute`); return Promise.resolve([]); }, then: (r: (v: unknown) => void) => { log.push(`${label}:then`); r([]); } };
    return p;
  };
  const tx = Object.assign((strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?");
    vals.push(...values);
    return q(text.includes("set_config") ? "claims" : `query(${values.map((v) => typeof v).join(",")})`);
  }, {
    unsafe: (text: string) => q(text.includes("service_role") ? "role:service" : "role:authenticated"),
    typed: (v: unknown, oid: number) => ({ typed: oid, v })
  });
  return tx;
}
beforeAll(() => {
  vi.resetModules();
  vi.doMock("./../../src/lib/server/env", () => ({ serverEnv: () => ({ DATABASE_URL: "postgres://x" }) }));
  vi.doMock("@/lib/server/env", () => ({ serverEnv: () => ({ DATABASE_URL: "postgres://x" }) }));
  vi.doMock("postgres", () => ({ default: () => ({ begin: (fn: (tx: unknown) => unknown) => fn(fakeTx()) }) }));
});
afterAll(() => { vi.doUnmock("postgres"); vi.doUnmock("@/lib/server/env"); vi.resetModules(); });

describe("transaction setup order", () => {
  it("asService: the role switch is queued before the caller's first query", async () => {
    const { asService } = await import("@/lib/server/db");
    log.length = 0;
    (globalThis as { __povaSql?: unknown }).__povaSql = undefined;
    await asService(async (tx) => { await tx`select ${"abc"}`; });
    expect(log.indexOf("role:service:execute")).toBe(0);
    expect(log.findIndex((l) => l.startsWith("query("))).toBeGreaterThan(0);
  });
  it("asUser: role, then claims, then the caller's queries", async () => {
    const { asUser } = await import("@/lib/server/db");
    log.length = 0;
    await asUser("00000000-0000-4000-8000-000000000001", async (tx) => { await tx`select ${"abc"}`; });
    const first = log.findIndex((l) => l.startsWith("query("));
    expect(log.indexOf("role:authenticated:execute")).toBe(0);
    expect(log.indexOf("claims:execute")).toBe(1);
    expect(first).toBeGreaterThan(1);
  });
  it("plain string parameters are sent with the 'unknown' type (no describe round trip); others untouched", async () => {
    const { asService } = await import("@/lib/server/db");
    vals.length = 0;
    await asService(async (tx) => { await tx`select ${"abc"}, ${3}, ${true}`; });
    const seen = vals;
    expect(seen[0]).toEqual({ typed: 705, v: "abc" });
    expect(seen.slice(1)).toEqual([3, true]);
  });
});
