import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { ALL_QUESTIONS, SERVABLE, isServable } = await import("@/lib/game/questions");
const { EMPTY_STATS, cleanSeen, currentDaily, gameDay, pickQuestionId, previousDay, scoreAnswer } = await import("@/lib/game/scoring");
const { openGuestRound, sealGuestRound, GUEST_ROUND_TTL_MS } = await import("@/lib/server/game-token");

const SECRET = "s".repeat(40);

describe("game scoring (Phase 38)", () => {
  it("correct +10, incorrect 0, and the run resets on a wrong answer", () => {
    let s = scoreAnswer(EMPTY_STATS, true, "2026-12-02");
    expect([s.points, s.bonus, s.next.points, s.next.run]).toEqual([10, 0, 10, 1]);
    s = scoreAnswer(s.next, false, "2026-12-02");
    expect([s.points, s.bonus, s.next.points, s.next.run, s.next.bestRun]).toEqual([0, 0, 10, 0, 1]);
  });
  it("+20 bonus on every 5th consecutive correct answer", () => {
    let st = EMPTY_STATS; const bonuses: number[] = [];
    for (let i = 0; i < 10; i++) { const r = scoreAnswer(st, true, "2026-12-02"); bonuses.push(r.bonus); st = r.next; }
    expect(bonuses).toEqual([0, 0, 0, 0, 20, 0, 0, 0, 0, 20]);
    expect(st.points).toBe(140);
    // a wrong answer in between restarts the count
    st = scoreAnswer(st, false, "2026-12-02").next;
    for (let i = 0; i < 4; i++) st = scoreAnswer(st, true, "2026-12-02").next;
    expect(scoreAnswer(st, true, "2026-12-02").bonus).toBe(20);
  });
  it("daily streak: same day unchanged, next day +1, a missed day restarts; separate from the run", () => {
    let st = scoreAnswer(EMPTY_STATS, false, "2026-12-01").next;
    expect(st.daily).toBe(1);
    st = scoreAnswer(st, false, "2026-12-01").next;
    expect(st.daily).toBe(1);
    st = scoreAnswer(st, false, "2026-12-02").next;
    expect([st.daily, st.run]).toEqual([2, 0]);
    expect(currentDaily(st, "2026-12-03")).toBe(2); // still alive until the end of tomorrow
    expect(currentDaily(st, "2026-12-04")).toBe(0); // lapsed
    st = scoreAnswer(st, true, "2026-12-05").next;
    expect(st.daily).toBe(1);
    expect(previousDay("2026-03-01")).toBe("2026-02-28");
    expect(gameDay(new Date("2026-12-01T23:30:00Z"))).toBe("2026-12-02"); // Africa/Lagos is UTC+1
  });
});

describe("question selection", () => {
  const ids = ["a", "b", "c", "d"];
  it("never repeats within a session until every question has been seen, and never immediately", () => {
    const seen = new Set<string>(); let last: string | null = null; const order: string[] = [];
    for (let i = 0; i < 4; i++) { const { id, cycled } = pickQuestionId(ids, seen, last); expect(cycled).toBe(false); seen.add(id); order.push(id); last = id; }
    expect(new Set(order).size).toBe(4);
    for (let i = 0; i < 50; i++) {
      const { id, cycled } = pickQuestionId(ids, seen, last, Math.random);
      expect(cycled).toBe(true);
      expect(id).not.toBe(last);
    }
  });
  it("is random, not a fixed order", () => {
    const firsts = new Set(Array.from({ length: 60 }, () => pickQuestionId(ids, new Set(), null).id));
    expect(firsts.size).toBeGreaterThan(1);
  });
  it("cleans client-sent seen lists (known ids only, bounded)", () => {
    expect([...cleanSeen(["a", "zzz", 3, "b"], new Set(ids))]).toEqual(["a", "b"]);
    expect(cleanSeen("a", new Set(ids)).size).toBe(0);
  });
});

