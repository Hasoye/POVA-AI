import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { ParsedAi } from "@/lib/verification/ai-output";
import type { ReferenceExtraction } from "@/lib/references/extraction";
import { ai, type AttemptHooks, type AttemptInfo, type CompareContext, type FrameAnalysis, type PreflightResult } from "./ai";
import { aiFailure, type AiErrorCode, type AiFailure } from "./ai-errors";
import { recordUsage, type UsageCategory, type UsageEvent, type UsageOutcome } from "./ai-usage-log";
import { asService, type Tx } from "./db";
import { serverEnv } from "./env";

/**
 * AI usage guard — every outbound generation request goes through here (frame analysis AND final verification,
 * camera, manual shutter and gallery alike; retries included). It enforces, BEFORE anything is sent:
 *
 *  1. Request budgets (durable, in PostgreSQL `rate_limits`, atomic under an advisory lock so concurrent requests on
 *     any number of app instances sharing the database can't overshoot): per scan, per rolling minute, per UTC day.
 *     Frame analysis stops one request short of the per-scan and daily budgets, so a scan that has the evidence can
 *     still be verified (the reserve never bypasses the evidence/surface gate — it only keeps capacity for it).
 *  2. A circuit breaker: configuration failures (400/401/403/404, unsupported output, model not in the catalogue)
 *     stop ALL requests until the configuration changes (or an admin explicitly allows a retry); a rate limit (429)
 *     stops requests until the provider's Retry-After; repeated transient failures pause requests for a cool-down,
 *     after which exactly one request may test recovery (half-open).
 *  3. One active analysis per scan (single-flight).
 *  4. A metadata-only preflight (models.get: no generation, no generation quota) before the first generation for a
 *     configuration, cached and invalidated when provider/model/key change.
 *
 * Development limits of the in-process parts (circuit, single-flight, statistics): they live in this server process —
 * reset on restart, not shared between instances. The BUDGETS are the durable, cross-instance part. None of this is
 * the provider's authoritative quota, which only Google AI Studio shows.
 */

// ---------------------------------------------------------------- configuration
export interface AiLimits { perScan: number; perMinute: number; perDay: number; maxRetries: number; verifyReserve: number; adminPerDay: number }
export function aiLimits(): AiLimits {
  const env = serverEnv();
  return { perScan: env.AI_BUDGET_PER_SCAN, perMinute: env.AI_BUDGET_PER_MINUTE, perDay: env.AI_BUDGET_PER_DAY, maxRetries: env.AI_MAX_RETRIES, verifyReserve: 1, adminPerDay: env.AI_BUDGET_ADMIN_PER_DAY };
}

/** Identifies a provider configuration without revealing the key (12 hex chars of a SHA-256). */
function configKey(): string {
  const env = serverEnv();
  const key = env.AI_PROVIDER_API_KEY ? createHash("sha256").update(env.AI_PROVIDER_API_KEY).digest("hex").slice(0, 12) : "none";
  return `${env.AI_PROVIDER}:${env.AI_MODEL_ID ?? "-"}:${key}:${env.GEMINI_API_BASE_URL ? "mock" : "live"}`;
}

// ---------------------------------------------------------------- durable budgets
const GEN = "ai:gen"; // 10-second buckets: rolling minute = last 6 buckets; UTC day = buckets since midnight UTC
const scanBucket = (scanId: string) => `ai:scan:${scanId}`;
/** Admin registration reads: one bucket per UTC day (separately observable; also counted in the global buckets). */
const ADMIN = "ai:admin";
export type BudgetScope = "scan" | "minute" | "day" | "admin";
export type AiOp = "frame" | "compare" | "probe" | "extract";

/**
 * Reserves ONE generation attempt, or refuses without counting. Serialised by a transaction-level advisory lock, so
 * concurrent requests (any instance on this database) can never take more than the limits allow.
 */
