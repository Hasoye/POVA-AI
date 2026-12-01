/**
 * Hands-free mobile capture: a lightweight on-device loop decides WHEN a camera frame is worth sending.
 * It never decides WHAT a frame shows: visual novelty, movement or elapsed time are not proof of a new surface.
 * Only the server's frame analysis says which surface a photo shows; this loop just avoids re-sending the same view.
 *
 *   camera frames → periodic small sample → product in frame? → readable? → new view? → stable? → capture
 *   → server frame analysis (the AI, once per candidate) → accepted / nothing new / poor / failed → next instruction
 *
 * Everything here is presentation and pacing only. It holds NO evidence rules: what to show next, what was found
 * and whether verification may start all come from the server (scanProgress / verificationEligibility). The
 * on-device checks only avoid sending frames that are obviously unusable or duplicates; the server still judges
 * every photo, and a poor photo never counts against the product.
 *
 * Pure and DOM-free (unit tested): the camera component feeds it RGBA samples and events.
 */
import type { QualityIssue } from "./evidence";

export const AUTO = {
  /** How often the camera is sampled (small downscaled frame, on device). Measured: 200 ms keeps a phone cool. */
  sampleMs: 200,
  /** Sample size (portrait). Small enough to be cheap at 4 Hz; large enough to see label texture. */
  sampleW: 96,
  sampleH: 128,
  /** Consecutive steady samples before a capture (≈ 0.4 s at 5 Hz — steadiness is also tracked before the tap and
   *  during cool-downs, so a view already held still is captured as soon as capture is allowed). */
  stableSamples: 2,
  /**
   * Mean block change (0–1) below which two samples count as steady — measured AFTER removing a uniform brightness
   * change (auto-exposure / white balance on phones shift every block at once without any movement).
   */
  stableDiff: 0.045,
  /** Between stableDiff and this: ordinary hand jitter — steadiness is kept (not reset), just not increased. */
  jitterDiff: 0.11,
  /** A new view that has been held without large movement this long is captured even if it never got perfectly
   *  still (the server still judges blur; a blurred photo is rejected there, never counted against the product). */
  settleMs: 1400,
  /** "Keep still for a moment" only after stabilising has lasted this long (no flash of it on every new view). */
  keepStillAfterMs: 700,
  /** Blur is judged relative to the sharpest recent sample (motion blur = sharper a moment ago); low-texture
   *  packaging that is simply plain stays capturable. */
  blurRatio: 0.55,
  sharpDecay: 0.97,
  /** Minimum time a neutral instruction stays on screen before another neutral one may replace it. */
  guidanceHoldMs: 1200,
  /** Fraction of differing hash bits from every accepted view needed for a frame to count as a new view. */
  novelty: 0.25,
  /** Never two automatic captures closer than this. */
  minGapMs: 900,
  /** Brief success state ("✓ Front captured") before the next instruction. */
  acceptedMs: 700,
  /** After "nothing new": the next instruction stays and nothing is captured for this long — time to reposition
   *  (Phase 33: 1.2 s was often shorter than the movement it asked for). A NEW view is still required to capture. */
  nothingNewMs: 1800,
  poorMs: 1500,
  /**
   * Phase 33 — time to ACT on a correction. After a photo the server judged poor, its fix stays on screen and nothing
   * is captured for this long (lighting / glare: long enough to find light or switch on the flashlight). Acting on it
   * (e.g. the flashlight) shortens the wait to `reassessMs`. Successful captures are never slowed by this.
   */
  actMs: 2600,
  lightActMs: 4000,
  reassessMs: 900,
  /** A live correction that has been shown stays until the frame has been clean for this many samples (hysteresis). */
  hintClearSamples: 3,
  /** Backoff after a frame the server couldn't analyse (× consecutive failures). */
  failBaseMs: 2000,
  /** Automatic capture pauses (manual shutter / retry stay available) after this many in a row (Phase 33: 3 — a
   *  recoverable photo problem is handled by the instruction first, the sheet only when it keeps happening). */
  maxPoor: 3,
  /** Unusable AI answers for single photos before auto-capture pauses (provider failures pause at once). */
  maxFailures: 2,
  /** Shortest pause after a temporary AI-service failure or rate limit before an explicit "Try again" is possible. */
  serviceCooldownMs: 15_000,
  rateLimitCooldownMs: 30_000,
  /** A quality hint must persist this many samples before it's shown (no flicker). */
  hintSamples: 2,
  /** Same view held: first the server's next instruction, after this long "Turn the product". */
  turnMs: 2500,
  /** Same view held this long → also point at the manual shutter. */
  stuckMs: 6000,
  // On-device thresholds (lenient on purpose: the server is the judge).
  dark: 45,
  glare: 0.15,
  minEdgeDensity: 0.04,
  minCoverage: 0.35,
  /** …or the product spans this much of the guide's width / height (wide boxes, tall narrow bottles, pouches). */
  minExtentW: 0.55,
  minExtentH: 0.7,
  maxCentreOffset: 0.22,
  minSharpness: 28
} as const;

