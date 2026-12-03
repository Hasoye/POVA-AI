import { PACKAGES, READINESS_TARGETS, WELCOME, type Assumptions, type PackageDef, type TaxScenario } from "./assumptions";

/**
 * Phase 40A pricing-sustainability and tax planning model — pure (unit-tested). MODELLING ONLY: no payment, credit,
 * revenue or conversion data exists yet, and nothing here changes a price, a package or an AI setting.
 *
 * AI cost input is the measured average AI cost per verification attempt (ex-VAT estimate) when enough measured sessions
 * exist, otherwise the clearly labelled illustrative assumption. The useful-result rate likewise.
 */

export interface CostBasisInput {
  /** Estimated AI cost per verification attempt in NGN, before any VAT. */
  costPerAttemptNgn: number;
  /**
   * Share of attempts that ran to an end (abandoned excluded) and delivered a useful result — only those consume a paid
   * check. Abandoned attempts are modelled separately ("other unsuccessful"), so nothing is counted twice.
   */
  usefulRate: number;
  source: "measured" | "illustrative";
  sessions: number;
}

export interface PackageEconomics {
  key: string;
  name: string;
  checks: number;
  grossNgn: number;
  paymentFeeNgn: number;
  outputVatNgn: number;
  /** Revenue excluding output VAT (gross − output VAT). */
  revenueExVatNgn: number;
  /** What P.O.V.A keeps from the payment: gross − fee − output VAT. */
  netReceiptsNgn: number;
  attemptsPerDeliveredCheck: number;
  /** AI cost per attempt including non-recoverable foreign-service VAT (small-company scenario). */
  aiCostPerAttemptNgn: number;
  expectedAiSpendNgn: number;
  contributionNgn: number;
  contributionPerCheckNgn: number;
  /** contribution ÷ revenue excluding VAT. */
  contributionMargin: number | null;
  /** The ex-VAT AI cost per attempt at which this package's contribution reaches zero. */
  breakEvenCostPerAttemptNgn: number;
}

/** Paystack local-card fee as configured: percent + flat (flat waived below a threshold), capped. */
export function paymentFee(priceNgn: number, a: Assumptions): number {
  const flat = priceNgn >= a.paystackFlatWaivedBelowNgn ? a.paystackFlatNgn : 0;
  return Math.min(a.paystackCapNgn, priceNgn * a.paystackPercent + flat);
}

export function packageEconomics(pkg: PackageDef, basis: CostBasisInput, a: Assumptions, scenario: TaxScenario): PackageEconomics {
  const gross = pkg.priceNgn;
  const fee = paymentFee(gross, a);
  // Prices INCLUDE any applicable VAT: when VAT is charged it is carved out of the price, never added on top.
  const outputVat = scenario === "standard" ? gross * a.outputVatRate / (1 + a.outputVatRate) : 0;
  const revenueExVat = gross - outputVat;
  const net = gross - fee - outputVat;
  const vatFactor = scenario === "small_company" ? 1 + a.foreignVatRate : 1; // standard: recovered as input VAT
  const aiPerAttempt = basis.costPerAttemptNgn * vatFactor;
  const attemptsPerCheck = basis.usefulRate > 0 ? 1 / basis.usefulRate : Infinity;
  // Conservative: every purchased check is used (unused credits would lower AI spend but remain an obligation).
  const spend = pkg.checks * attemptsPerCheck * aiPerAttempt;
  const contribution = net - spend;
  return {
    key: pkg.key, name: pkg.name, checks: pkg.checks,
    grossNgn: gross, paymentFeeNgn: fee, outputVatNgn: outputVat, revenueExVatNgn: revenueExVat, netReceiptsNgn: net,
    attemptsPerDeliveredCheck: attemptsPerCheck,
    aiCostPerAttemptNgn: aiPerAttempt,
    expectedAiSpendNgn: spend,
    contributionNgn: contribution,
    contributionPerCheckNgn: contribution / pkg.checks,
    contributionMargin: revenueExVat > 0 ? contribution / revenueExVat : null,
    breakEvenCostPerAttemptNgn: Number.isFinite(attemptsPerCheck) ? net / pkg.checks / attemptsPerCheck / vatFactor : 0
  };
}

export interface MonthlyPlan {
  illustrative: true;
  accounts: number;
  payingAccounts: number;
  packs: { starter: number; value: number };
  // ---- cash and revenue (paid packs only; welcome checks are free and earn nothing)
  cashReceiptsNgn: number;
  outputVatNgn: number;
  paymentFeesNgn: number;
  revenueExVatNgn: number;
  /** Recognised as checks are delivered: the share of purchased checks used in the month of purchase. */
  revenueRecognisedNgn: number;
  /** Paid for, not yet delivered: an outstanding service obligation (deferred revenue), not income. */
  outstandingObligationNgn: number;
  outstandingPaidChecks: number;
  /** Free welcome checks granted but not (yet) used: no money owed, but possible future AI cost. */
  outstandingWelcomeChecks: number;
  // ---- contribution
  /** Paid packages' contribution, costing EVERY purchased check now (conservative full utilisation). */
  paidContributionNgn: number;
  welcomeAttempts: number;
  welcomeAiCostNgn: number;
  otherUnsuccessfulAttempts: number;
  otherUnsuccessfulAiCostNgn: number;
  /** Paid contribution minus the AI cost of free welcome checks and other unsuccessful attempts. */
  contributionAfterAcquisitionNgn: number;
  // ---- fixed costs and profit (provisional planning estimates)
  infraNgn: number;
  infraNonRecoverableVatNgn: number;
  accountingNgn: number;
  fixedCostsNgn: number;
  operatingProfitNgn: number;
  citNgn: number;
  devLevyNgn: number;
  devLevyBaseNgn: number;
  afterTaxProfitNgn: number;
}

