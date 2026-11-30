/**
 * Adaptive scanning (PRD §7–§10): "Scan until we have enough reliable evidence."
 * No fixed side count. Progress is shown per evidence item, and the scanner asks
 * for the exact missing detail, then stops once evidence is sufficient.
 */
import { inspect, type FrameDetails, type InspectionAttempt, type InspectionState, type ObjectiveId } from "./inspection";

export type PackagingType = "sachet_pouch" | "box_carton" | "bottle" | "jar" | "can" | "tube" | "blister_flat" | "other_unknown";

export type EvidenceItem = "product_identity" | "packaging" | "barcode" | "manufacturer" | "batch_expiry";

export const EVIDENCE_LABELS: Record<EvidenceItem, string> = {
  product_identity: "Product identity",
  packaging: "Packaging",
  barcode: "Barcode",
  manufacturer: "Manufacturer",
  batch_expiry: "Batch/expiry"
};

export type QualityIssue = "blur" | "motion_blur" | "poor_lighting" | "glare" | "too_far" | "out_of_frame" | "text_hidden";

// ---------------------------------------------------------------- physical surfaces

/**
 * A physical surface of the pack, as OBSERVED in a photo (never inferred from what was asked for).
 * label_section = part of a wrap-around label that is neither its front nor its back.
 */
export type Surface = "front" | "back" | "left_side" | "right_side" | "top" | "bottom" | "cap" | "base" | "seal" | "label_section" | "other";
export const SURFACES: readonly Surface[] = ["front", "back", "left_side", "right_side", "top", "bottom", "cap", "base", "seal", "label_section", "other"];

export interface SurfaceObservation {
  surface: Surface;
  /** How sure the frame analyser is that THIS surface is what the photo shows. */
  confidence: "high" | "medium" | "low";
  /** full = the surface is shown face-on and readable; partial = cut off, steep angle or mostly hidden. */
  visibility: "full" | "partial";
}

/**
 * Only a clearly shown surface counts as inspected: high confidence, or medium and fully visible. Low-confidence
 * or partial sightings are "uncertain" — shown to nobody as done and never satisfying a requirement.
 */
export const confirmsSurface = (o: SurfaceObservation) => o.confidence === "high" || (o.confidence === "medium" && o.visibility === "full");

/** Packaging structure, refined as photos arrive: confirmed (agreeing / confident observations), tentative, or unknown. */
export type StructureConfidence = "confirmed" | "tentative" | "unknown";

/** What a single captured frame contributed, as reported by the on-device/server frame analyser. */
export interface FrameEvidence extends FrameDetails {
  frameId: string;
  issues: QualityIssue[];
  found: EvidenceItem[];
  /** Surfaces the analyser reported as visible in this photo (absent = not known: never counts as coverage). */
  surfaces?: SurfaceObservation[];
}

export type CaptureRequest =
  | "show_front"
  | "show_back_label"
  | "show_barcode"
  | "show_manufacturer_details"
  | "show_bottom"
  | "move_closer_expiry"
  | "rotate_slowly";

export const CAPTURE_PROMPTS: Record<CaptureRequest, string> = {
  show_front: "Show the front of the product.",
  show_back_label: "Show the back label.",
  show_barcode: "Show the barcode (check the back or side).",
  show_manufacturer_details: "Show manufacturer details (usually on the back).",
  show_bottom: "Show the bottom of the package.",
  move_closer_expiry: "Move closer to the expiry date.",
  rotate_slowly: "Turn the product to show the rest of the label."
};

/** Capture feedback for a poor photo: what's wrong + how to fix it. Poor photos never count against the product. */
export const QUALITY_FEEDBACK: Record<QualityIssue, { title: string; body: string }> = {
  blur: { title: "Too blurry", body: "Hold your phone steady and try again." },
  motion_blur: { title: "Too blurry", body: "Hold your phone steady and try again." },
  poor_lighting: { title: "Too dark", body: "Move to better light and try again." },
  glare: { title: "Too much glare", body: "Tilt the product away from the light." },
  too_far: { title: "Too far away", body: "Move closer to the product." },
  out_of_frame: { title: "Product cut off", body: "Keep the full package in frame." },
  text_hidden: { title: "Label not readable", body: "Turn the label towards the camera." }
};

