import "server-only";
import sharp from "sharp";
import { serverEnv } from "./env";
import type { QualityIssue } from "@/lib/scan/evidence";

/**
 * Normalises an already magic-byte-validated upload and runs deterministic quality checks
 * (PRD §9, §50, §51): auto-orient, strip ALL metadata (EXIF/GPS), bound size, re-encode JPEG.
 * Quality checks are heuristics; the AI frame check can add more issues, never remove these.
 */
export interface ProcessedImage {
  bytes: Uint8Array;
  width: number;
  height: number;
  issues: QualityIssue[];
}

const MAX_EDGE = 2000;
const MIN_EDGE = 320;

export async function processImage(input: Uint8Array): Promise<ProcessedImage> {
  const base = sharp(input, { failOn: "error", limitInputPixels: 40_000_000 }).rotate();
  const out = await base
    .clone()
    .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: "inside", withoutEnlargement: true })
    // Same quality as before, standard libjpeg-turbo encoder: mozjpeg's smaller files cost ~120 ms per 1600 px photo
    // (measured), on the critical path of every capture. Re-encoding drops all metadata unless withMetadata() is called.
    .jpeg({ quality: 85 })
    .toBuffer({ resolveWithObject: true });

  const issues = await qualityIssues(out.data, out.info.width, out.info.height);
  return { bytes: new Uint8Array(out.data), width: out.info.width, height: out.info.height, issues };
}

export async function qualityIssues(jpeg: Buffer, width: number, height: number): Promise<QualityIssue[]> {
  const issues: QualityIssue[] = [];
  if (Math.min(width, height) < MIN_EDGE) issues.push("too_far");

  const grey = sharp(jpeg).greyscale().resize({ width: 512, height: 512, fit: "inside" });
  const { data, info } = await grey.clone().raw().toBuffer({ resolveWithObject: true });
  let sum = 0;
  let blown = 0;
  for (const v of data) {
    sum += v;
    if (v >= 254) blown++;
  }
  const mean = sum / data.length;
  if (mean < 45) issues.push("poor_lighting");
  // Only fully blown-out highlights count: white packaging (≈240–252) must not be mistaken for glare.
  // Subtler reflections are left to the AI frame check.
  // Calibrated on evaluation photos: washed-out labels ≈28% blown; genuine white packs ≤4%.
  if (blown / data.length > 0.15) issues.push("glare");

  // Laplacian variance as a sharpness proxy.
  const lap = await grey
    .clone()
    .convolve({ width: 3, height: 3, kernel: [0, 1, 0, 1, -4, 1, 0, 1, 0], offset: 128 })
    .raw()
    .toBuffer();
  let m = 0;
  for (const v of lap) m += v;
  m /= lap.length;
  let variance = 0;
  for (const v of lap) variance += (v - m) ** 2;
  variance /= lap.length;
  if (variance < 18 && info.width > 0) issues.push("blur");
  return issues;
}

/**
 * UPLOAD-ONLY gate (Phase 35; desktop upload and mobile gallery — never the live camera, whose qualityIssues above
 * are unchanged). Uploaded photos are deliberate: a photo goes on to be read unless it is SEVERELY unusable, and
 * the reading then says what is legible (see lib/scan/upload-inspection.ts). Severe means: too small to read at all,
 * almost black, mostly blown-out (glare over most of the photo), or with essentially no detail anywhere.
 * Calibrated against the same evaluation photos as qualityIssues: washed-out labels ≈28% blown — so a glossy pack
 * with a large reflection is read; a photo more than half blown out is not.
 */
export async function uploadBlockingIssues(jpeg: Uint8Array, width: number, height: number): Promise<QualityIssue[]> {
  const issues: QualityIssue[] = [];
  if (Math.min(width, height) < MIN_EDGE) issues.push("too_far");
  const grey = sharp(Buffer.from(jpeg)).greyscale().resize({ width: 512, height: 512, fit: "inside" });
  const data = await grey.clone().raw().toBuffer();
  let sum = 0, blown = 0;
  for (const v of data) { sum += v; if (v >= 254) blown++; }
  if (sum / data.length < 25) issues.push("poor_lighting");
  if (blown / data.length > 0.5) issues.push("glare");
  const lap = await grey.clone().convolve({ width: 3, height: 3, kernel: [0, 1, 0, 1, -4, 1, 0, 1, 0], offset: 128 }).raw().toBuffer();
  let m = 0;
  for (const v of lap) m += v;
  m /= lap.length;
  let variance = 0;
  for (const v of lap) variance += (v - m) ** 2;
  if (variance / lap.length < 6) issues.push("blur");
  return issues;
}

/** Provider-friendly copy for the vision model: ≤1568px long edge (the provider's recommended maximum), JPEG. */
export async function forModel(jpeg: Uint8Array): Promise<string> {
  // AI_IMAGE_MAX_EDGE (default 1568) lets the latency / small-print trade-off be measured on real devices before any change.
  let edge = 1568;
  try { edge = serverEnv().AI_IMAGE_MAX_EDGE; } catch { /* no server env (unit tests): the default */ }
  const out = await sharp(Buffer.from(jpeg)).resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
  return out.toString("base64");
}