/** Welcome-check attempts per new account: delivered checks ÷ delivery rate, capped by the 4 restored attempts allowed. */
export function welcomeAttemptsPerAccount(a: Assumptions): number {
  const delivered = WELCOME.checks * a.welcomeUtilization;
  return Math.min(delivered / a.welcomeDeliveryRate, delivered + WELCOME.maxRestoredAttempts);
}

/**
 * One illustrative month at ASSUMED volumes and behaviour (never measured sales). Paid-package contribution is shown
 * separately from overall business profitability: the free welcome checks and other unsuccessful attempts are an
 * acquisition cost, each counted once (paid packages already include their own unsuccessful attempts).
 */
export function monthlyPlan(basis: CostBasisInput, a: Assumptions, scenario: TaxScenario, devLevyBaseOverrideNgn: number | null = null): MonthlyPlan {
  const [starter, value] = PACKAGES.map((p) => packageEconomics(p, basis, a, scenario)) as [PackageEconomics, PackageEconomics];
  const accounts = a.monthlyNewVerifiedAccounts;
  const paying = accounts * a.freeToPaidConversion;
  const packs = paying * a.packsPerPayingAccount;
  const s = packs * a.starterShare, v = packs - s;
  const cash = s * starter.grossNgn + v * value.grossNgn;
  const vat = s * starter.outputVatNgn + v * value.outputVatNgn;
  const fees = s * starter.paymentFeeNgn + v * value.paymentFeeNgn;
  const revenueExVat = cash - vat;
  const paidChecks = s * starter.checks + v * value.checks;
  const vatFactor = scenario === "small_company" ? 1 + a.foreignVatRate : 1;
  const perAttempt = basis.costPerAttemptNgn * vatFactor;
  const welcomeAttempts = accounts * welcomeAttemptsPerAccount(a);
  const otherAttempts = accounts * a.otherUnsuccessfulAttemptsPerNewAccount;
  const paidContribution = s * starter.contributionNgn + v * value.contributionNgn;
  const welcomeCost = welcomeAttempts * perAttempt;
  const otherCost = otherAttempts * perAttempt;
  const afterAcq = paidContribution - welcomeCost - otherCost;
  const infraVat = scenario === "small_company" ? a.monthlyInfraNgn * a.infraForeignShare * a.foreignVatRate : 0;
  const fixed = a.monthlyInfraNgn + infraVat + a.monthlyAccountingNgn;
  const op = afterAcq - fixed;
  const taxed = scenario === "standard";
  const cit = taxed ? Math.max(0, op) * a.citRate : 0;
  const levyBase = devLevyBaseOverrideNgn ?? op;
  const levy = taxed ? Math.max(0, levyBase) * a.devLevyRate : 0;
  return {
    illustrative: true, accounts, payingAccounts: paying, packs: { starter: s, value: v },
    cashReceiptsNgn: cash, outputVatNgn: vat, paymentFeesNgn: fees, revenueExVatNgn: revenueExVat,
    revenueRecognisedNgn: revenueExVat * a.shareOfPurchasedChecksUsedSameMonth,
    outstandingObligationNgn: revenueExVat * (1 - a.shareOfPurchasedChecksUsedSameMonth),
    outstandingPaidChecks: paidChecks * (1 - a.shareOfPurchasedChecksUsedSameMonth),
    outstandingWelcomeChecks: accounts * WELCOME.checks * (1 - a.welcomeUtilization),
    paidContributionNgn: paidContribution, welcomeAttempts, welcomeAiCostNgn: welcomeCost,
    otherUnsuccessfulAttempts: otherAttempts, otherUnsuccessfulAiCostNgn: otherCost,
    contributionAfterAcquisitionNgn: afterAcq,
    infraNgn: a.monthlyInfraNgn, infraNonRecoverableVatNgn: infraVat, accountingNgn: a.monthlyAccountingNgn,
    fixedCostsNgn: fixed, operatingProfitNgn: op, citNgn: cit, devLevyNgn: levy, devLevyBaseNgn: levyBase, afterTaxProfitNgn: op - cit - levy
  };
}

// ---------------------------------------------------------------- commercial readiness
export type ReadinessState = "met" | "not_met" | "insufficient_data" | "needs_payments";
export interface ReadinessItem { key: string; label: string; target: string; value: string; state: ReadinessState; warning?: string; reason?: string }