/** Checklist wording for the retry state ("Please check the following before trying again"). */
export const RETRY_TIPS: Record<QualityIssue, string> = {
  blur: "Hold your phone steady — avoid blurry or shaky photos",
  motion_blur: "Hold your phone steady — avoid blurry or shaky photos",
  poor_lighting: "Use clear, well-lit photos",
  glare: "Tilt the product away from lights to avoid glare",
  too_far: "Bring the product slightly closer — it doesn't need to fill the frame",
  out_of_frame: "Keep the whole product inside the frame",
  text_hidden: "Make sure all text and labels are visible"
};
const LABELS_VISIBLE = "Make sure all text and labels are visible";

/**
 * Dynamic retry checklist: what actually went wrong (server-reported quality issues) first, then what is still
 * needed (the shared next step), then a general legibility reminder. Deduplicated, at most four lines.
 */
export function retryChecklist(issues: readonly string[], next: Pick<NextView, "short"> | null): string[] {
  const tips = issues.map((i) => RETRY_TIPS[i as QualityIssue]).filter((t): t is string => !!t);
  if (next?.short) tips.push(next.short);
  tips.push(LABELS_VISIBLE);
  return [...new Set(tips)].slice(0, 4);
}

export const QUALITY_GUIDANCE: Record<QualityIssue, string> = {
  blur: "Keep still for a moment.",
  motion_blur: "Keep still for a moment.",
  poor_lighting: "Move somewhere brighter.",
  glare: "Tilt the product slightly.",
  too_far: "Bring the product slightly closer.",
  out_of_frame: "Keep the product inside the frame.",
  text_hidden: "Make sure the label text is visible."
};

const ROUND: PackagingType[] = ["bottle", "jar", "can", "tube"];
export type { InspectionState };

/** Required evidence. batch_expiry is required only when the category needs it (e.g. medicines). */
export function requiredEvidence(opts: { requireBatchExpiry: boolean }): EvidenceItem[] {
  const base: EvidenceItem[] = ["product_identity", "packaging", "barcode", "manufacturer"];
  return opts.requireBatchExpiry ? [...base, "batch_expiry"] : base;
}

export interface SurfaceProgress {
  surface: Surface | "another_view";
  label: string;
  required: boolean;
  confirmed: boolean;
}

export interface ScanProgress {
  items: { item: EvidenceItem; label: string; captured: boolean; required: boolean }[];
  /**
   * Physical surface coverage: the surfaces this pack needs (from its observed structure) and the ones confirmed
   * so far. "another_view" = the structure is still uncertain, so one more distinct surface is needed.
   */
  surfaces: SurfaceProgress[];
  surfacesComplete: boolean;
  structure: StructureConfidence;
  /** Upload guidance: the specific view still needed, or null when evidence is sufficient. */
  next: NextView | null;
  /**
   * Only the barcode is missing and repeated barcode photos couldn't be read: the person may continue,
   * and the deterministic rules decide what the remaining evidence supports. Never manual digit entry.
   */
  canContinueWithoutBarcode: boolean;
  /** Why the barcode is required (exact identification / conflict), when it is. */
  barcodeNeededFor: BarcodeNeed | null;
  sufficient: boolean;
  nextRequest: CaptureRequest | null;
  guidance: string | null;
  /** True when guided capture has stalled and fallbacks should be offered. */
  offerFallbacks: boolean;
  /** The autonomous inspection (objectives, instruction, evidence states, completion, limitations). */
  inspection: InspectionState;
  /** Whether the evidence collected could support a positive verdict at all (otherwise at most "review"). */
  positiveAllowed: boolean;
}

/**
 * The surfaces a pack must show before it can be verified, from its OBSERVED structure. Deliberately small:
 * every pack needs its front and its back (round packs: the back of the label); further panels, top/bottom, cap
 * or seal are asked for only when evidence is still missing there (see nextView). While the structure is not
 * confirmed, one more distinct surface is required rather than assuming the pack has only two faces.
 */
