/**
 * Autonomous product inspection — the deterministic half of "the user presents the product, the AI manages the
 * inspection". The AI reports what each photo shows (surfaces, legible evidence, details it could see but not
 * read, details it is sure are not printed on a face, a suggested physical movement). This module — pure, shared by
 * the server and the screens, unit tested — decides from those observations:
 *
 *   • which inspection objectives are still worth pursuing, in what order, and with which ONE instruction;
 *   • when an objective has had a reasonable, bounded number of attempts and must be left behind (no buttons, no
 *     confirmations — the inspection just moves on);
 *   • the state of every evidence category (captured / partly visible / unreadable / not found / not present /
 *     not applicable / not checked) — never "absent" just because nothing was detected;
 *   • when the inspection is complete (everything obtainable obtained, or no reasonable opportunity left, or the
 *     scan's request budget is down to the reserve kept for verification);
 *   • what the results page must say about what could not be established.
 *
 * Completing an inspection says nothing about authenticity. The verification engine still needs identity,
 * trusted references and a real comparison, and an inspection completed WITH limitations can never produce a
 * positive verdict (see `positiveAllowed`). Missing evidence is a limitation, never a counterfeit signal.
 *
 * Nothing here trusts the model blindly: a suggested movement is used only if it targets the objective being
 * pursued, suits the packaging form and isn't about a detail confirmed absent; instructions are composed from
 * fixed phrases (packaging text is untrusted data and never reaches the screen as an instruction).
 */
import type { EvidenceItem, FrameEvidence, PackagingType, QualityIssue, StructureConfidence, Surface } from "./evidence";
import { confirmsSurface, packageForm } from "./evidence";

// ---------------------------------------------------------------- observations (from the frame analysis)

/** Details beyond the five core evidence items. Recorded and reported; pursued at most once if seen but unreadable. */
export const EXTRA_DETAILS = ["qr_code", "serial_number", "ingredients", "regulatory_marking", "security_feature"] as const;
export type ExtraDetail = (typeof EXTRA_DETAILS)[number];
export type Detail = EvidenceItem | ExtraDetail;

/** Why a detail that IS visible couldn't be read. */
export const UNCLEAR_REASONS = ["too_small", "glare", "blur", "partially_visible", "curved", "obscured", "angle", "dark"] as const;
export type UnclearReason = (typeof UNCLEAR_REASONS)[number];

/** Physical movements the frame analysis may suggest. Composed into text here; never free text from the model. */
export const GUIDANCE_ACTIONS = ["none", "move_closer", "move_back", "centre", "hold_still", "tilt_towards", "tilt_up", "tilt_down",
  "turn_left", "turn_right", "rotate_slowly", "turn_over", "show_side", "show_top", "show_underside", "show_lid", "reduce_glare", "brighter", "uncover"] as const;
export type GuidanceAction = (typeof GUIDANCE_ACTIONS)[number];

/** What one usable photo added beyond FrameEvidence (all optional: older photos simply have none). */
export interface FrameDetails {
  /** Visible but not legible, and why. */
  unclear?: { detail: Detail; reason: UnclearReason }[];
  /** The model is sure this detail is not printed on the face(s) shown (the face is fully visible). */
  absent?: Detail[];
  /** Extra details legible in this photo. */
  extras?: ExtraDetail[];
  /** One suggested movement and what it is for. */
  suggestion?: { action: GuidanceAction; target: Detail | "front" | "back" | "any" } | null;
  /** Uploaded photos only (Phase 35): capture problems in PART of a photo that was still read (partially readable). */
  partial?: QualityIssue[];
  /** Uploaded photos only: what an UNUSABLE photo's reading saw but couldn't read — for its retry instruction only. */
  retakeUnclear?: { detail: Detail; reason: UnclearReason }[];
}
export type InspectedFrame = FrameEvidence & FrameDetails;

/**
 * One inspection attempt, recorded by the server for EVERY analysed photo (and for a held, unchanged view the
 * scanner reports after a while). Durable: replacing or removing a photo never resets it.
 */
export interface InspectionAttempt {
  objective: ObjectiveId;
  /** The objective was achieved by this photo. */
  achieved: boolean;
  /** The photo added anything new (evidence, a surface, a detail now visible) even if not the objective. */
  productive: boolean;
  /** The instruction that was on screen. */
  instruction: string;
  /** No photo: the person held a view the scanner had already seen for a while. */
  idle?: boolean;
  /** No photo: the person said they can't find this detail ("Can't find it?"). Ends the objective, never "absent". */
  skipped?: boolean;
}

