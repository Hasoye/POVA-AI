import "server-only";
import { estimateAttemptCost, toNgn, type RateCard } from "@/lib/finance/cost";
import { inForceAt } from "@/lib/finance/versions";
import type { ProviderUsage } from "./ai";
import { asService, type Tx } from "./db";

/**
 * Phase 40A: durable, append-only record of every AI generation attempt (public.ai_usage_events).
 *
 * Reliability without risking verification (review corrections v2):
 *  - The usage guard collects the attempts of ONE guarded call and calls recordUsage() in its `finally`, AWAITED, before
 *    the response is returned — nothing depends on a background task surviving a frozen serverless function.
 *  - Each attempt carries an id generated before the write; the insert is `on conflict do nothing`, so a retry or a
 *    repeat can never create a duplicate row.
 *  - The write is a GENUINE bounded operation: `statement_timeout` / `lock_timeout` are set inside its transaction, so
 *    PostgreSQL itself cancels a slow write — no database work is left running after we stop waiting. An outer guard
 *    covers connection acquisition only.
 *  - No pile-up during failures: a permanent error (table missing, privilege revoked) or a timeout pauses recording on
 *    this instance briefly (writes are skipped and counted, never queued), and at most MAX_IN_FLIGHT writes may be
 *    outstanding per instance. A fast transient error is retried once.
 *  - Missing records are detected DURABLY, across instances and restarts, by reconciling usage records with the
 *    usage guard's own committed request counters (see cost-analytics.ts) — the in-process counters below describe
 *    this server instance only and are labelled as such.
 *  - Each attempt is priced with the rate card and exchange rate in force at the moment THAT attempt was sent, read in
 *    the same transaction as the insert (no cache), so requests and retries straddling a rate change are each
 *    priced correctly.
 *  - Governance gate (final remediation): nothing is recorded while public.ai_usage_governance.collection_enabled is
 *    false (the default until an approved retention period and approval reference are recorded by the database
 *    owner). The flag is read in the same transaction as the insert, and the database also refuses usage rows from the
 *    app while collection is off. Skipped events are counted as "not collected", never as failures.
 *  - The database sets recorded_at and the anomaly flags; the app sends neither.
 *  - Nothing here sends an AI request, calls an external rate service or polls anything.
 */

export type UsageCategory = "consumer_frame" | "consumer_verify" | "admin_extract" | "admin_probe";
export type UsageOutcome = "success" | "malformed" | "blocked" | "rate_limited" | "provider_error" | "config_error"
  | "timeout" | "network" | "refused_budget" | "refused_circuit" | "refused_busy";

export interface UsageEvent {
  id: string;
  callId: string;
  attemptNo: number;
  isRetry: boolean;
  category: UsageCategory;
  scanId: string | null;
  sent: boolean;
  outcome: UsageOutcome;
  failureCode: string | null;
  durationMs: number | null;
  usage?: ProviderUsage;
  /** When the attempt was dispatched (or refused): the moment its rate card and exchange rate are taken from. */
  occurredAt: Date;
}

/** Server-side limit on the write's statements (PostgreSQL cancels them). */
export const STATEMENT_TIMEOUT_MS = 1200;
/** Outer guard, covering connection acquisition (statement work is already bounded server-side). */
const OUTER_TIMEOUT_MS = 1500;
/** A failed first try is retried only when it failed this fast (a blip, not a slow or broken database). */
const FAST_FAILURE_MS = 300;
const PAUSE_AFTER_PERMANENT_MS = 60_000;
const PAUSE_AFTER_TIMEOUT_MS = 15_000;
const MAX_IN_FLIGHT = 20;

const local = { written: 0, notCollected: 0, failedWrites: 0, lostEvents: 0, skippedWhilePaused: 0, lastFailureAt: null as string | null, since: new Date().toISOString() };
let pausedUntil = 0;
let inFlight = 0;

