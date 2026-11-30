"use client";
/**
 * Client-side scanner timing diagnostics. Each lifecycle point is a standard Performance mark ("pova:<name>", first
 * occurrence only, relative to page start), readable in Safari / Chrome dev tools and by the performance tests:
 *   page · scan_created · camera (permission granted, stream ready) · first_frame · tap · capture (first frame sent) ·
 *   analysed (first answer)
 * Development builds also print one summary line. Nothing is sent anywhere; no product data is involved.
 */
const seen = new Set<string>();
export function scanMark(name: string) {
  if (typeof performance === "undefined" || seen.has(name)) return;
  seen.add(name);
  try { performance.mark(`pova:${name}`); } catch { /* old browsers */ }
  if (process.env.NODE_ENV !== "production" && name === "analysed") {
    const t = Object.fromEntries(performance.getEntriesByType("mark").filter((m) => m.name.startsWith("pova:")).map((m) => [m.name.slice(5), Math.round(m.startTime)]));
    console.info(`[scan:lifecycle] ${JSON.stringify(t)}`);
  }
}
/** A new scanning session (e.g. "Scan another product") measures afresh. */
export function resetScanMarks() {
  seen.clear();
  try { for (const m of performance.getEntriesByType("mark")) if (m.name.startsWith("pova:")) performance.clearMarks(m.name); } catch { /* ignore */ }
}
