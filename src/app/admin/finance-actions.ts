"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { Assumptions, effectiveInstant } from "@/lib/finance/assumptions";
import { adminErrorMessage, requireAdmin } from "@/lib/server/admin";
import { asUser, type Tx } from "@/lib/server/db";

/**
 * Phase 40A: the ONLY writes the Cost & profitability page can make — new, immutable versions of the AI rate card, the
 * financial planning assumptions, and confirmed billed amounts. Admins only (server-side requireAdmin + row-level
 * policies), recorded as the signed-in admin, and copied to the Activity Log by database triggers. Nothing here edits or
 * deletes an earlier version, re-prices recorded usage, or changes prices, packages, AI limits, models or verification.
 */

const BACK = "/admin/costs";
const s = (fd: FormData, k: string) => { const v = fd.get(k); return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined; };
const num = (fd: FormData, k: string) => { const v = s(fd, k); return v === undefined ? undefined : Number(v.replace(/[,\s₦]/g, "")); };
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be a date");
const lagosToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());

async function run(fn: (tx: Tx, userId: string) => Promise<string>): Promise<never> {
  const staff = await requireAdmin();
  let msg: string;
  try {
    msg = await asUser(staff.userId, (tx) => fn(tx, staff.userId));
  } catch (e) {
    msg = e instanceof z.ZodError ? `Invalid input: ${e.issues[0]?.path.join(".")} ${e.issues[0]?.message}` : adminErrorMessage(e);
    redirect(`${BACK}?error=${encodeURIComponent(msg)}#assumptions`);
  }
  revalidatePath(BACK);
  redirect(`${BACK}?ok=${encodeURIComponent(msg)}#assumptions`);
}

const PricingInput = z.object({
  provider: z.enum(["gemini"]),
  model: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,79}$/, "is not a valid model id"),
  effectiveDay: day,
  researchedOn: day,
  input: z.number().min(0).max(1000),
  output: z.number().min(0).max(1000),
  cached: z.number().min(0).max(1000).optional(),
  thinking: z.number().min(0).max(1000).optional(),
  sourceUrl: z.string().url().startsWith("https://").max(300),
  sourceNote: z.string().min(3).max(500)
}).refine((p) => p.researchedOn <= lagosToday(), { message: "cannot be in the future", path: ["researchedOn"] });

export async function addPricingVersion(fd: FormData) {
  await run(async (tx, userId) => {
    const p = PricingInput.parse({
      provider: s(fd, "provider"), model: s(fd, "model"), effectiveDay: s(fd, "effective"), researchedOn: s(fd, "researched"), input: num(fd, "input"), output: num(fd, "output"),
      cached: num(fd, "cached"), thinking: num(fd, "thinking"), sourceUrl: s(fd, "source_url"), sourceNote: s(fd, "source_note")
    });
    const at = effectiveInstant(p.effectiveDay);
    // effective_from never earlier than the DATABASE clock (the database refuses backdating; this avoids clock skew).
    await tx`insert into public.ai_pricing_versions (provider, model, effective_from, researched_on, input_usd_per_mtok, output_usd_per_mtok, cached_input_usd_per_mtok,
               thinking_usd_per_mtok, source_url, source_note, created_by)
             values (${p.provider}, ${p.model}, greatest(${at}::timestamptz, now()), ${p.researchedOn}, ${p.input}, ${p.output}, ${p.cached ?? null}, ${p.thinking ?? null}, ${p.sourceUrl}, ${p.sourceNote}, ${userId})`;
    return `New ${p.model} rates saved. They apply to AI requests made from ${p.effectiveDay}; earlier records keep the rates they were costed with.`;
  });
}

const pctField = (fd: FormData, k: string) => { const v = num(fd, k); return v === undefined ? undefined : v / 100; };