/** THIS server instance only (not durable, not global). The page labels it so and relies on reconciliation instead. */
export function recordingHealth() {
  return { ...local, pausedNow: Date.now() < pausedUntil, inFlight };
}

/** The in-process development stand-in sends nothing anywhere and bills nothing. */
export function isBillableProvider(provider: string): boolean {
  return provider !== "dev";
}

interface CardRow { id: string; effective_from: Date; created_at: Date; input_usd_per_mtok: string; output_usd_per_mtok: string; cached_input_usd_per_mtok: string | null; thinking_usd_per_mtok: string | null }
interface FxRow { id: string; effective_from: Date; created_at: Date; usd_ngn_rate: string }

/** The version in force at `at` — the shared rule in src/lib/finance/versions.ts (the dashboard uses the same one). */
export function versionAt<T extends { effective_from: Date; created_at: Date }>(rows: T[], at: Date): T | null {
  return inForceAt(rows, at, (r) => r.effective_from, (r) => r.created_at);
}

export function buildRows(events: UsageEvent[], provider: string, model: string, cards: CardRow[], fxs: FxRow[]) {
  const billable = isBillableProvider(provider);
  return events.map((e) => {
    const c = e.sent && billable ? versionAt(cards, e.occurredAt) : null;
    const card: RateCard | null = c ? { id: c.id, inputUsdPerM: Number(c.input_usd_per_mtok), outputUsdPerM: Number(c.output_usd_per_mtok),
      cachedInputUsdPerM: c.cached_input_usd_per_mtok === null ? null : Number(c.cached_input_usd_per_mtok),
      thinkingUsdPerM: c.thinking_usd_per_mtok === null ? null : Number(c.thinking_usd_per_mtok) } : null;
    const cost = estimateAttemptCost(e.sent, billable, e.usage ?? null, card);
    const fx = cost.status === "estimated" ? versionAt(fxs, e.occurredAt) : null;
    const rate = fx ? Number(fx.usd_ngn_rate) : null;
    const ngn = toNgn(cost.usd, rate); // no exchange rate in force → NGN stays unknown (never 0)
    const u = e.sent ? e.usage : undefined;
    return {
      id: e.id, call_id: e.callId, attempt_no: e.attemptNo, is_retry: e.isRetry, category: e.category, provider, model,
      scan_id: e.scanId, sent: e.sent, outcome: e.outcome, failure_code: e.failureCode,
      duration_ms: e.durationMs === null ? null : Math.max(0, Math.min(600_000, Math.round(e.durationMs))),
      usage_reported: !!u,
      prompt_tokens: u?.prompt ?? null, cached_tokens: u?.cached ?? null, output_tokens: u?.output ?? null,
      thinking_tokens: u?.thinking ?? null, tool_use_tokens: u?.toolUse ?? null, total_tokens: u?.total ?? null,
      cost_status: cost.status, cost_basis: cost.basis,
      pricing_version_id: cost.status === "estimated" ? card?.id ?? null : null,
      assumption_version_id: ngn === null ? null : fx?.id ?? null,
      estimated_usd: cost.usd, usd_ngn_rate: ngn === null ? null : rate, estimated_ngn: ngn,
      occurred_at: e.occurredAt
    };
  });
}

export type WriteResult = "written" | "not_collected";