describe("question bank", () => {
  it("serves only approved, published educational simulations — enough for continuous play", () => {
    expect(SERVABLE.length).toBeGreaterThanOrEqual(30);
    for (const q of SERVABLE) expect(isServable(q)).toBe(true);
    const hidden = ALL_QUESTIONS.filter((q) => !isServable(q));
    expect(hidden.map((q) => q.id).sort()).toEqual(["dairy-barcode", "dairy-design", "dairy-variant"]);
    expect(ALL_QUESTIONS.every((q) => q.classification === "educational_simulation")).toBe(true);
  });
  it("every question is complete, fictional, and its images exist, are small and never reveal the answer", () => {
    const ids = new Set<string>();
    const srcs = new Set<string>();
    for (const q of SERVABLE) {
      expect(q.id).toMatch(/^[a-z0-9-]{1,64}$/);
      expect(ids.has(q.id)).toBe(false); ids.add(q.id);
      expect(q.productName).toMatch(/fictional/);
      expect(q.explanation.length).toBeGreaterThan(10);
      expect(q.differences.length).toBeGreaterThanOrEqual(2);
      expect(q.reference.src).not.toBe(q.simulated.src);
      for (const src of [q.reference.src, q.simulated.src]) {
        expect(src).toMatch(/^\/game\/(q\/[0-9a-f]{12}|p-[0-9a-f]{8})\.jpg$/); // neutral names
        const file = path.join("public", src);
        expect(existsSync(file)).toBe(true);
        expect(statSync(file).size).toBeLessThan(120_000);
        srcs.add(src);
      }
    }
    // No real-brand or external content: every source is the in-repo generator or the fictional fixtures.
    for (const q of ALL_QUESTIONS) expect(q.contentSource).toMatch(/^(generated:scripts\/make-game-questions\.py|fixture:tests\/ai-eval\/fixtures)/);
  });
  it("game code never touches AI, scans, the catalogue or Intelligence", () => {
    const files = ["src/lib/game/questions.ts", "src/lib/game/scoring.ts", "src/lib/server/game.ts", "src/lib/server/game-token.ts",
      "src/lib/server/game-http.ts", "src/app/api/game/round/route.ts", "src/app/api/game/answer/route.ts", "src/app/api/game/state/route.ts",
      "src/components/game/SpotTheOriginalGame.tsx"];
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/from "@\/lib\/server\/(ai|ai-gemini|ai-guard|scans|reference|admin|storage)/);
      expect(src, f).not.toMatch(/gemini|genuine_references|counterfeit_patterns|reference_assets/i);
    }
  });
});

describe("guest round tokens", () => {
  it("are opaque: the answer can't be read from the token", () => {
    for (let i = 0; i < 20; i++) {
      const { token } = sealGuestRound({ q: "sim-malt-1", c: 1 }, SECRET);
      const raw = Buffer.from(token, "base64url").toString("latin1");
      expect(raw).not.toMatch(/sim-malt|"c"/);
    }
  });
  it("round-trip, and reject tampering, other keys and expiry", () => {
    const now = 1_800_000_000_000;
    const { token, nonce } = sealGuestRound({ q: "sim-malt-1", c: 0 }, SECRET, now);
    expect(openGuestRound(token, SECRET, now)).toMatchObject({ q: "sim-malt-1", c: 0, n: nonce });
    const bytes = Buffer.from(token, "base64url"); bytes[20] = (bytes[20] ?? 0) ^ 1;
    expect(openGuestRound(bytes.toString("base64url"), SECRET, now)).toBeNull();
    expect(openGuestRound(token, "t".repeat(40), now)).toBeNull();
    expect(openGuestRound(token, SECRET, now + GUEST_ROUND_TTL_MS + 1)).toBeNull();
    expect(openGuestRound("not-a-token", SECRET, now)).toBeNull();
    expect(openGuestRound(42, SECRET, now)).toBeNull();
  });
  it("demo mode (no secret) uses a per-process key", () => {
    const { token } = sealGuestRound({ q: "x", c: 1 }, null);
    expect(openGuestRound(token, null)).toMatchObject({ q: "x", c: 1 });
    expect(openGuestRound(token, SECRET)).toBeNull();
  });
});