export function requiredSurfaces(type: PackagingType, structure: StructureConfidence): { surfaces: Surface[]; extraViews: number } {
  if (structure !== "confirmed" || type === "other_unknown") return { surfaces: ["front", "back"], extraViews: 1 };
  return { surfaces: ["front", "back"], extraViews: 0 };
}

export function surfaceLabel(surface: Surface | "another_view", type: PackagingType | null | undefined): string {
  const round = ["round", "can"].includes(packageForm(type));
  const labels: Record<Surface | "another_view", string> = {
    front: "Front", back: round ? "Back label" : "Back", left_side: "Left side", right_side: "Right side", top: "Top", bottom: "Bottom",
    cap: "Cap", base: "Base", seal: "Seal", label_section: "Label", other: "Other view", another_view: "Another side"
  };
  return labels[surface];
}

/** Confirmed surfaces across usable frames (a poor photo never confirms anything). */
export function confirmedSurfaces(frames: FrameEvidence[]): Set<Surface> {
  const out = new Set<Surface>();
  for (const f of frames) if (f.issues.length === 0) for (const o of f.surfaces ?? []) if (confirmsSurface(o)) out.add(o.surface);
  return out;
}

export function scanProgress(input: {
  /** Durable inspection attempts (server records; never reset by replacing or removing a photo). */
  attempts?: InspectionAttempt[];
  /** Frame analyses left in this scan's request budget before only the verification reserve remains. */
  budgetLeft?: number | null;
  packagingType: PackagingType;
  /** How settled the packaging structure is (default: confirmed when a type is known — callers pass the real value). */
  structure?: StructureConfidence;
  frames: FrameEvidence[];
  requireBatchExpiry: boolean;
  maxUnproductiveFrames?: number;
  /**
   * Set when the barcode is needed beyond supporting identification: the photos don't pin down one exact
   * product/variant, or they disagree on an important detail. The "verify with the evidence we have"
   * shortcut is then never offered.
   */
  barcodeNeededFor?: BarcodeNeed | null;
}): ScanProgress {
  const required = requiredEvidence({ requireBatchExpiry: input.requireBatchExpiry });
  const usable = input.frames.filter((f) => f.issues.length === 0);
  const captured = new Set(usable.flatMap((f) => f.found));

  const all: EvidenceItem[] = ["product_identity", "packaging", "barcode", "manufacturer", "batch_expiry"];
  const items = all.map((item) => ({ item, label: EVIDENCE_LABELS[item], captured: captured.has(item), required: required.includes(item) }));
  const missing = required.filter((r) => !captured.has(r));
  const evidenceSufficient = missing.length === 0;

  // Physical surfaces: required by the observed structure, confirmed only by what photos actually showed.
  const structure = input.structure ?? (input.packagingType === "other_unknown" ? "unknown" : "confirmed");
  const req = requiredSurfaces(input.packagingType, structure);
  const seenSurfaces = confirmedSurfaces(input.frames);
  const extraSeen = [...seenSurfaces].filter((s) => !req.surfaces.includes(s));
  const surfaces: SurfaceProgress[] = [
    ...req.surfaces.map((s) => ({ surface: s, label: surfaceLabel(s, input.packagingType), required: true, confirmed: seenSurfaces.has(s) })),
    ...(req.extraViews > 0 && extraSeen.length === 0 ? [{ surface: "another_view" as const, label: surfaceLabel("another_view", input.packagingType), required: true, confirmed: false }] : []),
    ...extraSeen.map((s) => ({ surface: s, label: surfaceLabel(s, input.packagingType), required: req.extraViews > 0, confirmed: true }))
  ];
  const missingSurfaces = surfaces.filter((s) => s.required && !s.confirmed);
  const surfacesComplete = missingSurfaces.length === 0;
  // BOTH are needed; neither substitutes for the other.
  const sufficient = evidenceSufficient && surfacesComplete;

  const last = input.frames.at(-1);
  const firstIssue = last?.issues[0];
  const guidance = firstIssue ? QUALITY_GUIDANCE[firstIssue] : null;

  // Count trailing frames that added nothing new (bad quality or no new evidence).
  let unproductive = 0;
  const seen = new Set<EvidenceItem>();
  const productive: boolean[] = input.frames.map((f) => {
    if (f.issues.length) return false;
    const fresh = f.found.some((i) => !seen.has(i));
    f.found.forEach((i) => seen.add(i));
    return fresh;
  });
  for (let i = productive.length - 1; i >= 0 && !productive[i]; i--) unproductive++;
  const offerFallbacks = !sufficient && unproductive >= (input.maxUnproductiveFrames ?? 6);
  const missingSurfaceIds = missingSurfaces.map((s) => s.surface);

  const usableCount = usable.length;
  // Photos of the back/barcode area (not the front) in which the barcode still couldn't be read.
  const barcodeAttempts = usable.filter((f) => !f.found.includes("product_identity") && !f.found.includes("barcode")).length;
  // The autonomous inspection: what is still worth pursuing, the ONE instruction, and when to stop (inspection.ts).
  const inspection = inspect({
    packagingType: input.packagingType, structure, frames: input.frames, attempts: input.attempts ?? [], required,
    requiredSurfaces: req.surfaces, extraViews: req.extraViews, budgetLeft: input.budgetLeft ?? null
  });
  const canContinueWithoutBarcode =
    !sufficient && surfacesComplete && missing.length === 1 && missing[0] === "barcode" && barcodeAttempts >= MIN_BARCODE_ATTEMPTS && !input.barcodeNeededFor;
  let next: NextView | null = null;
  if (inspection.current && inspection.instruction) {
    const legacy = nextView(input.packagingType, captured, missing, usableCount, barcodeAttempts, input.barcodeNeededFor ?? null, seenSurfaces, missingSurfaceIds);
    const v = viewObjective(legacy.view, inspection.current) === inspection.current ? legacy : objectiveView(inspection.current, input.packagingType, missing);
    next = { ...v, short: inspection.instruction.text };
  }
  return {
    items,
    surfaces,
    surfacesComplete,
    structure,
    sufficient,
    nextRequest: next ? (viewObjective(REQUEST_VIEW[nextRequest(input.packagingType, captured, missing, missingSurfaceIds)], inspection.current ?? "front") === inspection.current ? nextRequest(input.packagingType, captured, missing, missingSurfaceIds) : next.request) : null,
    next,
    // Kept for older screens/tests; the scanner no longer offers a button for it (the inspection moves on by itself).
    canContinueWithoutBarcode,
    barcodeNeededFor: input.barcodeNeededFor ?? null,
    guidance,
    offerFallbacks,
    inspection,
    // A positive verdict needs what it always needed: every required detail and surface — or, as before, everything
    // but a barcode that can't be read when the photos alone pin down one exact supported product.
    positiveAllowed: sufficient || (surfacesComplete && missing.length === 1 && missing[0] === "barcode" && !input.barcodeNeededFor)
  };
}

