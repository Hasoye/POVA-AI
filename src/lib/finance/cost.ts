/**
 * Phase 40A cost engine — pure functions, no I/O (unit-tested in tests/server/cost-analytics.test.ts).
 *
 * Turns the token counts ONE provider attempt reported into an ESTIMATED paid-tier cost, using a versioned rate card.
 * The result is stored once, with the rate card and exchange rate used, and never recomputed (see ai-usage-log.ts).
 *
 * Gemini billing rules applied (Gemini API pricing page, Standard tier):
 *  - prompt tokens are input; the cached share of the prompt (cachedContentTokenCount ⊆ promptTokenCount) is charged at
 *    the context-cache rate instead of the input rate — so cached tokens are never counted twice;
 *  - candidates (output) and thoughts (thinking) are both charged at the output rate ("output price includes thinking
 *    tokens") unless a separate thinking rate is configured;
 *  - tool-use prompt tokens are input (P.O.V.A uses no tools; counted if ever reported);
 *  - totalTokenCount = prompt + output + thinking + toolUse, which lets us check (reconcile) the parts.
 *
 * Missing data is never assumed to be zero:
 *  - no usage metadata, no prompt count, or no way to know the output → "unpriced" (shown as unknown, never as ₦0);
 *  - a missing thinking/output/tool count is derived from the reported total when exactly one is missing, or the whole
 *    unexplained remainder is priced at the most expensive applicable rate ("conservative": an upper bound);
 *  - a missing cached count prices the whole prompt at the full input rate — this can only over-estimate.
 */

export interface ProviderUsageCounts { prompt: number | null; cached: number | null; output: number | null; thinking: number | null; toolUse: number | null; total: number | null }

export interface RateCard {
  id: string;
  inputUsdPerM: number;
  outputUsdPerM: number;
  /** null: cached input isn't separately priced (charged at the input rate). */
  cachedInputUsdPerM: number | null;
  /** null: thinking is billed at the output rate. */
  thinkingUsdPerM: number | null;
}

export type CostStatus = "estimated" | "unpriced" | "not_billable";
export type CostBasis = "reported" | "reconciled_from_total" | "conservative";

export interface AttemptCost {
  status: CostStatus;
  basis: CostBasis | null;
  usd: number | null;
  /** Billable token quantities the estimate used (after reconciliation). */
  billed: { uncachedInput: number; cachedInput: number; output: number; thinking: number; toolUse: number } | null;
  reason?: string;
}

const M = 1_000_000;

/**
 * @param sent     whether a request actually left for the provider (refusals before sending are never billable)
 * @param billable whether the provider bills at all (false for the in-process development stand-in)
 */
export function estimateAttemptCost(sent: boolean, billable: boolean, usage: ProviderUsageCounts | null | undefined, rates: RateCard | null): AttemptCost {
  if (!sent || !billable) return { status: "not_billable", basis: null, usd: null, billed: null };
  if (!usage) return { status: "unpriced", basis: null, usd: null, billed: null, reason: "no_usage_metadata" };
  if (!rates) return { status: "unpriced", basis: null, usd: null, billed: null, reason: "no_rate_card" };
  if (usage.prompt === null) return { status: "unpriced", basis: null, usd: null, billed: null, reason: "prompt_tokens_missing" };

  const thinkingRate = rates.thinkingUsdPerM ?? rates.outputUsdPerM;
  const cachedRate = rates.cachedInputUsdPerM ?? rates.inputUsdPerM;
  let basis: CostBasis = "reported";
  let { output, thinking, toolUse } = usage;
  const missing = ([["output", output], ["thinking", thinking], ["toolUse", toolUse]] as const).filter(([, v]) => v === null).map(([k]) => k);

  if (missing.length) {
    if (usage.total === null) {
      // Nothing to reconcile against. Output is the main cost: without it there is no honest estimate.
      if (output === null) return { status: "unpriced", basis: null, usd: null, billed: null, reason: "output_tokens_missing" };
      return { status: "unpriced", basis: null, usd: null, billed: null, reason: "total_missing" };
    }
    const remainder = usage.total - usage.prompt - (output ?? 0) - (thinking ?? 0) - (toolUse ?? 0);
    if (remainder < 0) return { status: "unpriced", basis: null, usd: null, billed: null, reason: "inconsistent_counts" };
    if (remainder === 0) {
      // The reported parts already add up to the total: every missing part was zero.
      output ??= 0; thinking ??= 0; toolUse ??= 0;
      basis = "reconciled_from_total";
    } else if (missing.length === 1) {
      if (missing[0] === "output") output = remainder;
      else if (missing[0] === "thinking") thinking = remainder;
      else toolUse = remainder;
      basis = "reconciled_from_total";
    } else {
      // Several parts missing and tokens unexplained: price the remainder at the highest rate it could be billed at.
      const rateOf = { output: rates.outputUsdPerM, thinking: thinkingRate, toolUse: rates.inputUsdPerM };
      const worst = missing.reduce((a, b) => (rateOf[b] > rateOf[a] ? b : a));
      output ??= 0; thinking ??= 0; toolUse ??= 0;
      if (worst === "output") output += remainder; else if (worst === "thinking") thinking += remainder; else toolUse += remainder;
      basis = "conservative";
    }
  } else if (usage.total !== null && usage.total !== usage.prompt + (output ?? 0) + (thinking ?? 0) + (toolUse ?? 0)) {
    // Every part reported but they disagree with the total: don't guess which one is right.
    return { status: "unpriced", basis: null, usd: null, billed: null, reason: "inconsistent_counts" };
  }

  let cached = usage.cached ?? 0; // not reported → the whole prompt at the full input rate (can only over-estimate)
  if (cached > usage.prompt) { cached = 0; basis = "conservative"; }
  const billed = { uncachedInput: usage.prompt - cached, cachedInput: cached, output: output ?? 0, thinking: thinking ?? 0, toolUse: toolUse ?? 0 };
  const usd = (billed.uncachedInput * rates.inputUsdPerM + billed.cachedInput * cachedRate + billed.output * rates.outputUsdPerM
    + billed.thinking * thinkingRate + billed.toolUse * rates.inputUsdPerM) / M;
  return { status: "estimated", basis, usd, billed };
}

/** USD → NGN at the recorded rate. Kept separate so every stored NGN figure names the rate behind it. */
export function toNgn(usd: number | null, usdNgnRate: number | null): number | null {
  if (usd === null || usdNgnRate === null || !(usdNgnRate > 0)) return null;
  return usd * usdNgnRate;
}