// ---------------------------------------------------------------- frame metrics

export interface FrameMetrics {
  /** Mean luminance 0–255 inside the guide region. */
  luma: number;
  /** Fraction of blown-out pixels inside the guide region. */
  blown: number;
  /** Fraction of textured (edge) pixels inside the guide region — packaging/labels are textured, walls aren't. */
  edgeDensity: number;
  /** Fraction of guide-region cells that are textured (how much of the guide the product fills). */
  coverage: number;
  /** Width and height of the textured area's bounding box, as fractions of the guide (shape-independent "close enough"). */
  extentW: number;
  extentH: number;
  /** Distance of the textured area's centre from the guide centre, as a fraction of the frame. */
  centreOffset: number;
  /** Fraction of pixels with any visible texture (weak gradients): a blurred product keeps these, a blank wall doesn't. */
  softDensity: number;
  /** 90th-percentile gradient inside the guide region (sharp printing gives strong edges). */
  sharpness: number;
  /** 16×16 block means of the guide region (0–255), for steadiness. */
  blocks: Float32Array;
  /**
   * 256-cell average hash of the guide region, for "is this a new view?": bit 0 = above the median, bit 1 (value 2)
   * = weak (within HASH_WEAK of the median). Weak cells flip with noise on plain packaging, so comparisons ignore them.
   */
  hash: Uint8Array;
}

/**
 * The guide region: what the on-device checks look at (centred, slightly above the middle, ~88 % of the width — the
 * on-screen corners match it). It never crops the photo: the WHOLE camera frame is captured and sent, at full
 * resolution; the region only decides when a frame is worth sending (product present, steady, sharp, new).
 */
export const ROI = { x0: 0.06, x1: 0.94, y0: 0.16, y1: 0.78 };
const GRID = 16;
const CELLS_X = 6;
const CELLS_Y = 8;
const EDGE = 40;
const SOFT = 12;
const HASH_WEAK = 6;

