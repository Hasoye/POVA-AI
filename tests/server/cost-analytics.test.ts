import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Phase 40A: AI usage instrumentation, the cost engine, verification-level metrics and the pricing/tax model.
 * No database and no AI provider: the guard's database calls and the provider are replaced in-process, and the usage
 * writer is captured. (Database security, append-only rules and historical preservation: supabase/tests/30_*.sql.
 * The real server with a mocked Gemini network: scripts/test-ai-protection.ts.)
 */
vi.mock("server-only", () => ({}));

// ---------------------------------------------------------------- in-process fakes for the guard
const budget = { minute: 0, day: 0, scan: 0, n: 0 };
vi.mock("@/lib/server/db", () => ({
  asService: async (fn: (tx: unknown) => Promise<unknown>) => {
    const tx = Object.assign(() => Promise.resolve([{ ...budget }]), { json: (v: unknown) => v });
    return fn(tx);
  },
  asUser: async () => { throw new Error("not used"); }
}));
vi.mock("@/lib/server/env", () => ({
  serverEnv: () => ({ AI_PROVIDER: "gemini", AI_MODEL_ID: "gemini-3.5-flash-lite", AI_PROVIDER_API_KEY: "unit-test-key", GEMINI_API_BASE_URL: "http://127.0.0.1:9/mock",
    AI_BUDGET_PER_SCAN: 6, AI_BUDGET_PER_MINUTE: 5, AI_BUDGET_PER_DAY: 50, AI_MAX_RETRIES: 1, AI_BUDGET_ADMIN_PER_DAY: 3 })
}));
type Hooks = import("@/lib/server/ai").AttemptHooks;
type Usage = import("@/lib/server/ai").ProviderUsage;
/** Scripted provider: each step is one attempt (its usage and whether it failed). Counts real "sends". */
let script: { fail?: boolean; usage?: Usage; delayMs?: number }[] = [];
let sends = 0;
async function runScript<T>(hooks: Hooks | undefined, ok: T): Promise<T | null> {
  for (let i = 0; i < script.length; i++) {
    const step = script[i] as (typeof script)[number];
    const refused = await hooks?.before(i > 0);
    if (refused) return null;
    sends += 1;
    if (step.delayMs) await new Promise((r) => setTimeout(r, step.delayMs));
    const { aiFailure } = await import("@/lib/server/ai-errors");
    hooks?.after({ ok: !step.fail, failure: step.fail ? aiFailure("malformed_output") : undefined, ms: 12, retry: i > 0, sent: true, ...(step.usage ? { usage: step.usage } : {}) });
    if (!step.fail) return ok;
  }
  return null;
}
vi.mock("@/lib/server/ai", () => ({
  ai: () => ({
    modelVersion: () => "gemini-3.5-flash-lite",
    analyzeFrame: (_b: string, _h: string | null, hooks?: Hooks) => runScript(hooks, { issues: [], found: [], packagingType: "box_carton", packagingConfidence: "high", surfaces: [], barcode: null }),
    compare: async (_c: unknown, hooks?: Hooks) => (await runScript(hooks, { ok: true })) ?? { ok: false, error: "malformed_output" },
    extractReference: (_i: unknown, hooks?: Hooks) => runScript(hooks, { fields: {} })
  })
}));

const { readGeminiUsage, createGeminiProvider } = await import("@/lib/server/ai-gemini");
const { estimateAttemptCost, toNgn } = await import("@/lib/finance/cost");
const guard = await import("@/lib/server/ai-guard");
const log = await import("@/lib/server/ai-usage-log");
const { classifySession, classifyMeasurement, sessionMetrics, percentile } = await import("@/lib/finance/metrics");
const { packageEconomics, paymentFee, monthlyPlan, readiness, welcomeAttemptsPerAccount } = await import("@/lib/finance/model");
const { PACKAGES, Assumptions, effectiveInstant } = await import("@/lib/finance/assumptions");

type Ev = import("@/lib/server/ai-usage-log").UsageEvent;
let written: Ev[] = [];
const SCAN = "11111111-1111-4111-8111-111111111111";
const SCAN2 = "22222222-2222-4222-8222-222222222222";
const full = (o: Partial<Usage> = {}): Usage => ({ prompt: 1000, cached: null, output: 200, thinking: null, toolUse: null, total: 1200, ...o });

beforeEach(() => {
  written = [];
  sends = 0;
  Object.assign(budget, { minute: 0, day: 0, scan: 0, n: 0 });
  guard.__resetGuardForTests();
  log.__setUsageWriterForTests(async (events) => { written.push(...events); });
});
afterEach(() => log.__setUsageWriterForTests(null));

