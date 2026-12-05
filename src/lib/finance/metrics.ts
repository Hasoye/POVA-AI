/**
 * Phase 40A verification-level metrics — pure functions over session rows (unit-tested).
 *
 * A VERIFICATION ATTEMPT is one consumer scan session in which the person submitted at least one photo (or that reached
 * a result). It is not a Gemini request: one attempt usually makes several requests (photo readings + one final
 * verification), and some make none (a photo rejected locally, or an identical photo whose earlier reading was reused).
 *
 * MEASUREMENT (review correction v2): only sessions started after cost instrumentation began can be measured, and a
 * session counts as fully measured only when the usage guard's own durable request counter for it agrees with its
 * usage records and every one of those records has an NGN cost. Nothing missing is ever treated as ₦0.
 */

export type SessionOutcome = "useful" | "unsupported" | "inconclusive" | "system_failure" | "abandoned" | "in_progress";

export const OUTCOME_LABEL: Record<SessionOutcome, string> = {
  useful: "Useful result delivered",
  unsupported: "Unsupported product",
  inconclusive: "Inconclusive",
  system_failure: "System failure",
  abandoned: "Abandoned",
  in_progress: "In progress"
};

/**
 * How well a session's AI cost is known.
 *  - historical:     started before cost instrumentation existed — no cost records; never averaged, never in readiness.
 *  - in_progress:    not settled yet — excluded until it ends.
 *  - measured:       every provider request recorded (durable counter = usage records) and every record costed in NGN.
 *  - zero_cost:      genuinely no provider request: the durable counter is 0 and there are no sent records
 *                    (e.g. photos rejected locally, or a repeated photo whose earlier reading was reused).
 *  - partial:        all requests recorded, but at least one without an NGN cost (usage not reported, no rate card,
 *                    no exchange rate) — or counters that can't be reconciled.
 *  - recording_gap:  the durable counter shows more provider requests than there are usage records: records were lost.
 */
export type Measurement = "unavailable" | "historical" | "in_progress" | "measured" | "zero_cost" | "partial" | "recording_gap";
export const MEASUREMENT_LABEL: Record<Measurement, string> = {
  measured: "Fully measured",
  zero_cost: "Genuinely no provider spend",
  partial: "Partially measured (some requests without a cost)",
  recording_gap: "Missing usage records (possible recording failure)",
  unavailable: "Measurement unavailable (collection or privacy restrictions)",
  in_progress: "Still in progress",
  historical: "Before cost instrumentation (not measured)"
};

/** A session with no result and no activity for this long counts as abandoned (or failed, see classifySession). */
export const ABANDON_AFTER_HOURS = 24;

export interface SessionRow {
  scanId: string;
  status: "capturing" | "analyzing" | "awaiting_auth" | "completed" | "failed";
  createdAt: Date;
  /** Last activity: latest AI event or photo, else creation. */
  lastActivityAt: Date;
  variantMatched: boolean;
  verdict: string | null;
  nextAction: string | null;
  /** Started after cost instrumentation began. */
  instrumented: boolean;
  /** Complete measurement cannot be established. */
  coverageUnavailable?: boolean;
  /** Provider requests the usage guard reserved for this scan (durable counter); null = not available. */
  reservedRequests: number | null;
  /** Usage records of requests that actually went to the provider. */
  sentRequests: number;
  /** Sent requests without an NGN cost (no usage reported, no rate card, or no exchange rate). */
  unpricedRequests: number;
  /** Sum of the NGN costs that ARE known (a lower bound unless the session is fully measured). */
  estimatedNgn: number;
  /** Outcome of the session's most recent AI event (sent or refused), if any. */
  lastAiOutcome: string | null;
}

export function classifySession(s: SessionRow, now: Date): SessionOutcome {
  if (s.verdict) {
    if (s.verdict !== "unable_to_verify") return "useful";
    return s.nextAction === "request_product_verification" ? "unsupported" : "inconclusive";
  }
  if (s.status === "failed") return "system_failure";
  if (now.getTime() - s.lastActivityAt.getTime() < ABANDON_AFTER_HOURS * 3600_000) return "in_progress";
  // Left without a result. If the last thing that happened was an AI failure or refusal, the service let them down.
  return s.lastAiOutcome && s.lastAiOutcome !== "success" ? "system_failure" : "abandoned";
}

export function classifyMeasurement(s: SessionRow, outcome: SessionOutcome): Measurement {
  if (!s.instrumented) return "historical";
  if (outcome === "in_progress") return "in_progress";
  if (s.coverageUnavailable) return "unavailable";
  const reserved = s.reservedRequests;
  if (reserved !== null && reserved > s.sentRequests) return "recording_gap";
  if (reserved === null || reserved < s.sentRequests) return "partial"; // counters unavailable or inconsistent: can't confirm
  if (s.sentRequests === 0) return "zero_cost";
  return s.unpricedRequests > 0 ? "partial" : "measured";
}

export function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx] ?? null;
}