export function measureFrame(rgba: ArrayLike<number>, w: number, h: number): FrameMetrics {
  const grey = new Float32Array(w * h);
  for (let i = 0, p = 0; i < grey.length; i++, p += 4) grey[i] = 0.299 * (rgba[p] ?? 0) + 0.587 * (rgba[p + 1] ?? 0) + 0.114 * (rgba[p + 2] ?? 0);
  const x0 = Math.floor(ROI.x0 * w), x1 = Math.ceil(ROI.x1 * w), y0 = Math.floor(ROI.y0 * h), y1 = Math.ceil(ROI.y1 * h);

  let sum = 0, blown = 0, n = 0, edges = 0, soft = 0;
  const grads: number[] = [];
  const cellEdges = new Float32Array(CELLS_X * CELLS_Y);
  const cellCount = new Float32Array(CELLS_X * CELLS_Y);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const g = Math.abs((grey[i + 1] ?? 0) - (grey[i - 1] ?? 0)) + Math.abs((grey[i + w] ?? 0) - (grey[i - w] ?? 0));
      const cell = Math.min(CELLS_Y - 1, Math.floor((y / h) * CELLS_Y)) * CELLS_X + Math.min(CELLS_X - 1, Math.floor((x / w) * CELLS_X));
      cellCount[cell] = (cellCount[cell] ?? 0) + 1;
      if (g > EDGE) cellEdges[cell] = (cellEdges[cell] ?? 0) + 1;
      if (x >= x0 && x < x1 && y >= y0 && y < y1) {
        const v = grey[i] ?? 0;
        sum += v;
        if (v >= 254) blown++; // same cut-off as the server (white packaging ≈240–252 is not glare)
        if (g > EDGE) edges++;
        if (g > SOFT) soft++;
        grads.push(g);
        n++;
      }
    }
  }
  grads.sort((a, b) => a - b);

  // Textured cells: where is the product, and how much of the guide does it fill?
  let roiCells = 0, active = 0, cx = 0, cy = 0, activeAll = 0;
  let bx0 = Infinity, bx1 = -Infinity, by0 = Infinity, by1 = -Infinity, rx0 = Infinity, rx1 = -Infinity, ry0 = Infinity, ry1 = -Infinity;
  for (let cyI = 0; cyI < CELLS_Y; cyI++) {
    for (let cxI = 0; cxI < CELLS_X; cxI++) {
      const k = cyI * CELLS_X + cxI;
      const on = (cellEdges[k] ?? 0) / Math.max(1, cellCount[k] ?? 1) > 0.08;
      const mx = (cxI + 0.5) / CELLS_X, my = (cyI + 0.5) / CELLS_Y;
      const inRoi = mx >= ROI.x0 && mx <= ROI.x1 && my >= ROI.y0 && my <= ROI.y1;
      if (inRoi) { roiCells++; rx0 = Math.min(rx0, cxI); rx1 = Math.max(rx1, cxI); ry0 = Math.min(ry0, cyI); ry1 = Math.max(ry1, cyI); }
      if (on && inRoi) { bx0 = Math.min(bx0, cxI); bx1 = Math.max(bx1, cxI); by0 = Math.min(by0, cyI); by1 = Math.max(by1, cyI); }
      if (on) {
        activeAll++;
        cx += mx;
        cy += my;
        if (inRoi) active++;
      }
    }
  }
  const centre = { x: (ROI.x0 + ROI.x1) / 2, y: (ROI.y0 + ROI.y1) / 2 };
  const centreOffset = activeAll ? Math.hypot(cx / activeAll - centre.x, cy / activeAll - centre.y) : 1;

  // 16×16 block means of the guide region → steadiness + average hash.
  const blocks = new Float32Array(GRID * GRID);
  const counts = new Float32Array(GRID * GRID);
  for (let y = y0; y < y1; y++) {
    const by = Math.min(GRID - 1, Math.floor(((y - y0) / (y1 - y0)) * GRID));
    for (let x = x0; x < x1; x++) {
      const b = by * GRID + Math.min(GRID - 1, Math.floor(((x - x0) / (x1 - x0)) * GRID));
      blocks[b] = (blocks[b] ?? 0) + (grey[y * w + x] ?? 0);
      counts[b] = (counts[b] ?? 0) + 1;
    }
  }
  for (let b = 0; b < blocks.length; b++) blocks[b] = (blocks[b] ?? 0) / Math.max(1, counts[b] ?? 1);
  const sorted = [...blocks].sort((a, b) => a - b);
  const median = ((sorted[127] ?? 0) + (sorted[128] ?? 0)) / 2;
  const hash = new Uint8Array(GRID * GRID);
  for (let b = 0; b < hash.length; b++) {
    const v = blocks[b] ?? 0;
    hash[b] = (v > median ? 1 : 0) | (Math.abs(v - median) < HASH_WEAK ? 2 : 0);
  }

  return {
    luma: n ? sum / n : 0,
    blown: n ? blown / n : 0,
    edgeDensity: n ? edges / n : 0,
    softDensity: n ? soft / n : 0,
    coverage: roiCells ? active / roiCells : 0,
    extentW: active && rx1 >= rx0 ? (bx1 - bx0 + 1) / (rx1 - rx0 + 1) : 0,
    extentH: active && ry1 >= ry0 ? (by1 - by0 + 1) / (ry1 - ry0 + 1) : 0,
    centreOffset,
    sharpness: sharpnessOf(grads),
    blocks,
    hash
  };
}

/**
 * How crisp the printing is. Textured labels: the 90th-percentile gradient. Plain packaging (little printing): the
 * 75th percentile among the textured pixels only — a mostly white pack with crisp text is sharp, not "blurred".
 */
function sharpnessOf(sortedGrads: number[]): number {
  if (!sortedGrads.length) return 0;
  const firstTextured = sortedGrads.findIndex((g) => g > SOFT);
  const textured = firstTextured < 0 ? 0 : sortedGrads.length - firstTextured;
  if (textured / sortedGrads.length >= 0.2) return sortedGrads[Math.floor(sortedGrads.length * 0.9)] ?? 0;
  if (textured < 12) return sortedGrads[Math.floor(sortedGrads.length * 0.9)] ?? 0;
  return sortedGrads[firstTextured + Math.floor(textured * 0.75)] ?? 0;
}