// ---------------------------------------------------------------- provider usage metadata
describe("Gemini usage metadata", () => {
  it("copies reported counts and leaves missing fields unknown (null), never 0", () => {
    expect(readGeminiUsage({ promptTokenCount: 1290, candidatesTokenCount: 96, totalTokenCount: 1386 }))
      .toEqual({ prompt: 1290, cached: null, output: 96, thinking: null, toolUse: null, total: 1386 });
    expect(readGeminiUsage({ promptTokenCount: 500, cachedContentTokenCount: 400, candidatesTokenCount: 10, thoughtsTokenCount: 30, toolUsePromptTokenCount: 0, totalTokenCount: 540 }))
      .toEqual({ prompt: 500, cached: 400, output: 10, thinking: 30, toolUse: 0, total: 540 });
  });
  it("keeps usage Google reports on an error response; an error without usage stays unknown", async () => {
    const seen: import("@/lib/server/ai").AttemptInfo[] = [];
    const responses = [
      { status: 503, body: { error: { status: "UNAVAILABLE" }, usageMetadata: { promptTokenCount: 900, totalTokenCount: 900 } } },
      { status: 503, body: { error: { status: "UNAVAILABLE" } } }
    ];
    let i = 0;
    const fetchFn = (async () => { const r = responses[i++] ?? responses[1]; return new Response(JSON.stringify(r?.body), { status: r?.status }); }) as unknown as typeof fetch;
    const p = createGeminiProvider({ apiKey: "k", model: "gemini-3.5-flash-lite", fetchFn, sleepFn: async () => undefined });
    await p.analyzeFrame("AAAA", null, { maxRetries: 1, before: async () => null, after: (x) => { seen.push(x); } });
    expect(seen.map((x) => [x.sent, x.ok, x.usage === undefined ? "no usage" : [x.usage.prompt, x.usage.output]])).toEqual([[true, false, [900, null]], [true, false, "no usage"]]);
  });
  it("rejects nonsense instead of coercing it", () => {
    expect(readGeminiUsage(undefined)).toBeUndefined();
    expect(readGeminiUsage({ promptTokenCount: -1, candidatesTokenCount: "12", thoughtsTokenCount: 1.5 })).toEqual({ prompt: null, cached: null, output: null, thinking: null, toolUse: null, total: null });
  });
});

// ---------------------------------------------------------------- cost engine
describe("cost engine (Gemini 3.5 Flash-Lite paid tier: $0.30 in, $2.50 out incl. thinking, $0.03 cached)", () => {
  const card = { id: "rc1", inputUsdPerM: 0.3, outputUsdPerM: 2.5, cachedInputUsdPerM: 0.03, thinkingUsdPerM: null };
  it("prices fully reported usage", () => {
    const c = estimateAttemptCost(true, true, { prompt: 1000, cached: 0, output: 200, thinking: 0, toolUse: 0, total: 1200 }, card);
    expect(c.status).toBe("estimated");
    expect(c.basis).toBe("reported");
    expect(c.usd).toBeCloseTo((1000 * 0.3 + 200 * 2.5) / 1e6, 12);
  });
  it("bills thinking tokens at the output rate, once", () => {
    const c = estimateAttemptCost(true, true, { prompt: 1000, cached: null, output: 200, thinking: 300, toolUse: null, total: 1500 }, card);
    expect(c.billed).toEqual({ uncachedInput: 1000, cachedInput: 0, output: 200, thinking: 300, toolUse: 0 });
    expect(c.usd).toBeCloseTo((1000 * 0.3 + 500 * 2.5) / 1e6, 12);
    expect(c.basis).toBe("reconciled_from_total");
  });
  it("derives an omitted thinking count from the total instead of assuming 0", () => {
    const c = estimateAttemptCost(true, true, full({ toolUse: 0, total: 1450 }), card);
    expect(c.billed?.thinking).toBe(250);
    expect(c.basis).toBe("reconciled_from_total");
    // Thinking AND tool-use omitted (Gemini omits zero counts): the remainder goes to the dearer of the two (output rate).
    const both = estimateAttemptCost(true, true, full({ total: 1450 }), card);
    expect(both.billed?.thinking).toBe(250);
    expect(both.basis).toBe("conservative");
    const zero = estimateAttemptCost(true, true, full(), card);
    expect(zero.billed?.thinking).toBe(0);
    expect(zero.basis).toBe("reconciled_from_total");
  });
  it("prices cached prompt tokens at the cache rate and never counts them twice", () => {
    const c = estimateAttemptCost(true, true, { prompt: 1000, cached: 800, output: 100, thinking: 0, toolUse: 0, total: 1100 }, card);
    expect(c.billed).toEqual({ uncachedInput: 200, cachedInput: 800, output: 100, thinking: 0, toolUse: 0 });
    expect(c.usd).toBeCloseTo((200 * 0.3 + 800 * 0.03 + 100 * 2.5) / 1e6, 12);
    const tooMany = estimateAttemptCost(true, true, { prompt: 100, cached: 500, output: 10, thinking: 0, toolUse: 0, total: 110 }, card);
    expect(tooMany.billed?.cachedInput).toBe(0);
    expect(tooMany.basis).toBe("conservative");
  });
  it("prices an unexplained remainder at the most expensive possible rate when several parts are missing", () => {
    const c = estimateAttemptCost(true, true, { prompt: 1000, cached: null, output: null, thinking: null, toolUse: null, total: 1300 }, card);
    expect(c.basis).toBe("conservative");
    expect(c.billed?.output).toBe(300);
    expect(c.usd).toBeCloseTo((1000 * 0.3 + 300 * 2.5) / 1e6, 12);
  });
  it("marks missing or contradictory usage as unpriced (unknown), not ₦0", () => {
    expect(estimateAttemptCost(true, true, null, card)).toMatchObject({ status: "unpriced", usd: null, reason: "no_usage_metadata" });
    expect(estimateAttemptCost(true, true, { ...full(), prompt: null }, card).status).toBe("unpriced");
    expect(estimateAttemptCost(true, true, { ...full(), output: null, total: null }, card).status).toBe("unpriced");
    expect(estimateAttemptCost(true, true, { prompt: 10, cached: 0, output: 10, thinking: 0, toolUse: 0, total: 99 }, card).reason).toBe("inconsistent_counts");
    expect(estimateAttemptCost(true, true, full(), null).reason).toBe("no_rate_card");
  });
  it("never bills a request that wasn't sent, or the in-process development stand-in", () => {
    expect(estimateAttemptCost(false, true, full(), card)).toMatchObject({ status: "not_billable", usd: null });
    expect(estimateAttemptCost(true, false, full(), card)).toMatchObject({ status: "not_billable", usd: null });
  });
  it("converts to naira only with a recorded rate", () => {
    expect(toNgn(0.001, 1380)).toBeCloseTo(1.38, 10);
    expect(toNgn(0.001, null)).toBeNull();
    expect(toNgn(null, 1380)).toBeNull();
  });
});

