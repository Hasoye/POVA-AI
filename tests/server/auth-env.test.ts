import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined, getAll: () => [] }), headers: async () => new Headers() }));

const { normaliseEmail, normalisePhone, USERNAME_RE } = await import("@/lib/server/auth");

describe("OTP input normalisation (PRD §6)", () => {
  it.each([
    ["08031234567", "+2348031234567"],
    ["0803 123 4567", "+2348031234567"],
    ["8031234567", "+2348031234567"],
    ["2348031234567", "+2348031234567"],
    ["+2348031234567", "+2348031234567"],
    ["+447700900123", "+447700900123"]
  ])("phone %s → %s", (input, out) => expect(normalisePhone(input)).toBe(out));

  it.each(["12345", "0603123456", "+234123", "abc", "+2346031234567"])("rejects invalid phone %s", (input) => {
    expect(normalisePhone(input)).toBeNull();
  });

  it("normalises email and rejects junk", () => {
    expect(normaliseEmail("  Ada@Example.COM ")).toBe("ada@example.com");
    expect(normaliseEmail("not-an-email")).toBeNull();
    expect(normaliseEmail(`${"a".repeat(250)}@x.io`)).toBeNull();
  });

  it("username rules match the database constraint", () => {
    expect(USERNAME_RE.test("ada_lagos.1")).toBe(true);
    expect(USERNAME_RE.test("ab")).toBe(false);
    expect(USERNAME_RE.test("bad name")).toBe(false);
    expect(USERNAME_RE.test("<script>")).toBe(false);
  });
});

describe("server environment guard (PRD §49)", () => {
  const base = { DATABASE_URL: "postgres://x", SESSION_SECRET: "s".repeat(40) };
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

  async function load(env: Record<string, string>) {
    vi.unstubAllEnvs();
    vi.resetModules();
    for (const [k, v] of Object.entries({ ...base, ...env })) vi.stubEnv(k, v);
    const mod = await import("@/lib/server/env");
    return () => mod.serverEnv();
  }

  it("refuses development stand-ins in production", async () => {
    const get = await load({ APP_ENV: "production", AUTH_PROVIDER: "dev", STORAGE_PROVIDER: "local", AI_PROVIDER: "dev" });
    expect(get).toThrow(/not allowed in production/);
  });

  it("requires Supabase and AI credentials when those providers are used", async () => {
    const get = await load({ APP_ENV: "production", AUTH_PROVIDER: "supabase", STORAGE_PROVIDER: "supabase", AI_PROVIDER: "anthropic" });
    expect(get).toThrow(/SUPABASE_SERVICE_ROLE_KEY|AI_PROVIDER_API_KEY/);
  });

  const prodSupabase = { APP_ENV: "production", AUTH_PROVIDER: "supabase", STORAGE_PROVIDER: "supabase",
    NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "a", SUPABASE_SERVICE_ROLE_KEY: "s" };

  it("Gemini runs in production when its credentials are present (MVP vision provider)", async () => {
    const ok = await load({ ...prodSupabase, AI_PROVIDER: "gemini", AI_PROVIDER_API_KEY: "k", AI_MODEL_ID: "gemini-3.5-flash-lite" });
    expect(ok().AI_PROVIDER).toBe("gemini");
    expect(ok().AI_MODEL_ID).toBe("gemini-3.5-flash-lite");
  });

  it("Gemini still needs its key and model, in production and in development", async () => {
    for (const env of [prodSupabase, { APP_ENV: "development", AUTH_PROVIDER: "dev", STORAGE_PROVIDER: "local" }]) {
      expect(await load({ ...env, AI_PROVIDER: "gemini", AI_MODEL_ID: "gemini-3.5-flash-lite" }), env.APP_ENV).toThrow(/AI_PROVIDER_API_KEY is required/);
      expect(await load({ ...env, AI_PROVIDER: "gemini", AI_PROVIDER_API_KEY: "k" }), env.APP_ENV).toThrow(/AI_MODEL_ID is required/);
      expect(await load({ ...env, AI_PROVIDER: "gemini", AI_PROVIDER_API_KEY: "", AI_MODEL_ID: "gemini-3.5-flash-lite" }), env.APP_ENV).toThrow(/AI_PROVIDER_API_KEY/);
    }
  });

  it("development Gemini configuration still works", async () => {
    const ok = await load({ APP_ENV: "development", AUTH_PROVIDER: "dev", STORAGE_PROVIDER: "local", AI_PROVIDER: "gemini", AI_PROVIDER_API_KEY: "k", AI_MODEL_ID: "gemini-3.5-flash-lite" });
    expect(ok().AI_PROVIDER).toBe("gemini");
  });

  it("production with Gemini keeps every other protection", async () => {
    const gem = { ...prodSupabase, AI_PROVIDER: "gemini", AI_PROVIDER_API_KEY: "k", AI_MODEL_ID: "gemini-3.5-flash-lite" };
    expect(await load({ ...gem, AUTH_PROVIDER: "dev" })).toThrow(/AUTH_PROVIDER=dev is not allowed in production/);
    expect(await load({ ...gem, STORAGE_PROVIDER: "local" })).toThrow(/STORAGE_PROVIDER=local is not allowed in production/);
    expect(await load({ ...gem, AI_PROVIDER: "dev" })).toThrow(/AI_PROVIDER=dev is not allowed in production/);
    expect(await load({ ...gem, EVAL_INTERNAL_TOKEN: "x".repeat(64) })).toThrow(/test-only/);
    expect(await load({ ...gem, GEMINI_API_BASE_URL: "http://127.0.0.1:9999" })).toThrow(/GEMINI_API_BASE_URL is a test-only override/);
    expect(await load({ ...gem, SUPABASE_SERVICE_ROLE_KEY: "" })).toThrow(/SUPABASE_SERVICE_ROLE_KEY/);
  });

  it("refuses the internal evaluation route secret in production", async () => {
    expect(await load({ APP_ENV: "production", AUTH_PROVIDER: "supabase", STORAGE_PROVIDER: "supabase", AI_PROVIDER: "anthropic", AI_PROVIDER_API_KEY: "k", AI_MODEL_ID: "m",
      NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "a", SUPABASE_SERVICE_ROLE_KEY: "s", EVAL_INTERNAL_TOKEN: "x".repeat(64) })).toThrow(/test-only/);
    const ok = await load({ APP_ENV: "test", AUTH_PROVIDER: "dev", STORAGE_PROVIDER: "local", AI_PROVIDER: "dev", EVAL_INTERNAL_TOKEN: "x".repeat(64) });
    expect(ok().EVAL_INTERNAL_TOKEN).toHaveLength(64);
  });

  it("accepts dev providers outside production", async () => {
    const get = await load({ APP_ENV: "test", AUTH_PROVIDER: "dev", STORAGE_PROVIDER: "local", AI_PROVIDER: "dev" });
    expect(get().AUTH_PROVIDER).toBe("dev");
  });
});