// ---------------------------------------------------------------- objectives

export type ObjectiveId = "front" | "back" | "barcode" | "manufacturer" | "batch_expiry" | "another_side" | `detail:${ExtraDetail}`;
export type ObjectiveState = "satisfied" | "absent" | "pursuing" | "exhausted";

/** Attempts without progress before an objective is left behind. */
export const OBJECTIVE_ATTEMPTS: Record<"front" | "back" | "barcode" | "manufacturer" | "batch_expiry" | "another_side" | "detail", number> = {
  front: 3, back: 3, barcode: 3, manufacturer: 3, batch_expiry: 3, another_side: 2, detail: 1
};
/** Analysed photos after which no further objective is pursued (the scan's request budget is lower still). */
export const MAX_INSPECTION_FRAMES = 8;
/** A held view counts as an (idle) attempt only after this long without a new view. */
export const IDLE_ATTEMPT_MS = 8000;
/**
 * Analysed photos in which NOTHING at all could be read (no detail, no confirmed side, nothing even partly visible)
 * after which the inspection stops pursuing: more photos of the same kind won't help, and the person is offered
 * alternatives instead of an endless loop. Never a verdict by itself (see evidence gate / engine).
 */
export const NO_EVIDENCE_FRAMES = 4;
/** Details the person may say they can't find (optional for a positive result only under the existing rule). */
export const SKIPPABLE: readonly ObjectiveId[] = ["barcode"];

const limitOf = (id: ObjectiveId) => OBJECTIVE_ATTEMPTS[id.startsWith("detail:") ? "detail" : (id as Exclude<ObjectiveId, `detail:${string}`>)];

export type EvidenceState = "captured" | "partial" | "unreadable" | "not_detected" | "absent" | "not_applicable" | "unknown";

export interface InspectionInput {
  packagingType: PackagingType;
  structure: StructureConfidence;
  frames: InspectedFrame[];
  attempts: InspectionAttempt[];
  /** Required evidence (requiredEvidence()). */
  required: EvidenceItem[];
  /** Required surfaces and whether one more distinct surface is needed (requiredSurfaces()). */
  requiredSurfaces: Surface[];
  extraViews: number;
  /** Frame analyses still possible before only the verification reserve is left (null = unknown/unlimited). */
  budgetLeft?: number | null;
}

export interface Instruction { objective: ObjectiveId; text: string }
export interface Limitation { code: string; text: string }
export interface SummaryItem { detail: Detail; label: string; state: EvidenceState; stateLabel: string }

export interface InspectionState {
  objectives: { id: ObjectiveId; state: ObjectiveState; attempts: number; limit: number }[];
  current: ObjectiveId | null;
  instruction: Instruction | null;
  /** Nothing further is worth pursuing: verification may start with the evidence collected. */
  complete: boolean;
  completion: "all_evidence" | "no_further_opportunities" | "budget" | null;
  evidence: Record<Detail, EvidenceState>;
  summary: SummaryItem[];
  limitations: Limitation[];
  /** Analysed photos so far (attempt records that weren't idle). */
  analysed: number;
  /** Nothing at all has been read from any usable photo yet (unknown/unreadable product, or no AI reading). */
  noEvidence: boolean;
  /** Objectives currently pursued that the person may skip with "Can't find it?". */
  skippable: ObjectiveId[];
}

// ---------------------------------------------------------------- wording (fixed phrases only)

export const DETAIL_LABELS: Record<Detail, string> = {
  product_identity: "Product identity", packaging: "Packaging", barcode: "Barcode", manufacturer: "Manufacturer", batch_expiry: "Batch or expiry",
  qr_code: "QR code", serial_number: "Serial number", ingredients: "Ingredients", regulatory_marking: "Regulatory marking", security_feature: "Security marking"
};
/** How a detail is named inside an instruction. */
const TARGET: Record<Detail | "front" | "back", string> = {
  product_identity: "product name", packaging: "packaging", barcode: "barcode", manufacturer: "manufacturer's details", batch_expiry: "batch or expiry date",
  qr_code: "QR code", serial_number: "serial number", ingredients: "ingredients label", regulatory_marking: "regulatory marking", security_feature: "security marking",
  front: "front", back: "back label"
};
export const STATE_LABELS: Record<EvidenceState, string> = {
  captured: "Captured", partial: "Partly visible", unreadable: "Unreadable", not_detected: "Not found", absent: "Not present",
  not_applicable: "Not applicable", unknown: "Not checked"
};

