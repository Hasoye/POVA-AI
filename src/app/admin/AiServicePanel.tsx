import { aiUsageReport } from "@/lib/server/ai-guard";
import { PendingButton } from "./PendingButton";
import { Section } from "./components";
import { aiAllowRequests, aiCheckModel, aiRunOneTest } from "./ai-actions";
import styles from "./admin.module.css";

/**
 * Admin-only, compact: which AI model is configured, whether requests are currently paused (and why, as a safe code),
 * and how much of P.O.V.A's own request budget is used. Not the provider's authoritative quota (see AI Studio).
 */
export async function AiServicePanel() {
  const r = await aiUsageReport();
  const b = r.budget;
  const s = r.sinceRestart;
  const paused = r.circuit.open;
  return (
    <Section title="AI service" testId="ai-service"
      intro={<>App-tracked usage only — the provider&apos;s quota and billing are in Google AI Studio. JSON: <code>/api/admin/ai-usage</code>.</>}>
      <ul className={styles.rows}>
        <li className={styles.row}><div className={styles.rowMain}>
          <p className={styles.rowTitle} data-testid="ai-model">{r.provider} · {r.model ?? "no model set"}</p>
          <p className={styles.muted} data-testid="ai-state">
            {paused ? `Requests paused (${r.circuit.reason?.diag ?? "AI-PAUSED"})${r.circuit.retryAfterSeconds ? ` · retry in ${r.circuit.retryAfterSeconds}s` : ""}` : "Requests allowed"}
            {r.preflight ? ` · model check: ${r.preflight.status.replaceAll("_", " ")}` : ""}
          </p>
        </div></li>
        <li className={styles.row}><div className={styles.rowMain}>
          <p className={styles.rowTitle} data-testid="ai-budget">{b.usedToday} / {b.limits.perDay} today · {b.usedThisMinute} / {b.limits.perMinute} this minute · {b.limits.perScan} per scan</p>
          <p className={styles.muted}>
            Since restart: {s.frame.attempts + s.compare.attempts + s.probe.attempts} requests ({s.frame.succeeded + s.compare.succeeded + s.probe.succeeded} ok,
            {" "}{s.frame.failed + s.compare.failed + s.probe.failed} failed, {s.frame.retries + s.compare.retries} retries) · {s.duplicatesPrevented} duplicates not sent ·
            {" "}{Object.values(s.refusedBeforeSending).reduce((a, n) => a + n, 0)} refused before sending · {s.rateLimitEvents} rate limits
            {s.durationMs.p50 !== null ? ` · ${s.durationMs.p50} ms median` : ""}{s.tokens.total ? ` · ${s.tokens.total} tokens` : ""}
          </p>
        </div></li>
      </ul>
      <div className={styles.rowActions}>
        <form action={aiCheckModel}><PendingButton className={styles.btnGhost} data-testid="ai-check-model">Check model (no generation)</PendingButton></form>
        <form action={aiRunOneTest}><PendingButton className={styles.btnGhost} data-testid="ai-run-test">Send one test request</PendingButton></form>
        {paused && <form action={aiAllowRequests}><PendingButton className={styles.btnGhost} data-testid="ai-allow">Allow requests again</PendingButton></form>}
      </div>
    </Section>
  );
}