async function write(events: UsageEvent[], provider: string, model: string): Promise<WriteResult> {
  const latest = new Date(Math.max(...events.map((e) => e.occurredAt.getTime())));
  const earliest = new Date(Math.min(...events.map((e) => e.occurredAt.getTime())));
  const needsRates = isBillableProvider(provider) && events.some((e) => e.sent);
  return asService(async (tx: Tx) => {
    await tx.unsafe(`set local statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    await tx.unsafe(`set local lock_timeout = ${Math.floor(STATEMENT_TIMEOUT_MS / 2)}`);
    const [gov] = await tx<{ collection_enabled: boolean }[]>`select collection_enabled from public.ai_usage_governance where id`;
    if (!gov?.collection_enabled) return "not_collected";
    const [cards, fxs] = needsRates ? await Promise.all([
      tx<CardRow[]>`select id, effective_from, created_at, input_usd_per_mtok, output_usd_per_mtok, cached_input_usd_per_mtok, thinking_usd_per_mtok
        from public.ai_pricing_versions where provider = ${provider} and model = ${model} and effective_from <= ${latest}
          and effective_from >= coalesce((select max(p.effective_from) from public.ai_pricing_versions p
            where p.provider = ${provider} and p.model = ${model} and p.effective_from <= ${earliest}), ${earliest})
        order by effective_from desc, created_at desc`,
      tx<FxRow[]>`select id, effective_from, created_at, usd_ngn_rate from public.finance_assumption_versions where effective_from <= ${latest}
          and effective_from >= coalesce((select max(f.effective_from) from public.finance_assumption_versions f
            where f.effective_from <= ${earliest}), ${earliest})
        order by effective_from desc, created_at desc`
    ]) : [[], []];
    const rows = buildRows(events, provider, model, cards, fxs);
    await tx`insert into public.ai_usage_events ${tx(rows as never)} on conflict do nothing`;
    return "written";
  });
}

type Failure = "permanent" | "timeout" | "transient";
/** Privilege/undefined table or column/constraint: retrying can't help until someone fixes the configuration. */
export function classifyWriteError(e: unknown): Failure {
  const code = (e as { code?: string } | null)?.code ?? "";
  if (code === "57014" || (e instanceof Error && e.message === "usage_write_timeout")) return "timeout"; // statement_timeout / outer guard
  if (code === "55P03") return "timeout"; // lock_timeout
  if (["42501", "42P01", "42703", "23514", "23502", "22P02", "3F000"].includes(code)) return "permanent";
  return "transient";
}

async function bounded<T>(p: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error("usage_write_timeout")), OUTER_TIMEOUT_MS); })]);
  } finally {
    clearTimeout(timer);
  }
}

/** Test seam: replaces the database writer (unit tests only). */
let writer: (events: UsageEvent[], provider: string, model: string) => Promise<unknown> = write;
export function __setUsageWriterForTests(fn: typeof writer | null) {
  writer = fn ?? write;
  pausedUntil = 0;
  inFlight = 0;
}

function lose(events: UsageEvent[], why: string) {
  local.lostEvents += events.length;
  local.lastFailureAt = new Date().toISOString();
  console.error(`[ai:usage] could not record ${events.length} usage event(s) (${why}); verification unaffected`);
}

/**
 * Persists the attempts of one guarded call. Never throws, never queues: returns false when collection is disabled
 * (counted as not collected) or when the write is skipped or fails (counted as a loss on this instance). Gaps are found durably by reconciliation either way.
 */
export async function recordUsage(events: UsageEvent[], provider: string, model: string): Promise<boolean> {
  if (!events.length) return true;
  if (Date.now() < pausedUntil) { local.skippedWhilePaused += 1; lose(events, "recording paused"); return false; }
  if (inFlight >= MAX_IN_FLIGHT) { lose(events, "too many writes outstanding"); return false; }
  inFlight += 1;
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const t0 = Date.now();
      try {
        const result = await bounded(writer(events, provider, model));
        if (result === "not_collected") { local.notCollected += events.length; return false; }
        local.written += events.length;
        return true;
      } catch (e) {
        local.failedWrites += 1;
        const kind = classifyWriteError(e);
        if (kind === "permanent") { pausedUntil = Date.now() + PAUSE_AFTER_PERMANENT_MS; lose(events, "analytics table unavailable"); return false; }
        if (kind === "timeout") { pausedUntil = Date.now() + PAUSE_AFTER_TIMEOUT_MS; lose(events, "write timed out"); return false; }
        if (attempt === 1 || Date.now() - t0 > FAST_FAILURE_MS) { lose(events, "write failed"); return false; }
      }
    }
    return false;
  } finally {
    inFlight -= 1;
  }
}
