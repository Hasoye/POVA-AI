import { afterEach, describe, expect, it, vi } from "vitest";

let hdrs = new Headers();
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => hdrs, cookies: async () => ({ get: () => undefined }) }));
const ENV = { APP_ENV: "test", DATABASE_URL: "postgres://x", SESSION_SECRET: "s".repeat(40), AUTH_PROVIDER: "dev", STORAGE_PROVIDER: "local", AI_PROVIDER: "dev" };
const stubAll = () => Object.entries(ENV).forEach(([k, v]) => vi.stubEnv(k, v));
stubAll();
const { clientKey } = await import("@/lib/server/http");

describe("rate-limit client key (PRD §52)", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("ignores spoofable forwarding headers unless a trusted proxy is configured", async () => {
    stubAll();
    hdrs = new Headers({ "x-forwarded-for": "1.1.1.1" });
    const a = await clientKey();
    hdrs = new Headers({ "x-forwarded-for": "2.2.2.2" });
    expect(await clientKey()).toBe(a);
  });
  it("uses the forwarded client address behind a trusted proxy, hashed", async () => {
    stubAll();
    vi.stubEnv("TRUST_PROXY_HEADERS", "1");
    hdrs = new Headers({ "x-forwarded-for": "1.1.1.1, 10.0.0.1" });
    const a = await clientKey();
    hdrs = new Headers({ "x-forwarded-for": "2.2.2.2" });
    const b = await clientKey();
    expect(a).not.toBe(b);
    expect(a).not.toContain("1.1.1.1");
  });
});
