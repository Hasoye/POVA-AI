import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Phase 39 — the game availability switch. With GAME_ENABLED missing, false or invalid, every game endpoint answers
 * 404 game_unavailable and the /game page redirects home BEFORE any request body, session, database, rate limit,
 * question bank or AI code is touched (each of those is replaced by a tripwire here). Only GAME_ENABLED=true opens it.
 */
vi.mock("server-only", () => ({}));
const touched = vi.hoisted(() => [] as string[]);
const trip = (what: string) => () => { touched.push(what); throw new Error(`touched ${what}`); };
const MOCKED = ["@/lib/server/demo", "@/lib/server/http", "@/lib/server/auth", "@/lib/server/env", "@/lib/server/db", "@/lib/server/game",
  "@/lib/server/game-http", "@/lib/server/profile", "@/lib/server/ai", "next/navigation", "@/components/Nav", "@/components/Footer",
  "@/components/game/SpotTheOriginalGame"];

beforeAll(() => {
  vi.resetModules();
  vi.doMock("@/lib/server/demo", () => ({ isDemoMode: trip("demo"), demoJson: trip("demo"), demoSameOrigin: trip("demo") }));
  vi.doMock("@/lib/server/http", () => ({ assertSameOrigin: trip("origin"), fail: trip("fail"), json: trip("json"), limit: trip("rate-limit") }));
  vi.doMock("@/lib/server/auth", () => ({ auth: trip("auth") }));
  vi.doMock("@/lib/server/env", () => ({ serverEnv: trip("env") }));
  vi.doMock("@/lib/server/db", () => ({ asService: trip("database"), rateLimit: trip("rate-limit") }));
  vi.doMock("@/lib/server/game-http", () => ({ readGameBody: trip("request-body") }));
  vi.doMock("@/lib/server/profile", () => ({ getProfile: trip("profile") }));
  vi.doMock("@/lib/server/ai", () => ({ ai: trip("ai") }));
  vi.doMock("@/lib/server/game", () => { touched.push("game-module"); return { startRound: trip("round"), submitAnswer: trip("answer"), gameState: trip("leaderboard"), DEMO_STATE: {} }; });
  vi.doMock("next/navigation", () => ({ redirect: (to: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { to }); } }));
  vi.doMock("@/components/Nav", () => ({ Nav: () => null }));
  vi.doMock("@/components/Footer", () => ({ Footer: () => null }));
  vi.doMock("@/components/game/SpotTheOriginalGame", () => ({ SpotTheOriginalGame: function SpotTheOriginalGame() { return null; } }));
});
afterAll(() => { for (const m of MOCKED) vi.doUnmock(m); vi.resetModules(); });
afterEach(() => { vi.unstubAllEnvs(); touched.length = 0; });

const routes = async () => ({
  round: (await import("@/app/api/game/round/route")).POST,
  answer: (await import("@/app/api/game/answer/route")).POST,
  state: (await import("@/app/api/game/state/route")).GET,
  page: (await import("@/app/game/page")).default
});
// Attempts to switch the game on from the request side: none of these may matter.
const hostile = (url: string) => new Request(`http://localhost${url}?GAME_ENABLED=true&game=1`, {
  method: "POST",
  headers: { "content-type": "application/json", origin: "http://localhost", "x-game-enabled": "true", cookie: "GAME_ENABLED=true; pova.game=on" },
  body: JSON.stringify({ round: "00000000-0000-4000-8000-000000000001", choice: 0, GAME_ENABLED: true, enabled: true })
});

describe("game availability switch", () => {
  it("parses strictly: only exactly 'true' enables the game", async () => {
    const { parseGameEnabled } = await import("@/lib/server/game-flag");
    for (const v of [undefined, "", "false", "FALSE", "0", "1", "yes", "on", "TRUE", "True", " true", "true ", "enabled"]) expect(parseGameEnabled(v), String(v)).toBe(false);
    expect(parseGameEnabled("true")).toBe(true);
  });

  for (const [label, value] of [["missing", undefined], ["false", "false"], ["invalid ('yes')", "yes"], ["invalid ('TRUE')", "TRUE"], ["invalid ('1')", "1"]] as const) {
    it(`flag ${label}: all endpoints 404 game_unavailable and /game redirects home — nothing else runs`, async () => {
      if (value === undefined) vi.stubEnv("GAME_ENABLED", undefined as unknown as string); else vi.stubEnv("GAME_ENABLED", value);
      const r = await routes();
      for (const res of [await r.round(hostile("/api/game/round")), await r.answer(hostile("/api/game/answer")), await r.state()]) {
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: "game_unavailable" });
        expect(res.headers.get("cache-control")).toBe("no-store");
      }
      expect(() => r.page()).toThrow(expect.objectContaining({ message: "NEXT_REDIRECT", to: "/" }));
      // No body read, session/auth lookup, database, rate-limit write, round, score, leaderboard, AI or even the game module.
      expect(touched).toEqual([]);
    });
  }

  it("GAME_ENABLED=true (server configuration only) opens the endpoints and the page", async () => {
    vi.stubEnv("GAME_ENABLED", "true");
    const r = await routes();
    await expect(r.state()).rejects.toThrow(); // proceeds into the game (here: the tripwires)
    expect(touched).toContain("game-module");
    const page = r.page();
    expect(JSON.stringify(page, (_k, v) => (typeof v === "function" ? v.name : v))).toContain("SpotTheOriginalGame");
  });
});
