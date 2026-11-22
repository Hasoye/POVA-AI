import { capitalise, VERDICT_LABEL } from "./verdicts";
import styles from "./status.module.css";

type Confidence = "high" | "moderate" | "low";
const BARS: Record<Confidence, number> = { high: 3, moderate: 2, low: 1 };

/**
 * Shared status chips (result hero, My scans). Confidence is always its own chip, separate from the verdict,
 * and never a percentage: it describes how complete/reliable the evidence was.
 */
export function ConfidenceChip({ level, testId }: { level: Confidence; testId?: string }) {
  const n = BARS[level];
  return (
    <span className={`${styles.chip} ${styles.confidence} ${styles[`c_${level}`]}`} data-testid={testId}>
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        {[0, 1, 2].map((i) => <rect key={i} x={1 + i * 4.5} y={9 - i * 3.5} width="3" height={4 + i * 3.5} rx="1" fill="currentColor" opacity={i < n ? 1 : 0.25} />)}
      </svg>
      {capitalise(level)} confidence
    </span>
  );
}

export function VerdictChip({ verdict }: { verdict: string }) {
  const v = VERDICT_LABEL[verdict];
  if (!v) return null;
  return <span className={`${styles.chip} ${styles[v.tone]} ${verdict === "verified_by_manufacturer" ? styles.manufacturer : ""}`}>{v.label}</span>;
}