function viewObjective(view: ViewKind, current: ObjectiveId): ObjectiveId | null {
  switch (view) {
    case "front": return "front";
    case "back": return "back";
    case "barcode": return "barcode";
    case "manufacturer": return "manufacturer";
    case "expiry": return "batch_expiry";
    case "side": return current === "barcode" || current === "manufacturer" || current === "another_side" ? current : null;
    default: return null;
  }
}

/** Upload-screen wording for an objective the legacy guidance doesn't cover (e.g. it moved past an exhausted one). */
function objectiveView(id: ObjectiveId, type: PackagingType, missing: EvidenceItem[]): Omit<NextView, "short"> {
  const form = packageForm(type);
  const targets = (items: EvidenceItem[]) => items.filter((i) => missing.includes(i));
  switch (id) {
    case "front": return { view: "front", request: "show_front", title: "Next: Front of the product", reason: "We still need a clear view of the brand and product name.", action: "Upload front view", slotLabel: "Front", targets: targets(["product_identity", "packaging"]) };
    case "back": return { view: "back", request: "show_back_label", title: "Next: Back of the product", reason: "We need to check the back of the pack too.", action: "Upload back view", slotLabel: "Back", targets: targets(["barcode", "manufacturer"]) };
    case "barcode": return { view: "barcode", request: "show_barcode", title: "One more detail: Barcode", reason: "We couldn't read the barcode yet. A closer photo may help.", action: "Upload barcode photo", slotLabel: "Barcode", targets: targets(["barcode"]) };
    case "manufacturer": return { view: "manufacturer", request: "show_manufacturer_details", title: "One more detail: Manufacturer", reason: "Upload the part of the label that says who made the product and where.", action: "Upload manufacturer label", slotLabel: "Manufacturer", targets: targets(["manufacturer"]) };
    case "batch_expiry": return { view: "expiry", request: form === "box" || form === "can" ? "show_bottom" : "move_closer_expiry", title: "One more detail: Batch and expiry", reason: "Products like this carry a batch number and expiry date.", action: "Upload expiry details", slotLabel: "Batch/expiry", targets: targets(["batch_expiry"]) };
    case "another_side": return { view: "side", request: "rotate_slowly", title: "Next: Another side", reason: "Show one more side so we can understand the packaging.", action: "Upload another side", slotLabel: "Another side", targets: [] };
    default: return { view: "extra", request: "rotate_slowly", title: "One more detail", reason: "A detail was visible but not readable. A closer photo may help.", action: "Upload a closer photo", slotLabel: "Detail", targets: [] };
  }
}

