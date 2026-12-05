import Link from "next/link";
import { PendingButton } from "@/app/admin/PendingButton";
import { requireAdmin } from "@/lib/server/admin";
import { overviewRange, RANGE_OPTIONS, type OverviewRange } from "@/lib/admin/presentation";
import { PACKAGES, READINESS_TARGETS, TAX_SCENARIOS, WELCOME, type TaxScenario } from "@/lib/finance/assumptions";
import { ABANDON_AFTER_HOURS, MEASUREMENT_LABEL, OUTCOME_LABEL, type Measurement, type SessionOutcome } from "@/lib/finance/metrics";
import type { ReadinessState } from "@/lib/finance/model";
import { loadCostDashboard, type CostDashboard, type Granularity } from "@/lib/server/cost-analytics";
import { addAssumptionVersion, addBilledAmount, addPricingVersion } from "../../finance-actions";
import { EmptyState, PageHeader, Section, StatusBadge, TechnicalDetails } from "../../components";
import { Flash } from "../../Flash";
import admin from "../../admin.module.css";
import styles from "./costs.module.css";

export const dynamic = "force-dynamic";

/**
 * Phase 40A — Cost & profitability (admins only). Private AI cost analytics and financial monitoring.
 * Reads recorded usage; never sends an AI request, calls an exchange-rate service or changes any product setting.
 * Figures are ESTIMATES of paid-tier API cost unless shown under "Confirmed billed amounts".
 */
type SP = Promise<{ ok?: string; error?: string; range?: string; from?: string; to?: string; g?: string; tax?: string }>;

const GRANULARITY: { key: Granularity; label: string }[] = [{ key: "day", label: "Daily" }, { key: "week", label: "Weekly" }, { key: "month", label: "Monthly" }];
const ANOMALY_LABEL: Record<string, string> = { high_tokens: "very high token count", high_cost: "high cost for one request", inconsistent_counts: "token counts that do not add up" };
const CATEGORY_LABEL: Record<string, string> = {
  consumer_frame: "Consumer image analysis", consumer_verify: "Consumer final verification",
  admin_extract: "Admin reference extraction", admin_probe: "Admin connection test"
};

