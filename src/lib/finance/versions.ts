/**
 * Phase 40A — the ONE rule for "which version is in force at instant `at`", shared by the usage writer (pricing a new
 * attempt) and the Cost & profitability page (the assumptions shown as active), so both always select the same row:
 * the version with the latest effective time that has arrived; among versions with the same effective time, the one
 * entered last. Versions are immutable and fully validated by the database before they can exist, so the selected row
 * is never replaced by an older one or by built-in defaults.
 */
export function inForceAt<T>(rows: readonly T[], at: Date, effective: (r: T) => Date, created: (r: T) => Date): T | null {
  let best: T | null = null;
  for (const r of rows) {
    const e = effective(r).getTime();
    if (e > at.getTime()) continue;
    if (best === null) { best = r; continue; }
    const be = effective(best).getTime();
    if (e > be || (e === be && created(r).getTime() > created(best).getTime())) best = r;
  }
  return best;
}
