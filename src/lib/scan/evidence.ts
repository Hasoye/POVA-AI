/**
 * Adaptive scanning (PRD §7–§10): "Scan until we have enough reliable evidence."
 * No fixed side count. Progress is shown per evidence item, and the scanner asks
 * for the exact missing detail, then stops once evidence is sufficient.
 */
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

/** What a single captured frame contributed, as reported by the on-device/server frame analyser. */
export interface FrameEvidence {
  frameId: string;
  issues: QualityIssue[];
  found: EvidenceItem[];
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
  show_barcode: "Show the barcode.",
  show_manufacturer_details: "Show the manufacturer details.",
  show_bottom: "Show the bottom of the package.",
  move_closer_expiry: "Move closer to the expiry date.",
  rotate_slowly: "Slowly rotate the bottle."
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
  too_far: "Move closer so the product fills the frame",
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
  blur: "Hold steady.",
  motion_blur: "Hold steady.",
  poor_lighting: "Find better lighting.",
  glare: "Reduce glare.",
  too_far: "Move closer.",
  out_of_frame: "Keep the product inside the frame.",
  text_hidden: "Make sure the label text is visible."
};

const ROUND: PackagingType[] = ["bottle", "jar", "can", "tube"];

/** Required evidence. batch_expiry is required only when the category needs it (e.g. medicines). */
export function requiredEvidence(opts: { requireBatchExpiry: boolean }): EvidenceItem[] {
  const base: EvidenceItem[] = ["product_identity", "packaging", "barcode", "manufacturer"];
  return opts.requireBatchExpiry ? [...base, "batch_expiry"] : base;
}

export interface ScanProgress {
  items: { item: EvidenceItem; label: string; captured: boolean; required: boolean }[];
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
}

export function scanProgress(input: {
  packagingType: PackagingType;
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
  const sufficient = missing.length === 0;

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

  const usableCount = usable.length;
  // Photos of the back/barcode area (not the front) in which the barcode still couldn't be read.
  const barcodeAttempts = usable.filter((f) => !f.found.includes("product_identity") && !f.found.includes("barcode")).length;
  return {
    items,
    sufficient,
    nextRequest: sufficient ? null : nextRequest(input.packagingType, captured, missing),
    next: sufficient ? null : nextView(input.packagingType, captured, missing, usableCount, barcodeAttempts, input.barcodeNeededFor ?? null),
    canContinueWithoutBarcode:
      !sufficient && missing.length === 1 && missing[0] === "barcode" && barcodeAttempts >= MIN_BARCODE_ATTEMPTS && !input.barcodeNeededFor,
    barcodeNeededFor: input.barcodeNeededFor ?? null,
    guidance,
    offerFallbacks
  };
}

function nextRequest(type: PackagingType, captured: Set<EvidenceItem>, missing: EvidenceItem[]): CaptureRequest {
  if (!captured.has("product_identity") || !captured.has("packaging")) return "show_front";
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
      return "show_back_label";
  }
}

// ---------------------------------------------------------------- package-aware view guidance

export interface VerificationEligibility {
  allowed: boolean;
  /** complete = all required evidence; without_barcode = barcode unreadable after repeated photos, everything else in place. */
  mode: "complete" | "without_barcode" | null;
  /** Required evidence still missing (for the structured rejection). */
  missing: EvidenceItem[];
}

/**
 * THE rule for whether a person may start verification. Used by the server gate on the public verify
 * endpoint AND by the upload/camera screens to decide which button to show, so the two cannot drift.
 * Inputs are computed server-side (scanProgress), never taken from the request.
 */
export function verificationEligibility(p: Pick<ScanProgress, "sufficient" | "canContinueWithoutBarcode" | "items">): VerificationEligibility {
  const missing = p.items.filter((i) => i.required && !i.captured).map((i) => i.item);
  if (p.sufficient) return { allowed: true, mode: "complete", missing: [] };
  if (p.canContinueWithoutBarcode) return { allowed: true, mode: "without_barcode", missing };
  return { allowed: false, mode: null, missing };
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

export type ViewKind = "front" | "back" | "side" | "barcode" | "manufacturer" | "expiry" | "extra";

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
  barcodeNeededFor: BarcodeNeed | null = null
): NextView {
  const v = chooseNextView(type, captured, missing, usableCount, barcodeAttempts, barcodeNeededFor);
  return { ...v, targets: VIEW_TARGETS[v.view].filter((i) => missing.includes(i)) };
}

const VIEW_TARGETS: Record<ViewKind, EvidenceItem[]> = {
  front: ["product_identity", "packaging"],
  back: ["barcode", "manufacturer"],
  side: ["barcode", "manufacturer"],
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
  barcodeNeededFor: BarcodeNeed | null
): Omit<NextView, "targets"> {
  const form = packageForm(type);
  const round = form === "round" || form === "can";
  const noun = form === "box" ? "box" : form === "can" ? "can" : form === "round" ? "product" : "package";

  if (!captured.has("product_identity") || !captured.has("packaging")) {
    return usableCount === 0
      ? { view: "front", request: "show_front", title: "Start with the front", reason: "The side with the brand and product name helps us identify it.", action: "Upload front view", slotLabel: "Front", short: "Show the front of the product" }
      : { view: "front", request: "show_front", title: "Next: Front of the product", reason: "We still need a clear view of the brand and product name.", action: "Upload front view", slotLabel: "Front", short: "Show the front of the product" };
  }

  const needBarcode = missing.includes("barcode");
  const needMaker = missing.includes("manufacturer");
  // Has the user already shown something other than the front? Then the details weren't where we expected.
  const triedBack = usableCount >= 2;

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

/** What one photo shows, inferred from the evidence found in it (falls back to what was asked for). */
export function viewOf(found: EvidenceItem[], request: CaptureRequest | null): ViewKind {
  if (found.includes("product_identity")) return "front";
  if (found.includes("barcode") && found.includes("manufacturer")) return "back";
  if (found.includes("barcode")) return "barcode";
  if (found.includes("manufacturer")) return request === "rotate_slowly" ? "side" : request === "show_back_label" ? "back" : request === "show_barcode" ? "barcode" : "manufacturer";
  if (found.includes("batch_expiry")) return "expiry";
  if (found.includes("packaging")) return request ? REQUEST_VIEW[request] : "extra";
  return request ? REQUEST_VIEW[request] : "extra";
}

export function viewLabel(view: ViewKind, type: PackagingType | null | undefined): string {
  const round = ["round", "can"].includes(packageForm(type));
  switch (view) {
    case "front": return "Front";
    case "back": return round ? "Back label" : "Back";
    case "side": return "Side";
    case "barcode": return "Barcode";
    case "manufacturer": return "Manufacturer";
    case "expiry": return "Batch/expiry";
    default: return "Extra view";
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