function nextRequest(type: PackagingType, captured: Set<EvidenceItem>, missing: EvidenceItem[], missingSurfaces: (Surface | "another_view")[] = []): CaptureRequest {
  if (!captured.has("product_identity") || !captured.has("packaging") || missingSurfaces.includes("front")) return "show_front";
  if (missingSurfaces.includes("back")) return "show_back_label";
  const round = ROUND.includes(type);
  const m = missing[0];
  switch (m) {
    case "barcode":
      return round ? "rotate_slowly" : "show_barcode";
    case "manufacturer":
      return round ? "rotate_slowly" : type === "box_carton" || type === "sachet_pouch" || type === "blister_flat" ? "show_back_label" : "show_manufacturer_details";
    case "batch_expiry":
      return type === "box_carton" || type === "can" ? "show_bottom" : "move_closer_expiry";
    default:
      return missingSurfaces.length ? "rotate_slowly" : "show_back_label";
  }
}

// ---------------------------------------------------------------- package-aware view guidance

export interface VerificationEligibility {
  allowed: boolean;
  /**
   * complete = all required evidence; with_limitations = the inspection found nothing further reasonably obtainable
   * (bounded attempts, or the request budget) — verification runs on the evidence collected and can't be positive
   * unless `positiveAllowed`. (The former explicit "without barcode" choice is now this automatic path: a barcode
   * that can't be read after its bounded attempts is simply left behind.)
   */
  mode: "complete" | "with_limitations" | null;
  /** Required evidence still missing (for the structured rejection). */
  missing: EvidenceItem[];
  /** Required physical surfaces not yet confirmed. */
  missingSurfaces: (Surface | "another_view")[];
}

/**
 * THE rule for whether a person may start verification. Used by the server gate on the public verify
 * endpoint AND by the upload/camera screens to decide which button to show, so the two cannot drift.
 * Inputs are computed server-side (scanProgress), never taken from the request.
 */
export function verificationEligibility(p: Pick<ScanProgress, "sufficient" | "items" | "surfaces"> & { canContinueWithoutBarcode?: boolean; inspection?: Pick<InspectionState, "complete"> | null }): VerificationEligibility {
  const missing = p.items.filter((i) => i.required && !i.captured).map((i) => i.item);
  // Defence in depth: whatever the flags say, a required surface that isn't confirmed blocks a complete verification; only a finished inspection (every objective satisfied, not present or given its bounded attempts —
  // computed by the server from its own records) may proceed without it, and then never to a positive verdict.
  const missingSurfaces = (p.surfaces ?? []).filter((s) => s.required && !s.confirmed).map((s) => s.surface);
  if (!p.surfaces?.length) return { allowed: false, mode: null, missing, missingSurfaces: ["front", "back"] };
  // (A last optional recovery — e.g. a glimpsed security marking — may still be under way: wait for the inspection.)
  if (!missingSurfaces.length && p.sufficient && missing.length === 0 && p.inspection?.complete !== false) return { allowed: true, mode: "complete", missing: [], missingSurfaces: [] };
  if (p.inspection?.complete === true) return { allowed: true, mode: "with_limitations", missing, missingSurfaces };
  return { allowed: false, mode: null, missing, missingSurfaces };
}