export interface ReadinessInput {
  /** Settled attempts started after cost instrumentation (the measurement population). Historical sessions excluded. */
  measuredPopulation: number;
  /** Of those, sessions with complete cost data (fully measured or genuinely zero). */
  completeSessions: number;
  /** (partially measured + missing records) ÷ settled post-instrumentation attempts. */
  incompleteShare: number | null;
  avgCostPerAttemptNgn: number | null;
  sevenDayAvgCostNgn: number | null;
  sevenDayCompleteSessions: number;
  sevenDayIncompleteShare: number | null;
  usefulRate: number | null;
  restoredRate: number | null;
  /** Lowest modelled contribution per delivered check across packages, from MEASURED inputs (null if not measurable). */
  minContributionPerCheckNgn: number | null;
  minSessions: number;
  maxIncompleteShare: number;
}

const ngn = (n: number) => `₦${n.toFixed(2)}`;
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

/**
 * Readiness verdicts never rest on incomplete data: a cost target is judged only with enough COMPLETE sessions and with
 * incomplete cost data at or below the tolerance; otherwise it says "Not enough data" (never "Met").
 */
export function readiness(i: ReadinessInput): ReadinessItem[] {
  const T = READINESS_TARGETS;
  const costOk = i.completeSessions >= i.minSessions && (i.incompleteShare ?? 1) <= i.maxIncompleteShare;
  const sevenOk = i.sevenDayCompleteSessions >= Math.min(i.minSessions, 10) && (i.sevenDayIncompleteShare ?? 1) <= i.maxIncompleteShare;
  const ratesOk = i.measuredPopulation >= i.minSessions;
  const why = (ok: boolean, population: number, incomplete: number | null) => (ok ? undefined
    : (incomplete ?? 0) > i.maxIncompleteShare ? `${pct(incomplete ?? 0)} of attempts have incomplete cost data (limit ${pct(i.maxIncompleteShare)})`
    : `${population} of ${i.minSessions} attempts with complete data needed`);
  const item = (key: string, label: string, target: string, value: number | null, fmt: (n: number) => string, ok: (n: number) => boolean, judged: boolean, warn: string, reason?: string): ReadinessItem => {
    if (value === null || !judged) return { key, label, target, value: value === null ? "No data yet" : fmt(value), state: "insufficient_data", ...(reason ? { reason } : {}) };
    const met = ok(value);
    return { key, label, target, value: fmt(value), state: met ? "met" : "not_met", ...(met ? {} : { warning: warn }) };
  };
  return [
    { key: "attempts", label: "Real verification attempts (since cost tracking began)", target: `${T.minAttempts} or more`, value: String(i.measuredPopulation),
      state: i.measuredPopulation >= T.minAttempts ? "met" : "not_met" },
    item("avg_cost", "Average AI cost per attempt", `${ngn(T.maxAvgCostPerAttemptNgn)} or less`, i.avgCostPerAttemptNgn, ngn, (n) => n <= T.maxAvgCostPerAttemptNgn, costOk,
      `Average AI cost per attempt is above the ${ngn(T.maxAvgCostPerAttemptNgn)} target.`, why(costOk, i.completeSessions, i.incompleteShare)),
    item("seven_day_cost", "Seven-day average AI cost", `${ngn(T.max7DayAvgCostNgn)} or less`, i.sevenDayAvgCostNgn, ngn, (n) => n <= T.max7DayAvgCostNgn, sevenOk,
      `The last seven days averaged more than ${ngn(T.max7DayAvgCostNgn)} per attempt — the Value pack fallback rule (₦40) would be triggered for review.`,
      why(sevenOk, i.sevenDayCompleteSessions, i.sevenDayIncompleteShare)),
    item("useful_rate", "Useful result delivery rate", `${pct(T.minUsefulRate)} or more`, i.usefulRate, pct, (n) => n >= T.minUsefulRate, ratesOk,
      `Fewer than ${pct(T.minUsefulRate)} of attempts delivered a useful result.`, ratesOk ? undefined : `${i.measuredPopulation} of ${i.minSessions} attempts needed`),
    item("restored_rate", "Unsuccessful / restored-attempt rate", `${pct(T.maxRestoredRate)} or less`, i.restoredRate, pct, (n) => n <= T.maxRestoredRate, ratesOk,
      `More than ${pct(T.maxRestoredRate)} of attempts ended without a useful result (unsupported, inconclusive or failed).`, ratesOk ? undefined : `${i.measuredPopulation} of ${i.minSessions} attempts needed`),
    item("contribution", "Contribution per delivered paid check (modelled)", `${ngn(T.minContributionPerPaidCheckNgn)} or more`, i.minContributionPerCheckNgn, ngn,
      (n) => n >= T.minContributionPerPaidCheckNgn, costOk && i.minContributionPerCheckNgn !== null,
      `Modelled contribution per delivered check is below ${ngn(T.minContributionPerPaidCheckNgn)} for at least one package.`, why(costOk, i.completeSessions, i.incompleteShare)),
    { key: "payments", label: "Conversion, revenue, retention and outstanding credits", target: "Measured from real payments", value: "Not measurable yet", state: "needs_payments" }
  ];
}