// ---------------------------------------------------------------- formatting
const nf = (dp: number) => new Intl.NumberFormat("en-NG", { minimumFractionDigits: dp, maximumFractionDigits: dp });
const ngn = (n: number | null | undefined, dp = 2) => (n === null || n === undefined || !Number.isFinite(n) ? "—" : `${n < 0 ? "−" : ""}₦${nf(dp).format(Math.abs(n))}`);
const usd = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `US$${n < 0.01 && n > 0 ? n.toFixed(6) : nf(4).format(n)}`);
const pct = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `${(n * 100).toFixed(1)}%`);
const int = (n: number) => nf(0).format(n);
const rate = (n: number | null) => (n === null ? "—" : `US$${n.toFixed(n < 0.1 ? 3 : 2)}`);
const dayFmt = (d: Date | string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Lagos" }).format(typeof d === "string" ? new Date(`${d}T12:00:00+01:00`) : d);

function Delta({ now, before, betterWhenLower = false, kind = "num" }: { now: number | null; before: number | null; betterWhenLower?: boolean; kind?: "num" | "pct" }) {
  if (now === null || before === null) return <span className={styles.kpiSub}>No comparison data</span>;
  if (kind === "pct") {
    const d = (now - before) * 100;
    if (Math.abs(d) < 0.05) return <span className={styles.kpiSub}>Same as previous period</span>;
    const good = betterWhenLower ? d < 0 : d > 0;
    return <span className={`${styles.kpiSub} ${good ? styles.down : styles.up}`}>{d > 0 ? "▲" : "▼"} {Math.abs(d).toFixed(1)} pts vs previous period</span>;
  }
  if (before === 0) return <span className={styles.kpiSub}>{now === 0 ? "Same as previous period" : "None in previous period"}</span>;
  const d = (now - before) / before;
  if (Math.abs(d) < 0.0005) return <span className={styles.kpiSub}>Same as previous period</span>;
  const good = betterWhenLower ? d < 0 : d > 0;
  return <span className={`${styles.kpiSub} ${good ? styles.down : styles.up}`}>{d > 0 ? "▲" : "▼"} {Math.abs(d * 100).toFixed(1)}% vs previous period</span>;
}

function Kpi({ label, value, sub, testId }: { label: string; value: string; sub: React.ReactNode; testId: string }) {
  return (
    <div className={styles.kpi} data-testid={testId}>
      <span className={styles.kpiValue}>{value}</span>
      <span className={styles.kpiLabel}>{label}</span>
      {sub}
    </div>
  );
}

// ---------------------------------------------------------------- page
export default async function CostsPage({ searchParams }: { searchParams: SP }) {
  const staff = await requireAdmin();
  const sp = await searchParams;
  const range = overviewRange({ range: sp.range ?? "monthly", from: sp.from, to: sp.to });
  const granularity: Granularity = GRANULARITY.some((g) => g.key === sp.g) ? (sp.g as Granularity) : "day";
  const scenario: TaxScenario = sp.tax === "standard" ? "standard" : "small_company";
  let d: CostDashboard;
  try {
    d = await loadCostDashboard(staff.userId, { fromDay: range.from, toDay: range.to, granularity, scenario });
  } catch {
    return (
      <>
        <PageHeader title="Cost & profitability" />
        <EmptyState title="Cost analytics aren't available yet." testId="costs-unavailable">
          The cost analytics tables haven't been set up in this database (migration 20261203000014). Verification is not affected.
        </EmptyState>
      </>
    );
  }
  const q = (over: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const merged = { range: sp.range, from: sp.from, to: sp.to, g: sp.g, tax: sp.tax, ...over };
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    const s = p.toString();
    return s ? `/admin/costs?${s}` : "/admin/costs";
  };
  const c = d.current, pr = d.prior;
  const totalNgn = d.categories.reduce((a, r) => a + r.estimatedNgn, 0);
  const totalSent = d.categories.reduce((a, r) => a + r.sent, 0);
  const unpricedSent = d.categories.reduce((a, r) => a + r.unpricedSent, 0);
  const warnings = d.readiness.filter((r) => r.warning);

  return (
    <>
      <PageHeader title="Cost & profitability" intro="Private AI cost analytics and pricing sustainability. Admins only." />
      <Flash sp={sp} />
      <div className={styles.stack}>
        <p className={`${styles.banner} ${styles.bannerInfo}`} data-testid="estimate-notice">
          Costs on this page are <strong>estimates</strong> of what Gemini would charge on its paid tier, calculated from the token counts Google reports for each request.
          They are not invoices. While P.O.V.A uses Google&rsquo;s free tier the amount actually billed may be ₦0 — that allowance is not assumed to continue. Confirmed bills appear only under &ldquo;Confirmed billed amounts&rdquo;.
        </p>
        <GovernanceBanner d={d} />
        {d.assumptionsProblem && (
          <p className={`${styles.banner} ${styles.bannerWarn}`} role="alert" data-testid="assumptions-problem">
            {d.assumptionsProblem} Package, tax and monthly planning figures are withheld until a valid version is saved below.
          </p>
        )}
        <RecordingBanner d={d} />
        {warnings.length > 0 && (
          <div className={`${styles.banner} ${styles.bannerWarn}`} role="alert" data-testid="founder-warnings">
            <strong>Founder warning{warnings.length > 1 ? "s" : ""}:</strong>
            <ul style={{ margin: "4px 0 0 18px" }}>{warnings.map((w) => <li key={w.key}>{w.warning}</li>)}</ul>
            <span>Nothing changes automatically: prices, packages, AI limits, models and verification stay as they are.</span>
          </div>
        )}

        <div className={styles.controls} data-testid="cost-controls">
          <RangeFilter range={range} q={q} />
          <nav className={admin.segmented} aria-label="Trend granularity">
            {GRANULARITY.map((g) => <Link key={g.key} href={q({ g: g.key })} className={admin.segment} aria-current={granularity === g.key ? "page" : undefined} data-testid={`granularity-${g.key}`}>{g.label}</Link>)}
          </nav>
        </div>
        <p className={admin.rangeLabel}>Compared with the previous {d.period.days} {d.period.days === 1 ? "day" : "days"} ({dayFmt(d.previous.fromDay)} – {dayFmt(d.previous.toDay)}).</p>

        {/* A. Overview */}
        <Section title="Overview" testId="cost-overview" intro="Verification attempts are counted in the period they started; AI spending in the period each request was made.">
          <div className={styles.kpis}>
            <Kpi testId="kpi-requests" label="Total AI requests" value={int(totalSent)} sub={<Delta now={totalSent} before={d.priorTotals.requests} betterWhenLower />} />
            <Kpi testId="kpi-attempts" label="Verification attempts" value={int(c.attempts)} sub={<Delta now={c.attempts} before={pr.attempts} />} />
            <Kpi testId="kpi-useful" label="Useful results delivered" value={int(c.useful)} sub={<Delta now={c.useful} before={pr.useful} />} />
            <Kpi testId="kpi-useful-rate" label="Useful result delivery rate" value={pct(c.usefulRate)} sub={<Delta now={c.usefulRate} before={pr.usefulRate} kind="pct" />} />
            <Kpi testId="kpi-avg-cost" label="Average cost per attempt" value={ngn(c.avgCostNgn)} sub={<Delta now={c.avgCostNgn} before={pr.avgCostNgn} betterWhenLower />} />
            <Kpi testId="kpi-cost-per-result" label="Cost per delivered result" value={c.costPerUsefulIsLowerBound && c.costPerUsefulNgn !== null ? `≥ ${ngn(c.costPerUsefulNgn)}` : ngn(c.costPerUsefulNgn)}
              sub={<span className={styles.kpiSub}>{c.costPerUsefulIsLowerBound ? "At least — some costs unknown" : "Includes unsuccessful attempts"}</span>} />
            <Kpi testId="kpi-total" label="Total estimated AI expenditure" value={ngn(totalNgn)} sub={<Delta now={totalNgn} before={d.priorTotals.estimatedNgn} betterWhenLower />} />
            <Kpi testId="kpi-missing" label="Attempts with incomplete cost data" value={pct(c.incompleteShare)} sub={<span className={styles.kpiSub}>{unpricedSent} request(s) without a cost · {c.byMeasurement.recording_gap} with missing records · {c.byMeasurement.unavailable} unavailable</span>} />
          </div>
          {c.historical > 0 && (
            <p className={admin.muted} style={{ marginTop: 8 }} data-testid="historical-note">
              {int(c.historical)} attempt(s) in this period started before cost tracking began{d.reconciliation.instrumentedFrom ? ` (${dayFmt(d.reconciliation.instrumentedFrom)})` : ""}. They are not measured and are excluded from every figure above.
            </p>
          )}
          {c.attempts === 0 && totalSent === 0 && <EmptyState title="No recorded AI activity in this period." testId="cost-empty">Try a longer range. Recording started with this release; earlier requests have no cost records.</EmptyState>}
        </Section>

        {/* B. Usage breakdown */}
        <Section title="AI usage breakdown" testId="usage-breakdown" intro="Requests sent to Gemini, by purpose. Refused requests never reached Gemini and are never billable. Token totals include only counts Google reported.">
          <div className={styles.tableWrap}>
            <table className={styles.table} data-testid="usage-table">
              <thead><tr>
                <th>Request type</th><th className={styles.num}>Sent</th><th className={styles.num}>Retries</th><th className={styles.num}>Failed</th>
                <th className={styles.num}>Refused (not sent)</th><th className={styles.num}>Input tokens</th><th className={styles.num}>Output tokens</th>
                <th className={styles.num}>Thinking tokens</th><th className={styles.num}>Cached tokens</th><th className={styles.num}>No cost data</th><th className={styles.num}>Estimated cost</th>
              </tr></thead>
              <tbody>
                {["consumer_frame", "consumer_verify", "admin_extract", "admin_probe"].map((k) => {
                  const r = d.categories.find((x) => x.category === k);
                  if (!r && k === "admin_probe") return null;
                  return (
                    <tr key={k} data-testid={`usage-${k}`}>
                      <td>{CATEGORY_LABEL[k]}</td>
                      <td className={styles.num}>{int(r?.sent ?? 0)}</td><td className={styles.num}>{int(r?.retries ?? 0)}</td><td className={styles.num}>{int(r?.failedSent ?? 0)}</td>
                      <td className={styles.num}>{int(r?.refused ?? 0)}</td><td className={styles.num}>{int(r?.promptTokens ?? 0)}</td><td className={styles.num}>{int(r?.outputTokens ?? 0)}</td>
                      <td className={styles.num}>{int(r?.thinkingTokens ?? 0)}</td><td className={styles.num}>{int(r?.cachedTokens ?? 0)}</td><td className={styles.num}>{int(r?.unpricedSent ?? 0)}</td>
                      <td className={styles.num}>{ngn(r?.estimatedNgn ?? 0)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot><tr>
                <td>All requests</td><td className={styles.num}>{int(totalSent)}</td>
                <td className={styles.num}>{int(d.categories.reduce((a, r) => a + r.retries, 0))}</td>
                <td className={styles.num} data-testid="usage-failed-total">{int(d.categories.reduce((a, r) => a + r.failedSent, 0))}</td>
                <td className={styles.num}>{int(d.categories.reduce((a, r) => a + r.refused, 0))}</td>
                <td className={styles.num}>{int(d.categories.reduce((a, r) => a + r.promptTokens, 0))}</td>
                <td className={styles.num}>{int(d.categories.reduce((a, r) => a + r.outputTokens, 0))}</td>
                <td className={styles.num}>{int(d.categories.reduce((a, r) => a + r.thinkingTokens, 0))}</td>
                <td className={styles.num}>{int(d.categories.reduce((a, r) => a + r.cachedTokens, 0))}</td>
                <td className={styles.num}>{int(unpricedSent)}</td><td className={styles.num}>{ngn(totalNgn)}</td>
              </tr></tfoot>
            </table>
          </div>
          <p className={admin.muted} style={{ marginTop: 8 }}>
            Failed = sent but no usable answer (provider error, timeout, unreadable output); Google may still bill tokens it reports for these.
            Locally rejected photos and repeated identical photos (whose earlier reading is reused) make no request and are not listed.
          </p>
        </Section>

        {/* C. Trends */}
        <Section title="Cost trends" testId="cost-trends" intro={`Estimated AI expenditure per ${granularity === "day" ? "day" : granularity === "week" ? "week (Monday start)" : "month"}, Lagos time.`}>
          <TrendChart d={d} />
        </Section>

        {/* D. Outcomes */}
        <Section title="Verification outcomes" testId="verification-outcomes" intro="Every attempt's AI spending, grouped by how it ended. Spending on unsuccessful attempts is part of the cost of delivering useful results.">
          <div className={styles.twoCol}>
            <div className={styles.tableWrap}>
              <table className={styles.table} data-testid="outcomes-table">
                <thead><tr><th>Outcome</th><th className={styles.num}>Attempts</th><th className={styles.num}>Share</th><th className={styles.num}>Est. AI cost</th><th className={styles.num}>Per attempt</th></tr></thead>
                <tbody>
                  {(["useful", "unsupported", "inconclusive", "system_failure", "abandoned", "in_progress"] as SessionOutcome[]).map((o) => {
                    const r = c.byOutcome[o];
                    return (
                      <tr key={o} data-testid={`outcome-${o}`}>
                        <td>{OUTCOME_LABEL[o]}</td><td className={styles.num}>{int(r.sessions)}</td>
                        <td className={styles.num}>{pct(c.attempts ? r.sessions / c.attempts : null)}</td>
                        <td className={styles.num}>{ngn(r.costNgn)}</td><td className={styles.num}>{ngn(r.sessions ? r.costNgn / r.sessions : null)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <dl className={admin.facts} data-testid="session-metrics">
              <div><dt>Requests per attempt</dt><dd>{c.requestsPerSession === null ? "—" : c.requestsPerSession.toFixed(2)}</dd></div>
              <div><dt>Median attempt cost</dt><dd>{ngn(c.medianCostNgn)}</dd></div>
              <div><dt>95th percentile</dt><dd>{ngn(c.p95CostNgn)}</dd></div>
              <div><dt>Highest attempt cost</dt><dd>{ngn(c.maxCostNgn)}</dd></div>
              <div><dt>Cost of unsuccessful attempts</dt><dd>{ngn(c.unsuccessfulCostNgn)}</dd></div>
              <div><dt>Catalogue match rate</dt><dd>{pct(c.catalogueMatchRate)}</dd></div>
              <div><dt>Unsuccessful / restored rate</dt><dd>{pct(c.restoredRate)}</dd></div>
              <div><dt>Settled attempts with complete cost data</dt><dd>{int(c.completeCostSessions)} of {int(c.settled)}</dd></div>
            </dl>
          </div>
          <MeasurementTable d={d} />
          <MetricDefinitions />
        </Section>

        <Section title="Recording health" testId="recording-health" intro="Checks usage records against the AI request counters the usage guard keeps in the database, across every server instance and restart.">
          <RecordingHealth d={d} />
        </Section>

        {/* E. Pricing & FX */}
        <Section title="Model pricing and exchange rate" testId="pricing-fx">
          <PricingPanel d={d} />
        </Section>

        {/* F. Sustainability */}
        <Section title="Pricing sustainability" testId="sustainability"
          intro="The approved packages, modelled per package. Modelling only: there are no payments, credits or paywalls, and nothing here changes a price or package.">
          {d.assumptionsProblem ? <EmptyState title="Withheld: no valid planning assumptions in force." testId="sustainability-withheld">See the warning at the top of the page.</EmptyState> : <Sustainability d={d} q={q} />}
        </Section>

        {/* Tax planning */}
        <Section title="Nigerian tax planning" testId="tax-planning" intro={TAX_SCENARIOS[d.scenario].note}>
          {d.assumptionsProblem ? <EmptyState title="Withheld: no valid planning assumptions in force." testId="tax-withheld">See the warning at the top of the page.</EmptyState> : <TaxPlan d={d} />}
        </Section>

        {/* Readiness */}
        <Section title="Commercial readiness" testId="readiness" intro="Provisional business targets from the executive pricing report — not industry standards. Based on all recorded attempts.">
          <Readiness d={d} />
        </Section>

        <section className={admin.panel} id="assumptions" aria-label="Change rates and assumptions" data-testid="assumption-forms">
          <h2 className={admin.h2}>Change rates and assumptions</h2>
          <p className={admin.muted}>Each change is saved as a new version, recorded in the Activity Log under your name, and applies from its effective date. Earlier cost records keep the rates they were calculated with.</p>
          <AssumptionForms d={d} />
        </section>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- pieces
function RangeFilter({ range, q }: { range: OverviewRange; q: (o: Record<string, string | undefined>) => string }) {
  return (
    <div className={admin.rangeBar} data-testid="cost-range">
      <nav className={admin.segmented} aria-label="Reporting period">
        {RANGE_OPTIONS.map((o) => (
          <Link key={o.key} href={q({ range: o.key, from: undefined, to: undefined })} className={admin.segment} aria-current={range.key === o.key ? "page" : undefined} data-testid={`cost-range-${o.key}`}>
            {o.key === "daily" ? "Today" : o.key === "weekly" ? "7 days" : o.key === "monthly" ? "30 days" : "Custom"}
          </Link>
        ))}
      </nav>
      {range.key === "custom" && (
        <form method="get" action="/admin/costs" className={admin.rangeCustom}>
          <input type="hidden" name="range" value="custom" />
          <label className={admin.rangeField}>From<input type="date" name="from" defaultValue={range.from} className={admin.input} required /></label>
          <label className={admin.rangeField}>To<input type="date" name="to" defaultValue={range.to} className={admin.input} required /></label>
          <PendingButton className={admin.btnGhost}>Apply</PendingButton>
        </form>
      )}
      <p className={admin.rangeLabel} aria-live="polite" data-testid="cost-range-label">Showing {range.label}</p>
      {range.error && <p className={admin.warnText} role="alert">{range.error} Showing the last 7 days instead.</p>}
    </div>
  );
}

function TrendChart({ d }: { d: CostDashboard }) {
  const t = d.trend;
  const max = Math.max(0, ...t.map((b) => b.consumerNgn + b.adminNgn));
  const top = max > 0 ? niceCeil(max) : 1;
  const label = (k: string) => (d.granularity === "month" ? new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${k}T00:00:00Z`))
    : new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${k}T00:00:00Z`)));
  return (
    <div className={styles.chart} data-testid="trend-chart">
      <div className={styles.legend}>
        <span className={styles.label}><span className={styles.swatch} style={{ background: "var(--s1)" }} />Consumer verification</span>
        <span className={styles.label}><span className={styles.swatch} style={{ background: "var(--s2)" }} />Admin reference extraction</span>
      </div>
      <div className={styles.plot}>
        <div className={styles.yaxis} aria-hidden><span>{ngn(top, top < 10 ? 2 : 0)}</span><span>{ngn(top / 2, top < 10 ? 2 : 0)}</span><span>₦0</span></div>
        <div className={styles.bars} role="img" aria-label={`Estimated AI cost per ${d.granularity}; table view below`}>
          {max === 0 && <span className={styles.empty}>No estimated AI cost in this period</span>}
          {t.map((b) => {
            const h1 = (b.consumerNgn / top) * 100, h2 = (b.adminNgn / top) * 100;
            return (
              <div key={b.bucket} className={styles.col} tabIndex={0} data-testid="trend-bar">
                <span className={styles.tip}>
                  <strong>{label(b.bucket)}</strong><br />
                  Consumer {ngn(b.consumerNgn)} · Admin {ngn(b.adminNgn)}<br />
                  {int(b.requests)} requests · {int(b.attempts)} attempts · {int(b.useful)} useful
                  {b.attempts > 0 ? <><br />{ngn(b.consumerNgn / b.attempts)} per attempt</> : null}
                </span>
                {h2 > 0 && <div className={styles.seg2} style={{ height: `${h2}%` }} />}
                {h1 > 0 && <div className={styles.seg1} style={{ height: `${h1}%` }} />}
              </div>
            );
          })}
        </div>
      </div>
      {t.length > 0 && (
        <div className={styles.xaxis} aria-hidden>
          {[t[0], t.length > 2 ? t[Math.floor(t.length / 2)] : undefined, t.length > 1 ? t[t.length - 1] : undefined].map((b, i) => (b ? <span key={i}>{label(b.bucket)}</span> : null))}
        </div>
      )}
      <TechnicalDetails summary="Table view">
        <div className={styles.tableWrap}>
          <table className={styles.table} data-testid="trend-table">
            <thead><tr><th>Period</th><th className={styles.num}>Consumer</th><th className={styles.num}>Admin</th><th className={styles.num}>Requests</th><th className={styles.num}>Attempts</th><th className={styles.num}>Useful</th><th className={styles.num}>Cost per attempt</th></tr></thead>
            <tbody>{t.map((b) => (
              <tr key={b.bucket}><td>{label(b.bucket)}</td><td className={styles.num}>{ngn(b.consumerNgn)}</td><td className={styles.num}>{ngn(b.adminNgn)}</td>
                <td className={styles.num}>{int(b.requests)}</td><td className={styles.num}>{int(b.attempts)}</td><td className={styles.num}>{int(b.useful)}</td>
                <td className={styles.num}>{b.attempts ? ngn(b.consumerNgn / b.attempts) : "—"}</td></tr>
            ))}</tbody>
          </table>
        </div>
      </TechnicalDetails>
    </div>
  );
}

function niceCeil(n: number) {
  const p = 10 ** Math.floor(Math.log10(n));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= n) return m * p;
  return 10 * p;
}

function MetricDefinitions() {
  return (
    <TechnicalDetails summary="How these metrics are defined">
      <ul className={admin.muted} style={{ margin: 0, paddingLeft: 18 }} data-testid="metric-definitions">
        <li><strong>Verification attempt</strong>: one consumer scan session in which a photo was submitted (or that reached a result). Not the same as a Gemini request — one attempt usually makes several.</li>
        <li><strong>Useful result delivered</strong>: a result other than &ldquo;unable to verify&rdquo;. A completed session is not necessarily useful.</li>
        <li><strong>Unsupported product</strong>: unable to verify because the product isn&rsquo;t in the trusted catalogue. <strong>Inconclusive</strong>: unable to verify for any other reason (unclear photos, variant not confirmed).</li>
        <li><strong>System failure</strong>: the session failed, or was left without a result after its last AI request failed or was refused. <strong>Abandoned</strong>: left without a result for {ABANDON_AFTER_HOURS} hours with no failure. <strong>In progress</strong>: younger than that.</li>
        <li><strong>Useful result delivery rate</strong> = useful ÷ settled attempts (in-progress excluded, abandoned included). <strong>Unsuccessful / restored rate</strong> = (unsupported + inconclusive + system failures) ÷ settled attempts — the attempts that would not use up a paid check.</li>
        <li><strong>Measured population</strong>: attempts started after cost tracking began. Earlier attempts are counted separately and never averaged.</li>
        <li><strong>Complete cost data</strong>: the database request counter for the attempt equals its usage records and every record has a naira cost (fully measured), or the counter shows no provider request at all (genuinely ₦0). A missing record, a missing token count or a missing exchange rate is never treated as ₦0.</li>
        <li><strong>Average / median / 95th percentile / highest cost</strong>: over settled attempts with complete cost data.</li>
        <li><strong>Cost per delivered result</strong> = known AI cost of settled attempts (unsuccessful ones included) ÷ useful results; shown as &ldquo;at least&rdquo; when any cost is unknown. Admin extraction is excluded (shown separately).</li>
        <li><strong>Catalogue match rate</strong> = attempts with a result whose product was matched to a catalogue variant ÷ attempts with a result.</li>
        <li><strong>Incomplete cost data</strong>: settled attempts that are partially measured or have missing usage records, ÷ settled attempts. Above the tolerance (default 5%), measured costs are not used for modelling or readiness.</li>
        <li><strong>Estimated cost</strong> = reported tokens × the paid-tier rate card in force when the request was made × the exchange rate then in force, before VAT. Thinking tokens are billed at the output rate; cached prompt tokens at the cache rate and never twice.</li>
      </ul>
    </TechnicalDetails>
  );
}

function PricingPanel({ d }: { d: CostDashboard }) {
  const inForce = d.pricing.filter((p) => p.inForce);
  const a = d.activeAssumptions;
  return (
    <>
      <dl className={admin.facts} data-testid="active-rates">
        <div><dt>Model in use</dt><dd><strong>{d.activeModel.model ?? "Not configured"}</strong> ({d.activeModel.provider})</dd></div>
        <div><dt>Models in this period</dt><dd>{d.modelsInPeriod.length ? d.modelsInPeriod.join(", ") : "None"}</dd></div>
        <div><dt>Exchange rate</dt><dd>{a ? `₦${nf(2).format(a.usdNgnRate)} per US dollar` : "Not set"}</dd></div>
        <div><dt>Rate date and source</dt><dd>{a ? `${dayFmt(a.fxRateDate)} — ${a.fxSource}` : "—"}</dd></div>
      </dl>
      {!inForce.some((p) => p.provider === d.activeModel.provider && p.model === d.activeModel.model) && d.activeModel.provider !== "dev" && (
        <p className={`${styles.banner} ${styles.bannerWarn}`} style={{ marginTop: 12 }} data-testid="no-rate-card">No rate card is in force for the model in use, so its requests are recorded as &ldquo;no cost data&rdquo;. Add one below.</p>
      )}
      <div className={styles.tableWrap} style={{ marginTop: 12 }}>
        <table className={styles.table} data-testid="pricing-table">
          <thead><tr><th>Model</th><th>Effective from</th><th>Rates checked</th><th className={styles.num}>Input / 1M</th><th className={styles.num}>Output / 1M</th><th className={styles.num}>Thinking / 1M</th><th className={styles.num}>Cached / 1M</th><th>Source</th><th>Status</th></tr></thead>
          <tbody>{d.pricing.map((p) => (
            <tr key={p.id}>
              <td>{p.model}</td><td>{dayFmt(p.effectiveFrom)}</td><td>{dayFmt(p.researchedOn)}</td>
              <td className={styles.num}>{rate(p.inputUsdPerM)}</td><td className={styles.num}>{rate(p.outputUsdPerM)}</td>
              <td className={styles.num}>{p.thinkingUsdPerM === null ? "As output" : rate(p.thinkingUsdPerM)}</td>
              <td className={styles.num}>{p.cachedInputUsdPerM === null ? "As input" : rate(p.cachedInputUsdPerM)}</td>
              <td><a className={admin.textLink} href={p.sourceUrl} target="_blank" rel="noreferrer">Source</a><br /><span className={admin.muted}>{p.sourceNote}</span></td>
              <td>{p.inForce ? <StatusBadge label="In force" tone="good" /> : p.effectiveFrom > d.generatedAt ? <StatusBadge label="Scheduled" tone="info" /> : <StatusBadge label="Superseded" tone="neutral" />}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <h3 className={admin.h2} style={{ marginTop: 16, fontSize: 15 }}>Confirmed billed amounts</h3>
      {d.billed.length === 0
        ? <p className={admin.muted} data-testid="billed-empty">None recorded. Every figure on this page is an estimate until a bill from Google is recorded here.</p>
        : (
          <div className={styles.tableWrap}>
            <table className={styles.table} data-testid="billed-table">
              <thead><tr><th>Period</th><th className={styles.num}>Billed (US$)</th><th className={styles.num}>Billed (₦)</th><th className={styles.num}>Estimated for the same period</th><th>Source</th></tr></thead>
              <tbody>{d.billed.map((b) => (
                <tr key={b.id}><td>{dayFmt(b.periodStart)} – {dayFmt(b.periodEnd)}</td><td className={styles.num}>{usd(b.amountUsd)}</td><td className={styles.num}>{ngn(b.amountNgn)}</td>
                  <td className={styles.num}>Use a matching custom range above</td><td>{b.sourceNote}</td></tr>
              ))}</tbody>
            </table>
          </div>
        )}
    </>
  );
}

function Sustainability({ d, q }: { d: CostDashboard; q: (o: Record<string, string | undefined>) => string }) {
  const b = d.basis;
  const rows: { label: string; get: (p: CostDashboard["packages"][number]) => string; testId?: string }[] = [
    { label: "Gross package price (VAT inclusive)", get: (p) => ngn(p.grossNgn, 0) },
    { label: "Estimated payment processing fee", get: (p) => ngn(p.paymentFeeNgn) },
    { label: "Output VAT within the price", get: (p) => ngn(p.outputVatNgn) },
    { label: "Estimated net receipts", get: (p) => ngn(p.netReceiptsNgn) },
    { label: "Attempts per delivered check", get: (p) => p.attemptsPerDeliveredCheck.toFixed(2) },
    { label: d.scenario === "small_company" ? "AI cost per attempt (incl. non-recoverable VAT)" : "AI cost per attempt (VAT recovered)", get: (p) => ngn(p.aiCostPerAttemptNgn) },
    { label: "Expected verification expenditure", get: (p) => ngn(p.expectedAiSpendNgn) },
    { label: "Estimated contribution per package", get: (p) => ngn(p.contributionNgn), testId: "contribution-package" },
    { label: "Contribution per delivered check", get: (p) => ngn(p.contributionPerCheckNgn), testId: "contribution-check" },
    { label: "Contribution margin (of revenue ex-VAT)", get: (p) => pct(p.contributionMargin) },
    { label: "Break-even AI cost per attempt (ex-VAT)", get: (p) => ngn(p.breakEvenCostPerAttemptNgn), testId: "break-even" }
  ];
  const below = d.packages.filter((p) => p.contributionPerCheckNgn < READINESS_TARGETS.minContributionPerPaidCheckNgn);
  return (
    <>
      <div className={styles.controls} style={{ marginBottom: 12 }}>
        <nav className={admin.segmented} aria-label="Tax scenario">
          <Link href={q({ tax: undefined })} className={admin.segment} aria-current={d.scenario === "small_company" ? "page" : undefined} data-testid="tax-small">Small-company relief</Link>
          <Link href={q({ tax: "standard" })} className={admin.segment} aria-current={d.scenario === "standard" ? "page" : undefined} data-testid="tax-standard">Standard taxation</Link>
        </nav>
        {b.source === "measured"
          ? <StatusBadge label={`Measured: ${int(b.sessions)} attempts`} tone="good" testId="basis-measured" />
          : <StatusBadge label="Illustrative assumptions" tone="warn" testId="basis-illustrative" />}
      </div>
      <p className={admin.muted} data-testid="basis-note">
        {b.source === "measured"
          ? <>Using the measured average AI cost of {ngn(b.costPerAttemptNgn)} per attempt and a {pct(b.usefulRate)} delivery rate (attempts that ran to an end) across {int(b.sessions)} attempts with complete cost data.</>
          : <>Not enough complete measured data yet ({int(b.sessions)} of {d.activeAssumptions?.assumptions.minSessionsForMeasured ?? 30} attempts with complete cost data needed, with no more than {pct(d.activeAssumptions?.assumptions.maxIncompleteShare ?? 0.05)} incomplete). <strong>Illustrative</strong> inputs: {ngn(b.costPerAttemptNgn)} AI cost per attempt and a {pct(b.usefulRate)} delivery rate. These are planning assumptions, not results.</>}
        {" "}Assumes every purchased check is used (unused credits would lower AI spending but stay owed to the customer). Free welcome checks are an acquisition cost and appear in the monthly plan below, not in package contribution.
      </p>
      <div className={styles.tableWrap} style={{ marginTop: 12 }}>
        <table className={styles.table} data-testid="package-table">
          <thead><tr><th>Per package</th>{d.packages.map((p) => <th key={p.key} className={styles.num}>{p.name} · ₦{int(p.grossNgn)} for {p.checks}</th>)}</tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.label} data-testid={r.testId}><td>{r.label}</td>{d.packages.map((p) => <td key={p.key} className={styles.num}>{r.get(p)}</td>)}</tr>
          ))}</tbody>
        </table>
      </div>
      <p className={admin.muted} style={{ marginTop: 8 }}>Value pack: &ldquo;{PACKAGES[1].marketing}&rdquo; Prices include any applicable VAT. Paystack fee as configured below ({d.activeAssumptions ? `${(d.activeAssumptions.assumptions.paystackPercent * 100).toFixed(2)}% + ₦${d.activeAssumptions.assumptions.paystackFlatNgn}, flat fee waived under ₦${int(d.activeAssumptions.assumptions.paystackFlatWaivedBelowNgn)}` : "default"}).</p>
      {below.length > 0 && b.source === "measured" && (
        <p className={`${styles.banner} ${styles.bannerWarn}`} role="alert" style={{ marginTop: 8 }}>Contribution per delivered check is below the ₦{READINESS_TARGETS.minContributionPerPaidCheckNgn} target for {below.map((p) => p.name).join(" and ")}.</p>
      )}
    </>
  );
}

function TaxPlan({ d }: { d: CostDashboard }) {
  const p = d.plan;
  const A = d.activeAssumptions?.assumptions;
  type Line = [string, string, string?, boolean?];
  const n0 = (v: number) => nf(0).format(v);
  const lines: Line[] = [
    ["New verified accounts", n0(p.accounts)],
    [`Paying accounts (${pct(A?.freeToPaidConversion ?? 0)} free-to-paid conversion)`, n0(p.payingAccounts)],
    ["Packs sold (Starter / Value)", `${n0(p.packs.starter)} / ${n0(p.packs.value)}`, `Steady-state cohort view: ${A?.packsPerPayingAccount ?? 0} packs per paying account over its lifetime, counted in the month it joined.`],
    ["Cash receipts (VAT inclusive)", ngn(p.cashReceiptsNgn, 0)],
    ["Output VAT", ngn(-p.outputVatNgn, 0)],
    ["Revenue recognised this month", ngn(p.revenueRecognisedNgn, 0), `Checks delivered this month (${pct(A?.shareOfPurchasedChecksUsedSameMonth ?? 0)} of those bought).`],
    ["Outstanding service obligation (deferred, not income)", ngn(p.outstandingObligationNgn, 0), `${n0(p.outstandingPaidChecks)} paid checks not yet delivered. Accounting treatment to be confirmed professionally.`],
    ["Paid-package contribution", ngn(p.paidContributionNgn, 0), "After payment fees and the AI cost of EVERY purchased check (conservative full utilisation).", true],
    [`Free welcome checks: AI cost of ${n0(p.welcomeAttempts)} attempts`, ngn(-p.welcomeAiCostNgn, 0),
      `${WELCOME.checks} per account × ${pct(A?.welcomeUtilization ?? 0)} used, ${pct(A?.welcomeDeliveryRate ?? 0)} delivery rate, at most ${WELCOME.maxRestoredAttempts} restored attempts. ${n0(p.outstandingWelcomeChecks)} free checks remain unused (no money owed).`],
    [`Other unsuccessful attempts: AI cost of ${n0(p.otherUnsuccessfulAttempts)}`, ngn(-p.otherUnsuccessfulAiCostNgn, 0), "Abandoned or never signed in — not already counted in the paid or welcome figures."],
    ["Contribution after acquisition costs", ngn(p.contributionAfterAcquisitionNgn, 0), undefined, true],
    ["Infrastructure (projected: hosting, email, domain)", ngn(-p.infraNgn, 0)],
    ["Non-recoverable VAT on foreign infrastructure", ngn(-p.infraNonRecoverableVatNgn, 0), d.scenario === "small_company" ? `${pct(A?.infraForeignShare ?? 1)} of infrastructure treated as foreign-billed.` : "Recovered as input VAT."],
    ["Accounting and compliance (projected)", ngn(-p.accountingNgn, 0)],
    ["Operating profit", ngn(p.operatingProfitNgn, 0), undefined, true],
    ["Company income tax (provisional)", ngn(-p.citNgn, 0)],
    ["Development levy (provisional)", ngn(-p.devLevyNgn, 0), d.scenario === "standard" ? "Levy base assumed equal to operating profit — the assessable-profit base may differ; confirm with a tax adviser." : undefined],
    ["Estimated after-tax profit (provisional)", ngn(p.afterTaxProfitNgn, 0), undefined, true]
  ];
  return (
    <>
      <p className={`${styles.banner} ${styles.bannerWarn}`} data-testid="illustrative-volume">
        <strong>Illustrative month</strong> — every volume, conversion and usage figure here is a planning assumption, not measured data. No payment data exists yet.
        Tax lines are provisional planning estimates; which scenario applies (turnover threshold, professional-services exclusion) has not been confirmed. Not tax advice.
      </p>
      <div className={styles.tableWrap} style={{ marginTop: 12 }}>
        <table className={styles.table} data-testid="tax-table">
          <thead><tr><th>Illustrative month · {TAX_SCENARIOS[d.scenario].label}</th><th className={styles.num}>Amount</th></tr></thead>
          <tbody>{lines.map(([l, v, note, strong]) => (
            <tr key={l}><td>{strong ? <strong>{l}</strong> : l}{note && <><br /><span className={admin.muted}>{note}</span></>}</td><td className={styles.num}>{strong ? <strong>{v}</strong> : v}</td></tr>
          ))}</tbody>
        </table>
      </div>
      <p className={admin.muted} style={{ marginTop: 8 }} data-testid="expense-basis">
        Fixed costs are <strong>projected</strong> commercial operating expenses (executive report: about ₦120,000 a month for hosting, email and domain; ₦150,000 in its adverse case; plus an accountant).
        {A?.confirmedMonthlyExpenditureNgn !== null && A?.confirmedMonthlyExpenditureNgn !== undefined
          ? <> Confirmed current spending entered by the founder: <strong>{ngn(A.confirmedMonthlyExpenditureNgn, 0)}</strong> a month (not used in this projection).</>
          : <> Confirmed current spending: <strong>not entered</strong>.</>}
      </p>
    </>
  );
}

function MeasurementTable({ d }: { d: CostDashboard }) {
  const m = d.current.byMeasurement;
  const order: Measurement[] = ["measured", "zero_cost", "partial", "recording_gap", "unavailable", "in_progress", "historical"];
  return (
    <div className={styles.tableWrap} style={{ marginTop: 12 }}>
      <table className={styles.table} data-testid="measurement-table">
        <thead><tr><th>How well each attempt&rsquo;s cost is known</th><th className={styles.num}>Attempts</th><th>Used in cost averages and readiness</th></tr></thead>
        <tbody>{order.map((k) => (
          <tr key={k} data-testid={`measurement-${k}`}><td>{MEASUREMENT_LABEL[k]}</td><td className={styles.num}>{int(m[k])}</td>
            <td>{k === "measured" || k === "zero_cost" ? "Yes" : k === "in_progress" ? "Not until it ends" : "No"}</td></tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function RecordingBanner({ d }: { d: CostDashboard }) {
  const r = d.reconciliation;
  const windowGap = r.window ? Math.max(0, r.window.reserved - r.window.recorded) : 0;
  if (r.missingConsumerRecords === 0 && windowGap === 0) return null;
  return (
    <p className={`${styles.banner} ${styles.bannerWarn}`} role="alert" data-testid="recording-warning">
      Some AI requests have no usage record ({int(r.missingConsumerRecords)} in {int(r.sessionsWithGaps)} verification attempt(s) since cost tracking began{r.window ? `; ${int(windowGap)} in the last 72 hours` : ""}).
      Verification was not affected, but those requests are missing from the figures — the affected attempts are excluded from averages and readiness.
    </p>
  );
}

function GovernanceBanner({ d }: { d: CostDashboard }) {
  const g = d.governance;
  if (!g.collectionEnabled) {
    return (
      <p className={`${styles.banner} ${styles.bannerWarn}`} role="status" data-testid="collection-disabled">
        <strong>Usage collection is off, pending approval.</strong> No new AI usage is recorded until a retention period and its approval have been recorded by the database owner
        (see the data retention and governance proposal). Verification is not affected. Missing-record checks are paused while collection is off.
      </p>
    );
  }
  return (
    <p className={admin.muted} data-testid="collection-enabled">
      Usage collection is on. Approved retention: {g.retentionMonths} month{g.retentionMonths === 1 ? "" : "s"} (reference {g.approvedReference}, {g.approvedOn ? dayFmt(g.approvedOn) : "—"}); after that, usage records are unlinked from scan sessions, amounts are kept.
    </p>
  );
}

function RecordingHealth({ d }: { d: CostDashboard }) {
  const r = d.reconciliation, w = r.window, h = d.recording;
  const anomalies = d.anomalies.count > 0 ? (
    <p className={`${styles.banner} ${styles.bannerWarn}`} style={{ marginTop: 8 }} data-testid="usage-anomalies">
      {int(d.anomalies.count)} usage record(s) in this period were flagged as unusual ({Object.entries(d.anomalies.byFlag).map(([k, v]) => `${ANOMALY_LABEL[k] ?? k}: ${int(v)}`).join("; ")}).
      They are kept exactly as reported and included in the figures; check them against the provider&rsquo;s billing.
    </p>
  ) : null;
  if (!r.instrumentedFrom) return <>{anomalies} <EmptyState title="No usage records yet." testId="recording-none">{d.governance.collectionEnabled ? "Cost tracking starts with the first AI request after this release is deployed." : "Usage collection is off until it is approved."}</EmptyState></>;
  const gap = w ? w.reserved - w.recorded : null;
  const adminGap = w ? w.adminReserved - w.adminRecorded : null;
  return (
    <>
      <div className={styles.tableWrap}>
        <table className={styles.table} data-testid="reconciliation-table">
          <thead><tr><th>Durable check (all servers)</th><th className={styles.num}>Provider requests (counter)</th><th className={styles.num}>Usage records</th><th>Result</th></tr></thead>
          <tbody>
            <tr data-testid="recon-sessions"><td>Eligible consumer verification attempts ({int(r.checkedSessions)} checked)</td><td className={styles.num}>—</td><td className={styles.num}>—</td>
              <td>{!d.governance.collectionEnabled ? <StatusBadge label="Checks paused" tone="warn" /> : r.checkedSessions === 0 ? <StatusBadge label="No eligible sessions to reconcile" tone="warn" /> : r.missingConsumerRecords === 0 ? <StatusBadge label="✓ No missing records found" tone="good" /> : <StatusBadge label={`✕ ${int(r.missingConsumerRecords)} missing in ${int(r.sessionsWithGaps)} attempt(s)`} tone="bad" />}</td></tr>
            {w ? (
              <>
                <tr data-testid="recon-window"><td>All AI requests, {dayFmt(w.from)} – {dayFmt(w.to)} (the counters&rsquo; 72-hour retention)</td><td className={styles.num}>{int(w.reserved)}</td><td className={styles.num}>{int(w.recorded)}</td>
                  <td>{gap === 0 ? <StatusBadge label="✓ Match" tone="good" /> : (gap ?? 0) > 0 ? <StatusBadge label={`✕ ${int(gap ?? 0)} missing`} tone="bad" /> : <StatusBadge label="Counters incomplete (see note)" tone="warn" />}</td></tr>
                <tr><td>Admin reference extraction, whole UTC days in that window</td><td className={styles.num}>{int(w.adminReserved)}</td><td className={styles.num}>{int(w.adminRecorded)}</td>
                  <td>{adminGap === 0 ? <StatusBadge label="✓ Match" tone="good" /> : (adminGap ?? 0) > 0 ? <StatusBadge label={`✕ ${int(adminGap ?? 0)} missing`} tone="bad" /> : <StatusBadge label="Counters incomplete" tone="warn" />}</td></tr>
              </>
            ) : <tr><td colSpan={4} className={admin.muted}>No reliable recent comparison window available.</td></tr>}
          </tbody>
        </table>
      </div>
      <p className={admin.muted} style={{ marginTop: 8 }}>
        This server instance only (resets on restart, not shared): {int(h.written)} records written, {int(h.lostEvents)} could not be saved{h.notCollected ? `, ${int(h.notCollected)} not collected (collection off)` : ""}{h.pausedNow ? "; recording is paused briefly after a failure" : ""}. It is not a health status for the service as a whole.
        Limits: if the database itself is unavailable, the usage guard can&rsquo;t reserve requests either, so no AI request is sent and nothing goes unrecorded; a server stopping between reserving and sending a request would show as a missing record.
      </p>
      {anomalies}
    </>
  );
}

const STATE: Record<ReadinessState, { label: string; tone: "good" | "bad" | "warn" | "neutral" }> = {
  met: { label: "✓ Met", tone: "good" }, not_met: { label: "✕ Not met", tone: "bad" },
  insufficient_data: { label: "… Not enough data", tone: "warn" }, needs_payments: { label: "Needs payments", tone: "neutral" }
};

function Readiness({ d }: { d: CostDashboard }) {
  const ready = d.readiness.filter((r) => r.state !== "needs_payments").every((r) => r.state === "met");
  return (
    <>
      <p className={admin.muted} data-testid="readiness-summary">{ready ? "Every measurable target is met. Commercial launch still needs the payment and credit system, and professional tax confirmation." : "Not ready for commercial monetization yet."}</p>
      <div className={styles.tableWrap} style={{ marginTop: 8 }}>
        <table className={styles.table} data-testid="readiness-table">
          <thead><tr><th>Measure</th><th>Target</th><th className={styles.num}>Current</th><th>Status</th></tr></thead>
          <tbody>{d.readiness.map((r) => (
            <tr key={r.key} data-testid={`readiness-${r.key}`} data-state={r.state}>
              <td>{r.label}{r.reason && <><br /><span className={admin.muted}>{r.reason}</span></>}</td><td>{r.target}</td><td className={styles.num}>{r.value}</td>
              <td><StatusBadge label={STATE[r.state].label} tone={STATE[r.state].tone} /></td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <p className={admin.muted} style={{ marginTop: 8 }}>Measurable now: attempts, AI cost, useful and restored rates, modelled contribution. Needs the future payment and credit system: conversion, revenue, retention, refunds and outstanding credits.</p>
    </>
  );
}

function AssumptionForms({ d }: { d: CostDashboard }) {
  const a = d.activeAssumptions;
  const A = a?.assumptions;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(d.generatedAt);
  const cur = d.pricing.find((p) => p.inForce && p.model === d.activeModel.model) ?? d.pricing.find((p) => p.inForce);
  const field = (label: string, name: string, value: string | number | undefined, extra: Record<string, string | number | boolean> = {}) => (
    <label>{label}<input className={admin.input} name={name} defaultValue={value === undefined ? undefined : String(value)} inputMode="decimal" {...extra} /></label>
  );
  return (
    <div className={styles.stack} style={{ marginTop: 12 }}>
      <TechnicalDetails summary="Update the exchange rate and financial assumptions">
        <form action={addAssumptionVersion} className={styles.formGrid} data-testid="form-assumptions">
          {field("Naira per US dollar", "usd_ngn", a?.usdNgnRate, { required: true })}
          {field("Rate date", "fx_date", today, { type: "date", required: true })}
          <label className={styles.wide}>Rate source<input className={admin.input} name="fx_source" defaultValue={a?.fxSource} required minLength={3} maxLength={300} /></label>
          {field("Effective from", "effective", today, { type: "date", required: true, min: today })}
          {field("Output VAT (%)", "output_vat", A ? A.outputVatRate * 100 : 7.5, { required: true })}
          {field("VAT on foreign services (%)", "foreign_vat", A ? A.foreignVatRate * 100 : 7.5, { required: true })}
          {field("Company income tax (%)", "cit", A ? A.citRate * 100 : 30, { required: true })}
          {field("Development levy (%)", "dev_levy", A ? A.devLevyRate * 100 : 4, { required: true })}
          {field("Paystack fee (%)", "paystack_pct", A ? A.paystackPercent * 100 : 1.5, { required: true })}
          {field("Paystack flat fee (₦)", "paystack_flat", A?.paystackFlatNgn ?? 100, { required: true })}
          {field("Flat fee waived below (₦)", "paystack_waive", A?.paystackFlatWaivedBelowNgn ?? 2500, { required: true })}
          {field("Paystack fee cap (₦)", "paystack_cap", A?.paystackCapNgn ?? 2000, { required: true })}
          {field("Projected infrastructure (₦/month)", "infra", A?.monthlyInfraNgn ?? 120000, { required: true })}
          {field("Share billed by foreign providers (%)", "infra_foreign", A ? A.infraForeignShare * 100 : 100, { required: true })}
          {field("Projected accounting and compliance (₦/month)", "accounting", A?.monthlyAccountingNgn ?? 37500, { required: true })}
          {field("Confirmed current spending (₦/month, blank = unknown)", "confirmed", A?.confirmedMonthlyExpenditureNgn ?? undefined)}
          {field("Illustrative AI cost per attempt (₦)", "ill_cost", A?.illustrativeCostPerAttemptNgn ?? 25, { required: true })}
          {field("Illustrative delivery rate (%)", "ill_useful", A ? A.illustrativeUsefulRate * 100 : 75, { required: true })}
          {field("Planned new verified accounts / month", "accounts", A?.monthlyNewVerifiedAccounts ?? 0, { required: true })}
          {field("Welcome checks used (%)", "welcome_use", A ? A.welcomeUtilization * 100 : 75, { required: true })}
          {field("Welcome delivery rate (%)", "welcome_rate", A ? A.welcomeDeliveryRate * 100 : 75, { required: true })}
          {field("Free-to-paid conversion (%)", "conversion", A ? A.freeToPaidConversion * 100 : 8, { required: true })}
          {field("Packs per paying account (lifetime)", "packs_per", A?.packsPerPayingAccount ?? 1, { required: true })}
          {field("Starter share of packs (%)", "starter_share", A ? A.starterShare * 100 : 60, { required: true })}
          {field("Other unsuccessful attempts per new account", "other_unsuccessful", A?.otherUnsuccessfulAttemptsPerNewAccount ?? 0.5, { required: true })}
          {field("Paid checks used in month of purchase (%)", "same_month", A ? A.shareOfPurchasedChecksUsedSameMonth * 100 : 60, { required: true })}
          {field("Attempts needed before using measured data", "min_sessions", A?.minSessionsForMeasured ?? 30, { required: true })}
          {field("Incomplete cost data tolerance (%)", "max_incomplete", A ? A.maxIncompleteShare * 100 : 5, { required: true })}
          <label className={styles.wide}>Why this change<input className={admin.input} name="notes" maxLength={500} /></label>
          <div className={styles.wide}><PendingButton className={admin.btn} data-testid="save-assumptions">Save as new version</PendingButton></div>
        </form>
      </TechnicalDetails>
      <TechnicalDetails summary="Add a model rate card (from Google's pricing page)">
        <form action={addPricingVersion} className={styles.formGrid} data-testid="form-pricing">
          <input type="hidden" name="provider" value="gemini" />
          <label>Model<input className={admin.input} name="model" defaultValue={cur?.model ?? d.activeModel.model ?? ""} required /></label>
          {field("Effective from", "effective", today, { type: "date", required: true, min: today })}
          {field("Rates checked on (pricing page date)", "researched", today, { type: "date", required: true, max: today })}
          {field("Input, US$ per 1M tokens", "input", cur?.inputUsdPerM, { required: true })}
          {field("Output (incl. thinking), US$ per 1M", "output", cur?.outputUsdPerM, { required: true })}
          {field("Cached input, US$ per 1M (blank = input rate)", "cached", cur?.cachedInputUsdPerM ?? undefined)}
          {field("Thinking, US$ per 1M (blank = output rate)", "thinking", cur?.thinkingUsdPerM ?? undefined)}
          <label className={styles.wide}>Source URL<input className={admin.input} name="source_url" type="url" defaultValue={cur?.sourceUrl ?? "https://ai.google.dev/gemini-api/docs/pricing"} required /></label>
          <label className={styles.wide}>Source note<input className={admin.input} name="source_note" required minLength={3} maxLength={500} placeholder="e.g. Pricing page, Standard paid tier, checked on …" /></label>
          <div className={styles.wide}><PendingButton className={admin.btn}>Save rate card</PendingButton></div>
        </form>
      </TechnicalDetails>
      <TechnicalDetails summary="Record a confirmed billed amount (from Google's billing)">
        <form action={addBilledAmount} className={styles.formGrid} data-testid="form-billed">
          <input type="hidden" name="provider" value="gemini" />
          {field("Period start", "start", undefined, { type: "date", required: true, max: today })}
          {field("Period end", "end", undefined, { type: "date", required: true })}
          {field("Amount billed (US$)", "usd", undefined)}
          {field("Amount billed (₦)", "ngn", undefined)}
          <label className={styles.wide}>Source (e.g. invoice number)<input className={admin.input} name="note" required minLength={3} maxLength={300} /></label>
          <div className={styles.wide}><PendingButton className={admin.btn}>Record billed amount</PendingButton></div>
        </form>
      </TechnicalDetails>
    </div>
  );
}
