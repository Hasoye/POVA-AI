/**
 * Photo UPLOAD inspection (Phase 35) — desktop upload and the mobile gallery only. The live camera scanner never calls
 * this module: its capture rules, thresholds and guidance are unchanged (they live in image.ts qualityIssues,
 * autocapture.ts and inspection.ts).
 *
 * Why uploads differ: a camera frame can simply be retaken a moment later, so the scanner rejects any frame with a
 * capture problem. An uploaded photo is a deliberate photo the person chose; glossy packs (foil sachets, laminated
 * boxes) almost always carry some reflection. Rejecting the WHOLE photo because one area reflects light threw away a
 * perfectly legible product name and brand. So for uploads:
 *   · readable   — no capture problem: kept, as before.
 *   · partial    — a capture problem (e.g. local glare) BUT the reading still found legible evidence: kept; only what
 *                  was clearly legible counts ("found" is, by the model's instruction, only clearly legible evidence);
 *                  the affected details stay unclear; the problem is shown with a fix for exactly what it hid.
 *   · unusable   — a severe problem, or nothing legible: not evidence; one concise, specific retry instruction.
 * A partially readable photo is never used to compare the product against genuine references (see scans.ts
 * runPipeline): it helps identify the product and record legible details only. Accepting a photo never means the
 * evidence is sufficient — the inspection and the verification eligibility decide that, unchanged.
 */
import type { EvidenceItem, QualityIssue } from "./evidence";
import type { Detail, UnclearReason } from "./inspection";

export type UploadState = "readable" | "partial" | "unusable";

/** Legible evidence that identifies or describes the product. "packaging" alone (a pack is visible) is not enough. */
const SUBSTANTIVE: readonly EvidenceItem[] = ["product_identity", "barcode", "manufacturer", "batch_expiry"];

export function classifyUpload(input: { blocking: QualityIssue[]; frameIssues: QualityIssue[]; found: EvidenceItem[] }): { state: UploadState; issues: QualityIssue[]; local: QualityIssue[] } {
  if (input.blocking.length) return { state: "unusable", issues: [...new Set([...input.blocking, ...input.frameIssues])], local: [] };
  if (!input.frameIssues.length) return { state: "readable", issues: [], local: [] };
  if (input.found.some((f) => SUBSTANTIVE.includes(f))) return { state: "partial", issues: [], local: [...new Set(input.frameIssues)] };
  return { state: "unusable", issues: [...new Set(input.frameIssues)], local: [] };
}

const NAME: Record<string, string> = {
  product_identity: "product name", packaging: "packaging", barcode: "barcode", manufacturer: "manufacturer details",
  batch_expiry: "batch or expiry date", qr_code: "QR code", serial_number: "serial number", ingredients: "ingredients",
  regulatory_marking: "regulatory marking", security_feature: "security marking"
};
const FOR_DETAIL: Record<UnclearReason, (t: string) => string> = {
  glare: (t) => `Reduce glare over the ${t}`,
  too_small: (t) => `Move closer to the ${t}`,
  blur: () => "Keep the product steady",
  partially_visible: (t) => `Show the full ${t}`,
  curved: (t) => `Turn the pack to show the whole ${t}`,
  obscured: (t) => `Move your fingers off the ${t}`,
  angle: (t) => `Photograph the ${t} straight on`,
  dark: (t) => `Use more light on the ${t}`
};
const FOR_ISSUE: Record<QualityIssue, string> = {
  glare: "Reduce glare on the label",
  blur: "Keep the product steady",
  motion_blur: "Keep the product steady",
  poor_lighting: "Use more light",
  too_far: "Move closer to the product",
  out_of_frame: "Capture the complete label",
  text_hidden: "Show the label text clearly"
};
/** The issue an unclear reason corresponds to (to keep a detail-specific fix consistent with the photo's problem). */
const REASON_OF: Partial<Record<QualityIssue, UnclearReason[]>> = {
  glare: ["glare"], blur: ["blur"], motion_blur: ["blur"], poor_lighting: ["dark"], too_far: ["too_small"], out_of_frame: ["partially_visible"], text_hidden: ["obscured", "partially_visible"]
};

/**
 * One concise instruction for THIS photo, from what its own reading reported — never a location or a detail it
 * didn't report. Readable photos with nothing unclear need none (null): they are never asked to be replaced.
 */
export function uploadGuidance(v: { state: UploadState; issues: QualityIssue[]; local: QualityIssue[]; unclear: { detail: Detail; reason: UnclearReason }[] }): string | null {
  const problems = v.state === "unusable" ? v.issues : v.local;
  // A detail the reading saw but couldn't read, preferably for the photo's own problem (e.g. glare over the barcode).
  const related = v.unclear.find((u) => problems.some((p) => REASON_OF[p]?.includes(u.reason))) ?? (v.state === "partial" ? v.unclear[0] : undefined);
  if (related && NAME[related.detail]) return FOR_DETAIL[related.reason](NAME[related.detail] as string);
  const first = problems[0];
  if (first) return FOR_ISSUE[first];
  if (v.state === "unusable") return "Show the product's label";
  return null;
}