/**
 * Fraction of differing hash bits (0 = same view, ~0.5 = unrelated), over the cells that are clearly above/below the
 * median in BOTH views (noise on plain packaging no longer makes the same view look new). Too few such cells: all
 * cells are compared.
 */
export function hashDistance(a: Uint8Array, b: Uint8Array): number {
  let d = 0, n = 0, dAll = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0, y = b[i] ?? 0;
    if ((x & 1) !== (y & 1)) dAll++;
    if ((x & 2) || (y & 2)) continue;
    n++;
    if ((x & 1) !== (y & 1)) d++;
  }
  if (!a.length) return 1;
  return n >= 48 ? d / n : dAll / a.length;
}

/** Mean absolute block change (0–1) between two samples, after removing a uniform brightness shift (exposure). */
export function blockDiff(a: Float32Array, b: Float32Array): number {
  if (!a.length) return 1;
  let shift = 0;
  for (let i = 0; i < a.length; i++) shift += (b[i] ?? 0) - (a[i] ?? 0);
  shift /= a.length;
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs((b[i] ?? 0) - (a[i] ?? 0) - shift);
  return d / a.length / 255;
}

export type FrameHint = "dark" | "glare" | "no_product" | "too_far" | "off_centre" | "blur";

/**
 * The first on-device reason not to capture this frame yet, or null. Order: light first, then framing, then focus.
 * `sharpRef` (the sharpest recent sample) makes blur RELATIVE: a frame is called blurred only when it is clearly
 * softer than what this camera showed a moment ago (motion), so plain, low-texture packaging held reasonably still
 * is not held back forever as "blurred". Without a reference the absolute thresholds apply.
 */
export function frameHint(m: FrameMetrics, ctx: { sharpRef?: number } = {}): FrameHint | null {
  if (m.luma < AUTO.dark) return "dark";
  if (m.blown > AUTO.glare) return "glare";
  const ref = ctx.sharpRef ?? 0;
  const softerThanBefore = ref > 0 ? m.sharpness < ref * AUTO.blurRatio : true;
  // A large plain pack: little printing, but its outline spans the guide — present, not "too far".
  const largeOutline = m.extentW >= AUTO.minExtentW || m.extentH >= AUTO.minExtentH;
  if (m.edgeDensity < AUTO.minEdgeDensity && !largeOutline) {
    // Texture is there but nothing is crisp: shaking / out of focus — unless this is just how sharp it gets here.
    if (m.softDensity > 0.1) return softerThanBefore || m.sharpness < AUTO.minSharpness * 0.6 ? "blur" : null;
    return m.coverage > 0 ? "too_far" : "no_product"; // something small in the guide, or nothing at all
  }
  if (m.coverage < AUTO.minCoverage && m.extentW < AUTO.minExtentW && m.extentH < AUTO.minExtentH) return "too_far";
  if (m.centreOffset > AUTO.maxCentreOffset) return "off_centre";
  if (m.sharpness < AUTO.minSharpness && softerThanBefore) return "blur";
  return null;
}

/** Plain, specific corrections (Phase 31.2 copy). */
export const KEEP_STILL_TEXT = "Keep still for a moment";
/** Low light. The scanner swaps in FLASHLIGHT_TEXT when the device has a torch that is currently off (lightingText). */
export const LIGHT_TEXT = "Move somewhere brighter";
export const FLASHLIGHT_TEXT = "Find better light or use the flashlight";
export const lightingText = (torchAvailableAndOff: boolean) => (torchAvailableAndOff ? FLASHLIGHT_TEXT : LIGHT_TEXT);
export const HINT_TEXT: Record<FrameHint, string | null> = {
  dark: LIGHT_TEXT,
  glare: "Tilt the product slightly",
  no_product: null, // nothing to correct yet: keep showing what to show
  too_far: "Bring the product slightly closer",
  off_centre: "Keep the product inside the frame",
  blur: KEEP_STILL_TEXT
};

/** Short corrective instruction for a photo the server judged poor (never a judgement on the product). */
export const ISSUE_TEXT: Record<QualityIssue, string> = {
  poor_lighting: LIGHT_TEXT,
  glare: "Tilt the product slightly",
  blur: "We need a clearer photo — keep still for a moment",
  motion_blur: "We need a clearer photo — keep still for a moment",
  too_far: "Bring the product slightly closer",
  out_of_frame: "Keep the whole product inside the frame",
  text_hidden: "Show the side with the label"
};
/** A photo was taken and analysed (whatever it added). */
export const CAPTURED_TEXT = "Photo captured";

