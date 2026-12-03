import "server-only";
import { Assumptions, PACKAGES, type AssumptionVersion, type TaxScenario } from "@/lib/finance/assumptions";
import { sessionMetrics, type SessionMetrics, type SessionRow } from "@/lib/finance/metrics";
import { monthlyPlan, packageEconomics, readiness, type CostBasisInput } from "@/lib/finance/model";
import { recordingHealth } from "./ai-usage-log";
import { asUser, type Tx } from "./db";
import { serverEnv } from "./env";

/**
 * Phase 40A: the read side of the Cost & profitability page. READ-ONLY and admin-only: every query runs AS the admin, so
 * the row-level policies on the analytics tables apply (only admins can read them) on top of the page's server-side
 * requireAdmin(). Nothing here writes, sends an AI request, or calls any external service.
 *
 * Periods are calendar days in Africa/Lagos. Sessions belong to the period they were STARTED in; AI expenditure to the
 * period the request was MADE in.
 */

export const TZ = "Africa/Lagos";
export type Granularity = "day" | "week" | "month";

export interface Period { from: Date; to: Date; fromDay: string; toDay: string; days: number }

/** Inclusive Lagos calendar days [fromDay, toDay] → [from, to) instants. */
export function periodOf(fromDay: string, toDay: string): Period {
  const from = new Date(`${fromDay}T00:00:00+01:00`);
  const to = new Date(new Date(`${toDay}T00:00:00+01:00`).getTime() + 86_400_000);
  return { from, to, fromDay, toDay, days: Math.round((to.getTime() - from.getTime()) / 86_400_000) };
}
export function previousPeriod(p: Period): Period {
  const to = p.from;
  const from = new Date(to.getTime() - p.days * 86_400_000);
  const day = (d: Date) => new Date(d.getTime() + 3600_000).toISOString().slice(0, 10);
  return { from, to, fromDay: day(from), toDay: day(new Date(to.getTime() - 1)), days: p.days };
}

interface RawSession {
  id: string; status: SessionRow["status"]; created_at: Date; last_activity_at: Date; variant_id: string | null;
  verdict: string | null; next_action: string | null; sent_n: number; unpriced_n: number; ngn: string | null; last_outcome: string | null;
}

/**
 * Cost instrumentation began with the first usage record ever written (records are immutable, so this never moves).
 * Before the first record — e.g. migration applied but code not yet deployed — nothing counts as measured.
 */
async function instrumentedFrom(tx: Tx): Promise<Date | null> {
  const [r] = await tx<{ at: Date | null }[]>`select min(occurred_at) as at from public.ai_usage_events`;
  return r?.at ?? null;
}

/**
 * Every consumer verification attempt (a session with at least one photo, an AI event or a result), with the usage
 * guard's DURABLE per-scan request counter for sessions started after instrumentation (for reconciliation).
 */