export function nounFor(type: PackagingType | null | undefined): string {
  switch (type) {
    case "box_carton": return "box";
    case "bottle": return "bottle";
    case "jar": return "jar";
    case "tube": return "tube";
    case "can": return "can";
    case "sachet_pouch":
    case "blister_flat": return "pack";
    default: return "product";
  }
}

const cap = (s: string) => `${s[0]?.toUpperCase() ?? ""}${s.slice(1)}`;

/** Movement → phrase. `t` = what it's for, `n` = the product noun. */
const ACTION_TEXT: Record<Exclude<GuidanceAction, "none">, (t: string, n: string) => string> = {
  move_closer: () => "Bring the product slightly closer",
  move_back: () => "Move the product slightly back",
  centre: () => "Keep the product inside the frame",
  hold_still: () => "Keep still for a moment",
  tilt_towards: () => "Tilt the product slightly",
  tilt_up: () => "Tilt the product slightly",
  tilt_down: () => "Tilt the product slightly",
  turn_left: (t) => `Turn the product to show the ${t}`,
  turn_right: (t) => `Turn the product to show the ${t}`,
  rotate_slowly: (t, n) => `Turn the ${n} to show the ${t}`,
  turn_over: () => "Show the back of the product",
  show_side: () => "Show another side",
  show_top: (_t, n) => `Show the top of the ${n}`,
  show_underside: (_t, n) => `Show the bottom of the ${n}`,
  show_lid: () => "Show the lid or cap",
  reduce_glare: () => "Tilt the product slightly",
  brighter: () => "Move somewhere brighter",
  uncover: (t) => `Move your fingers off the ${t}`
};

/** Movements that make physical sense for a packaging form (unknown forms: only generic ones). */
function actionFits(action: GuidanceAction, type: PackagingType): boolean {
  const form = packageForm(type);
  if (action === "none") return false;
  if (action === "rotate_slowly") return form === "round" || form === "can" || form === "unknown";
  if (action === "show_lid") return form === "round" || form === "can";
  if (action === "turn_over") return form === "flat" || form === "box" || form === "unknown";
  if (action === "show_side") return form === "box" || form === "unknown";
  return true;
}

/** Recovery phrase for a detail that is visible but unreadable, by reason. */
const RECOVERY: Record<UnclearReason, (t: string, n: string) => string> = {
  too_small: (t) => `Bring the ${t} slightly closer`,
  glare: () => "Tilt the product slightly",
  blur: () => "Keep still for a moment",
  partially_visible: (t) => `Show the whole ${t}`,
  curved: (t, n) => `Turn the ${n} to show the whole ${t}`,
  obscured: (t) => `Move your fingers off the ${t}`,
  angle: () => "Tilt the product slightly",
  dark: () => "Move somewhere brighter"
};

/**
 * Spatial awareness: the areas of a pack of this form, in a sensible exploring order, each with the physical movement
 * that brings it into view. A detail that has NOT been seen is looked for on an area that hasn't been shown yet — the
 * scanner never assumes where a barcode, manufacturer or batch marking is printed, and never asks to "bring it closer"
 * before it has been located.
 */
interface Area { surfaces: Surface[]; move: (n: string) => string }
function areasFor(type: PackagingType): Area[] {
  const form = packageForm(type);
  if (form === "round" || form === "can") return [
    { surfaces: ["back"], move: (n) => `Turn the ${n} to show the back label` },
    { surfaces: ["label_section", "left_side", "right_side"], move: () => "Show another side" },
    { surfaces: ["bottom", "base"], move: (n) => `Show the bottom of the ${n}` },
    { surfaces: ["cap", "top", "seal"], move: () => "Show the lid or cap" }
  ];
  if (form === "box") return [
    { surfaces: ["back"], move: () => "Show the back of the product" },
    { surfaces: ["left_side", "right_side"], move: () => "Show another side" },
    { surfaces: ["bottom", "base"], move: () => "Show the bottom of the box" },
    { surfaces: ["top", "seal"], move: () => "Show the top of the box" }
  ];
  if (form === "flat") return [
    { surfaces: ["back"], move: () => "Show the back of the product" },
    { surfaces: ["seal", "top", "bottom", "label_section"], move: (n) => `Show the edges of the ${n}` }
  ];
  return [
    { surfaces: ["back"], move: () => "Show the back of the product" },
    { surfaces: ["left_side", "right_side", "label_section"], move: () => "Show another side" },
    { surfaces: ["bottom", "base"], move: () => "Show the bottom of the product" }
  ];
}
/** The plain request for a detail, asked first; then the areas not shown yet (the scanner never guesses where it is). */
const ASK: Partial<Record<ObjectiveId, string>> = {
  // With a usual location as a hint (a suggestion, not a claim about this product).
  barcode: "Show the barcode (check the back or side)", manufacturer: "Show manufacturer details (usually on the back)",
  batch_expiry: "Show the expiry date (check the bottom or back)"
};
const MAX_INSTRUCTION = 52;