// ---------------------------------------------------------------- instrumentation through the real guard
describe("usage instrumentation (usage guard)", () => {
  it("records one event per successful provider call, with the scan session and reported usage", async () => {
    script = [{ usage: full({ thinking: 40, total: 1240 }) }];
    const r = await guard.guardedAnalyzeFrame(SCAN, "AAAA", null);
    expect(r).toMatchObject({ ok: true });
    expect(sends).toBe(1);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ category: "consumer_frame", scanId: SCAN, sent: true, outcome: "success", attemptNo: 1, isRetry: false, durationMs: 12 });
    expect(written[0]?.usage).toEqual({ prompt: 1000, cached: null, output: 200, thinking: 40, toolUse: null, total: 1240 });
  });
  it("records a retry as a second attempt of the same call (no duplicate ids)", async () => {
    script = [{ fail: true, usage: full() }, { usage: full() }];
    await guard.guardedCompare(SCAN, {} as never);
    expect(sends).toBe(2);
    expect(written.map((e) => [e.attemptNo, e.isRetry, e.outcome, e.category])).toEqual([[1, false, "malformed", "consumer_verify"], [2, true, "success", "consumer_verify"]]);
    expect(new Set(written.map((e) => e.callId)).size).toBe(1);
    expect(new Set(written.map((e) => e.id)).size).toBe(2);
  });
  it("keeps a failed call's missing usage unknown", async () => {
    script = [{ fail: true }, { fail: true }];
    await guard.guardedAnalyzeFrame(SCAN, "AAAA", null);
    expect(written).toHaveLength(2);
    expect(written.every((e) => e.sent && e.usage === undefined && e.outcome === "malformed")).toBe(true);
  });
  it("records budget refusals as not sent (never billable) and sends nothing", async () => {
    script = [{ usage: full() }];
    budget.day = 1000;
    const r = await guard.guardedAnalyzeFrame(SCAN, "AAAA", null);
    expect(r).toMatchObject({ code: "budget_exhausted" });
    expect(sends).toBe(0);
    expect(written).toEqual([expect.objectContaining({ sent: false, outcome: "refused_budget", failureCode: "budget_exhausted" })]);
    expect(estimateAttemptCost(false, true, null, null).status).toBe("not_billable");
  });
  it("separates admin extraction from consumer verification (no scan id)", async () => {
    script = [{ usage: full() }];
    await guard.guardedExtract("33333333-3333-4333-8333-333333333333", [{ view: "front", jpegBase64: "AAAA" }]);
    expect(written).toEqual([expect.objectContaining({ category: "admin_extract", scanId: null, sent: true })]);
  });
  it("handles concurrent calls: separate scans each recorded once; a second call on a busy scan is refused unsent", async () => {
    script = [{ usage: full(), delayMs: 20 }];
    const first = guard.guardedAnalyzeFrame(SCAN, "AAAA", null);
    const second = guard.guardedAnalyzeFrame(SCAN2, "AAAA", null);
    await new Promise((r) => setTimeout(r, 5)); // the first call on SCAN is now in flight
    const [a, b, c] = await Promise.all([first, second, guard.guardedAnalyzeFrame(SCAN, "AAAA", null)]);
    expect(a).toMatchObject({ ok: true });
    expect(b).toMatchObject({ ok: true });
    expect(c).toMatchObject({ code: "busy" });
    expect(sends).toBe(2);
    expect(written.filter((e) => e.sent)).toHaveLength(2);
    expect(written.filter((e) => !e.sent)).toEqual([expect.objectContaining({ scanId: SCAN, outcome: "refused_busy" })]);
    expect(new Set(written.map((e) => e.id)).size).toBe(written.length);
  });
  it("while usage collection is off (governance), verification is unaffected and nothing counts as lost", async () => {
    log.__setUsageWriterForTests(async () => "not_collected");
    const before = log.recordingHealth();
    script = [{ usage: full() }];
    const r = await guard.guardedAnalyzeFrame(SCAN, "AAAA", null);
    expect(r).toMatchObject({ ok: true });
    expect(sends).toBe(1);
    const after = log.recordingHealth();
    expect(after.notCollected).toBe(before.notCollected + 1);
    expect(after.lostEvents).toBe(before.lostEvents);
    expect(after.failedWrites).toBe(before.failedWrites);
  });
  it("an analytics database failure never interrupts verification, and the loss is counted", async () => {
    log.__setUsageWriterForTests(async () => { throw new Error("db down"); });
    const before = log.recordingHealth().lostEvents;
    script = [{ usage: full() }];
    const r = await guard.guardedAnalyzeFrame(SCAN, "AAAA", null);
    expect(r).toMatchObject({ ok: true });
    expect(sends).toBe(1); // still exactly one provider request: recording never retries the AI call
    expect(log.recordingHealth().lostEvents).toBe(before + 1);
  });
  it("retries a failed write once with the SAME ids (idempotent: a late first write can't duplicate)", async () => {
    const seen: string[][] = [];
    let n = 0;
    log.__setUsageWriterForTests(async (events) => { seen.push(events.map((e) => e.id)); if (n++ === 0) throw new Error("blip"); });
    script = [{ usage: full() }];
    await guard.guardedAnalyzeFrame(SCAN, "AAAA", null);
    expect(seen).toHaveLength(2);
    expect(seen[0]).toEqual(seen[1]);
  });
  it("maps failures to outcomes without provider text", () => {
    expect(guard.usageOutcome(null, true)).toBe("success");
    expect(guard.usageOutcome({ ok: false, code: "rate_limited", kind: "rate_limit", diag: "AI-429" }, true)).toBe("rate_limited");
    expect(guard.usageOutcome({ ok: false, code: "timeout", kind: "transient", diag: "x" }, true)).toBe("timeout");
    expect(guard.usageOutcome({ ok: false, code: "auth_failed", kind: "config", diag: "x" }, true)).toBe("config_error");
    expect(guard.usageOutcome({ ok: false, code: "circuit_open", kind: "transient", diag: "x" }, false)).toBe("refused_circuit");
    expect(guard.usageOutcome({ ok: false, code: "budget_exhausted", kind: "budget", diag: "x" }, false)).toBe("refused_budget");
  });
  it("time-stamps each attempt when it is dispatched (the moment its rate card is taken from), not when it finishes", async () => {
    script = [{ usage: full(), delayMs: 60 }];
    const t0 = Date.now();
    await guard.guardedAnalyzeFrame(SCAN, "AAAA", null);
    expect((written[0]?.occurredAt.getTime() ?? 0) - t0).toBeLessThan(40);
  });
  it("makes no additional AI requests: provider sends equal attempts made, whatever is recorded", async () => {
    script = [{ fail: true, usage: full() }, { usage: full() }];
    await guard.guardedAnalyzeFrame(SCAN, "AAAA", null);
    expect(sends).toBe(written.filter((e) => e.sent).length);
  });
});

