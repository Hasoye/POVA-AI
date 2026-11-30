/**
 * DEMO MODE scan state (staging/demonstration only — enabled explicitly with DEMO_MODE=true).
 *
 * Demonstrates the adaptive scanner without a database, storage, auth or AI. Image bytes are never kept:
 * the server validates each upload and discards it. Only this compact metadata travels in one httpOnly cookie,
 * so it works across stateless serverless requests. No real verification happens and nothing is persisted.
 *
 * Guidance is deterministic: each new photo is credited with the first demonstration step not yet covered
 * (front → back label → barcode), using the real scanProgress()/viewOf() so the UI receives a genuine Progress.
 * Removing or replacing a photo removes its step, so guidance moves backward correctly.
 */
import { scanProgress, viewLabel, viewOf, type CaptureRequest, type EvidenceItem, type FrameEvidence, type PackagingType, type Surface } from "./evidence";
import { STAGE_KEYS, viewsNote, type StageState } from "./stages";

export const DEMO_COOKIE = "pova_demo";
export const DEMO_MAX_IMAGES = 12; // keeps the cookie far below browser limits (~40 bytes per photo)
export const DEMO_PACKAGING: PackagingType = "box_carton";

/** Demonstration steps, in order. Each photo is credited with one step's evidence (or nothing new). */
export const DEMO_STEPS: readonly (readonly EvidenceItem[])[] = [
  ["product_identity", "packaging"], // 1: front / packaging identity
  ["manufacturer"], // 2: back label — manufacturer and product details
  ["barcode"] // 3: barcode / details
];

/** The pack surface each demonstration step shows (scripted: demo mode has no image analysis at all). */
const DEMO_STEP_SURFACE: readonly Surface[] = ["front", "back", "back"];

const REQUESTS: readonly CaptureRequest[] = ["show_front", "show_back_label", "show_barcode", "show_manufacturer_details", "show_bottom", "move_closer_expiry", "rotate_slowly"];

export interface DemoImage {
  /** image id (UUID) */
  i: string;
  /** demonstration step index credited to this photo, or -1 for "nothing new" */
  s: number;
  /** capture request the photo answered (index into REQUESTS), or -1 */
  r: number;
}

export interface DemoState {
  v: 1;
  /** scan id */
  id: string;
  imgs: DemoImage[];
  /** analysed */
  done: boolean;
}

export const emptyDemo = (id: string): DemoState => ({ v: 1, id, imgs: [], done: false });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function encodeDemo(s: DemoState): string {
  const compact = [s.id, s.done ? 1 : 0, s.imgs.map((m) => [m.i, m.s, m.r])];
  return Buffer.from(JSON.stringify(compact)).toString("base64url");
}

/** Strict parse: anything unexpected yields null (the cookie is untrusted input). */
export function decodeDemo(raw: string | undefined | null): DemoState | null {
  if (!raw || raw.length > 2048) return null;
  try {
    const [id, done, imgs] = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as [unknown, unknown, unknown];
    if (typeof id !== "string" || !UUID.test(id) || !Array.isArray(imgs) || imgs.length > DEMO_MAX_IMAGES) return null;
    const out: DemoImage[] = [];
    for (const m of imgs) {
      if (!Array.isArray(m) || m.length !== 3) return null;
      const [i, s, r] = m as [unknown, unknown, unknown];
      if (typeof i !== "string" || !UUID.test(i) || !Number.isInteger(s) || !Number.isInteger(r)) return null;
      if ((s as number) < -1 || (s as number) >= DEMO_STEPS.length || (r as number) < -1 || (r as number) >= REQUESTS.length) return null;
      out.push({ i, s: s as number, r: r as number });
    }
    return { v: 1, id, imgs: out, done: done === 1 };
  } catch {
    return null;
  }
}

/** First demonstration step whose evidence isn't covered by the current photos (-1 when all are). */
function nextStep(imgs: DemoImage[]): number {
  const covered = new Set(imgs.map((m) => m.s));
  for (let k = 0; k < DEMO_STEPS.length; k++) if (!covered.has(k)) return k;
  return -1;
}

export type DemoAddResult = { ok: true; state: DemoState; imageId: string } | { ok: false; reason: "too_many_images" | "not_found" };

/** Adds (or, with `replaces`, swaps in) a photo. The new photo is credited with the next uncovered step. */
export function addDemoImage(state: DemoState, imageId: string, hint: string | null, replaces: string | null): DemoAddResult {
  let imgs = state.imgs;
  if (replaces) {
    if (!imgs.some((m) => m.i === replaces)) return { ok: false, reason: "not_found" };
    imgs = imgs.filter((m) => m.i !== replaces);
  } else if (imgs.length >= DEMO_MAX_IMAGES) {
    return { ok: false, reason: "too_many_images" };
  }
  const r = hint ? REQUESTS.indexOf(hint as CaptureRequest) : -1;
  const img: DemoImage = { i: imageId, s: nextStep(imgs), r };
  return { ok: true, state: { ...state, imgs: [...imgs, img], done: false }, imageId };
}

export function removeDemoImage(state: DemoState, imageId: string): DemoState | null {
  if (!state.imgs.some((m) => m.i === imageId)) return null;
  return { ...state, imgs: state.imgs.filter((m) => m.i !== imageId), done: false };
}

/** Same shape as the real progress response (src/lib/server/scans.ts → ProgressDto / client Progress). */
export function demoProgress(state: DemoState, lastImageId: string | null = null) {
  const frames: FrameEvidence[] = state.imgs.map((m) => ({
    frameId: m.i, issues: [], found: m.s >= 0 ? [...(DEMO_STEPS[m.s] ?? [])] : [],
    surfaces: m.s >= 0 ? [{ surface: DEMO_STEP_SURFACE[m.s] ?? "other", confidence: "high" as const, visibility: "full" as const }] : []
  }));
  const p = scanProgress({ packagingType: DEMO_PACKAGING, frames, requireBatchExpiry: false, barcodeNeededFor: null });
  const images = state.imgs.map((m, k) => {
    const request = m.r >= 0 ? (REQUESTS[m.r] ?? null) : null;
    const found = frames[k]?.found ?? [];
    const observed = frames[k]?.surfaces ?? [];
    const view = viewOf(found, request, observed);
    return { id: m.i, view, label: viewLabel(view, DEMO_PACKAGING), usable: true, issues: [] as string[], found, request, surfaces: observed.map((o) => o.surface) };
  });
  return {
    ...p,
    productName: null,
    imageCount: state.imgs.length,
    lastImage: lastImageId ? { id: lastImageId, usable: true, issues: [] as string[] } : null,
    images
  };
}

/** Completed stage structure for the normal verification-progress screen (real keys, neutral notes, no verdict). */
export function demoStages(imageCount: number): StageState[] {
  return STAGE_KEYS.map((key) => (key === "views" ? { key, status: "done" as const, note: viewsNote(imageCount) } : { key, status: "done" as const }));
}