/** Alternatives, in order, for an objective whose detail hasn't been seen at all (adapted to form and to what was seen). */
function searchPhrases(obj: ObjectiveId, type: PackagingType, noun: string, firstPhoto: boolean, seen: Set<Surface>): string[] {
  const form = packageForm(type);
  const round = form === "round" || form === "can";
  switch (obj) {
    case "front":
      // Same plain request; if the name is there but small, closer. (firstPhoto kept for signature compatibility.)
      void firstPhoto;
      // A new surface first; once the front has been seen but the name not read, ask for the name itself.
      return [seen.has("front") ? "Show the product name (usually on the front)" : "Show the front of the product", "Bring the product slightly closer"];
    case "back":
      // The specific request, repeated if needed — clearer than vaguer alternatives ("show another side").
      return round ? [`Turn the ${noun} to show the back label`] : ["Show the back of the product"];
    case "barcode":
    case "manufacturer":
    case "batch_expiry": {
      // Not located yet: move to an area not shown so far (with the purpose, if it fits); once every area has been
      // shown, the detail may just be too small to notice — then (and only then) closer.
      const areas = areasFor(type);
      const unseen = areas.filter((a) => !a.surfaces.some((x) => seen.has(x)));
      const moves = [...unseen, ...areas.filter((a) => !unseen.includes(a))].map((a) => a.move(noun)).filter((m) => m.length <= MAX_INSTRUCTION);
      const ask = ASK[obj] ?? "Show another side";
      return [ask, ...moves.slice(0, Math.max(1, unseen.length)), "Bring the product slightly closer", ...moves.slice(unseen.length)];
    }
    case "another_side":
      return ["Show another side", `Show the top of the ${noun}`];
    default: {
      const t = TARGET[obj.slice("detail:".length) as ExtraDetail];
      return [`Bring the ${t} slightly closer`];
    }
  }
}

// ---------------------------------------------------------------- the inspection

/** Extra details worth one more photo when glimpsed (identifying marks); others are only recorded. */
const PURSUED_EXTRAS: ExtraDetail[] = ["security_feature", "serial_number", "qr_code"];
const CORE_ORDER: ObjectiveId[] = ["front", "back", "barcode", "manufacturer", "batch_expiry", "another_side"];