/** Shown once the inspection has what it can get, while verification is about to start. */
export const REVIEWING_TEXT = "Reviewing collected details…";

/** An unusable AI answer for ONE photo (not the photo's quality, not the product): try another view. */
export const FRAME_UNREADABLE_TEXT = "We couldn't check that photo. Try another view.";
/** The photo showed no clearly identifiable side of the pack. */
export const UNCERTAIN_SURFACE_TEXT = "Show one side of the product clearly";
/** Repeated captures that added nothing: suggest the manual shutter (the sheet explains more). */
export const TRY_PHOTO_TEXT = "Try taking a photo";

// ---------------------------------------------------------------- state machine

export type AutoPhase =
  | "starting_camera" // waiting for the camera stream
  | "idle" // camera live, waiting for the one Start scan tap
  | "searching" // looking for a usable product view
  | "product_detected" // product in frame, but it's a view we already have
  | "stabilising" // new view: waiting for it to hold still
  | "capturing" // a frame is being taken (the component uploads it)
  | "analyzing_frame" // the server is analysing it
  | "accepted" // brief success state
  | "requesting_next_view" // success shown; the next instruction takes over
  | "paused" // automatic capture stopped after repeated problems (manual shutter / retry)
  | "ready_to_verify" // the server says enough evidence exists
  | "verifying"
  | "error"; // camera unavailable

export interface AutoMessage { tone: "neutral" | "ok" | "warn" | "bad"; text: string }

export interface AutoState {
  phase: AutoPhase;
  prev: FrameMetrics | null;
  stable: number;
  hint: FrameHint | null;
  hintRun: number;
  /** Clean samples since a shown correction (hysteresis before it clears). */
  clearRun: number;
  /** Views that added evidence, by image id (removed when the photo is removed). */
  accepted: { id: string | null; hash: Uint8Array }[];
  /**
   * Recent views the server found nothing new in (e.g. the front again while the back was asked for): frames like
   * these aren't sent again, so tilting the same side back and forth costs no further AI calls.
   */
  rejected: Uint8Array[];
  pending: Uint8Array | null;
  manual: boolean;
  retake: boolean;
  /** Cooldown: no automatic capture (and the message stays) until this time. */
  until: number;
  lastCaptureAt: number;
  stuckSince: number | null;
  /** When the current new view started stabilising (for the settle fallback and the delayed "Keep still"). */
  stabilisingSince: number | null;
  /** Sharpest recent sample (decaying), for relative blur. */
  sharpRef: number;
  poor: number;
  failures: number;
  pauseReason: "poor" | "failed" | "error" | "service" | null;
  /**
   * AI service problem (not the photo): no automatic capture and no manual shutter until `until` has passed AND the
   * person explicitly taps Try again. config/budget never become retryable from the scanner (until = Infinity).
   */
  service: { kind: ServiceKind; until: number; diag: string | null } | null;
  message: AutoMessage | null;
}
export type ServiceKind = "config" | "rate" | "temporary" | "budget";

/** What the scanner remembers about views across camera remounts within one scan (e.g. after the gallery). */
export interface AutoMemory { accepted: AutoState["accepted"]; rejected: Uint8Array[] }
/** At most this many "nothing new" views are remembered. */
const MAX_REJECTED = 8;

export const initialAuto = (memory?: AutoMemory): AutoState => ({
  phase: "starting_camera", prev: null, stable: 0, hint: null, hintRun: 0, clearRun: 0, accepted: memory?.accepted ?? [], rejected: memory?.rejected ?? [], pending: null,
  manual: false, retake: false, until: 0, lastCaptureAt: -Infinity, stuckSince: null, stabilisingSince: null, sharpRef: 0, poor: 0, failures: 0, pauseReason: null, service: null, message: null
});