async function loadSessions(tx: Tx, since: Date | null): Promise<SessionRow[]> {
  const rows = await tx<RawSession[]>`
    with ev as (
      select scan_id,
        count(*) filter (where sent)::int as sent_n,
        -- unknown cost: no estimate, or an estimate without NGN. (not_billable = the dev stand-in: known to cost nothing.)
        count(*) filter (where sent and (cost_status = 'unpriced' or (cost_status = 'estimated' and estimated_ngn is null)))::int as unpriced_n,
        sum(estimated_ngn) as ngn,
        max(occurred_at) as last_at,
        (array_agg(outcome order by occurred_at desc, attempt_no desc))[1] as last_outcome
      from public.ai_usage_events where scan_id is not null group by scan_id
    ), img as (
      select scan_id, max(created_at) as last_at from public.scan_images group by scan_id
    )
    select s.id, s.status::text as status, s.created_at,
      greatest(s.created_at, coalesce(s.completed_at, s.created_at), coalesce(ev.last_at, s.created_at), coalesce(img.last_at, s.created_at)) as last_activity_at,
      s.variant_id, r.verdict::text as verdict, r.next_action,
      coalesce(ev.sent_n, 0) as sent_n, coalesce(ev.unpriced_n, 0) as unpriced_n, ev.ngn, ev.last_outcome
    from public.scans s
    left join public.verification_results r on r.scan_id = s.id
    left join ev on ev.scan_id = s.id
    left join img on img.scan_id = s.id
    where ev.scan_id is not null or r.id is not null or img.scan_id is not null`;
  const reserved = new Map<string, number>();
  if (since) {
    const counts = await tx<{ scan_id: string; reserved: number }[]>`select scan_id, reserved from public.ai_reserved_requests_for_scans(${since})`;
    for (const c of counts) reserved.set(c.scan_id, c.reserved);
  }
  return rows.map((r) => {
    const instrumented = since !== null && r.created_at >= since;
    return {
      scanId: r.id, status: r.status, createdAt: r.created_at, lastActivityAt: r.last_activity_at, variantMatched: r.variant_id !== null,
      verdict: r.verdict, nextAction: r.next_action, instrumented,
      reservedRequests: instrumented ? reserved.get(r.id) ?? null : null,
      sentRequests: r.sent_n, unpricedRequests: r.unpriced_n,
      // Known costs only; an unknown cost is tracked in unpricedRequests / the measurement class, never as ₦0.
      estimatedNgn: r.ngn === null ? 0 : Number(r.ngn), lastAiOutcome: r.last_outcome
    };
  });
}

export interface CategoryRow {
  category: string; sent: number; refused: number; retries: number; failedSent: number; unpricedSent: number;
  promptTokens: number; outputTokens: number; thinkingTokens: number; cachedTokens: number;
  reportedUsage: number; estimatedNgn: number; estimatedUsd: number; avgMs: number | null;
}

async function loadCategories(tx: Tx, p: Period): Promise<CategoryRow[]> {
  const rows = await tx<{ category: string; sent: number; refused: number; retries: number; failed_sent: number; unpriced_sent: number;
    prompt: string | null; output: string | null; thinking: string | null; cached: string | null; reported: number; ngn: string | null; usd: string | null; avg_ms: string | null }[]>`
    select category,
      count(*) filter (where sent)::int as sent,
      count(*) filter (where not sent)::int as refused,
      count(*) filter (where sent and is_retry)::int as retries,
      count(*) filter (where sent and outcome <> 'success')::int as failed_sent,
      count(*) filter (where sent and (cost_status = 'unpriced' or (cost_status = 'estimated' and estimated_ngn is null)))::int as unpriced_sent,
      sum(prompt_tokens) as prompt, sum(output_tokens) as output, sum(thinking_tokens) as thinking, sum(cached_tokens) as cached,
      count(*) filter (where usage_reported)::int as reported,
      sum(estimated_ngn) as ngn, sum(estimated_usd) as usd,
      avg(duration_ms) filter (where sent) as avg_ms
    from public.ai_usage_events where occurred_at >= ${p.from} and occurred_at < ${p.to}
    group by category`;
  const n = (v: string | null) => (v === null ? 0 : Number(v));
  return rows.map((r) => ({
    category: r.category, sent: r.sent, refused: r.refused, retries: r.retries, failedSent: r.failed_sent, unpricedSent: r.unpriced_sent,
    promptTokens: n(r.prompt), outputTokens: n(r.output), thinkingTokens: n(r.thinking), cachedTokens: n(r.cached),
    reportedUsage: r.reported, estimatedNgn: n(r.ngn), estimatedUsd: n(r.usd), avgMs: r.avg_ms === null ? null : Math.round(Number(r.avg_ms))
  }));
}

export interface TrendBucket { bucket: string; consumerNgn: number; adminNgn: number; requests: number; attempts: number; useful: number }