export function inspect(input: InspectionInput): InspectionState {
  const usable = input.frames.filter((f) => f.issues.length === 0);
  const captured = new Set<Detail>([...usable.flatMap((f) => f.found), ...usable.flatMap((f) => f.extras ?? [])]);
  const confirmedSurfaces = new Set<Surface>();
  for (const f of usable) for (const o of f.surfaces ?? []) if (confirmsSurface(o)) confirmedSurfaces.add(o.surface);
  const noun = nounFor(input.packagingType);
  const form = packageForm(input.packagingType);

  // Latest "visible but unreadable" sighting per detail (the most recent tells us what to fix now).
  const unclear = new Map<Detail, UnclearReason>();
  for (const f of usable) for (const u of f.unclear ?? []) if (!captured.has(u.detail)) unclear.set(u.detail, u.reason);
  // "Not present": reported absent on enough DISTINCT confirmed faces to cover the pack, never seen otherwise.
  const absentOn = new Map<Detail, Set<Surface>>();
  for (const f of usable) {
    const faces = (f.surfaces ?? []).filter(confirmsSurface).map((o) => o.surface);
    for (const d of f.absent ?? []) for (const s of faces) (absentOn.get(d) ?? absentOn.set(d, new Set()).get(d))?.add(s);
  }
  const coverage = form === "flat" ? 2 : 3;
  const isAbsent = (d: Detail) => !captured.has(d) && !unclear.has(d) && (absentOn.get(d)?.size ?? 0) >= coverage && input.structure === "confirmed";

  const failures = new Map<ObjectiveId, number>();
  for (const a of input.attempts) if (!a.achieved && (a.idle || a.skipped || !a.productive)) failures.set(a.objective, (failures.get(a.objective) ?? 0) + 1);
  const skipped = new Set(input.attempts.filter((a) => a.skipped).map((a) => a.objective));
  const analysed = input.attempts.filter((a) => !a.idle && !a.skipped).length;
  // Nothing read at all so far (no detail, no confirmed side, nothing even partly visible).
  // (Durable: a scan whose photos once showed something — later removed or replaced — is not "unreadable".)
  const noEvidence = captured.size === 0 && confirmedSurfaces.size === 0 && unclear.size === 0
    && !input.attempts.some((a) => a.achieved || a.productive);
  const lastInstruction = new Map<ObjectiveId, string>();
  for (const a of input.attempts) lastInstruction.set(a.objective, a.instruction);

  const needsBatch = input.required.includes("batch_expiry");
  const extraSeen = [...confirmedSurfaces].filter((s) => !input.requiredSurfaces.includes(s));
  const satisfied: Record<ObjectiveId, boolean> = {
    front: confirmedSurfaces.has("front") && captured.has("product_identity") && captured.has("packaging"),
    back: !input.requiredSurfaces.includes("back") || confirmedSurfaces.has("back"),
    barcode: captured.has("barcode"),
    manufacturer: captured.has("manufacturer"),
    batch_expiry: captured.has("batch_expiry"),
    another_side: input.extraViews === 0 || extraSeen.length > 0
  } as Record<ObjectiveId, boolean>;

  const ids: ObjectiveId[] = CORE_ORDER.filter((id) => id !== "batch_expiry" || needsBatch);
  // An identifying extra (security marking, serial number, QR code) seen but unreadable gets ONE recovery attempt,
  // after the core objectives — at most one such detail per scan, so optional evidence never costs more than a photo.
  const recoverable = PURSUED_EXTRAS.find((d) => unclear.has(d) && !captured.has(d));
  if (recoverable) ids.push(`detail:${recoverable}`);
  for (const id of ids) if (id.startsWith("detail:")) satisfied[id] = captured.has(id.slice(7) as ExtraDetail);

  const budgetOut = input.budgetLeft !== null && input.budgetLeft !== undefined && input.budgetLeft <= 0;
  const framesOut = analysed >= MAX_INSPECTION_FRAMES || (noEvidence && analysed >= NO_EVIDENCE_FRAMES);
  const objectives = ids.map((id) => {
    const attempts = failures.get(id) ?? 0;
    const limit = limitOf(id);
    const detail = id.startsWith("detail:") ? (id.slice(7) as Detail) : id === "front" || id === "back" || id === "another_side" ? null : (id as Detail);
    const state: ObjectiveState = satisfied[id] ? "satisfied" : detail && isAbsent(detail) ? "absent"
      : attempts >= limit || skipped.has(id) || budgetOut || framesOut ? "exhausted" : "pursuing";
    return { id, state, attempts, limit };
  });
  const pursuing = objectives.filter((o) => o.state === "pursuing");

  // Which objective now: one whose detail is visible-but-unreadable in the LATEST photo comes first (the person is
  // holding that side right now), otherwise the first still worth pursuing. The front is always first until seen.
  const latest = usable.at(-1);
  const hot = pursuing.find((o) => o.id !== "front" && (latest?.unclear ?? []).some((u) => objectiveFor(u.detail) === o.id));
  const frontPending = pursuing.find((o) => o.id === "front");
  const currentObj = frontPending ?? hot ?? pursuing[0] ?? null;
  const complete = usable.length > 0 && currentObj === null;

  let instruction: Instruction | null = null;
  if (currentObj) {
    const id = currentObj.id;
    const detail = id.startsWith("detail:") ? (id.slice(7) as Detail) : id === "front" ? "product_identity" : (id as Detail);
    // "Visible but unreadable" guidance (closer, glare…) only while the person is holding that view — i.e. when the
    // LATEST photo showed it so. An older sighting no longer replaces the contextual request (Phase 33: on device a
    // stale sighting kept "Show manufacturer details (usually on the back)" from ever appearing).
    const reason = latest?.unclear?.find((u) => u.detail === detail)?.reason;
    const target = id === "back" ? TARGET.back : id === "front" ? (confirmedSurfaces.has("front") ? TARGET.product_identity : TARGET.front) : TARGET[detail] ?? "label";
    const options: string[] = [];
    // 1. A detail we can see but not read: fix THAT (closer, glare, angle…).
    if (reason && id !== "another_side" && id !== "back") options.push(RECOVERY[reason](target, noun));
    // 1b. A detail not seen at all yet (barcode, manufacturer, batch/expiry): ask for it plainly, with where it usually
    //     is, BEFORE any generic movement the model suggested — otherwise a live model's "show the back" / "show
    //     another side" always replaced the contextual request (observed on device, Phase 32). Once it has been asked
    //     without result, the suggestion and the area search follow as before.
    const spatialAsk = (id === "barcode" || id === "manufacturer" || id === "batch_expiry") && !reason ? ASK[id] : undefined;
    if (spatialAsk) options.push(spatialAsk);
    // 2. The model's suggested movement, if it is for this objective and makes physical sense here.
    const s = latest?.suggestion;
    if (s && s.action !== "none" && actionFits(s.action, input.packagingType) && (s.target === "any" || s.target === id || s.target === detail)
      && !(s.target !== "any" && s.target !== "front" && s.target !== "back" && isAbsent(s.target))) {
      options.push(ACTION_TEXT[s.action](target, noun));
    }
    // 3. Form-aware search alternatives, advancing with each unproductive attempt.
    const search = searchPhrases(id, input.packagingType, noun, usable.length === 0, confirmedSurfaces);
    // Spatial objectives already advance with what has been SEEN; the others advance with unproductive attempts.
    const spatial = id === "barcode" || id === "manufacturer" || id === "batch_expiry";
    options.push(...(spatial ? search : search.slice(Math.min(currentObj.attempts, search.length - 1))), ...search);
    // Never repeat an instruction already given for this objective while an untried one exists (and never the one
    // that just failed).
    const last = currentObj.attempts > 0 ? lastInstruction.get(id) : undefined;
    // (Only instructions that were followed WITHOUT result count: one that led to other useful evidence may be repeated.)
    const issued = new Set(input.attempts.filter((a) => a.objective === id && !a.achieved && !a.productive).map((a) => a.instruction));
    const text = options.find((o) => !issued.has(o)) ?? options.find((o) => o !== last) ?? options[0] ?? "Show another side of the product";
    instruction = { objective: id, text: cap(text) };
  }

  // Evidence states.
  const evidence = {} as Record<Detail, EvidenceState>;
  const all: Detail[] = ["product_identity", "packaging", "barcode", "manufacturer", "batch_expiry", ...EXTRA_DETAILS];
  const objOf = (d: Detail) => objectives.find((o) => o.id === objectiveFor(d));
  for (const d of all) {
    if (captured.has(d)) evidence[d] = "captured";
    else if (isAbsent(d)) evidence[d] = "absent";
    else if (unclear.has(d)) evidence[d] = unclear.get(d) === "partially_visible" ? "partial" : "unreadable";
    else if (d === "batch_expiry" && !needsBatch) evidence[d] = "not_applicable";
    else if ((EXTRA_DETAILS as readonly string[]).includes(d)) evidence[d] = "not_applicable";
    else {
      const o = objOf(d);
      evidence[d] = o && (o.state === "exhausted" || complete) ? "not_detected" : "unknown";
    }
  }

  // Results summary: the core details (batch/expiry only when relevant or seen) + extra details actually seen.
  const shown: Detail[] = ["product_identity", "manufacturer", "packaging", "barcode"];
  if (needsBatch || evidence.batch_expiry !== "not_applicable") shown.push("batch_expiry");
  for (const d of EXTRA_DETAILS) if (evidence[d] !== "not_applicable") shown.push(d);
  const summary = shown.map((d) => ({
    detail: d, label: DETAIL_LABELS[d], state: evidence[d],
    stateLabel: d === "packaging" && evidence[d] === "captured" ? "Inspected" : STATE_LABELS[evidence[d]]
  }));

  // Limitations that materially limit the assessment (required details not established; faces not inspected).
  const limitations: Limitation[] = [];
  // Short, exact wording per condition (limitationText) — every distinct condition keeps its own text.
  const say = (code: string) => limitations.push({ code, text: limitationText(code) ?? code });
  const describe = (d: EvidenceItem) => {
    const st = evidence[d];
    if (st === "captured" || st === "not_applicable" || st === "unknown") return;
    // Skipped by the person: they couldn't find it. Not "not printed" — that is never claimed without evidence.
    if (st === "not_detected" && skipped.has(objectiveFor(d))) say(`${d}_not_found`);
    else say(`${d}_${st}`);
  };
  if (complete) {
    if (evidence.product_identity !== "captured") say("identity_unclear");
    for (const d of input.required) {
      if (d === "barcode" || d === "manufacturer" || d === "batch_expiry") describe(d);
    }
    const faces = objectives.filter((o) => (o.id === "back" || o.id === "another_side") && o.state !== "satisfied");
    if (faces.length) say("surfaces_incomplete");
    if (input.budgetLeft !== null && input.budgetLeft !== undefined && input.budgetLeft <= 0 && objectives.some((o) => o.state === "exhausted" && o.attempts < o.limit)) {
      say("inspection_limit");
    }
  }

  return {
    objectives, current: currentObj?.id ?? null, instruction, complete,
    completion: !complete ? null : objectives.every((o) => o.state === "satisfied" || o.state === "absent") ? "all_evidence" : budgetOut ? "budget" : "no_further_opportunities",
    evidence, summary, limitations, analysed, noEvidence,
    skippable: objectives.filter((o) => o.state === "pursuing" && SKIPPABLE.includes(o.id) && o.id === currentObj?.id).map((o) => o.id)
  };
}