/** Unsuccessful barcode photos before "verify with the evidence we have" may be offered. */
export const MIN_BARCODE_ATTEMPTS = 2;

/** Why the barcode is required rather than merely supporting: exact identification, or an evidence conflict. */
export type BarcodeNeed = "identification" | "conflict";

export type PackageForm = "flat" | "box" | "round" | "can" | "unknown";
export function packageForm(type: PackagingType | null | undefined): PackageForm {
  switch (type) {
    case "sachet_pouch":
    case "blister_flat":
      return "flat";
    case "box_carton":
      return "box";
    case "bottle":
    case "jar":
    case "tube":
      return "round";
    case "can":
      return "can";
    default:
      return "unknown";
  }
}

export type ViewKind = "front" | "back" | "side" | "top" | "bottom" | "cap" | "seal" | "barcode" | "manufacturer" | "expiry" | "extra";

export interface NextView {
  view: ViewKind;
  /** Hint sent with the upload so the frame analyser knows what was asked for. */
  request: CaptureRequest;
  /** e.g. "Next: Back of the package" or "One more detail needed: Barcode". */
  title: string;
  /** Why this view is needed, in plain words. */
  reason: string;
  /** Contextual button label, e.g. "Upload back view". */
  action: string;
  /** Short label for the empty slot in the views grid / the current camera checkpoint. */
  slotLabel: string;
  /** One short camera instruction (the scanner shows one line at a time, never a paragraph). */
  short: string;
  /** The evidence checkpoints this step is collecting (lets any screen emphasise the relevant checkpoint). */
  targets: EvidenceItem[];
}

/**
 * The single most useful next view, given what the package is and what is still missing.
 * Only asks for what is still required: a flat sachet is front → back; a carton asks for a side panel
 * only if the back didn't carry the details; round packs ask for the back label, then a turn.
 */
export function nextView(
  type: PackagingType | null | undefined,
  captured: Set<EvidenceItem>,
  missing: EvidenceItem[],
  usableCount: number,
  barcodeAttempts = 0,
  barcodeNeededFor: BarcodeNeed | null = null,
  surfacesSeen: Set<Surface> = new Set(),
  missingSurfaces: (Surface | "another_view")[] = []
): NextView {
  const v = chooseNextView(type, captured, missing, usableCount, barcodeAttempts, barcodeNeededFor, surfacesSeen, missingSurfaces);
  return { ...v, targets: VIEW_TARGETS[v.view].filter((i) => missing.includes(i)) };
}

const VIEW_TARGETS: Record<ViewKind, EvidenceItem[]> = {
  front: ["product_identity", "packaging"],
  back: ["barcode", "manufacturer"],
  side: ["barcode", "manufacturer"],
  top: ["batch_expiry"],
  bottom: ["batch_expiry"],
  cap: [],
  seal: [],
  barcode: ["barcode"],
  manufacturer: ["manufacturer"],
  expiry: ["batch_expiry"],
  extra: []
};