async function loadTrend(tx: Tx, p: Period, g: Granularity, sessions: SessionRow[]): Promise<TrendBucket[]> {
  const rows = await tx<{ bucket: string; consumer: string | null; admin: string | null; requests: number }[]>`
    select to_char(date_trunc(${g}, occurred_at at time zone ${TZ}), 'YYYY-MM-DD') as bucket,
      sum(estimated_ngn) filter (where category like 'consumer%') as consumer,
      sum(estimated_ngn) filter (where category like 'admin%') as admin,
      count(*) filter (where sent)::int as requests
    from public.ai_usage_events where occurred_at >= ${p.from} and occurred_at < ${p.to}
    group by 1 order by 1`;
  const key = (d: Date) => d.toISOString().slice(0, 10);
  const map = new Map<string, TrendBucket>();
  // Every bucket in the period, so quiet days show as zero instead of disappearing.
  const last = new Date(`${p.toDay}T00:00:00Z`).getTime();
  for (let t = new Date(`${p.fromDay}T00:00:00Z`); t.getTime() <= last; t = new Date(t.getTime() + 86_400_000)) {
    const b = bucketStart(t, g);
    if (!map.has(key(b))) map.set(key(b), { bucket: key(b), consumerNgn: 0, adminNgn: 0, requests: 0, attempts: 0, useful: 0 });
  }
  for (const r of rows) {
    const k = r.bucket; // Lagos calendar day/week/month start, as text (no driver time-zone conversion)
    const b = map.get(k) ?? { bucket: k, consumerNgn: 0, adminNgn: 0, requests: 0, attempts: 0, useful: 0 };
    b.consumerNgn += r.consumer === null ? 0 : Number(r.consumer);
    b.adminNgn += r.admin === null ? 0 : Number(r.admin);
    b.requests += r.requests;
    map.set(k, b);
  }
  for (const s of sessions) {
    if (s.createdAt < p.from || s.createdAt >= p.to) continue;
    const k = key(bucketStart(new Date(s.createdAt.getTime() + 3600_000), g));
    const b = map.get(k);
    if (!b) continue;
    b.attempts += 1;
    if (s.verdict && s.verdict !== "unable_to_verify") b.useful += 1;
  }
  return [...map.values()].sort((a, b) => a.bucket.localeCompare(b.bucket));
}

/** Rounds down a wall-clock (UTC-encoded) date to its day / ISO week (Monday) / month. */
export function bucketStart(d: Date, g: Granularity): Date {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  if (g === "week") x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
  if (g === "month") x.setUTCDate(1);
  return x;
}

/** Used only if no assumption version exists at all (the migration seeds one). Conservative, labelled illustrative. */
const FALLBACK_ASSUMPTIONS = Assumptions.parse({ outputVatRate: 0.075, foreignVatRate: 0.075, citRate: 0.3, devLevyRate: 0.04, paystackPercent: 0.015, paystackFlatNgn: 100,
  paystackFlatWaivedBelowNgn: 2500, paystackCapNgn: 2000, monthlyInfraNgn: 120000, infraForeignShare: 1, monthlyAccountingNgn: 37500, confirmedMonthlyExpenditureNgn: null,
  illustrativeCostPerAttemptNgn: 25, illustrativeUsefulRate: 0.75, monthlyNewVerifiedAccounts: 0, welcomeUtilization: 0.75, welcomeDeliveryRate: 0.75,
  freeToPaidConversion: 0, packsPerPayingAccount: 1, starterShare: 0.6, otherUnsuccessfulAttemptsPerNewAccount: 0.5, shareOfPurchasedChecksUsedSameMonth: 0.6,
  minSessionsForMeasured: 30, maxIncompleteShare: 0.05 });

export interface PricingVersionRow { id: string; provider: string; model: string; effectiveFrom: Date; inputUsdPerM: number; outputUsdPerM: number;
  cachedInputUsdPerM: number | null; thinkingUsdPerM: number | null; sourceUrl: string; sourceNote: string; createdBy: string | null; createdAt: Date; inForce: boolean }
