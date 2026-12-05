import { z } from "zod";

/**
 * Phase 40A planning assumptions (stored as immutable versions in public.finance_assumption_versions). These are
 * PLANNING inputs from the executive pricing report and its tax addendum — not confirmed tax positions, not invoices.
 * Strict: unknown keys are rejected. Keys, JSON types, ranges and integer fields are mirrored EXACTLY by the database
 * function public.finance_assumptions_valid (migration 14); tests/server/finance-assumptions-sql.test.ts fails if the
 * two diverge, so a version the app accepts is one the database accepts and vice versa.
 */
export const Assumptions = z.strictObject({
  /** Output VAT carved out of the VAT-inclusive package price when P.O.V.A charges VAT (standard scenario). */
  outputVatRate: z.number().min(0).max(0.5),
  /** VAT on foreign AI/cloud bills: a cost while VAT-exempt (small-company scenario), recovered once registered. */
  foreignVatRate: z.number().min(0).max(0.5),
  /** Provisional planning rates only (not confirmed tax positions). */
  citRate: z.number().min(0).max(0.6),
  devLevyRate: z.number().min(0).max(0.2),
  paystackPercent: z.number().min(0).max(0.2),
  paystackFlatNgn: z.number().min(0).max(10_000),
  /** The flat fee is waived for transactions below this amount (Paystack local cards). */
  paystackFlatWaivedBelowNgn: z.number().min(0).max(1_000_000),
  paystackCapNgn: z.number().min(0).max(1_000_000),
  /** PROJECTED commercial operating expense: hosting, email, domain (executive report: about ₦120k base, ₦150k adverse). */
  monthlyInfraNgn: z.number().min(0).max(1_000_000_000),
  /** Share of that infrastructure billed by foreign providers (Vercel, Supabase…): non-recoverable VAT applies while exempt. */
  infraForeignShare: z.number().min(0).max(1),
  /** PROJECTED accountant/compliance cost (tax addendum: ₦300k–₦600k a year). */
  monthlyAccountingNgn: z.number().min(0).max(1_000_000_000),
  /** EXISTING confirmed monthly spend from real bills, if the founder has entered it. Informational; not used in projections. */
  confirmedMonthlyExpenditureNgn: z.number().min(0).max(1_000_000_000).nullable(),
  /** Used ONLY while too little complete measured data exists; always labelled "illustrative" on screen. */
  illustrativeCostPerAttemptNgn: z.number().min(0).max(100_000),
  /** Share of non-abandoned attempts that deliver a useful result (abandoned attempts are modelled separately). */
  illustrativeUsefulRate: z.number().min(0.01).max(1),
  // ---- planning volumes and behaviour (assumptions, never measured sales)
  monthlyNewVerifiedAccounts: z.number().int().min(0).max(100_000_000),
  /** Share of the two free welcome checks that end up delivered. */
  welcomeUtilization: z.number().min(0).max(1),
  /** Share of welcome attempts that deliver a useful result (each failed attempt is restored, at most 4 per account). */
  welcomeDeliveryRate: z.number().min(0.01).max(1),
  /** Share of new verified accounts that buy at least one pack in the month. */
  freeToPaidConversion: z.number().min(0).max(1),
  /**
   * Packs bought per paying account over its lifetime, attributed to the month it joined (a steady-state cohort view:
   * equal to a month's purchases from all cohorts when volumes are stable). Executive report: 3 packs a year per payer.
   */
  packsPerPayingAccount: z.number().min(0).max(100),
  /** Share of packs that are Starter (the rest Value). */
  starterShare: z.number().min(0).max(1),
  /** Attempts per new account not covered by welcome or paid checks (abandoned, never signed in). */
  otherUnsuccessfulAttemptsPerNewAccount: z.number().min(0).max(100),
  /** Share of purchased checks delivered in the month of purchase; the rest is an outstanding service obligation. */
  shareOfPurchasedChecksUsedSameMonth: z.number().min(0).max(1),
  /** Minimum complete, settled, post-instrumentation attempts before measured figures replace illustrative ones. */
  minSessionsForMeasured: z.number().int().min(1).max(100_000),
  /** Above this share of incomplete cost data, measured cost figures are not used for readiness or modelling. */
  maxIncompleteShare: z.number().min(0).max(0.5)
});
export type Assumptions = z.infer<typeof Assumptions>;

export interface AssumptionVersion {
  id: string;
  effectiveFrom: Date;
  usdNgnRate: number;
  fxSource: string;
  fxRateDate: string;
  assumptions: Assumptions;
  notes: string | null;
  createdBy: string | null;
  createdAt: Date;
}

/** Approved welcome offer: two free checks, consumed only when a result is delivered, at most four restored attempts. */
export const WELCOME = { checks: 2, maxRestoredAttempts: 4 } as const;

/** Approved packages (founder-approved strategy). Modelled only — no payments, credits or paywalls exist. */
export const PACKAGES = [
  { key: "starter", name: "Starter", priceNgn: 300, checks: 3 },
  { key: "value", name: "Value", priceNgn: 1000, checks: 12, marketing: "Pay for 10. Get 2 extra." }
] as const;
export type PackageDef = (typeof PACKAGES)[number];

/** Provisional commercial-readiness targets from the executive report (business targets, not industry standards). */
export const READINESS_TARGETS = {
  minAttempts: 300,
  maxAvgCostPerAttemptNgn: 30,
  max7DayAvgCostNgn: 40,
  minUsefulRate: 0.7,
  maxRestoredRate: 0.3,
  minContributionPerPaidCheckNgn: 30
} as const;

/** Two planning scenarios from the Nigerian taxation addendum. Thresholds are NOT encoded: which applies is a choice. */
export type TaxScenario = "small_company" | "standard";
export const TAX_SCENARIOS: Record<TaxScenario, { label: string; note: string }> = {
  small_company: {
    label: "Qualifying small-company relief",
    note: "0% company income tax, no development levy, no output VAT charged; VAT on foreign AI/cloud bills is a cost. Eligibility (turnover threshold, professional-services exclusion) is unconfirmed — ask a Nigerian accountant."
  },
  standard: {
    label: "Standard business taxation",
    note: "Output VAT carved out of the VAT-inclusive price, foreign-service VAT recovered as input VAT, company income tax and development levy on profit. The levy's assessable-profit base may differ from the income-tax base — confirm with a tax adviser."
  }
};

/** A Lagos calendar date → the instant a new version takes effect (never before now: rates can't be backdated). */
export function effectiveInstant(d: string, now = new Date()): Date {
  const start = new Date(`${d}T00:00:00+01:00`);
  return start < now ? now : start;
}