// ---------------------------------------------------------------- verification-level metrics
describe("verification-level metrics and measurement classes (review corrections)", () => {
  const now = new Date("2026-12-03T12:00:00Z");
  const old = new Date("2026-12-01T08:00:00Z");
  const row = (o: Partial<import("@/lib/finance/metrics").SessionRow>): import("@/lib/finance/metrics").SessionRow => ({
    scanId: Math.random().toString(36), status: "completed", createdAt: new Date("2026-12-03T08:00:00Z"), lastActivityAt: new Date("2026-12-03T08:05:00Z"),
    variantMatched: true, verdict: "strong_match", nextAction: "none", instrumented: true, reservedRequests: 3, sentRequests: 3, unpricedRequests: 0,
    estimatedNgn: 10, lastAiOutcome: "success", ...o
  });
  it("classifies outcomes", () => {
    expect(classifySession(row({}), now)).toBe("useful");
    expect(classifySession(row({ verdict: "review_recommended" }), now)).toBe("useful");
    expect(classifySession(row({ verdict: "unable_to_verify", nextAction: "request_product_verification" }), now)).toBe("unsupported");
    expect(classifySession(row({ verdict: "unable_to_verify", nextAction: "add_photos" }), now)).toBe("inconclusive");
    expect(classifySession(row({ verdict: null, status: "failed" }), now)).toBe("system_failure");
    expect(classifySession(row({ verdict: null, status: "capturing" }), now)).toBe("in_progress");
    expect(classifySession(row({ verdict: null, status: "capturing", lastActivityAt: old, lastAiOutcome: "success" }), now)).toBe("abandoned");
    expect(classifySession(row({ verdict: null, status: "capturing", lastActivityAt: old, lastAiOutcome: "refused_budget" }), now)).toBe("system_failure");
  });
  it("distinguishes historical, zero-cost, fully measured, partial, missing-record and in-progress sessions", () => {
    const m = (o: Partial<import("@/lib/finance/metrics").SessionRow>) => classifyMeasurement(row(o), classifySession(row(o), now));
    expect(m({ instrumented: false, reservedRequests: null, sentRequests: 0, estimatedNgn: 0 })).toBe("historical");
    expect(m({ verdict: null, status: "capturing" })).toBe("in_progress");
    expect(m({})).toBe("measured");
    expect(m({ reservedRequests: 0, sentRequests: 0, estimatedNgn: 0 })).toBe("zero_cost");
    expect(m({ unpricedRequests: 1 })).toBe("partial");
    expect(m({ reservedRequests: 5, sentRequests: 3 })).toBe("recording_gap");
    // No sent records and no counter: NOT zero cost — the spend can't be confirmed.
    expect(m({ reservedRequests: null, sentRequests: 0, estimatedNgn: 0 })).toBe("partial");
    // Requests made but none recorded: a gap, never "₦0".
    expect(m({ reservedRequests: 4, sentRequests: 0, estimatedNgn: 0 })).toBe("recording_gap");
  });

  it("classifies intentionally uncollected usage as unavailable rather than a recording gap", () => {
    const s = row({
      coverageUnavailable: true,
      reservedRequests: 5,
      sentRequests: 0,
      estimatedNgn: 0
    });
    expect(classifyMeasurement(s, classifySession(s, now))).toBe("unavailable");
  });

  it("never treats unavailable measurements as genuinely zero cost", () => {
    const s = row({
      coverageUnavailable: true,
      reservedRequests: 0,
      sentRequests: 0,
      estimatedNgn: 0
    });
    expect(classifyMeasurement(s, classifySession(s, now))).toBe("unavailable");
  });

  it("excludes unavailable sessions from complete cost averages", () => {
    const mm = sessionMetrics([
      row({ estimatedNgn: 20 }),
      row({
        coverageUnavailable: true,
        reservedRequests: null,
        sentRequests: 0,
        estimatedNgn: 0
      })
    ], now);

    expect(mm.byMeasurement.unavailable).toBe(1);
    expect(mm.byMeasurement.recording_gap).toBe(0);
    expect(mm.completeCostSessions).toBe(1);
    expect(mm.avgCostNgn).toBe(20);
    expect(mm.incompleteShare).toBeCloseTo(0.5);
    expect(mm.costPerUsefulIsLowerBound).toBe(true);
  });

  it("preserves known costs from unavailable sessions", () => {
    const mm = sessionMetrics([
      row({ estimatedNgn: 20 }),
      row({
        coverageUnavailable: true,
        reservedRequests: null,
        sentRequests: 1,
        estimatedNgn: 8
      })
    ], now);

    expect(mm.totalConsumerCostNgn).toBe(28);
    expect(mm.completeCostSessions).toBe(1);
    expect(mm.avgCostNgn).toBe(20);
  });

  it("continues detecting genuine gaps within reliable coverage", () => {
    const s = row({
      coverageUnavailable: false,
      reservedRequests: 5,
      sentRequests: 3
    });
    expect(classifyMeasurement(s, classifySession(s, now))).toBe("recording_gap");
  });

  it("historical (uninstrumented) sessions are never treated as zero-cost or averaged", () => {
    const hist = Array.from({ length: 50 }, () => row({ instrumented: false, reservedRequests: null, sentRequests: 0, estimatedNgn: 0 }));
    const mm = sessionMetrics([...hist, row({ estimatedNgn: 20 })], now);
    expect(mm.historical).toBe(50);
    expect(mm.attempts).toBe(1);
    expect(mm.avgCostNgn).toBe(20); // fifty ₦0 "sessions" would have dragged this to ₦0.39
    expect(mm.completeCostSessions).toBe(1);
  });
  it("aggregates over complete sessions only; incomplete data marks cost per result as a lower bound", () => {
    const mm = sessionMetrics([
      row({ estimatedNgn: 10 }), row({ estimatedNgn: 20 }), row({ estimatedNgn: 30, verdict: "unable_to_verify", nextAction: "add_photos" }),
      row({ estimatedNgn: 5, verdict: null, status: "capturing", lastActivityAt: old }), // abandoned
      row({ estimatedNgn: 99, unpricedRequests: 1 }), // useful, partial
      row({ estimatedNgn: 0, reservedRequests: 0, sentRequests: 0, verdict: null, status: "capturing", lastActivityAt: old, lastAiOutcome: null }), // abandoned, genuinely ₦0
      row({ estimatedNgn: 4, reservedRequests: 3, sentRequests: 1, verdict: "unable_to_verify", nextAction: "add_photos" }), // gap
      row({ estimatedNgn: 7, verdict: null, status: "capturing" }) // in progress
    ], now);
    expect(mm.attempts).toBe(8);
    expect(mm.settled).toBe(7);
    expect(mm.byMeasurement).toMatchObject({ measured: 4, zero_cost: 1, partial: 1, recording_gap: 1, in_progress: 1, historical: 0 });
    expect(mm.completeCostSessions).toBe(5);
    expect(mm.incompleteShare).toBeCloseTo(2 / 7);
    expect(mm.avgCostNgn).toBeCloseTo((10 + 20 + 30 + 5 + 0) / 5);
    expect(mm.avgCostNonAbandonedNgn).toBeCloseTo((10 + 20 + 30) / 3);
    expect(mm.usefulRate).toBeCloseTo(3 / 7);
    expect(mm.deliveryRate).toBeCloseTo(3 / 5); // abandoned excluded (modelled separately)
    expect(mm.costPerUsefulIsLowerBound).toBe(true);
    expect(mm.costPerUsefulNgn).toBeCloseTo((10 + 20 + 30 + 5 + 99 + 0 + 4) / 3);
  });
  it("percentiles and empty data", () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.95)).toBe(10);
    expect(percentile([1, 2, 3, 4], 0.5)).toBe(2);
    expect(percentile([], 0.5)).toBeNull();
    const mm = sessionMetrics([], new Date());
    expect([mm.usefulRate, mm.avgCostNgn, mm.costPerUsefulNgn, mm.incompleteShare]).toEqual([null, null, null, null]);
  });
});