export interface BilledRow { id: string; provider: string; periodStart: string; periodEnd: string; amountUsd: number | null; amountNgn: number | null; sourceNote: string; createdAt: Date }

export interface Reconciliation {
  /** Sessions started since instrumentation whose durable request counter exceeds their usage records. */
  sessionsWithGaps: number;
  /** Provider requests (by the durable counters) with no usage record, in those sessions. */
  missingConsumerRecords: number;
  /** All request kinds over the recent window the usage guard keeps (≈ 72 h), from its 10-second counters. */
  window: { from: Date; to: Date; reserved: number; recorded: number; adminReserved: number; adminRecorded: number } | null;
  instrumentedFrom: Date | null;
}

export interface CostDashboard {
  period: Period;
  previous: Period;
  granularity: Granularity;
  scenario: TaxScenario;
  current: SessionMetrics;
  prior: SessionMetrics;
  categories: CategoryRow[];
  priorTotals: { requests: number; estimatedNgn: number };
  trend: TrendBucket[];
  allTime: SessionMetrics;
  sevenDay: SessionMetrics;
  activeModel: { provider: string; model: string | null };
  modelsInPeriod: string[];
  pricing: PricingVersionRow[];
  assumptions: AssumptionVersion[];
  activeAssumptions: AssumptionVersion | null;
  billed: BilledRow[];
  basis: CostBasisInput;
  packages: ReturnType<typeof packageEconomics>[];
  measuredPackages: ReturnType<typeof packageEconomics>[] | null;
  plan: ReturnType<typeof monthlyPlan>;
  readiness: ReturnType<typeof readiness>;
  /** THIS server instance only — never presented as a global status. */
  recording: ReturnType<typeof recordingHealth>;
  reconciliation: Reconciliation;
  generatedAt: Date;
}

/** Durable reconciliation over the recent window (the guard keeps its 10-second counters for 3 days). */
async function reconcileWindow(tx: Tx, now: Date): Promise<Reconciliation["window"]> {
  // Whole 10-second buckets, ending a minute ago so requests still in flight don't count as missing.
  const to = new Date(Math.floor((now.getTime() - 60_000) / 10_000) * 10_000);
  const [r] = await tx<{ reserved: number; admin_reserved: number; oldest_kept: Date | null }[]>`
    select reserved, admin_reserved, oldest_kept from public.ai_reserved_requests_between(${new Date(to.getTime() - 72 * 3600_000)}, ${to})`;
  if (!r || !r.oldest_kept) return null;
  // Start at the oldest kept 10-second bucket (and on a whole UTC day for the daily admin counter).
  const fromGen = new Date(Math.max(r.oldest_kept.getTime(), to.getTime() - 72 * 3600_000));
  const fromDay = new Date(Math.ceil(fromGen.getTime() / 86_400_000) * 86_400_000);
  const toDay = new Date(Math.floor(to.getTime() / 86_400_000) * 86_400_000);
  const [g] = await tx<{ reserved: number; admin_reserved: number }[]>`
    select (select reserved from public.ai_reserved_requests_between(${fromGen}, ${to})) as reserved,
           (select admin_reserved from public.ai_reserved_requests_between(${fromDay}, ${toDay})) as admin_reserved`;
  const [e] = await tx<{ recorded: number; admin_recorded: number }[]>`
    select (select count(*)::int from public.ai_usage_events where sent and occurred_at >= ${fromGen} and occurred_at < ${to}) as recorded,
           (select count(*)::int from public.ai_usage_events where sent and category = 'admin_extract' and occurred_at >= ${fromDay} and occurred_at < ${toDay}) as admin_recorded`;
  return { from: fromGen, to, reserved: g?.reserved ?? 0, recorded: e?.recorded ?? 0,
    adminReserved: toDay > fromDay ? g?.admin_reserved ?? 0 : 0, adminRecorded: toDay > fromDay ? e?.admin_recorded ?? 0 : 0 };
}