export type AutoEvent =
  | { type: "camera_ready" }
  | { type: "camera_failed" }
  | { type: "start" }
  | { type: "sample"; now: number; m: FrameMetrics }
  | { type: "manual" }
  | { type: "upload_started" }
  | { type: "gained"; now: number; imageId: string | null; text: string; complete: boolean }
  | { type: "nothing_new"; now: number; text: string }
  | { type: "poor"; now: number; text: string; issue?: QualityIssue }
  /** The person acted on a correction (e.g. switched the flashlight on): reassess shortly instead of waiting it out. */
  | { type: "acted"; now: number }
  | { type: "failed"; now: number }
  | { type: "error"; now: number; text: string }
  | { type: "removed"; imageId: string }
  /** The scan's current photos (server progress): views whose photo is gone may be captured again. */
  | { type: "present"; imageIds: string[] }
  | { type: "retake"; on: boolean }
  | { type: "eligibility"; complete: boolean }
  | { type: "verifying" }
  /** The AI service failed (configuration, rate limit, temporary outage, budget): pause everything, at once. */
  | { type: "service"; now: number; kind: ServiceKind; retryAfterMs: number | null; text: string; diag: string | null }
  /** The server is still analysing the previous photo: nothing was sent; just wait a moment. */
  | { type: "busy"; now: number }
  | { type: "resume"; now?: number };

const LIVE: AutoPhase[] = ["searching", "product_detected", "stabilising", "accepted", "requesting_next_view"];
const BUSY: AutoPhase[] = ["capturing", "analyzing_frame", "verifying", "ready_to_verify", "starting_camera", "idle", "error"];

/** True when a capture may be taken now: only ever one in flight. */
export const isCapturing = (s: AutoState) => s.phase === "capturing";
export const isAutoRunning = (s: AutoState) => s.phase !== "starting_camera" && s.phase !== "idle" && s.phase !== "error";
/** May the person ask to try again now? (Temporary/rate-limit pauses only, after their cool-down.) */
export const canRetryService = (s: AutoState, now: number) => !!s.service && Number.isFinite(s.service.until) && now >= s.service.until;