export async function addAssumptionVersion(fd: FormData) {
  await run(async (tx, userId) => {
    const head = z.object({ effectiveDay: day, usdNgnRate: z.number().positive().max(99_999), fxSource: z.string().min(3).max(300), fxRateDate: day, notes: z.string().max(500).optional() })
      .parse({ effectiveDay: s(fd, "effective"), usdNgnRate: num(fd, "usd_ngn"), fxSource: s(fd, "fx_source"), fxRateDate: s(fd, "fx_date"), notes: s(fd, "notes") });
    const a = Assumptions.parse({
      outputVatRate: pctField(fd, "output_vat"), foreignVatRate: pctField(fd, "foreign_vat"), citRate: pctField(fd, "cit"), devLevyRate: pctField(fd, "dev_levy"),
      paystackPercent: pctField(fd, "paystack_pct"), paystackFlatNgn: num(fd, "paystack_flat"), paystackFlatWaivedBelowNgn: num(fd, "paystack_waive"),
      paystackCapNgn: num(fd, "paystack_cap"), monthlyInfraNgn: num(fd, "infra"), infraForeignShare: pctField(fd, "infra_foreign"),
      monthlyAccountingNgn: num(fd, "accounting"), confirmedMonthlyExpenditureNgn: num(fd, "confirmed") ?? null,
      illustrativeCostPerAttemptNgn: num(fd, "ill_cost"), illustrativeUsefulRate: pctField(fd, "ill_useful"),
      monthlyNewVerifiedAccounts: num(fd, "accounts"), welcomeUtilization: pctField(fd, "welcome_use"), welcomeDeliveryRate: pctField(fd, "welcome_rate"),
      freeToPaidConversion: pctField(fd, "conversion"), packsPerPayingAccount: num(fd, "packs_per"), starterShare: pctField(fd, "starter_share"),
      otherUnsuccessfulAttemptsPerNewAccount: num(fd, "other_unsuccessful"), shareOfPurchasedChecksUsedSameMonth: pctField(fd, "same_month"),
      minSessionsForMeasured: num(fd, "min_sessions"), maxIncompleteShare: pctField(fd, "max_incomplete")
    });
    const at = effectiveInstant(head.effectiveDay);
    await tx`insert into public.finance_assumption_versions (effective_from, usd_ngn_rate, fx_source, fx_rate_date, assumptions, notes, created_by)
             values (greatest(${at}::timestamptz, now()), ${head.usdNgnRate}, ${head.fxSource}, ${head.fxRateDate}, ${tx.json(a as never)}, ${head.notes ?? null}, ${userId})`;
    return `Assumptions saved (₦${head.usdNgnRate.toLocaleString("en-NG")} per US dollar from ${head.effectiveDay}). Recorded AI costs keep the rate they were costed with.`;
  });
}

export async function addBilledAmount(fd: FormData) {
  await run(async (tx, userId) => {
    const b = z.object({
      provider: z.enum(["gemini"]), start: day, end: day,
      usd: z.number().min(0).max(10_000_000).optional(), ngn: z.number().min(0).max(10_000_000_000).optional(),
      note: z.string().min(3).max(300)
    }).refine((x) => x.usd !== undefined || x.ngn !== undefined, { message: "enter the billed amount in US dollars or naira", path: ["usd"] })
      .refine((x) => x.end >= x.start, { message: "the period must end on or after it starts", path: ["end"] })
      .refine((x) => x.start <= lagosToday(), { message: "the billing period cannot start in the future", path: ["start"] })
      .parse({ provider: s(fd, "provider"), start: s(fd, "start"), end: s(fd, "end"), usd: num(fd, "usd"), ngn: num(fd, "ngn"), note: s(fd, "note") });
    await tx`insert into public.ai_billed_amounts (provider, period_start, period_end, amount_usd, amount_ngn, source_note, created_by)
             values (${b.provider}, ${b.start}, ${b.end}, ${b.usd ?? null}, ${b.ngn ?? null}, ${b.note}, ${userId})`;
    return `Confirmed billed amount recorded for ${b.start} to ${b.end}.`;
  });
}