// ---------------------------------------------------------------- package economics, tax, readiness
const A = Assumptions.parse({ outputVatRate: 0.075, foreignVatRate: 0.075, citRate: 0.3, devLevyRate: 0.04, paystackPercent: 0.015, paystackFlatNgn: 100,
  paystackFlatWaivedBelowNgn: 2500, paystackCapNgn: 2000, monthlyInfraNgn: 120000, infraForeignShare: 1, monthlyAccountingNgn: 37500, confirmedMonthlyExpenditureNgn: null,
  illustrativeCostPerAttemptNgn: 25, illustrativeUsefulRate: 0.75, monthlyNewVerifiedAccounts: 2000, welcomeUtilization: 0.75, welcomeDeliveryRate: 0.75,
  freeToPaidConversion: 0.08, packsPerPayingAccount: 3, starterShare: 0.6, otherUnsuccessfulAttemptsPerNewAccount: 0.5, shareOfPurchasedChecksUsedSameMonth: 0.6,
  minSessionsForMeasured: 30, maxIncompleteShare: 0.05 });
const basis = { costPerAttemptNgn: 25, usefulRate: 0.75, source: "illustrative" as const, sessions: 0 };
const [STARTER, VALUE] = PACKAGES;

describe("package contribution (matches the executive report's tax addendum)", () => {
  it("small-company relief: Starter ₦98.5 net per check, ₦62.7 contribution, break-even ≈ ₦68.7", () => {
    const s = packageEconomics(STARTER, basis, A, "small_company");
    expect(s.paymentFeeNgn).toBeCloseTo(4.5);
    expect(s.outputVatNgn).toBe(0);
    expect(s.netReceiptsNgn / 3).toBeCloseTo(98.5, 1);
    expect(s.contributionPerCheckNgn).toBeCloseTo(62.7, 1);
    expect(s.breakEvenCostPerAttemptNgn).toBeCloseTo(68.7, 1);
    const v = packageEconomics(VALUE, basis, A, "small_company");
    expect(v.netReceiptsNgn / 12).toBeCloseTo(82.1, 1);
    expect(v.breakEvenCostPerAttemptNgn).toBeCloseTo(57.3, 1);
  });
  it("standard taxation: VAT carved out of the VAT-inclusive price, foreign VAT recovered", () => {
    const s = packageEconomics(STARTER, basis, A, "standard");
    expect(s.outputVatNgn).toBeCloseTo(300 * 0.075 / 1.075, 6);
    expect(s.grossNgn).toBe(300);
    expect(s.aiCostPerAttemptNgn).toBe(25);
    expect(s.breakEvenCostPerAttemptNgn).toBeCloseTo(68.6, 1);
    expect(packageEconomics(VALUE, basis, A, "standard").breakEvenCostPerAttemptNgn).toBeCloseTo(57.2, 1);
  });
  it("payment fee: flat fee only at or above the waiver threshold, capped", () => {
    expect(paymentFee(1000, A)).toBeCloseTo(15);
    expect(paymentFee(2500, A)).toBeCloseTo(137.5);
    expect(paymentFee(1_000_000, A)).toBe(2000);
  });
  it("higher AI cost lowers contribution", () => {
    const dear = packageEconomics(VALUE, { ...basis, costPerAttemptNgn: 50 }, A, "small_company");
    expect(dear.contributionPerCheckNgn).toBeCloseTo(82.1 - 50 * 1.075 / 0.75, 0);
  });
});