export function autoReducer(s: AutoState, e: AutoEvent): AutoState {
  switch (e.type) {
    case "camera_ready":
      return s.phase === "starting_camera" ? { ...s, phase: "idle" } : s;
    case "camera_failed":
      return { ...s, phase: "error" };
    case "start":
      return s.phase === "idle" ? { ...s, phase: "searching", until: 0, message: null, lastCaptureAt: -Infinity } : s;
    case "sample":
      return sample(s, e.now, e.m);
    case "manual":
      // Deliberate shutter: skips detection and novelty, but never overlaps another capture — and never sends
      // anything while the AI service is paused.
      if (BUSY.includes(s.phase) || s.pauseReason === "service") return s;
      return { ...s, phase: "capturing", pending: s.prev?.hash ?? null, manual: true, message: null, until: 0 };
    case "upload_started":
      return s.phase === "capturing" ? { ...s, phase: "analyzing_frame" } : s;
    case "gained": {
      if (s.phase !== "analyzing_frame") return s;
      const accepted = s.pending ? [...s.accepted, { id: e.imageId, hash: s.pending }] : s.accepted;
      return {
        ...s, accepted, rejected: [], pending: null, manual: false, poor: 0, failures: 0, stable: 0, lastCaptureAt: e.now,
        phase: e.complete ? "ready_to_verify" : "accepted", until: e.now + AUTO.acceptedMs,
        message: { tone: "ok", text: e.complete ? REVIEWING_TEXT : e.text }
      };
    }
    case "nothing_new":
      if (s.phase !== "analyzing_frame") return s;
      return { ...s, rejected: s.pending ? [...s.rejected, s.pending].slice(-MAX_REJECTED) : s.rejected, pending: null, manual: false, poor: 0, failures: 0, stable: 0, lastCaptureAt: e.now,
        phase: "searching", until: e.now + AUTO.nothingNewMs, message: { tone: "warn", text: e.text } };
    case "poor": {
      if (s.phase !== "analyzing_frame") return s;
      const poor = s.poor + 1;
      return { ...s, pending: null, manual: false, poor, failures: 0, stable: 0, lastCaptureAt: e.now,
        phase: poor >= AUTO.maxPoor ? "paused" : "searching", pauseReason: poor >= AUTO.maxPoor ? "poor" : null,
        // Time to act on the fix (longer for light), with the fix on screen the whole time.
        until: e.now + (e.issue === "poor_lighting" || e.issue === "glare" ? AUTO.lightActMs : e.issue ? AUTO.actMs : AUTO.poorMs),
        message: { tone: "bad", text: e.text } };
    }
    case "failed": {
      if (s.phase !== "analyzing_frame") return s;
      const failures = s.failures + 1;
      return { ...s, pending: null, manual: false, failures, stable: 0, lastCaptureAt: e.now,
        phase: failures >= AUTO.maxFailures ? "paused" : "searching", pauseReason: failures >= AUTO.maxFailures ? "failed" : null,
        until: e.now + AUTO.failBaseMs * failures, message: { tone: "bad", text: FRAME_UNREADABLE_TEXT } };
    }
    case "error":
      if (s.phase !== "analyzing_frame" && s.phase !== "capturing") return s;
      return { ...s, pending: null, manual: false, stable: 0, lastCaptureAt: e.now, phase: "paused", pauseReason: "error", until: e.now, message: { tone: "bad", text: e.text } };
    case "removed":
      return { ...s, accepted: s.accepted.filter((a) => a.id !== e.imageId), rejected: [] };
    case "present": {
      const accepted = s.accepted.filter((a) => a.id === null || e.imageIds.includes(a.id));
      return accepted.length === s.accepted.length ? s : { ...s, accepted };
    }
    case "retake":
      return { ...s, retake: e.on, rejected: e.on ? [] : s.rejected, stable: 0 };
    case "eligibility":
      if (s.pauseReason === "service") return s; // a service pause outranks everything until explicitly resumed
      if (e.complete) return s.phase === "verifying" || s.phase === "idle" || s.phase === "starting_camera" ? s : { ...s, phase: "ready_to_verify" };
      return s.phase === "ready_to_verify" ? { ...s, phase: "searching", message: null, until: 0 } : s;
    case "verifying":
      return { ...s, phase: "verifying" };
    case "service": {
      const wait = e.kind === "config" || e.kind === "budget" ? Infinity
        : Math.max(e.retryAfterMs ?? 0, e.kind === "rate" ? AUTO.rateLimitCooldownMs : AUTO.serviceCooldownMs);
      return { ...s, phase: "paused", pauseReason: "service", pending: null, manual: false, stable: 0, lastCaptureAt: e.now, until: e.now,
        service: { kind: e.kind, until: e.now + wait, diag: e.diag }, message: { tone: "bad", text: e.text } };
    }
    case "busy":
      if (s.phase !== "analyzing_frame" && s.phase !== "capturing") return s;
      return { ...s, phase: "searching", pending: null, manual: false, stable: 0, lastCaptureAt: e.now, until: e.now + AUTO.nothingNewMs, message: null };
    case "acted":
      // Only shortens a correction window that is running; never starts a capture by itself.
      return s.phase === "searching" && s.until > e.now ? { ...s, until: Math.min(s.until, e.now + AUTO.reassessMs), hint: null, hintRun: 0, clearRun: 0 } : s;
    case "resume":
      if (s.phase !== "paused") return s;
      // A service pause lifts only after its cool-down, and never for configuration or budget problems.
      if (s.service && !(Number.isFinite(s.service.until) && (e.now ?? Infinity) >= s.service.until)) return s;
      return { ...s, phase: "searching", poor: 0, failures: 0, pauseReason: null, service: null, message: null, until: 0, stable: 0 };
  }
}

/** Steadiness with tolerance for ordinary hand movement: still → +1, jitter → kept, real movement → 0. */
function steady(s: AutoState, m: FrameMetrics): number {
  if (!s.prev) return 0;
  const d = blockDiff(s.prev.blocks, m.blocks);
  if (d < AUTO.stableDiff) return s.stable + 1;
  if (d < AUTO.jitterDiff) return s.stable;
  return 0;
}
const bigMove = (s: AutoState, m: FrameMetrics) => !!s.prev && blockDiff(s.prev.blocks, m.blocks) >= AUTO.jitterDiff;
const nextSharp = (s: AutoState, m: FrameMetrics) => Math.max(m.sharpness, s.sharpRef * AUTO.sharpDecay);