function chooseNextView(
  type: PackagingType | null | undefined,
  captured: Set<EvidenceItem>,
  missing: EvidenceItem[],
  usableCount: number,
  barcodeAttempts: number,
  barcodeNeededFor: BarcodeNeed | null,
  surfacesSeen: Set<Surface>,
  missingSurfaces: (Surface | "another_view")[]
): Omit<NextView, "targets"> {
  const form = packageForm(type);
  const round = form === "round" || form === "can";
  const noun = form === "box" ? "box" : form === "can" ? "can" : form === "round" ? "product" : "package";

  if (!captured.has("product_identity") || !captured.has("packaging") || missingSurfaces.includes("front")) {
    return usableCount === 0
      ? { view: "front", request: "show_front", title: "Start with the front", reason: "The side with the brand and product name helps us identify it.", action: "Upload front view", slotLabel: "Front", short: "Show the front of the product" }
      : { view: "front", request: "show_front", title: "Next: Front of the product", reason: "We still need a clear view of the brand and product name.", action: "Upload front view", slotLabel: "Front", short: "Show the front of the product" };
  }

  const needBarcode = missing.includes("barcode");
  const needMaker = missing.includes("manufacturer");
  // The back must actually have been SEEN (a confirmed back surface) — not merely asked for, and not a second
  // photo of the front. Until then, the back is the next view, whatever evidence the front happened to carry.
  const triedBack = surfacesSeen.has("back");
  if (!triedBack) {
    const reason = needBarcode || needMaker ? "We need the barcode and manufacturer details." : "We need to check the back of the pack too.";
    return round
      ? { view: "back", request: "show_back_label", title: "Next: Back label", reason: `Turn the ${noun} round. ${reason}`, action: "Upload back label", slotLabel: "Back label", short: "Show the back label" }
      : { view: "back", request: "show_back_label", title: `Next: Back of the ${noun}`, reason, action: "Upload back view", slotLabel: "Back", short: `Show the back of the ${noun}` };
  }

  if (needBarcode && needMaker) {
    if (!triedBack) {
      return round
        ? { view: "back", request: "show_back_label", title: "Next: Back label", reason: `Turn the ${noun} round. We need the barcode and manufacturer details.`, action: "Upload back label", slotLabel: "Back label", short: "Show the back label" }
        : { view: "back", request: "show_back_label", title: `Next: Back of the ${noun}`, reason: "We need the barcode and manufacturer details.", action: "Upload back view", slotLabel: "Back", short: `Show the back of the ${noun}` };
    }
    if (form === "box" || round) {
      return { view: "side", request: round ? "rotate_slowly" : "show_back_label", title: "Next: Another side", reason: round ? `Turn the ${noun} a little further. The barcode and manufacturer details weren't in the photos so far.` : "The barcode and manufacturer details weren't in the photos so far. They're often on a side panel.", action: "Upload another side", slotLabel: "Side", short: round ? "Rotate slightly to show the label" : "Show a side panel" };
    }
    return { view: "back", request: "show_back_label", title: "One more try: Back of the package", reason: "We couldn't read the barcode or manufacturer details. Upload a closer, sharper photo of the back.", action: "Upload back view", slotLabel: "Back", short: "Move closer to the back label" };
  }
  if (needBarcode) {
    return triedBack
      ? {
          view: "barcode", request: "show_barcode", title: "One more detail needed: Barcode",
          reason: barcodeAttempts >= MIN_BARCODE_ATTEMPTS
            ? barcodeNeededFor === "identification"
              ? "We need the barcode to confirm exactly which product this is. Move close so the barcode fills the photo, hold steady and avoid glare."
              : barcodeNeededFor === "conflict"
                ? "Your photos show different product details, so we need the barcode to confirm the product. Move close so the barcode fills the photo, hold steady and avoid glare."
                : "We still couldn't read the barcode clearly. Move close so the barcode fills the photo, hold steady and avoid glare."
            : "We couldn't read the barcode clearly. Upload a closer photo of the barcode.",
          action: "Upload barcode photo", slotLabel: "Barcode",
          short: barcodeAttempts >= MIN_BARCODE_ATTEMPTS ? "Keep the barcode flat and in frame" : "Move closer to the barcode"
        }
      : { view: "barcode", request: "show_barcode", title: round ? "Next: Barcode side" : "Next: Barcode", reason: round ? `Turn the ${noun} to show the barcode.` : "We need to read the barcode.", action: round ? "Upload barcode side" : "Upload barcode photo", slotLabel: "Barcode", short: round ? "Turn to show the barcode" : "Show the barcode" };
  }
  if (!needBarcode && !needMaker && !missing.includes("batch_expiry") && missingSurfaces.length) {
    // Evidence is in, but the structure is still uncertain: one more distinct surface, never an invented geometry.
    return round
      ? { view: "side", request: "rotate_slowly", title: "Next: Another part of the label", reason: `Turn the ${noun} a little further so we can see more of it.`, action: "Upload another view", slotLabel: "Another side", short: "Rotate slightly to show more" }
      : { view: "side", request: "rotate_slowly", title: "Next: Another side", reason: "Show one more side so we can understand the packaging.", action: "Upload another side", slotLabel: "Another side", short: "Show another side of the product" };
  }
  if (needMaker) {
    return { view: "manufacturer", request: "show_manufacturer_details", title: "One more detail needed: Manufacturer", reason: "Upload the part of the label that says who made the product and where.", action: "Upload manufacturer label", slotLabel: "Manufacturer", short: "Show the manufacturer details" };
  }
  // Only batch/expiry left (required for some categories such as medicines).
  return {
    view: "expiry",
    request: form === "box" || form === "can" ? "show_bottom" : "move_closer_expiry",
    title: "One more detail needed: Batch and expiry",
    reason: form === "box" || form === "can" ? "Products like this need the batch number and expiry date. They're often on the bottom or an end flap." : "Products like this need the batch number and expiry date. Move close so the printing is readable.",
    action: "Upload expiry details",
    slotLabel: "Batch/expiry",
    short: "Show the batch and expiry area"
  };
}