describe("monthly plan: welcome checks, acquisition cost and obligations (review corrections)", () => {
  it("welcome attempts per account respect the 4 restored-attempt cap", () => {
    expect(welcomeAttemptsPerAccount(A)).toBeCloseTo(2 * 0.75 / 0.75); // 2
    expect(welcomeAttemptsPerAccount({ ...A, welcomeUtilization: 1, welcomeDeliveryRate: 0.1 })).toBe(2 + 4); // capped
  });
  it("separates paid-package contribution from overall profitability, counting each acquisition cost once", () => {
    const p = monthlyPlan(basis, A, "small_company");
    expect(p.payingAccounts).toBeCloseTo(160);
    expect(p.packs.starter).toBeCloseTo(288);
    expect(p.packs.value).toBeCloseTo(192);
    expect(p.cashReceiptsNgn).toBeCloseTo(288 * 300 + 192 * 1000);
    const perAttempt = 25 * 1.075;
    expect(p.welcomeAttempts).toBeCloseTo(4000);
    expect(p.welcomeAiCostNgn).toBeCloseTo(4000 * perAttempt);
    expect(p.otherUnsuccessfulAiCostNgn).toBeCloseTo(1000 * perAttempt);
    expect(p.contributionAfterAcquisitionNgn).toBeCloseTo(p.paidContributionNgn - p.welcomeAiCostNgn - p.otherUnsuccessfulAiCostNgn);
    // Non-recoverable VAT on foreign infrastructure while VAT-exempt; recovered under standard taxation.
    expect(p.infraNonRecoverableVatNgn).toBeCloseTo(120000 * 0.075);
    expect(p.fixedCostsNgn).toBeCloseTo(120000 * 1.075 + 37500);
    expect(p.operatingProfitNgn).toBeCloseTo(p.contributionAfterAcquisitionNgn - p.fixedCostsNgn);
    expect(p.paidContributionNgn).toBeGreaterThan(0);
    expect(p.operatingProfitNgn).toBeLessThan(0); // at the base case the business still loses money
    expect(monthlyPlan(basis, A, "standard").infraNonRecoverableVatNgn).toBe(0);
  });
  it("revenue is recognised as checks are delivered; the rest is an outstanding obligation, not income", () => {
    const p = monthlyPlan(basis, A, "standard");
    expect(p.revenueRecognisedNgn + p.outstandingObligationNgn).toBeCloseTo(p.revenueExVatNgn);
    expect(p.outstandingObligationNgn).toBeCloseTo(p.revenueExVatNgn * 0.4);
    expect(p.outstandingPaidChecks).toBeCloseTo((288 * 3 + 192 * 12) * 0.4);
    expect(p.outstandingWelcomeChecks).toBeCloseTo(2000 * 2 * 0.25);
  });
  it("taxes are provisional and the levy base can differ from the income-tax base", () => {
    const rich = { ...A, monthlyNewVerifiedAccounts: 50000, freeToPaidConversion: 0.15 };
    const std = monthlyPlan(basis, rich, "standard");
    expect(std.operatingProfitNgn).toBeGreaterThan(0);
    expect(std.citNgn).toBeCloseTo(std.operatingProfitNgn * 0.3);
    expect(monthlyPlan(basis, rich, "standard", 1000).devLevyNgn).toBeCloseTo(40);
    expect(monthlyPlan(basis, rich, "small_company").citNgn).toBe(0);
  });
});

