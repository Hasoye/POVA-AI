import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearSession, loadSession, saveSession, SESSION_TTL_MS } from "@/components/scan/scan-session";
import { sanitise } from "@/components/scan/scan-debug";

/** sessionStorage holds identifiers only, expires, and is validated on read. Diagnostics never keep identifiers. */
const mem = new Map<string, string>();
const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
const g = globalThis as unknown as { window?: unknown };
beforeEach(() => { mem.clear(); g.window = { sessionStorage: storage }; });
afterEach(() => { delete g.window; });
const ID = "00000000-0000-4000-8000-000000000001";
const KEY = "00000000-0000-4000-8000-000000000002";

describe("scan session storage", () => {
  it("round-trips only the scan id, key and creation time", () => {
    saveSession({ scanId: ID, key: KEY, createdAt: 1000, token: "secret" } as never);
    expect(JSON.parse(mem.get("pova:scan-session") ?? "{}")).toEqual({ scanId: ID, key: KEY, createdAt: 1000 });
    expect(loadSession(2000)).toEqual({ scanId: ID, key: KEY, createdAt: 1000 });
  });
  it("expires, rejects malformed entries, and clears", () => {
    saveSession({ scanId: ID, key: KEY, createdAt: 0 });
    expect(loadSession(SESSION_TTL_MS + 1)).toBeNull();
    expect(mem.has("pova:scan-session")).toBe(false);
    mem.set("pova:scan-session", JSON.stringify({ scanId: "../../x", key: KEY, createdAt: 0 }));
    expect(loadSession(1)).toBeNull();
    mem.set("pova:scan-session", "{not json");
    expect(loadSession(1)).toBeNull();
    saveSession({ scanId: ID, key: KEY, createdAt: 0 });
    clearSession();
    expect(loadSession(1)).toBeNull();
  });
  it("storage that throws (private mode, blocked) never breaks the scanner", () => {
    g.window = { get sessionStorage() { throw new Error("blocked"); } };
    expect(() => saveSession({ scanId: ID, key: KEY, createdAt: 0 })).not.toThrow();
    expect(loadSession()).toBeNull();
  });
});

describe("scan diagnostics", () => {
  it("drop identifier-like fields and mask UUIDs", () => {
    expect(sanitise({ scanId: ID, token: "t", key: KEY, cookie: "c", nav: "reload", n: 2, msg: `bad ${ID}` }))
      .toEqual({ nav: "reload", n: 2, msg: "bad <uuid>" });
  });
});
