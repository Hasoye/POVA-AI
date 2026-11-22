/**
 * Verification stages shown while a scan is verified. Each maps to a real step of the server pipeline
 * (src/lib/server/scans.ts runPipeline/persistResult). Notes are neutral on purpose: before the person
 * verifies their phone/email, nothing here may hint at the verdict (PRD §5).
 */
export const STAGE_KEYS = ["identify", "views", "packaging", "barcode", "references", "patterns", "resolve", "prepare"] as const;
export type StageKey = (typeof STAGE_KEYS)[number];
export type StageStatus = "pending" | "active" | "done" | "skipped";

export interface StageState {
  key: StageKey;
  status: StageStatus;
  note?: string;
}

export const STAGE_LABELS: Record<StageKey, string> = {
  identify: "Identifying product",
  views: "Reviewing product views",
  packaging: "Reading packaging details",
  barcode: "Checking barcode and manufacturer details",
  references: "Comparing trusted references",
  patterns: "Checking known risk patterns",
  resolve: "Resolving evidence",
  prepare: "Preparing result"
};

export function initialStages(): StageState[] {
  return STAGE_KEYS.map((key) => ({ key, status: "pending" as const }));
}

/** Allowed note strings (server-chosen; the client never renders arbitrary server text here). */
export const STAGE_NOTES = {
  barcodeMissing: "Barcode not available",
  notAvailable: "Not available for this product",
  patternsChecked: "Known risk patterns checked"
} as const;

export function viewsNote(n: number): string {
  return n === 1 ? "1 view reviewed" : `${n} views reviewed`;
}

/** Validates stage data from the API before rendering. */
export function parseStages(raw: unknown): StageState[] | null {
  if (!Array.isArray(raw)) return null;
  const out: StageState[] = [];
  for (const key of STAGE_KEYS) {
    const s = raw.find((r): r is StageState => !!r && typeof r === "object" && (r as StageState).key === key);
    const status = s && ["pending", "active", "done", "skipped"].includes(s.status) ? s.status : "pending";
    const note = s && typeof s.note === "string" && s.note.length <= 60 ? s.note : undefined;
    out.push(note ? { key, status, note } : { key, status });
  }
  return out;
}