describe("commercial readiness (review corrections)", () => {
  const base = { measuredPopulation: 400, completeSessions: 400, incompleteShare: 0, avgCostPerAttemptNgn: 12, sevenDayAvgCostNgn: 12, sevenDayCompleteSessions: 50,
    sevenDayIncompleteShare: 0, usefulRate: 0.8, restoredRate: 0.1, minContributionPerCheckNgn: 50, minSessions: 30, maxIncompleteShare: 0.05 };
  const state = (r: ReturnType<typeof readiness>, k: string) => r.find((x) => x.key === k)?.state;
  it("all measurable targets met with complete data", () => {
    const r = readiness(base);
    expect(r.filter((x) => x.state === "met").map((x) => x.key).sort()).toEqual(["attempts", "avg_cost", "contribution", "restored_rate", "seven_day_cost", "useful_rate"]);
    expect(state(r, "payments")).toBe("needs_payments");
  });
  it("incomplete cost data can never produce a favourable cost verdict", () => {
    const r = readiness({ ...base, incompleteShare: 0.2, sevenDayIncompleteShare: 0.2 });
    for (const k of ["avg_cost", "seven_day_cost", "contribution"]) expect(state(r, k)).toBe("insufficient_data");
    expect(r.find((x) => x.key === "avg_cost")?.reason).toContain("incomplete cost data");
  });
  it("too few complete sessions: not enough data, never met", () => {
    const r = readiness({ ...base, completeSessions: 12, measuredPopulation: 12, sevenDayCompleteSessions: 5 });
    expect(state(r, "attempts")).toBe("not_met");
    for (const k of ["avg_cost", "seven_day_cost", "useful_rate", "restored_rate", "contribution"]) expect(state(r, k)).toBe("insufficient_data");
  });
  it("the 300-attempt target counts only the post-instrumentation population", () => {
    expect(state(readiness({ ...base, measuredPopulation: 299 }), "attempts")).toBe("not_met");
  });
  it("warns the founder when a measured threshold is exceeded", () => {
    const r = readiness({ ...base, usefulRate: 0.6, restoredRate: 0.35, minContributionPerCheckNgn: 20, sevenDayAvgCostNgn: 45 });
    expect(r.filter((x) => x.warning).map((x) => x.key).sort()).toEqual(["contribution", "restored_rate", "seven_day_cost", "useful_rate"]);
  });
  it("a new rate or assumption version can't take effect in the past", () => {
    const t = new Date("2026-12-03T15:00:00Z");
    expect(effectiveInstant("2026-12-01", t)).toEqual(t);
    expect(effectiveInstant("2026-12-10", t)).toEqual(new Date("2026-12-10T00:00:00+01:00"));
  });
});