export async function reserveAttempt(scanId: string | null, op: AiOp, limits = aiLimits()): Promise<BudgetScope | null> {
  return asService(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('pova:ai-budget'))`;
    const [use] = await tx<{ minute: number; day: number; scan: number }[]>`
      select
        coalesce((select sum(hits) from public.rate_limits where bucket = ${GEN} and window_start > now() - interval '60 seconds'), 0)::int as minute,
        coalesce((select sum(hits) from public.rate_limits where bucket = ${GEN} and window_start >= date_trunc('day', now(), 'UTC')), 0)::int as day,
        coalesce((select hits from public.rate_limits where bucket = ${scanId ? scanBucket(scanId) : "-"} and window_start = to_timestamp(0)), 0)::int as scan`;
    // Frames and admin reads leave room for consumers' final verifications.
    const reserve = op === "frame" || op === "extract" ? limits.verifyReserve : 0;
    if (scanId && (use?.scan ?? 0) >= limits.perScan - reserve) return "scan";
    if ((use?.minute ?? 0) >= limits.perMinute) return "minute";
    if ((use?.day ?? 0) >= limits.perDay - reserve) return "day";
    if (op === "extract") {
      const [a] = await tx<{ n: number }[]>`select coalesce(sum(hits), 0)::int as n from public.rate_limits where bucket = ${ADMIN} and window_start = date_trunc('day', now(), 'UTC')`;
      if ((a?.n ?? 0) >= limits.adminPerDay) return "admin";
      await tx`insert into public.rate_limits (bucket, window_start, hits) values (${ADMIN}, date_trunc('day', now(), 'UTC'), 1)
               on conflict (bucket, window_start) do update set hits = public.rate_limits.hits + 1`;
    }
    await tx`insert into public.rate_limits (bucket, window_start, hits) values (${GEN}, to_timestamp(floor(extract(epoch from now()) / 10) * 10), 1)
             on conflict (bucket, window_start) do update set hits = public.rate_limits.hits + 1`;
    if (scanId) await tx`insert into public.rate_limits (bucket, window_start, hits) values (${scanBucket(scanId)}, to_timestamp(0), 1)
             on conflict (bucket, window_start) do update set hits = public.rate_limits.hits + 1`;
    await tx`delete from public.rate_limits where bucket = ${GEN} and window_start < now() - interval '3 days'`;
    return null;
  });
}

async function adminUsedToday(): Promise<number> {
  const [a] = await asService((tx) => tx<{ n: number }[]>`select coalesce(sum(hits), 0)::int as n from public.rate_limits where bucket = ${ADMIN} and window_start = date_trunc('day', now(), 'UTC')`);
  return a?.n ?? 0;
}

/** Current durable usage (application-tracked, not the provider's quota). */
/**
 * Frame analyses this scan may still make before only the verification reserve is left (per scan and per day).
 * The inspection treats 0 as "no further capture is possible" and completes with the evidence it has.
 */
export async function frameBudgetLeft(tx: Tx, scanId: string): Promise<number> {
  const limits = aiLimits();
  const [u] = await tx<{ day: number; scan: number }[]>`
    select
      coalesce((select sum(hits) from public.rate_limits where bucket = ${GEN} and window_start >= date_trunc('day', now(), 'UTC')), 0)::int as day,
      coalesce((select hits from public.rate_limits where bucket = ${scanBucket(scanId)} and window_start = to_timestamp(0)), 0)::int as scan`;
  return Math.max(0, Math.min(limits.perScan - limits.verifyReserve - (u?.scan ?? 0), limits.perDay - limits.verifyReserve - (u?.day ?? 0)));
}

export async function budgetUsage(scanId?: string) {
  return asService(async (tx) => {
    const [u] = await tx<{ minute: number; day: number; scan: number }[]>`
      select
        coalesce((select sum(hits) from public.rate_limits where bucket = ${GEN} and window_start > now() - interval '60 seconds'), 0)::int as minute,
        coalesce((select sum(hits) from public.rate_limits where bucket = ${GEN} and window_start >= date_trunc('day', now(), 'UTC')), 0)::int as day,
        coalesce((select hits from public.rate_limits where bucket = ${scanId ? scanBucket(scanId) : "-"} and window_start = to_timestamp(0)), 0)::int as scan`;
    return { minute: u?.minute ?? 0, day: u?.day ?? 0, scan: u?.scan ?? 0 };
  });
}

// ---------------------------------------------------------------- circuit breaker (per configuration, in-process)
interface Circuit { key: string; open: boolean; until: number; reason: AiFailure | null; consecutive: number; probing: boolean }
const TRANSIENT_THRESHOLD = 3;
const TRANSIENT_COOLDOWN_MS = 60_000;
const MIN_RATE_LIMIT_PAUSE_MS = 30_000;
let circuit: Circuit = { key: "", open: false, until: 0, reason: null, consecutive: 0, probing: false };
function currentCircuit(): Circuit {
  const key = configKey();
  if (circuit.key !== key) circuit = { key, open: false, until: 0, reason: null, consecutive: 0, probing: false }; // config changed
  return circuit;
}

/** A failure to return WITHOUT sending anything, or null when a request may go out. */
function circuitBlock(now = Date.now()): AiFailure | null {
  const c = currentCircuit();
  if (!c.open) return null;
  if (now < c.until) {
    const r = c.reason ?? aiFailure("circuit_open");
    return { ...r, retryAfterMs: Number.isFinite(c.until) ? c.until - now : undefined, diag: r.diag };
  }
  // Cool-down over: half-open — exactly one request may test recovery.
  if (c.probing) return { ...aiFailure("circuit_open"), retryAfterMs: 5000 };
  c.probing = true;
  return null;
}

function recordOutcome(info: AttemptInfo) {
  const c = currentCircuit();
  if (!info.sent) return;
  if (info.ok) { c.open = false; c.until = 0; c.reason = null; c.consecutive = 0; c.probing = false; return; }
  const f = info.failure;
  if (!f) return;
  c.probing = false;
  if (f.kind === "config") { c.open = true; c.until = Infinity; c.reason = f; return; }
  if (f.kind === "rate_limit") { c.open = true; c.until = Date.now() + Math.max(f.retryAfterMs ?? 60_000, MIN_RATE_LIMIT_PAUSE_MS); c.reason = f; return; }
  if (f.kind === "transient" || f.kind === "malformed") {
    c.consecutive += 1;
    if (c.consecutive >= TRANSIENT_THRESHOLD || c.open) { c.open = true; c.until = Date.now() + TRANSIENT_COOLDOWN_MS; c.reason = aiFailure("provider_unavailable", { diag: f.diag }); }
  }
}

/** Admin action: allow requests again after a configuration fix (the next request re-checks everything). */
export function resetCircuit() {
  circuit = { key: configKey(), open: false, until: 0, reason: null, consecutive: 0, probing: false };
  preflightCache = null;
}

// ---------------------------------------------------------------- preflight (metadata only, cached)
let preflightCache: { key: string; at: number; result: PreflightResult } | null = null;
const PREFLIGHT_OK_TTL = 30 * 60_000;
const PREFLIGHT_UNKNOWN_TTL = 60_000;

/** Model metadata check (no generation). Cached per configuration; a configuration failure opens the circuit. */
export async function preflight(force = false): Promise<PreflightResult> {
  const key = configKey();
  const p = ai();
  if (!p.preflight) return { status: "not_applicable", diag: "AI-OK" };
  const ttl = preflightCache?.result.status === "unknown" ? PREFLIGHT_UNKNOWN_TTL : PREFLIGHT_OK_TTL;
  if (!force && preflightCache && preflightCache.key === key && Date.now() - preflightCache.at < ttl) return preflightCache.result;
  const result = await p.preflight();
  preflightCache = { key, at: Date.now(), result };
  stats.preflights += 1;
  if (["model_not_found", "no_generate_content", "credentials_rejected", "invalid_model_id"].includes(result.status)) {
    const c = currentCircuit();
    c.open = true; c.until = Infinity;
    c.reason = aiFailure(result.status === "credentials_rejected" ? "auth_failed" : "model_unavailable", { diag: result.diag });
  }
  return result;
}

// ---------------------------------------------------------------- statistics (in-process)
interface OpStats { attempts: number; succeeded: number; failed: number; retries: number }
const emptyOp = (): OpStats => ({ attempts: 0, succeeded: 0, failed: 0, retries: 0 });
const stats = {
  since: new Date().toISOString(),
  frame: emptyOp(), compare: emptyOp(), probe: emptyOp(), extract: emptyOp(),
  failures: {} as Partial<Record<AiErrorCode, number>>,
  refused: { scan: 0, minute: 0, day: 0, admin: 0, circuit: 0, busy: 0 },
  duplicatesPrevented: 0,
  rateLimitEvents: 0,
  preflights: 0,
  durationsMs: [] as number[],
  /** Sums of REPORTED counts only (a field the provider didn't report adds nothing and isn't treated as 0 elsewhere). */
  tokens: { input: 0, output: 0, thinking: 0, total: 0 }
};
export function noteDuplicatePrevented() { stats.duplicatesPrevented += 1; }

// ---------------------------------------------------------------- guarded calls
const busy = new Set<string>();

// ---------------------------------------------------------------- usage events (Phase 40A cost analytics)
const CATEGORY: Record<AiOp, UsageCategory> = { frame: "consumer_frame", compare: "consumer_verify", extract: "admin_extract", probe: "admin_probe" };

/** Maps a failure to the stored outcome vocabulary (no provider text, no diagnostics beyond the code). */
export function usageOutcome(f: AiFailure | null | undefined, sent: boolean): UsageOutcome {
  if (!f) return "success";
  if (!sent) return f.code === "busy" ? "refused_busy" : f.kind === "budget" ? "refused_budget" : f.code === "circuit_open" || f.kind !== "config" ? "refused_circuit" : "config_error";
  if (f.code === "blocked") return "blocked";
  if (f.kind === "malformed") return "malformed";
  if (f.kind === "rate_limit") return "rate_limited";
  if (f.kind === "config") return "config_error";
  if (f.code === "timeout") return "timeout";
  if (f.code === "network") return "network";
  return "provider_error";
}

/** Collects the attempts of ONE guarded call (original + retries + refusals) for a single awaited write. */
class CallLog {
  readonly callId = randomUUID();
  readonly events: UsageEvent[] = [];
  private attempt = 0;
  private open = false;
  private dispatchedAt: Date | null = null;
  constructor(private category: UsageCategory, private scanId: string | null) {}
  begin() { this.attempt += 1; this.open = true; this.dispatchedAt = null; }
  /** The attempt passed the guard and goes to the provider now: its rate card is the one in force at this moment. */
  dispatched() { this.dispatchedAt = new Date(); }
  /** An attempt that ended: sent to the provider (with whatever usage it reported) or refused before sending. */
  end(sent: boolean, retry: boolean, failure: AiFailure | null | undefined, ms: number | null, usage?: AttemptInfo["usage"]) {
    if (!this.open) this.attempt += 1; // an adapter may refuse without asking before() (e.g. an invalid model id)
    this.open = false;
    const occurredAt = sent ? this.dispatchedAt ?? new Date(Date.now() - (ms ?? 0)) : new Date();
    this.dispatchedAt = null;
    this.events.push({
      id: randomUUID(), callId: this.callId, attemptNo: Math.min(this.attempt, 10), isRetry: retry, category: this.category,
      scanId: this.scanId, sent, outcome: usageOutcome(failure, sent), failureCode: failure?.code ?? null,
      durationMs: ms, ...(sent && usage ? { usage } : {}), occurredAt
    });
  }
}

function hooksFor(op: AiOp, scanId: string | null, limits: AiLimits, last: { failure: AiFailure | null }, log: CallLog): AttemptHooks {
  return {
    maxRetries: limits.maxRetries,
    async before(retry) {
      log.begin();
      const blocked = circuitBlock();
      if (blocked) { stats.refused.circuit += 1; last.failure = blocked; log.end(false, retry, blocked, null); return blocked; }
      const over = await reserveAttempt(scanId, op, limits);
      if (over) {
        stats.refused[over] += 1;
        last.failure = aiFailure("budget_exhausted", { diag: `AI-BUDGET-${over.toUpperCase()}` });
        log.end(false, retry, last.failure, null);
        return last.failure;
      }
      stats[op].attempts += 1;
      if (retry) stats[op].retries += 1;
      log.dispatched();
      return null;
    },
    after(info) {
      recordOutcome(info);
      log.end(info.sent, info.retry, info.ok ? null : info.failure ?? aiFailure("malformed_output"), info.sent ? info.ms : null, info.usage);
      if (!info.sent) { last.failure = info.failure ?? null; return; }
      stats.durationsMs.push(info.ms);
      if (stats.durationsMs.length > 500) stats.durationsMs.shift();
      const u = info.usage;
      if (u) { stats.tokens.input += u.prompt ?? 0; stats.tokens.output += u.output ?? 0; stats.tokens.thinking += u.thinking ?? 0; stats.tokens.total += u.total ?? 0; }
      if (info.ok) { stats[op].succeeded += 1; last.failure = null; return; }
      stats[op].failed += 1;
      if (info.failure) {
        stats.failures[info.failure.code] = (stats.failures[info.failure.code] ?? 0) + 1;
        if (info.failure.kind === "rate_limit") stats.rateLimitEvents += 1;
      }
      last.failure = info.failure ?? null;
    }
  };
}

async function guarded<T>(op: AiOp, scanId: string | null, call: (hooks: AttemptHooks) => Promise<T>, opts: { budgetScan?: boolean } = {}): Promise<{ value: T; failure: AiFailure | null }> {
  // Phase 40A: every attempt of this call (and any refusal before sending) is written once, awaited, in `finally`.
  // Consumer calls carry their scan session; admin calls never do. The write can't fail or slow the call beyond its
  // bound (ai-usage-log.ts), and it sends nothing to the provider.
  const log = new CallLog(CATEGORY[op], opts.budgetScan === false ? null : scanId);
  const refuse = (f: AiFailure) => { log.begin(); log.end(false, false, f, null); return { value: null as T, failure: f }; };
  try {
    if (scanId && busy.has(scanId)) { stats.refused.busy += 1; return refuse(aiFailure("busy")); }
    // Fail fast while the circuit is open (no metadata call either). Read-only: the half-open slot is taken in hooks.before.
    const c = currentCircuit();
    if (c.open && Date.now() < c.until) { stats.refused.circuit += 1; return refuse(circuitBlock() ?? aiFailure("circuit_open")); }
    await preflight();
    const pre = currentCircuit();
    if (pre.open && Date.now() < pre.until) { stats.refused.circuit += 1; return refuse(circuitBlock() ?? aiFailure("circuit_open")); }
    if (scanId) busy.add(scanId);
    try {
      const last = { failure: null as AiFailure | null };
      const value = await call(hooksFor(op, opts.budgetScan === false ? null : scanId, aiLimits(), last, log));
      return { value, failure: last.failure };
    } finally {
      if (scanId) busy.delete(scanId);
    }
  } finally {
    const env = serverEnv();
    await recordUsage(log.events, env.AI_PROVIDER, usageModel());
  }
}

/** The model recorded with usage: the adapter's normalised model id (never a key or URL). */
function usageModel(): string {
  try { return ai().modelVersion().slice(0, 80) || "unknown"; } catch { return "unknown"; }
}

/** Frame analysis for one candidate photo of a scan. */
export async function guardedAnalyzeFrame(scanId: string, jpegBase64: string, hint: string | null): Promise<{ ok: true; frame: FrameAnalysis } | AiFailure> {
  const { value, failure } = await guarded("frame", scanId, (hooks) => ai().analyzeFrame(jpegBase64, hint, hooks));
  if (value) return { ok: true, frame: value };
  return failure ?? aiFailure("malformed_output");
}

/** The final verification comparison for a scan. */
export async function guardedCompare(scanId: string, ctx: CompareContext): Promise<{ parsed: ParsedAi; failure: AiFailure | null }> {
  const { value, failure } = await guarded("compare", scanId, (hooks) => ai().compare(ctx, hooks));
  if (value?.ok) return { parsed: value, failure: null };
  return { parsed: value ?? { ok: false, error: failure?.code ?? "malformed_output" }, failure: failure ?? aiFailure("malformed_output") };
}

/** ONE explicit, admin-triggered generation request to prove inference access (counted like any other request). */
export async function guardedProbe(): Promise<{ ok: boolean; diag: string }> {
  const tiny = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==", "base64").toString("base64");
  const { value, failure } = await guarded("probe", null, (hooks) => ai().analyzeFrame(tiny, null, hooks));
  return value ? { ok: true, diag: "AI-OK" } : { ok: false, diag: failure?.diag ?? "AI-OUTPUT" };
}

/**
 * Admin registration: ONE request reads all the labelled reference photos together (never one call per field, never
 * re-sent as the form changes). Budgeted per UTC day (AI_BUDGET_ADMIN_PER_DAY) inside the global budgets, behind the
 * same circuit breaker. One read at a time per staff member.
 */
export async function guardedExtract(staffId: string, images: { view: string; jpegBase64: string }[]): Promise<{ ok: true; extraction: ReferenceExtraction } | AiFailure> {
  const { value, failure } = await guarded("extract", `admin:${staffId}`, (hooks) => ai().extractReference(images, hooks), { budgetScan: false });
  if (value) return { ok: true, extraction: value };
  return failure ?? aiFailure("malformed_output");
}

// ---------------------------------------------------------------- status for the scanner and the admin overview
export type AiServiceState = "available" | "unavailable" | "limited" | "paused";
/** What the scanner may show before a scan: never sends a generation request (at most a cached metadata check). */
export async function aiServiceStatus(): Promise<{ state: AiServiceState; diag: string | null; retryAfterSeconds: number | null }> {
  const pre = await preflight().catch(() => ({ status: "unknown", diag: "AI-NET" }) as PreflightResult);
  const c = currentCircuit();
  const now = Date.now();
  if (c.open && now < c.until) {
    const kind = c.reason?.kind;
    return {
      state: kind === "config" ? "unavailable" : kind === "rate_limit" ? "limited" : "paused",
      diag: c.reason?.diag ?? pre.diag,
      retryAfterSeconds: Number.isFinite(c.until) ? Math.ceil((c.until - now) / 1000) : null
    };
  }
  const limits = aiLimits();
  const use = await budgetUsage();
  if (use.day >= limits.perDay) return { state: "limited", diag: "AI-BUDGET-DAY", retryAfterSeconds: null };
  return { state: "available", diag: null, retryAfterSeconds: null };
}

/**
 * Whether an administrator's photo reading could run right now (Phase 33): the service state above PLUS the limits an
 * admin read is held to (per-minute, the day's limit minus the verification reserve, and the admin daily limit).
 * Read-only — reserves nothing and sends nothing. Lets admin pages say "AI check unavailable" up front instead of
 * offering a check that would be refused. The limits themselves are unchanged.
 */
export async function adminAiStatus(): Promise<{ state: AiServiceState; diag: string | null }> {
  const pre = await preflight().catch(() => ({ status: "unknown", diag: "AI-NET" }) as PreflightResult);
  const c = currentCircuit();
  if (c.open && Date.now() < c.until) {
    const kind = c.reason?.kind;
    return { state: kind === "config" ? "unavailable" : kind === "rate_limit" ? "limited" : "paused", diag: c.reason?.diag ?? pre.diag };
  }
  const limits = aiLimits();
  // One statement (one round trip) for the three counters an admin read is held to.
  const [u] = await asService((tx) => tx<{ minute: number; day: number; admin: number }[]>`
    select
      coalesce((select sum(hits) from public.rate_limits where bucket = ${GEN} and window_start > now() - interval '60 seconds'), 0)::int as minute,
      coalesce((select sum(hits) from public.rate_limits where bucket = ${GEN} and window_start >= date_trunc('day', now(), 'UTC')), 0)::int as day,
      coalesce((select sum(hits) from public.rate_limits where bucket = ${ADMIN} and window_start = date_trunc('day', now(), 'UTC')), 0)::int as admin`);
  if ((u?.admin ?? 0) >= limits.adminPerDay) return { state: "limited", diag: "AI-BUDGET-ADMIN" };
  if ((u?.day ?? 0) >= limits.perDay - limits.verifyReserve) return { state: "limited", diag: "AI-BUDGET-DAY" };
  if ((u?.minute ?? 0) >= limits.perMinute) return { state: "limited", diag: "AI-BUDGET-MINUTE" };
  return { state: "available", diag: null };
}

export async function aiUsageReport() {
  const env = serverEnv();
  const limits = aiLimits();
  const use = await budgetUsage();
  const c = currentCircuit();
  const sorted = [...stats.durationsMs].sort((a, b) => a - b);
  const pct = (p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : null);
  return {
    note: "Application-tracked usage. The provider's authoritative quota and billing are only in Google AI Studio.",
    provider: env.AI_PROVIDER,
    model: env.AI_MODEL_ID ?? null,
    preflight: preflightCache?.result ?? null,
    circuit: { open: c.open && Date.now() < c.until, reason: c.reason ? { code: c.reason.code, diag: c.reason.diag } : null, retryAfterSeconds: c.open && Number.isFinite(c.until) ? Math.max(0, Math.ceil((c.until - Date.now()) / 1000)) : null },
    budget: {
      limits,
      usedThisMinute: use.minute, usedToday: use.day,
      remainingThisMinute: Math.max(0, limits.perMinute - use.minute), remainingToday: Math.max(0, limits.perDay - use.day),
      adminUsedToday: await adminUsedToday(), adminLimitPerDay: limits.adminPerDay
    },
    sinceRestart: {
      since: stats.since,
      frame: stats.frame, compare: stats.compare, probe: stats.probe, adminExtract: stats.extract,
      failures: stats.failures, refusedBeforeSending: stats.refused,
      duplicatesPrevented: stats.duplicatesPrevented, rateLimitEvents: stats.rateLimitEvents, preflights: stats.preflights,
      durationMs: { count: sorted.length, p50: pct(0.5), p95: pct(0.95) },
      tokens: stats.tokens
    }
  };
}

/** Test-only: reset in-process state between unit tests. */
export function __resetGuardForTests() {
  circuit = { key: "", open: false, until: 0, reason: null, consecutive: 0, probing: false };
  preflightCache = null;
  busy.clear();
}