/**
 * Assessment limitation wording (Phase 33: one short line each). The meaning of each code is kept exactly:
 *   absent = confirmed not on the packaging · not_detected = looked for, not seen · not_found = the person couldn't
 *   find it · unreadable = seen, not readable · partial = only partly visible.
 * Also used to show limitations stored with older results in the same short form (by code).
 */
const LIMIT_NAME: Record<string, string> = { barcode: "barcode", manufacturer: "manufacturer details", batch_expiry: "batch number or expiry date" };
export function limitationText(code: string): string | null {
  const fixed: Record<string, string> = {
    identity_unclear: "Product name unclear.",
    surfaces_incomplete: "Packaging partially inspected.",
    inspection_limit: "Inspection incomplete."
  };
  if (fixed[code]) return fixed[code];
  const m = /^(barcode|manufacturer|batch_expiry)_(absent|not_detected|not_found|unreadable|partial)$/.exec(code);
  if (!m) return null;
  const name = LIMIT_NAME[m[1] as string] as string;
  const Name = name[0]?.toUpperCase() + name.slice(1);
  switch (m[2]) {
    case "absent": return `No ${name} on the packaging.`;
    case "not_detected": return `No ${name} detected.`;
    case "not_found": return `${Name} not found during the scan.`;
    case "unreadable": return `${Name} unclear.`;
    default: return `${Name} only partly visible.`;
  }
}

/** Which objective pursues a detail. */
export function objectiveFor(d: Detail): ObjectiveId {
  if (d === "product_identity" || d === "packaging") return "front";
  if (d === "barcode" || d === "manufacturer" || d === "batch_expiry") return d;
  return `detail:${d}`;
}

/** Did a new photo achieve the objective it was taken for, or add anything new at all? (Server-side bookkeeping.) */
export function attemptOutcome(objective: ObjectiveId, before: InspectionState, after: InspectionState): { achieved: boolean; productive: boolean } {
  const state = (s: InspectionState) => s.objectives.find((o) => o.id === objective)?.state;
  const achieved = state(after) === "satisfied" || state(after) === "absent";
  const rank: Record<EvidenceState, number> = { unknown: 0, not_applicable: 0, not_detected: 0, absent: 3, partial: 1, unreadable: 1, captured: 4 };
  const improved = (Object.keys(after.evidence) as Detail[]).some((d) => rank[after.evidence[d]] > rank[before.evidence[d]]);
  const newFaces = after.objectives.filter((o) => o.state === "satisfied").length > before.objectives.filter((o) => o.state === "satisfied").length;
  return { achieved, productive: improved || newFaces };
}