export interface SessionMetrics {
  /** Instrumented (post-instrumentation) attempts, settled or not. Historical sessions are only counted in `historical`. */
  attempts: number;
  historical: number;
  settled: number;
  byOutcome: Record<SessionOutcome, { sessions: number; costNgn: number }>;
  byMeasurement: Record<Measurement, number>;
  useful: number;
  /** useful ÷ settled (in-progress sessions excluded; abandoned ones count against it). */
  usefulRate: number | null;
  /** useful ÷ (settled − abandoned): the delivery rate of attempts that ran to an end (used for package modelling). */
  deliveryRate: number | null;
  /** (unsupported + inconclusive + system failures) ÷ settled: attempts that would not consume a paid check. */
  restoredRate: number | null;
  abandonedRate: number | null;
  catalogueMatchRate: number | null;
  withResult: number;
  sentRequests: number;
  requestsPerSession: number | null;
  /** Settled sessions with complete cost data (fully measured + genuinely zero). */
  completeCostSessions: number;
  /** (partial + recording gap) ÷ settled. */
  incompleteShare: number | null;
  avgCostNgn: number | null;
  /** Average over complete sessions that did not end abandoned (the cost of an attempt that runs to an end). */
  avgCostNonAbandonedNgn: number | null;
  medianCostNgn: number | null;
  p95CostNgn: number | null;
  maxCostNgn: number | null;
  /** Known AI cost of settled sessions (unsuccessful included) ÷ useful results. A lower bound when data is incomplete. */
  costPerUsefulNgn: number | null;
  costPerUsefulIsLowerBound: boolean;
  unsuccessfulCostNgn: number;
  /** Known consumer AI cost of all instrumented sessions (lower bound when any are incomplete). */
  totalConsumerCostNgn: number;
}

const OUTCOMES: SessionOutcome[] = ["useful", "unsupported", "inconclusive", "system_failure", "abandoned", "in_progress"];
const MEASUREMENTS: Measurement[] = ["measured", "zero_cost", "partial", "recording_gap", "unavailable", "in_progress", "historical"];

export function sessionMetrics(rows: SessionRow[], now: Date): SessionMetrics {
  const byOutcome = Object.fromEntries(OUTCOMES.map((o) => [o, { sessions: 0, costNgn: 0 }])) as SessionMetrics["byOutcome"];
  const byMeasurement = Object.fromEntries(MEASUREMENTS.map((m) => [m, 0])) as Record<Measurement, number>;
  const complete: number[] = [];
  const completeNonAbandoned: number[] = [];
  let attempts = 0, sent = 0, total = 0, unsuccessful = 0, withResult = 0, matched = 0, settledCost = 0;
  for (const r of rows) {
    const o = classifySession(r, now);
    const m = classifyMeasurement(r, o);
    byMeasurement[m] += 1;
    if (m === "historical") continue; // never mixed into measured figures
    attempts += 1;
    byOutcome[o].sessions += 1;
    byOutcome[o].costNgn += r.estimatedNgn;
    sent += r.sentRequests;
    total += r.estimatedNgn;
    if (o !== "in_progress") settledCost += r.estimatedNgn;
    if (o !== "useful" && o !== "in_progress") unsuccessful += r.estimatedNgn;
    if (r.verdict) { withResult += 1; if (r.variantMatched) matched += 1; }
    if (m === "measured" || m === "zero_cost") {
      complete.push(r.estimatedNgn);
      if (o !== "abandoned") completeNonAbandoned.push(r.estimatedNgn);
    }
  }
  const settled = attempts - byOutcome.in_progress.sessions;
  const useful = byOutcome.useful.sessions;
  const incomplete = byMeasurement.partial + byMeasurement.recording_gap + byMeasurement.unavailable;
  const ratio = (a: number, b: number) => (b > 0 ? a / b : null);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  complete.sort((a, b) => a - b);
  return {
    attempts, historical: byMeasurement.historical, settled, byOutcome, byMeasurement, useful,
    usefulRate: ratio(useful, settled),
    deliveryRate: ratio(useful, settled - byOutcome.abandoned.sessions),
    restoredRate: ratio(byOutcome.unsupported.sessions + byOutcome.inconclusive.sessions + byOutcome.system_failure.sessions, settled),
    abandonedRate: ratio(byOutcome.abandoned.sessions, settled),
    catalogueMatchRate: ratio(matched, withResult),
    withResult,
    sentRequests: sent,
    requestsPerSession: ratio(sent, attempts),
    completeCostSessions: complete.length,
    incompleteShare: ratio(incomplete, settled),
    avgCostNgn: avg(complete),
    avgCostNonAbandonedNgn: avg(completeNonAbandoned),
    medianCostNgn: percentile(complete, 0.5),
    p95CostNgn: percentile(complete, 0.95),
    maxCostNgn: complete.length ? complete[complete.length - 1] ?? null : null,
    costPerUsefulNgn: useful > 0 ? settledCost / useful : null,
    costPerUsefulIsLowerBound: incomplete > 0,
    unsuccessfulCostNgn: unsuccessful,
    totalConsumerCostNgn: total
  };
}