// ---------------------------------------------------------------- rate versions by effective time, write failures
describe("pricing version per attempt time (review corrections)", () => {
  const card = (id: string, at: string, input: number) => ({ id, effective_from: new Date(at), created_at: new Date(at), input_usd_per_mtok: String(input), output_usd_per_mtok: "2.5", cached_input_usd_per_mtok: "0.03", thinking_usd_per_mtok: null });
  const cards = [card("v2", "2026-12-10T00:00:00Z", 0.6), card("v1", "2026-12-03T00:00:00Z", 0.3)];
  const fxs = [{ id: "fx2", effective_from: new Date("2026-12-10T00:00:00Z"), created_at: new Date("2026-12-09T00:00:00Z"), usd_ngn_rate: "1500" },
    { id: "fx1", effective_from: new Date("2026-12-03T00:00:00Z"), created_at: new Date("2026-12-03T00:00:00Z"), usd_ngn_rate: "1380" }];
  const ev = (at: string, attemptNo = 1): import("@/lib/server/ai-usage-log").UsageEvent => ({ id: `e${attemptNo}`, callId: "c", attemptNo, isRetry: attemptNo > 1, category: "consumer_frame", scanId: SCAN,
    sent: true, outcome: "success", failureCode: null, durationMs: 10, usage: { prompt: 1000000, cached: 0, output: 0, thinking: 0, toolUse: 0, total: 1000000 }, occurredAt: new Date(at) });
  it("an original and its retry straddling a rate change are each priced with the version in force when sent", () => {
    const rows = log.buildRows([ev("2026-12-09T23:59:59Z", 1), ev("2026-12-10T00:00:01Z", 2)], "gemini", "gemini-3.5-flash-lite", cards, fxs);
    expect(rows.map((r) => [r.pricing_version_id, r.estimated_usd, r.assumption_version_id, r.usd_ngn_rate])).toEqual([["v1", 0.3, "fx1", 1380], ["v2", 0.6, "fx2", 1500]]);
  });
  it("no rate card or no exchange rate in force: unknown, never ₦0", () => {
    const early = log.buildRows([ev("2026-12-01T00:00:00Z")], "gemini", "gemini-3.5-flash-lite", cards, fxs)[0];
    expect(early).toMatchObject({ cost_status: "unpriced", estimated_usd: null, estimated_ngn: null });
    const noFx = log.buildRows([ev("2026-12-05T00:00:00Z")], "gemini", "gemini-3.5-flash-lite", cards, [])[0];
    expect(noFx).toMatchObject({ cost_status: "estimated", estimated_usd: 0.3, estimated_ngn: null, usd_ngn_rate: null });
  });
  it("classifies write failures: permanent, timeout (server-cancelled), transient", () => {
    expect(log.classifyWriteError({ code: "42501" })).toBe("permanent");
    expect(log.classifyWriteError({ code: "42P01" })).toBe("permanent");
    expect(log.classifyWriteError({ code: "57014" })).toBe("timeout");
    expect(log.classifyWriteError({ code: "55P03" })).toBe("timeout");
    expect(log.classifyWriteError(new Error("ECONNRESET"))).toBe("transient");
  });
  it("a permanent failure pauses recording so later requests aren't slowed (gaps stay visible through reconciliation)", async () => {
    let calls = 0;
    log.__setUsageWriterForTests(async () => { calls += 1; throw Object.assign(new Error("permission denied"), { code: "42501" }); });
    script = [{ usage: full() }];
    const t0 = Date.now();
    for (let i = 0; i < 5; i++) expect(await guard.guardedAnalyzeFrame(SCAN, "AAAA", null)).toMatchObject({ ok: true });
    expect(calls).toBe(1); // one failed write, then skipped — no retries, nothing queued
    expect(sends).toBe(5);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(log.recordingHealth().pausedNow).toBe(true);
  });
  it("a slow write is abandoned at the bound and never retried", async () => {
    let calls = 0;
    log.__setUsageWriterForTests(async () => { calls += 1; throw Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" }); });
    script = [{ usage: full() }];
    expect(await guard.guardedAnalyzeFrame(SCAN, "AAAA", null)).toMatchObject({ ok: true });
    expect(calls).toBe(1);
  });
});