function sample(s: AutoState, now: number, m: FrameMetrics): AutoState {
  // Before the one tap the camera is already live: track steadiness (nothing is ever captured before Start scan),
  // so a product already held still is captured right after the tap.
  if (s.phase === "idle") return { ...s, prev: m, stable: steady(s, m), sharpRef: nextSharp(s, m) };
  if (!LIVE.includes(s.phase)) return s;
  // Cooldown: keep the success / problem message on screen and capture nothing — but keep tracking steadiness, so the
  // next view (already presented and held) is captured as soon as the cooldown ends instead of starting over.
  const sharpRef = nextSharp(s, m);
  if (now < s.until) return { ...s, prev: m, stable: steady(s, m), sharpRef };
  if (s.phase === "accepted") return { ...s, phase: "requesting_next_view", prev: m, sharpRef, message: null };
  const message = null; // cooldown over: the previous success/problem message has been shown long enough

  const hint = frameHint(m, { sharpRef: s.sharpRef });
  const hintRun = hint === s.hint ? s.hintRun + 1 : 1;
  if (hint) return { ...s, phase: "searching", prev: m, stable: 0, hint, hintRun, clearRun: 0, stuckSince: null, stabilisingSince: null, sharpRef, message };
  // Hysteresis: a correction that is on screen stays until the frame has been clean for a few samples, so a
  // borderline condition (light just at the threshold) doesn't flicker between the fix and other instructions.
  if (s.hint && s.hintRun >= AUTO.hintSamples && s.clearRun + 1 < AUTO.hintClearSamples) {
    return { ...s, phase: "searching", prev: m, stable: 0, clearRun: s.clearRun + 1, sharpRef, message };
  }

  const novel = s.retake || [...s.accepted.map((a) => a.hash), ...s.rejected].every((h) => hashDistance(h, m.hash) >= AUTO.novelty);
  if (!novel) return { ...s, phase: "product_detected", prev: m, stable: 0, hint: null, hintRun: 0, stuckSince: s.stuckSince ?? now, stabilisingSince: null, sharpRef, message };

  const stable = steady(s, m);
  // Large movement restarts the settle clock; hand jitter doesn't.
  const since = bigMove(s, m) ? now : s.stabilisingSince ?? now;
  const base = { ...s, prev: m, stable, hint: null, hintRun: 0, stuckSince: null, stabilisingSince: since, sharpRef, message };
  const settled = stable >= AUTO.stableSamples || now - since >= AUTO.settleMs;
  if (settled && now - s.lastCaptureAt >= AUTO.minGapMs) return { ...base, phase: "capturing", pending: m.hash, manual: false, stabilisingSince: null };
  return { ...base, phase: "stabilising" };
}

/**
 * Stable guidance: a neutral instruction stays on screen at least AUTO.guidanceHoldMs before another neutral one
 * replaces it (no flicker between competing instructions while someone positions the product). Confirmations
 * ("Photo captured"), processing ("Checking product details…") and problems replace it at once — recovery and
 * safety messages are never delayed.
 */
export interface ShownGuidance { msg: AutoMessage; since: number }
export function holdGuidance(prev: ShownGuidance | null, next: AutoMessage, now: number, urgent = false): ShownGuidance {
  if (!prev) return { msg: next, since: now };
  if (prev.msg.text === next.text) return prev.msg.tone === next.tone ? prev : { msg: next, since: prev.since };
  const neutralSwap = next.tone === "neutral" && prev.msg.tone === "neutral" && !urgent;
  if (neutralSwap && now - prev.since < AUTO.guidanceHoldMs) return prev;
  return { msg: next, since: now };
}

/**
 * The ONE instruction to show. `next` is the server's next-view instruction (progress.next.short), so what to
 * show next is never decided here.
 */
export function autoInstruction(s: AutoState, next: string, now: number, checking = "Checking product details…"): AutoMessage {
  const say = (text: string): AutoMessage => ({ tone: "neutral", text });
  if (s.phase === "verifying") return { tone: "ok", text: "Verifying your product…" };
  if (s.phase === "ready_to_verify") return { tone: "ok", text: REVIEWING_TEXT };
  if (s.message && (now < s.until || s.phase === "paused" || s.phase === "accepted")) return s.message;
  switch (s.phase) {
    case "starting_camera": return say("Starting camera…");
    case "idle": return say(next);
    case "capturing":
    case "analyzing_frame": return say(checking);
    case "paused": return say(TRY_PHOTO_TEXT);
    // A view we already have: the server's instruction already says what to do next (it adapts as views are held).
    case "product_detected": return say(next);
    // A brief settle is normal: keep showing what to do, and only ask to keep still if it takes a moment.
    case "stabilising": return say(s.stabilisingSince !== null && now - s.stabilisingSince >= AUTO.keepStillAfterMs ? KEEP_STILL_TEXT : next);
    default: {
      const h = s.hint && s.hintRun >= AUTO.hintSamples ? HINT_TEXT[s.hint] : null;
      return say(h ?? next);
    }
  }
}