export async function loadCostDashboard(adminUserId: string, opts: { fromDay: string; toDay: string; granularity: Granularity; scenario: TaxScenario }, now = new Date()): Promise<CostDashboard> {
  const period = periodOf(opts.fromDay, opts.toDay);
  const previous = previousPeriod(period);
  const env = serverEnv();
  return asUser(adminUserId, async (tx) => {
    const since = await instrumentedFrom(tx);
    const sessions = await loadSessions(tx, since);
    const [categories, prior, trend, pricingRows, assumptionRows, billedRows, models] = await Promise.all([
      loadCategories(tx, period),
      tx<{ requests: number; ngn: string | null }[]>`select count(*) filter (where sent)::int as requests, sum(estimated_ngn) as ngn
        from public.ai_usage_events where occurred_at >= ${previous.from} and occurred_at < ${previous.to}`,
      loadTrend(tx, period, opts.granularity, sessions),
      tx<{ id: string; provider: string; model: string; effective_from: Date; input_usd_per_mtok: string; output_usd_per_mtok: string; cached_input_usd_per_mtok: string | null;
        thinking_usd_per_mtok: string | null; source_url: string; source_note: string; created_by: string | null; created_at: Date }[]>`
        select * from public.ai_pricing_versions order by provider, model, effective_from desc`,
      tx<{ id: string; effective_from: Date; usd_ngn_rate: string; fx_source: string; fx_rate_date: string; assumptions: unknown; notes: string | null; created_by: string | null; created_at: Date }[]>`
        select id, effective_from, usd_ngn_rate, fx_source, fx_rate_date::text as fx_rate_date, assumptions, notes, created_by, created_at from public.finance_assumption_versions order by effective_from desc, created_at desc`,
      tx<{ id: string; provider: string; period_start: string; period_end: string; amount_usd: string | null; amount_ngn: string | null; source_note: string; created_at: Date }[]>`
        select id, provider, period_start::text as period_start, period_end::text as period_end, amount_usd, amount_ngn, source_note, created_at from public.ai_billed_amounts order by period_start desc`,
      tx<{ label: string }[]>`select distinct provider || ' · ' || model as label from public.ai_usage_events where occurred_at >= ${period.from} and occurred_at < ${period.to} order by 1`
    ]);
    const inRange = (s: SessionRow, p: Period) => s.createdAt >= p.from && s.createdAt < p.to;
    const sevenFrom = new Date(now.getTime() - 7 * 86_400_000);
    const current = sessionMetrics(sessions.filter((s) => inRange(s, period)), now);
    const priorM = sessionMetrics(sessions.filter((s) => inRange(s, previous)), now);
    const allTime = sessionMetrics(sessions, now);
    const sevenDay = sessionMetrics(sessions.filter((s) => s.createdAt >= sevenFrom), now);

    const seen = new Set<string>();
    const pricing: PricingVersionRow[] = pricingRows.map((r) => {
      const key = `${r.provider}:${r.model}`;
      const inForce = r.effective_from <= now && !seen.has(key);
      if (inForce) seen.add(key);
      return { id: r.id, provider: r.provider, model: r.model, effectiveFrom: r.effective_from, inputUsdPerM: Number(r.input_usd_per_mtok), outputUsdPerM: Number(r.output_usd_per_mtok),
        cachedInputUsdPerM: r.cached_input_usd_per_mtok === null ? null : Number(r.cached_input_usd_per_mtok),
        thinkingUsdPerM: r.thinking_usd_per_mtok === null ? null : Number(r.thinking_usd_per_mtok),
        sourceUrl: r.source_url, sourceNote: r.source_note, createdBy: r.created_by, createdAt: r.created_at, inForce };
    });
    const day = (d: string) => d.slice(0, 10);
    const assumptions: AssumptionVersion[] = assumptionRows.flatMap((r) => {
      const parsed = Assumptions.safeParse(r.assumptions);
      return parsed.success ? [{ id: r.id, effectiveFrom: r.effective_from, usdNgnRate: Number(r.usd_ngn_rate), fxSource: r.fx_source, fxRateDate: day(r.fx_rate_date),
        assumptions: parsed.data, notes: r.notes, createdBy: r.created_by, createdAt: r.created_at }] : [];
    });
    const active = assumptions.find((a) => a.effectiveFrom <= now) ?? null;
    const a = active?.assumptions ?? null;

    // Measured inputs only with enough COMPLETE post-instrumentation sessions and little incomplete data; otherwise the
    // labelled illustrative assumptions. Historical (uninstrumented) sessions never count.
    const A = a ?? FALLBACK_ASSUMPTIONS;
    const minSessions = A.minSessionsForMeasured;
    const measured = allTime.completeCostSessions >= minSessions && (allTime.incompleteShare ?? 1) <= A.maxIncompleteShare
      && allTime.avgCostNonAbandonedNgn !== null && allTime.deliveryRate !== null && allTime.deliveryRate > 0;
    const basis: CostBasisInput = measured
      ? { costPerAttemptNgn: allTime.avgCostNonAbandonedNgn as number, usefulRate: allTime.deliveryRate as number, source: "measured", sessions: allTime.completeCostSessions }
      : { costPerAttemptNgn: A.illustrativeCostPerAttemptNgn, usefulRate: A.illustrativeUsefulRate, source: "illustrative", sessions: allTime.completeCostSessions };
    const packages = PACKAGES.map((p) => packageEconomics(p, basis, A, opts.scenario));
    const measuredPackages = measured ? packages : null;
    const plan = monthlyPlan(basis, A, opts.scenario);

    const ready = readiness({
      measuredPopulation: allTime.settled, completeSessions: allTime.completeCostSessions, incompleteShare: allTime.incompleteShare,
      avgCostPerAttemptNgn: allTime.avgCostNgn, sevenDayAvgCostNgn: sevenDay.avgCostNgn,
      sevenDayCompleteSessions: sevenDay.completeCostSessions, sevenDayIncompleteShare: sevenDay.incompleteShare,
      usefulRate: allTime.usefulRate, restoredRate: allTime.restoredRate,
      minContributionPerCheckNgn: measuredPackages ? Math.min(...measuredPackages.map((x) => x.contributionPerCheckNgn)) : null,
      minSessions, maxIncompleteShare: A.maxIncompleteShare
    });
    const gaps = sessions.filter((x) => x.instrumented && x.reservedRequests !== null && x.reservedRequests > x.sentRequests);
    const reconciliation: Reconciliation = {
      instrumentedFrom: since,
      sessionsWithGaps: gaps.length,
      missingConsumerRecords: gaps.reduce((n, x) => n + ((x.reservedRequests ?? 0) - x.sentRequests), 0),
      window: since ? await reconcileWindow(tx, now) : null
    };

    return {
      period, previous, granularity: opts.granularity, scenario: opts.scenario,
      current, prior: priorM, categories,
      priorTotals: { requests: prior[0]?.requests ?? 0, estimatedNgn: prior[0]?.ngn === null || prior[0]?.ngn === undefined ? 0 : Number(prior[0].ngn) },
      trend, allTime, sevenDay,
      activeModel: { provider: env.AI_PROVIDER, model: env.AI_MODEL_ID ?? null },
      modelsInPeriod: models.map((m) => m.label),
      pricing, assumptions, activeAssumptions: active,
      billed: billedRows.map((b) => ({ id: b.id, provider: b.provider, periodStart: day(b.period_start), periodEnd: day(b.period_end),
        amountUsd: b.amount_usd === null ? null : Number(b.amount_usd), amountNgn: b.amount_ngn === null ? null : Number(b.amount_ngn), sourceNote: b.source_note, createdAt: b.created_at })),
      basis, packages, measuredPackages, plan, readiness: ready,
      recording: recordingHealth(),
      reconciliation,
      generatedAt: now
    };
  });
}