const REQUEST_VIEW: Record<CaptureRequest, ViewKind> = {
  show_front: "front",
  show_back_label: "back",
  show_barcode: "barcode",
  show_manufacturer_details: "manufacturer",
  show_bottom: "expiry",
  move_closer_expiry: "expiry",
  rotate_slowly: "side"
};

const SURFACE_VIEW: Record<Surface, ViewKind> = {
  front: "front", back: "back", left_side: "side", right_side: "side", label_section: "side", top: "top", bottom: "bottom", base: "bottom",
  cap: "cap", seal: "seal", other: "extra"
};
const SURFACE_PRIORITY: Surface[] = ["front", "back", "left_side", "right_side", "label_section", "top", "bottom", "base", "cap", "seal", "other"];

/**
 * What one photo shows: the confirmed surface the analyser OBSERVED; without one, what the evidence in it implies.
 * Never what was merely asked for (a photo taken after "Show the back" is not the back unless it shows the back).
 * `request` is accepted for backwards compatibility and deliberately ignored.
 */
export function viewOf(found: EvidenceItem[], _request?: CaptureRequest | null, surfaces: SurfaceObservation[] = []): ViewKind {
  const confirmed = surfaces.filter(confirmsSurface).map((o) => o.surface);
  const top = SURFACE_PRIORITY.find((s) => confirmed.includes(s));
  if (top) return SURFACE_VIEW[top];
  if (found.includes("product_identity")) return "front";
  if (found.includes("barcode") && found.includes("manufacturer")) return "back";
  if (found.includes("barcode")) return "barcode";
  if (found.includes("manufacturer")) return "manufacturer";
  if (found.includes("batch_expiry")) return "expiry";
  return "extra";
}

export function viewLabel(view: ViewKind, type: PackagingType | null | undefined): string {
  const round = ["round", "can"].includes(packageForm(type));
  switch (view) {
    case "front": return "Front";
    case "back": return round ? "Back label" : "Back";
    case "side": return "Side";
    case "top": return "Top";
    case "bottom": return "Bottom";
    case "cap": return "Cap";
    case "seal": return "Seal";
    case "barcode": return "Barcode";
    case "manufacturer": return "Manufacturer";
    case "expiry": return "Batch/expiry";
    default: return "Unclear view";
  }
}

/** Concise per-photo feedback (no model internals). */
export const FOUND_LABELS: Record<EvidenceItem, string> = {
  product_identity: "Product identified",
  packaging: "Packaging recognised",
  barcode: "Barcode read",
  manufacturer: "Manufacturer found",
  batch_expiry: "Batch/expiry read"
};

/** Compact AI-check labels: done vs pending. */
export const CHECK_LABELS: Record<EvidenceItem, { done: string; pending: string }> = {
  product_identity: { done: "Product identified", pending: "Product" },
  packaging: { done: "Packaging seen", pending: "Packaging" },
  barcode: { done: "Barcode read", pending: "Barcode" },
  manufacturer: { done: "Manufacturer found", pending: "Manufacturer" },
  batch_expiry: { done: "Batch/expiry read", pending: "Batch/expiry" }
};

export const CAPTURE_REQUESTS = Object.keys(REQUEST_VIEW) as CaptureRequest[];

