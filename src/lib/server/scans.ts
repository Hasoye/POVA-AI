import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { confirmsSurface, scanProgress, verificationEligibility, viewLabel, viewOf, type BarcodeNeed, type NextView, type CaptureRequest, type EvidenceItem, type FrameEvidence, type PackagingType, type QualityIssue, type ScanProgress, type StructureConfidence, type Surface, type SurfaceObservation, type ViewKind } from "@/lib/scan/evidence";
import { initialStages, STAGE_NOTES, viewsNote, type StageKey, type StageState } from "@/lib/scan/stages";
import { attemptOutcome, IDLE_ATTEMPT_MS, type FrameDetails, type InspectionAttempt, type UnclearReason } from "@/lib/scan/inspection";
import { viewDetails, type ViewDetail } from "@/lib/scan/view-details";
import { scanImagePath, validateImageUpload } from "@/lib/security/upload";
import type { ParsedAi } from "@/lib/verification/ai-output";
import { verify } from "@/lib/verification/engine";
import { DEFAULT_RULES, RulesSchema, type Rules } from "@/lib/verification/rules";
import type {
  BarcodeResult,
  CounterfeitPatternRef,
  GenuineReference,
  Identification,
  PackagingVersionRef,
  ProductCategory,
  ScanImage,
  VerificationResult
} from "@/lib/verification/types";
import sharp from "sharp";
import { matchCatalogue, sameQuantity, similarity, words, type CatalogueVariant, type MatchResult } from "@/lib/catalogue/matching";
import { ai, type FrameAnalysis } from "./ai";
import { publicAiError, type AiFailure, type PublicAiError } from "./ai-errors";
import { frameBudgetLeft, guardedAnalyzeFrame, guardedCompare, noteDuplicatePrevented } from "./ai-guard";
import { asService, asUser, type Tx } from "./db";
import { serverEnv } from "./env";
import { forModel, processImage, uploadBlockingIssues } from "./image";
import { classifyUpload, uploadGuidance, type UploadState } from "@/lib/scan/upload-inspection";
import { storage } from "./storage";

export const PRE_AUTH_TTL_HOURS = 24; // docs/decisions.md #7
const MAX_IMAGES_PER_SCAN = 24;
const MAX_SCAN_IMAGES_TO_MODEL = 8;
const MAX_REFERENCE_IMAGES = 6;
/** Default when system_config 'intelligence.cluster_review_threshold' is absent (decision: 5 independent users). */
const DEFAULT_CLUSTER_THRESHOLD = 5;

export async function configNumber(tx: Tx, key: string, fallback: number): Promise<number> {
  const [row] = await tx<{ value: unknown }[]>`select value from public.system_config where key = ${key}`;
  const n = Number(row?.value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Recompute counts (and queue a review at the threshold) for every cluster this scan contributes to. */
async function refreshClustersForScan(tx: Tx, scanId: string) {
  const threshold = await configNumber(tx, "intelligence.cluster_review_threshold", DEFAULT_CLUSTER_THRESHOLD);
  const clusters = await tx<{ cluster_id: string }[]>`select cluster_id from public.emerging_anomaly_cluster_scans where scan_id = ${scanId}`;
  for (const c of clusters) await tx`select public.refresh_cluster(${c.cluster_id}, ${threshold})`;
}

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** Structured "what's still needed" for a rejected verification request. */
export interface EvidenceRequired {
  missing: EvidenceItem[];
  /** Required physical surfaces not yet confirmed (e.g. the back). */
  missingSurfaces: (Surface | "another_view")[];
  barcodeNeededFor: BarcodeNeed | null;
  next: NextView | null;
}

export class ScanError extends Error {
  constructor(
    public code: "not_found" | "forbidden" | "bad_state" | "invalid_upload" | "too_many_images" | "evidence_required" | PublicAiError,
    message?: string,
    public required?: EvidenceRequired,
    /** AI failures only: safe diagnostic code and when to try again. */
    public ai?: { diag: string; retryAfterSeconds: number | null }
  ) {
    super(message ?? code);
  }
}

/** An AI provider/budget failure as a public scan error (never a photo-quality message, never a verdict). */
export function aiScanError(f: AiFailure): ScanError {
  return new ScanError(publicAiError(f).error, f.code, undefined, { diag: f.diag, retryAfterSeconds: f.retryAfterMs ? Math.ceil(f.retryAfterMs / 1000) : null });
}

export interface Access {
  userId: string | null;
  token: string | null;
}

// ---------------------------------------------------------------- create & authorise
export async function createScan(userId: string | null): Promise<{ scanId: string; token: string | null }> {
  const token = userId ? null : randomBytes(32).toString("base64url");
  const scanId = await asService(async (tx) => {
    const [row] = userId
      ? await tx<{ id: string }[]>`insert into public.scans (user_id, status) values (${userId}, 'capturing') returning id`
      : await tx<{ id: string }[]>`insert into public.scans (pre_auth_token_hash, pre_auth_expires_at, status)
           values (${sha256(token ?? "")}, now() + make_interval(hours => ${PRE_AUTH_TTL_HOURS}), 'capturing') returning id`;
    if (!row) throw new Error("scan insert failed");
    return row.id;
  });
  return { scanId, token };
}

interface ScanRow {
  id: string;
  user_id: string | null;
  pre_auth_token_hash: string | null;
  pre_auth_expires_at: Date | null;
  status: string;
  packaging_type: PackagingType | null;
  variant_id: string | null;
}

/** Owner, or holder of the unexpired pre-auth token. Uniform not_found to avoid id probing. */
async function authorise(tx: Tx, scanId: string, access: Access): Promise<ScanRow> {
  const [s] = await tx<ScanRow[]>`select id, user_id, pre_auth_token_hash, pre_auth_expires_at, status, packaging_type, variant_id
                                  from public.scans where id = ${scanId}`;
  if (!s) throw new ScanError("not_found");
  if (s.user_id) {
    if (s.user_id !== access.userId) throw new ScanError("not_found");
    return s;
  }
  const ok =
    access.token !== null &&
    s.pre_auth_token_hash === sha256(access.token) &&
    s.pre_auth_expires_at !== null &&
    s.pre_auth_expires_at.getTime() > Date.now();
  if (!ok) throw new ScanError("not_found");
  return s;
}

// ---------------------------------------------------------------- capture
export interface ViewDto {
  id: string;
  view: ViewKind;
  label: string;
  usable: boolean;
  issues: string[];
  found: EvidenceItem[];
  /** The view this photo was taken for; reused as the hint when it is replaced. Never used as what it shows. */
  request: CaptureRequest | null;
  /** Surfaces this photo was confirmed to show (observed by the frame analysis). */
  surfaces: Surface[];
  /** What this photo showed, with the values read from it (view-details.ts) — never inferred from other photos. */
  details: ViewDetail[];
  /**
   * Phase 35 (uploads): readable / partial (kept — legible evidence despite a local problem) / unusable; and one
   * concise instruction from this photo's own reading (null when nothing needs doing).
   */
  state: UploadState;
  guidance: string | null;
}

export interface ProgressDto extends ScanProgress {
  productName: string | null;
  /** The packaging structure as observed so far (null until seen) — which optional views make sense for it. */
  packagingType: PackagingType | null;
  imageCount: number;
  /**
   * The photo just submitted. An HTTP 200 only means it was received: `usable` = it passed the quality checks,
   * `newEvidence` = the server's inspection found something it didn't have (a detail, a side, something now partly
   * visible). duplicate: the same photo as one already analysed — its analysis was reused, nothing sent to the AI.
   */
  lastImage: { id: string; usable: boolean; issues: string[]; duplicate?: boolean; newEvidence?: boolean } | null;
  images: ViewDto[];
  /** Photo submissions only: server stage durations in ms (sent as Server-Timing, removed from the JSON body). */
  timings?: Record<string, number>;
}

export async function addImage(
  scanId: string,
  access: Access,
  input: { bytes: Uint8Array; source: "guided" | "camera" | "gallery"; role: string | null; hint: string | null; replaces?: string | null }
): Promise<ProgressDto> {
  const check = validateImageUpload(input.bytes);
  if (!check.ok) throw new ScanError("invalid_upload", check.reason);

  const scan = await asService((tx) => authorise(tx, scanId, access));
  if (scan.status !== "capturing") throw new ScanError("bad_state");

  const t = timer();
  // In parallel: preparing the photo, and what the inspection was pursuing when it was taken (the server's own
  // state, never the client's word).
  const [processed, before] = await Promise.all([processImage(input.bytes), progress(scanId, null)]);
  // Phase 35: uploaded photos (desktop upload / mobile gallery) are held back from the reading only when SEVERELY
  // unusable; the live camera keeps its own deterministic checks exactly as before (processed.issues).
  const upload = input.source === "gallery";
  const blocking = upload ? await uploadBlockingIssues(processed.bytes, processed.width, processed.height) : processed.issues;
  t.mark("prepare");
  const phash = blocking.length === 0 ? await perceptualHash(processed.bytes) : null;
  t.mark("hash");
  // Before any AI request: the photo limit, and the same photo again (same scan only — never across scans or users).
  if (!input.replaces) {
    const [{ n } = { n: 0 }] = await asService((tx) => tx<{ n: number }[]>`select count(*)::int as n from public.scan_images where scan_id = ${scanId}`);
    if (n >= MAX_IMAGES_PER_SCAN) throw new ScanError("too_many_images");
  }
  // An (almost) identical photo of this scan was already analysed: the new photo is kept like any other (so
  // every existing flow — repeated-view guidance, retakes, removal — behaves as before) but it carries a copy of
  // that analysis and NOTHING is sent to the AI.
  const copyOf = phash ? await duplicateOf(scanId, phash, input.replaces ?? null) : null;
  if (copyOf) noteDuplicatePrevented();
  t.mark("dedupe");
  const imageId = randomUUID();
  const objectPath = scanImagePath(scanId, imageId, "jpg");
  // Storing the photo and analysing it don't depend on each other: they run at the same time (the storage upload no
  // longer delays the AI request). Nothing is recorded in the database until both have succeeded.
  const stored = storage().put("scan-images", objectPath, processed.bytes, "image/jpeg");

  // AI frame check only on images that pass deterministic quality checks, through the usage guard (budget,
  // circuit breaker, single-flight). A failed analysis keeps nothing and changes no evidence: never a quality
  // judgement, never a mismatch. Provider/configuration/budget failures are reported as such.
  let frame: FrameAnalysis | null = null;
  if (blocking.length === 0 && !copyOf) {
    // The model gets the instruction that was on screen as context (explicitly not evidence of what it shows).
    const [r] = await Promise.all([
      guardedAnalyzeFrame(scanId, await forModel(processed.bytes), before.inspection.instruction?.text ?? input.hint),
      stored.catch(() => undefined) // a storage failure is raised below, after the AI answer
    ]);
    if (!r.ok) {
      await stored.then(() => storage().remove("scan-images", [objectPath])).catch(() => undefined);
      throw aiScanError(r);
    }
    frame = r.frame;
  }
  await stored; // a failed upload fails the request exactly as before (nothing recorded)
  t.mark("ai");
  // Camera: any capture problem makes the photo unusable (unchanged). Upload: a photo whose reading still found legible
  // evidence despite a local problem is kept as PARTIALLY readable (upload-inspection.ts) — its problem is recorded
  // with the photo's details, its unclear details stay unclear, and it is never used for the reference comparison.
  const judged = upload
    ? classifyUpload({ blocking, frameIssues: (frame?.issues ?? []) as QualityIssue[], found: frame?.found ?? [] })
    : { state: "camera" as const, issues: [...new Set([...processed.issues, ...(frame?.issues ?? [])])], local: [] as QualityIssue[] };
  const issues = judged.issues;
  const usable = issues.length === 0;

  let replacedPath: string | null = null;
  try {
  await asService(async (tx) => {
    const [{ n } = { n: 0 }] = await tx<{ n: number }[]>`select count(*)::int as n from public.scan_images where scan_id = ${scanId}`;
    if (n >= MAX_IMAGES_PER_SCAN && !input.replaces) throw new ScanError("too_many_images");
    const role = input.role && ["front", "back", "barcode_details", "suspicious_area", "frame"].includes(input.role) ? input.role : null;
    await tx`insert into public.scan_images (id, scan_id, storage_path, source, role, mime_type, bytes, usable, quality_issues, requested_view)
             values (${imageId}, ${scanId}, ${objectPath}, ${input.source}, ${role}, 'image/jpeg', ${processed.bytes.length}, ${usable}, ${issues}, ${input.hint})`;
    if (input.replaces) {
      // Replace = the new photo takes the old one's place; the old photo, its evidence and any barcode read from it go.
      const [old] = await tx<{ storage_path: string }[]>`delete from public.scan_images where id = ${input.replaces} and scan_id = ${scanId} returning storage_path`;
      if (!old) throw new ScanError("not_found");
      replacedPath = old.storage_path;
    }
    // The rows for this photo are independent of each other: issued together (one round trip), all awaited before the
    // packaging structure is refreshed from them.
    const writes: Promise<unknown>[] = [];
    if (copyOf) {
      // Same rows as the analysed photo, re-attached to this one (evidence, observations, its hash, a barcode read).
      writes.push(tx`insert into public.scan_evidence (scan_id, image_id, item) select scan_id, ${imageId}, item from public.scan_evidence where image_id = ${copyOf}`);
      writes.push(tx`insert into public.extracted_features (scan_id, image_id, feature_key, value) select scan_id, ${imageId}, feature_key, value from public.extracted_features where image_id = ${copyOf}`);
      writes.push(tx`insert into public.barcode_results (scan_id, value, entry, status, matched_variant_id, image_id)
               select scan_id, value, entry, status, matched_variant_id, ${imageId} from public.barcode_results where image_id = ${copyOf}`);
    }
    if (phash && frame) writes.push(tx`insert into public.extracted_features (scan_id, image_id, feature_key, value) values (${scanId}, ${imageId}, ${PHASH_KEY}, ${tx.json(phash)})`);
    if (usable && frame) {
      for (const item of frame.found) writes.push(tx`insert into public.scan_evidence (scan_id, image_id, item) values (${scanId}, ${imageId}, ${item})`);
      // What this photo was OBSERVED to show (never the request): surfaces and the packaging structure as seen here.
      for (const o of frame.surfaces) writes.push(tx`insert into public.extracted_features (scan_id, image_id, feature_key, value) values (${scanId}, ${imageId}, ${SURFACE_KEY}, ${tx.json(o)})`);
      writes.push(tx`insert into public.extracted_features (scan_id, image_id, feature_key, value)
               values (${scanId}, ${imageId}, ${PACKAGING_KEY}, ${tx.json({ type: frame.packagingType, confidence: frame.packagingConfidence })})`);
      if (frame.observed) {
        for (const [k, v] of Object.entries(frame.observed)) {
          if (v) writes.push(tx`insert into public.extracted_features (scan_id, image_id, feature_key, value) values (${scanId}, ${imageId}, ${"observed_" + k.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase())}, ${tx.json(v)})`);
        }
      }
      if (frame.barcode) writes.push(recordBarcode(tx, scanId, frame.barcode, imageId));
      const d: FrameDetails = { unclear: frame.unclear, absent: frame.absent, extras: frame.extras, suggestion: frame.suggestion,
        ...(judged.local.length ? { partial: judged.local } : {}) };
      if (d.unclear?.length || d.absent?.length || d.extras?.length || d.partial?.length || (d.suggestion && d.suggestion.action !== "none")) {
        writes.push(tx`insert into public.extracted_features (scan_id, image_id, feature_key, value) values (${scanId}, ${imageId}, ${DETAILS_KEY}, ${tx.json(d as never)})`);
      }
    }
    // An unusable UPLOAD keeps nothing as evidence, but what its reading saw and couldn't read is kept for its card's
    // instruction only ("Reduce glare over the product name"); the inspection never reads this field.
    if (upload && !usable && frame?.unclear?.length) {
      writes.push(tx`insert into public.extracted_features (scan_id, image_id, feature_key, value) values (${scanId}, ${imageId}, ${DETAILS_KEY}, ${tx.json({ retakeUnclear: frame.unclear } as never)})`);
    }
    await Promise.all(writes);
    await refreshPackaging(tx, scanId); // progressive: every usable photo can refine (or a replacement undo) the structure
  });
  } catch (e) {
    await storage().remove("scan-images", [objectPath]).catch(() => undefined); // don't orphan the stored file
    throw e;
  }
  if (replacedPath) await storage().remove("scan-images", [replacedPath]).catch(() => undefined);
  t.mark("persist");
  // One inspection attempt per usable photo (a poor photo says nothing about the product): did it achieve what was
  // being pursued, or add anything new? Bounded attempts are what let the inspection move on by itself.
  let newEvidence = false;
  if (usable && before.inspection.current) {
    const after = await progress(scanId, null);
    const o = attemptOutcome(before.inspection.current, before.inspection, after.inspection);
    newEvidence = o.achieved || o.productive;
    await recordAttempt(scanId, { objective: before.inspection.current, ...o, instruction: before.inspection.instruction?.text ?? "" });
  }
  const out = await progress(scanId, { id: imageId, usable, issues, newEvidence, ...(copyOf ? { duplicate: true } : {}) });
  t.mark("progress");
  return { ...out, timings: t.done() };
}

async function recordAttempt(scanId: string, a: InspectionAttempt) {
  await asService((tx) => tx`insert into public.extracted_features (scan_id, image_id, feature_key, value) values (${scanId}, null, ${ATTEMPT_KEY}, ${tx.json(a as never)})`);
}

/**
 * The scanner held a view it had already captured for a while (nothing was sent): count it as an idle attempt at
 * the current objective, so a product without (say) a barcode never traps the person. Server-side checks: the
 * scan is capturing, at least one usable photo exists, and the last photo/attempt is at least IDLE_ATTEMPT_MS old.
 * No AI request is ever made here.
 */
export async function noteHeldView(scanId: string, access: Access): Promise<ProgressDto> {
  const recorded = await asService(async (tx) => {
    const scan = await authorise(tx, scanId, access);
    if (scan.status !== "capturing") throw new ScanError("bad_state");
    const [{ usable, last } = { usable: 0, last: null }] = await tx<{ usable: number; last: Date | null }[]>`
      select (select count(*)::int from public.scan_images where scan_id = ${scanId} and usable) as usable,
             greatest((select max(created_at) from public.scan_images where scan_id = ${scanId}),
                      (select max(created_at) from public.extracted_features where scan_id = ${scanId} and image_id is null and feature_key = ${ATTEMPT_KEY})) as last`;
    return usable > 0 && (!last || Date.now() - last.getTime() >= IDLE_ATTEMPT_MS);
  });
  const p = await progress(scanId, null);
  if (!recorded || !p.inspection.current) return p;
  await recordAttempt(scanId, { objective: p.inspection.current, achieved: false, productive: false, instruction: p.inspection.instruction?.text ?? "", idle: true });
  return progress(scanId, null);
}

/**
 * "Can't find it?" — the person says they can't find a detail the inspection is pursuing (only SKIPPABLE ones, only
 * while it is the current objective). Recorded as a durable attempt: the objective ends as "not found" (never
 * "absent": nothing is claimed about the packaging), the scan moves on, and the existing evidence rules decide what
 * that means for the result exactly as for a barcode that couldn't be read. No photo, no AI request.
 */
export async function skipObjective(scanId: string, access: Access, objective: string): Promise<ProgressDto> {
  const scan = await asService((tx) => authorise(tx, scanId, access));
  if (scan.status !== "capturing") throw new ScanError("bad_state");
  const before = await progress(scanId, null);
  const id = before.inspection.skippable.find((o) => o === objective);
  if (!id) throw new ScanError("bad_state");
  await recordAttempt(scanId, { objective: id, achieved: false, productive: false, instruction: before.inspection.instruction?.text ?? "", skipped: true });
  return progress(scanId, null);
}

/** Server-side stage timings for one photo submission (Server-Timing header; also logged in development). */
function timer() {
  const t0 = performance.now();
  let last = t0;
  const marks: [string, number][] = [];
  return {
    mark(name: string) { const now = performance.now(); marks.push([name, now - last]); last = now; },
    done(): Record<string, number> { return Object.fromEntries([...marks.map(([k, v]) => [k, Math.round(v)]), ["total", Math.round(performance.now() - t0)]]); }
  };
}

/** Removes one photo while the scan is still capturing; evidence and guidance are recalculated. */
export async function removeImage(scanId: string, access: Access, imageId: string): Promise<ProgressDto> {
  const path = await asService(async (tx) => {
    const scan = await authorise(tx, scanId, access);
    if (scan.status !== "capturing") throw new ScanError("bad_state");
    const [row] = await tx<{ storage_path: string }[]>`delete from public.scan_images where id = ${imageId} and scan_id = ${scanId} returning storage_path`;
    if (!row) throw new ScanError("not_found");
    await refreshPackaging(tx, scanId); // the removed photo's observations no longer count
    return row.storage_path;
  });
  await storage().remove("scan-images", [path]).catch(() => undefined);
  return progress(scanId, null);
}

/** extracted_features keys for what a photo was observed to show (no schema change: the existing per-image feature store). */
const SURFACE_KEY = "surface_observation";
const PHASH_KEY = "image_phash";
/** Per photo: details visible but unreadable, details not present on the faces shown, extra details, suggestion. */
const DETAILS_KEY = "inspection_details";
/** Per scan (image_id null): one row per inspection attempt — durable, never reset by replacing a photo. */
const ATTEMPT_KEY = "inspection_attempt";
/** Hash bits (of 256) two photos may differ by and still count as the same photo (re-sent frame, double tap). */
const DUPLICATE_BITS = 6;

/** 256-bit average hash of the processed photo (greyscale 16×16), hex. */
async function perceptualHash(jpeg: Uint8Array): Promise<string> {
  const { data } = await sharp(jpeg).greyscale().resize(16, 16, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
  const mean = data.reduce((a, b) => a + b, 0) / data.length;
  let hex = "";
  for (let i = 0; i < 256; i += 4) hex += (((data[i] ?? 0) > mean ? 8 : 0) | ((data[i + 1] ?? 0) > mean ? 4 : 0) | ((data[i + 2] ?? 0) > mean ? 2 : 0) | ((data[i + 3] ?? 0) > mean ? 1 : 0)).toString(16);
  return hex;
}
export function hashBitsApart(a: string, b: string): number {
  let d = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    let x = parseInt(a[i] ?? "0", 16) ^ parseInt(b[i] ?? "0", 16);
    while (x) { d += x & 1; x >>= 1; }
  }
  return d;
}
/** An already-analysed usable photo of THIS scan that is (almost) the same photo, excluding one being replaced. */
async function duplicateOf(scanId: string, phash: string, replaces: string | null): Promise<string | null> {
  const rows = await asService((tx) => tx<{ image_id: string; value: string }[]>`
    select f.image_id, f.value from public.extracted_features f join public.scan_images i on i.id = f.image_id and i.usable
    where f.scan_id = ${scanId} and f.feature_key = ${PHASH_KEY}`);
  return rows.find((r) => r.image_id !== replaces && typeof r.value === "string" && hashBitsApart(r.value, phash) <= DUPLICATE_BITS)?.image_id ?? null;
}
const PACKAGING_KEY = "packaging_observation";
const WEIGHT = { high: 3, medium: 2, low: 1 } as const;

/**
 * Packaging structure from ALL usable photos' observations (confidence-weighted; "other_unknown" never votes).
 * confirmed = enough agreeing weight (one confident photo, or two that agree); tentative = a weak guess; unknown = none.
 */
export function packagingConsensus(obs: { type: PackagingType; confidence: "high" | "medium" | "low" }[]): { type: PackagingType; structure: StructureConfidence } {
  const votes = new Map<PackagingType, number>();
  for (const o of obs) if (o.type !== "other_unknown") votes.set(o.type, (votes.get(o.type) ?? 0) + WEIGHT[o.confidence]);
  const [top] = [...votes.entries()].sort((a, b) => b[1] - a[1]);
  if (!top) return { type: "other_unknown", structure: "unknown" };
  return { type: top[0], structure: top[1] >= 3 ? "confirmed" : "tentative" };
}

async function packagingObservations(tx: Tx, scanId: string) {
  const rows = await tx<{ value: { type: PackagingType; confidence: "high" | "medium" | "low" } }[]>`
    select f.value from public.extracted_features f join public.scan_images i on i.id = f.image_id and i.usable
    where f.scan_id = ${scanId} and f.feature_key = ${PACKAGING_KEY}`;
  return packagingConsensus(rows.map((r) => r.value));
}

async function refreshPackaging(tx: Tx, scanId: string) {
  const { type } = await packagingObservations(tx, scanId);
  await tx`update public.scans set packaging_type = ${type === "other_unknown" ? null : type} where id = ${scanId}`;
}

/** Barcodes come only from product photos (locked MVP rule: no manual barcode entry). */
async function recordBarcode(tx: Tx, scanId: string, value: string, imageId: string) {
  const [hit] = await tx<{ variant_id: string }[]>`select variant_id from public.product_identifiers where value = ${value} limit 1`;
  await tx`insert into public.barcode_results (scan_id, value, entry, status, matched_variant_id, image_id)
           values (${scanId}, ${value}, 'detected', ${hit ? "matches_expected" : "unknown_barcode"}, ${hit?.variant_id ?? null}, ${imageId})`;
}

async function progress(scanId: string, lastImage: ProgressDto["lastImage"]): Promise<ProgressDto> {
  return asService(async (tx) => {
    // Independent reads, issued together (postgres.js pipelines them on the transaction's connection): one round trip
    // to the database instead of one per query. Same queries, same results.
    const [[scan], images, evidence, seen, details, attemptRows, ident, packaging, visual, budgetLeft, observedRows, barcodeRows] = await Promise.all([
      tx<{ packaging_type: PackagingType | null }[]>`select packaging_type from public.scans where id = ${scanId}`,
      tx<{ id: string; quality_issues: string[]; requested_view: CaptureRequest | null }[]>`
        select id, quality_issues, requested_view from public.scan_images where scan_id = ${scanId} order by created_at`,
      tx<{ image_id: string; item: EvidenceItem }[]>`select image_id, item from public.scan_evidence where scan_id = ${scanId}`,
      tx<{ image_id: string; value: SurfaceObservation }[]>`
        select image_id, value from public.extracted_features where scan_id = ${scanId} and feature_key = ${SURFACE_KEY}`,
      tx<{ image_id: string; value: FrameDetails }[]>`
        select image_id, value from public.extracted_features where scan_id = ${scanId} and feature_key = ${DETAILS_KEY}`,
      // Durable inspection attempts: scan-level rows (no photo), so replacing or removing a photo never resets them.
      tx<{ value: InspectionAttempt }[]>`
        select value from public.extracted_features where scan_id = ${scanId} and image_id is null and feature_key = ${ATTEMPT_KEY} order by created_at`,
      barcodeIdentity(tx, scanId),
      packagingObservations(tx, scanId),
      visualIdentity(tx, scanId),
      frameBudgetLeft(tx, scanId),
      // Per-photo values for the guided upload cards (already stored with each photo; no AI request).
      tx<{ image_id: string; feature_key: string; value: unknown }[]>`
        select image_id, feature_key, value from public.extracted_features where scan_id = ${scanId} and image_id is not null
        and feature_key in ('observed_brand', 'observed_product_name', 'observed_net_content', 'observed_variant', 'observed_manufacturer')`,
      tx<{ image_id: string; value: string }[]>`select image_id, value from public.barcode_results where scan_id = ${scanId} and image_id is not null`
    ]);
    const attempts = attemptRows.map((r) => r.value);
    const frames: FrameEvidence[] = images.map((i) => ({
      frameId: i.id,
      issues: i.quality_issues as FrameEvidence["issues"],
      found: evidence.filter((e) => e.image_id === i.id).map((e) => e.item),
      surfaces: seen.filter((o) => o.image_id === i.id).map((o) => o.value),
      ...(details.find((d) => d.image_id === i.id)?.value ?? {})
    }));
    // A barcode read from a photo counts as barcode evidence.
    if (ident.value) frames.push({ frameId: "barcode", issues: [], found: ["barcode"] });
    const p = scanProgress({
      packagingType: scan?.packaging_type ?? "other_unknown",
      structure: packaging.structure,
      frames,
      // Category rules (e.g. medicines need batch/expiry) apply whether the product was identified by barcode or visually.
      requireBatchExpiry: (ident.category ?? visual.category) === "medicine",
      barcodeNeededFor: ident.value ? null : visual.need,
      attempts,
      budgetLeft
    });
    const type = scan?.packaging_type ?? null;
    const views: ViewDto[] = frames.filter((f) => f.frameId !== "barcode").map((f, i) => {
      const request = images[i]?.requested_view ?? null;
      const usable = f.issues.length === 0;
      const observed = usable ? f.surfaces ?? [] : [];
      const view = viewOf(usable ? f.found : [], null, observed); // what it shows — never what was asked for
      const obs: Record<string, string> = {};
      for (const r of observedRows) if (r.image_id === f.frameId && typeof r.value === "string") obs[r.feature_key.slice("observed_".length)] = r.value;
      const shown = usable ? viewDetails({ found: f.found, observed: obs, barcode: barcodeRows.find((b) => b.image_id === f.frameId)?.value ?? null,
        extras: f.extras ?? [], unclear: (f.unclear ?? []) as { detail: string; reason: UnclearReason }[] }) : [];
      const state: UploadState = !usable ? "unusable" : f.partial?.length ? "partial" : "readable";
      const guidance = uploadGuidance({ state, issues: f.issues as QualityIssue[], local: f.partial ?? [], unclear: ((usable ? f.unclear : f.retakeUnclear) ?? []) as { detail: never; reason: UnclearReason }[] });
      return { id: f.frameId, view, label: viewLabel(view, type), usable, issues: f.issues, found: usable ? f.found : [], request,
        surfaces: observed.filter(confirmsSurface).map((o) => o.surface), details: shown, state, guidance };
    });
    return { ...p, productName: ident.productName, packagingType: type, imageCount: images.length, lastImage, images: views };
  });
}

/**
 * Without a readable barcode, is the barcode still REQUIRED? Yes when the photos' printed details disagree
 * (e.g. two different net contents) or don't match exactly one supported catalogue variant.
 * Otherwise the barcode only supports identification and may be unavailable.
 */
async function visualIdentity(tx: Tx, scanId: string): Promise<{ need: BarcodeNeed | null; category: ProductCategory | null }> {
  const rows = await tx<{ feature_key: string; value: unknown }[]>`
    select f.feature_key, f.value from public.extracted_features f
    join public.scan_images i on i.id = f.image_id and i.usable
    where f.scan_id = ${scanId} and f.feature_key in ('observed_brand', 'observed_product_name', 'observed_net_content', 'observed_variant', 'observed_manufacturer')
    order by f.created_at`;
  const byKey = new Map<string, string[]>();
  const latest: Record<string, string> = {};
  for (const r of rows) {
    (byKey.get(r.feature_key) ?? byKey.set(r.feature_key, []).get(r.feature_key))?.push(String(r.value));
    latest[r.feature_key] = String(r.value);
  }
  // A real disagreement between photos (a different size, a clearly different brand or name) — not a naming variation.
  if (detailsDisagree(byKey)) return { need: "conflict", category: null };
  const candidates = (await visualCandidates(tx, latest)).ids;
  if (candidates.length !== 1) return { need: "identification", category: null };
  const [v] = await tx<{ is_supported: boolean; category: ProductCategory }[]>`
    select v.is_supported, p.category from public.product_variants v join public.products p on p.id = v.product_id where v.id = ${candidates[0] ?? null}`;
  return v?.is_supported ? { need: null, category: v.category } : { need: "identification", category: v?.category ?? null };
}

/** Photos disagree when the same detail reads materially differently (size as a quantity; names by their words). */
function detailsDisagree(byKey: Map<string, string[]>): boolean {
  const pairs = <T>(xs: T[]) => xs.flatMap((a, i) => xs.slice(i + 1).map((b) => [a, b] as const));
  for (const [a, b] of pairs(byKey.get("observed_net_content") ?? [])) if (sameQuantity(a, b) === false) return true;
  for (const key of ["observed_brand", "observed_product_name", "observed_variant"]) {
    for (const [a, b] of pairs(byKey.get(key) ?? [])) {
      const wa = words(a), wb = words(b);
      if (wa.length && wb.length && similarity(wa, wb) < 0.5 && !wa.every((w) => wb.includes(w)) && !wb.every((w) => wa.includes(w))) return true;
    }
  }
  return false;
}

async function barcodeIdentity(tx: Tx, scanId: string) {
  const [b] = await tx<{ value: string; matched_variant_id: string | null }[]>`
    select value, matched_variant_id from public.barcode_results where scan_id = ${scanId} order by created_at desc limit 1`;
  if (!b?.matched_variant_id) return { value: b?.value ?? null, variantId: null, productName: null, category: null };
  const [v] = await tx<{ name: string; category: ProductCategory }[]>`
    select p.brand || ' ' || p.name || ' ' || v.net_content as name, p.category
    from public.product_variants v join public.products p on p.id = v.product_id where v.id = ${b.matched_variant_id}`;
  return { value: b.value, variantId: b.matched_variant_id, productName: v?.name ?? null, category: v?.category ?? null };
}

// ---------------------------------------------------------------- analysis
/** Records live stage progress for the verification screen. Writes are small and outside the pipeline's transactions. */
class StageTracker {
  private stages = initialStages();
  constructor(private scanId: string) {}
  set(updates: Partial<Record<StageKey, Omit<StageState, "key">>>) {
    this.stages = this.stages.map((s) => {
      const u = updates[s.key];
      return u ? { key: s.key, ...u } : s;
    });
  }
  /**
   * Queues the write and returns at once (Phase 32: each awaited write used to hold the pipeline for a database round
   * trip — about a second per analysis with a distant database). Writes stay in order; settle() waits for them.
   * Stages are presentation only: a failed write never fails the analysis.
   */
  private chain: Promise<void> = Promise.resolve();
  async flush() {
    const value = this.stages;
    this.chain = this.chain
      .then(() => asService((tx) => tx`update public.scans set analysis_stages = ${tx.json(value as never)} where id = ${this.scanId}`))
      .then(() => undefined, () => undefined);
  }
  /** Every queued stage write has reached the database. */
  settle() {
    return this.chain;
  }
  get value() {
    return this.stages;
  }
}

type AnalyzeResult = { status: "completed" | "awaiting_auth"; stages: StageState[] };

/**
 * Public, user-initiated verification. The server independently enforces evidence eligibility
 * (verificationEligibility over server-computed progress). Nothing in the request can change that.
 */
export async function analyze(scanId: string, access: Access): Promise<AnalyzeResult> {
  return runAnalysis(scanId, access, true);
}

/**
 * Internal evaluation entry point: verifies whatever evidence exists, so the AI evaluation harness can
 * deliberately test incomplete fictional scans. Reached only through the test-only internal route,
 * which is disabled in production and requires a server-held secret. Never wired to user routes.
 */
export async function evaluateScan(scanId: string, access: Access): Promise<AnalyzeResult> {
  return runAnalysis(scanId, access, false);
}

async function runAnalysis(scanId: string, access: Access, enforceEligibility: boolean): Promise<AnalyzeResult> {
  // Lock the scan first (capturing → analyzing) so photos can't change between the check and the run.
  const scan = await asService(async (tx) => {
    const s = await authorise(tx, scanId, access);
    if (s.status !== "capturing") throw new ScanError("bad_state");
    const [locked] = await tx<{ id: string }[]>`update public.scans set status = 'analyzing', analysis_stages = null
      where id = ${scanId} and status = 'capturing' returning id`;
    if (!locked) throw new ScanError("bad_state");
    return s;
  });

  const p = await progress(scanId, null);
  if (enforceEligibility) {
    const eligibility = verificationEligibility(p);
    if (!eligibility.allowed) {
      await asService((tx) => tx`update public.scans set status = 'capturing' where id = ${scanId} and status = 'analyzing'`);
      throw new ScanError("evidence_required", undefined, { missing: eligibility.missing, missingSurfaces: eligibility.missingSurfaces, barcodeNeededFor: p.barcodeNeededFor, next: p.next });
    }
  }

  const stages = new StageTracker(scanId);
  try {
    stages.set({ identify: { status: "active" } });
    await stages.flush();
    // The internal evaluation route (enforceEligibility=false) measures the comparison itself, so it gets no inspection cap.
    const result = await runPipeline(scanId, stages, !enforceEligibility ? undefined : {
      completion: p.inspection.completion,
      summary: p.inspection.summary,
      limitations: p.inspection.limitations,
      positiveAllowed: p.positiveAllowed,
      conflictingDetails: p.barcodeNeededFor === "conflict"
    });
    const status = scan.user_id ? "completed" : "awaiting_auth";
    stages.set({ resolve: { status: "done" }, prepare: { status: "active" } });
    await stages.flush();
    await persistResult(scanId, result, status);
    stages.set({ prepare: { status: "done" } });
    await stages.flush();
    await stages.settle(); // the final stages are stored before the answer (status polling stays consistent)
    return { status, stages: stages.value };
  } catch (e) {
    await stages.settle(); // no stage write may land after the resets below
    if (e instanceof ScanError && e.ai) {
      // Provider/budget failure during verification: nothing was decided. Back to capturing — photos, surfaces and
      // evidence are kept, and the person can try verifying again later (one explicit attempt at a time).
      await asService((tx) => tx`update public.scans set status = 'capturing', analysis_stages = null where id = ${scanId} and status = 'analyzing'`);
      throw e;
    }
    await asService((tx) => tx`update public.scans set status = 'failed' where id = ${scanId}`);
    throw e;
  }
}

async function loadRules(tx: Tx): Promise<Rules> {
  const [row] = await tx<{ rules: unknown }[]>`select rules from public.verification_rule_versions where is_active limit 1`;
  const parsed = row ? RulesSchema.safeParse(row.rules) : null;
  return parsed?.success ? parsed.data : DEFAULT_RULES;
}

interface PipelineOutput {
  result: VerificationResult;
  variantId: string | null;
  aiRuns: { attempt: number; output: unknown; valid: boolean; error: string | null }[];
}

async function runPipeline(scanId: string, stages: StageTracker, inspection: Parameters<typeof verify>[0]["inspection"]): Promise<PipelineOutput> {
  const provider = ai();
  const ctx = await asService(async (tx) => {
    const rules = await loadRules(tx);
    // Phase 35: a partially readable UPLOAD (legible evidence, but part of the photo affected by glare/blur…) helps
    // identify the product but is never used to judge authenticity: for the comparison and the engine it counts as
    // not usable — exactly as it did before partial acceptance existed. Camera photos never carry this flag.
    const imgs = await tx<{ id: string; storage_path: string; usable: boolean | null; quality_issues: string[] }[]>`
      select i.id, i.storage_path,
             (i.usable and not exists (select 1 from public.extracted_features d where d.image_id = i.id and d.feature_key = ${DETAILS_KEY} and d.value ? 'partial')) as usable,
             i.quality_issues
      from public.scan_images i where i.scan_id = ${scanId} order by i.created_at`;
    const barcodes = await tx<{ value: string; status: string; matched_variant_id: string | null }[]>`
      select value, status, matched_variant_id from public.barcode_results where scan_id = ${scanId} order by created_at desc limit 1`;
    const observed = Object.fromEntries(
      (await tx<{ feature_key: string; value: string }[]>`
        select distinct on (feature_key) feature_key, value from public.extracted_features
        where scan_id = ${scanId} and feature_key like 'observed_%' order by feature_key, created_at desc`).map((r) => [r.feature_key, String(r.value)])
    );
    const identity = await identify(tx, barcodes[0] ?? null, observed);
    let versions: PackagingVersionRef[] = [];
    let references: GenuineReference[] = [];
    let patterns: CounterfeitPatternRef[] = [];
    let variantInfo: { brand: string; product_name: string; variant_name: string; net_content: string; category: string } | undefined;
    const features: Record<string, Record<string, unknown>> = {};
    const patternRows: { id: string; title: string; description: string }[] = [];
    let devScenario: string | null = null;
    let referenceAssets: { reference_id: string; storage_path: string }[] = [];
    if (identity.identification.variantId) {
      const vid = identity.identification.variantId;
      [variantInfo] = await tx<{ brand: string; product_name: string; variant_name: string; net_content: string; category: string }[]>`
        select p.brand, p.name as product_name, v.name as variant_name, v.net_content, p.category::text as category
        from public.product_variants v join public.products p on p.id = v.product_id where v.id = ${vid}`;
      versions = (await tx<{ id: string; label: string; state: PackagingVersionRef["state"]; valid_from: Date | null; verified_at: Date | null; region: string | null }[]>`
        select id, label, state, valid_from, verified_at, region from public.packaging_versions where variant_id = ${vid}`).map((v) => ({
        id: v.id, label: v.label, state: v.state, region: v.region,
        validFrom: v.valid_from ? v.valid_from.toISOString().slice(0, 10) : null,
        verifiedAt: v.verified_at ? v.verified_at.toISOString() : null
      }));
      references = (await tx<{ id: string; packaging_version_id: string; source_type: GenuineReference["sourceType"]; status: GenuineReference["status"]; verified_at: Date | null }[]>`
        select r.id, r.packaging_version_id, s.source_type, r.status, r.verified_at
        from public.genuine_references r join public.reference_sources s on s.id = r.source_id
        join public.packaging_versions pv on pv.id = r.packaging_version_id where pv.variant_id = ${vid}`).map((r) => ({
        id: r.id, packagingVersionId: r.packaging_version_id, sourceType: r.source_type, status: r.status,
        verifiedAt: r.verified_at ? r.verified_at.toISOString() : null
      }));
      const pats = await tx<{ id: string; status: CounterfeitPatternRef["status"]; status_changed_at: Date; observed_against_version_id: string | null; title: string; description: string }[]>`
        select id, status, status_changed_at, observed_against_version_id, title, description
        from public.counterfeit_patterns where variant_id = ${vid} and status <> 'rejected'`;
      patterns = pats.map((p) => ({ id: p.id, status: p.status, statusAt: p.status_changed_at.toISOString().slice(0, 10), observedAgainstVersionId: p.observed_against_version_id }));
      patternRows.push(...pats.map((p) => ({ id: p.id, title: p.title, description: p.description })));
      for (const f of await tx<{ packaging_version_id: string | null; feature_key: string; value: unknown }[]>`
        select packaging_version_id, feature_key, value from public.expected_features where variant_id = ${vid}`) {
        const k = f.packaging_version_id ?? "all";
        (features[k] ??= {})[f.feature_key] = f.value;
      }
      // Trusted reference images (verified references only), newest packaging first.
      referenceAssets = await tx<{ reference_id: string; storage_path: string }[]>`
        select a.reference_id, a.storage_path from public.reference_assets a
        join public.genuine_references r on r.id = a.reference_id and r.status = 'verified'
        join public.packaging_versions pv on pv.id = r.packaging_version_id
        where pv.variant_id = ${vid} order by pv.valid_from desc nulls last, a.created_at limit ${MAX_REFERENCE_IMAGES}`;
      if (serverEnv().AI_PROVIDER === "dev") {
        const [cfg] = await tx<{ value: Record<string, string> }[]>`select value from public.system_config where key = 'dev.scenarios'`;
        devScenario = cfg?.value?.[vid] ?? null;
      }
    }
    return { rules, imgs, identity, versions, references, patterns, variantInfo, features, patternRows, devScenario, referenceAssets };
  });

  const images: ScanImage[] = ctx.imgs.map((i) => ({ id: i.id, usable: i.usable === true, issues: i.quality_issues as ScanImage["issues"] }));
  const usable = ctx.imgs.filter((i) => i.usable);
  const trustedVersionIds = new Set(
    ctx.references.filter((r) => ctx.rules.usableReferenceStatuses.includes(r.status) && (ctx.rules.sourceTrustTier[r.sourceType] ?? 9) <= ctx.rules.maxTrustedTier).map((r) => r.packagingVersionId)
  );

  // Only call the comparison model when the engine could use its output.
  let parsed: ParsedAi | null = null;
  const aiRuns: PipelineOutput["aiRuns"] = [];
  const identified = ctx.identity.identification.status === "identified";
  const willCompare = identified && usable.length > 0 && trustedVersionIds.size > 0 && !!ctx.variantInfo;
  stages.set({
    identify: { status: "done" },
    views: { status: "done", note: viewsNote(usable.length) },
    packaging: { status: "done" },
    barcode: ctx.identity.barcode.status === "not_captured" ? { status: "done", note: STAGE_NOTES.barcodeMissing } : { status: "done" },
    references: willCompare ? { status: "active" } : { status: "skipped", note: STAGE_NOTES.notAvailable }
  });
  await stages.flush();
  if (willCompare && ctx.variantInfo) {
    const loadForModel = async (bucket: "scan-images" | "reference-assets", p: string) => {
      const bytes = await storage().get(bucket, p);
      return bytes ? forModel(bytes) : "";
    };
    const scanImages = await Promise.all(
      usable.slice(-MAX_SCAN_IMAGES_TO_MODEL).map(async (i) => ({ id: i.id, jpegBase64: await loadForModel("scan-images", i.storage_path) }))
    );
    const referenceImages = (
      await Promise.all(ctx.referenceAssets.map(async (a) => ({ referenceId: a.reference_id, jpegBase64: await loadForModel("reference-assets", a.storage_path) })))
    ).filter((r) => r.jpegBase64.length > 0);
    const compareCtx = {
      images: scanImages.filter((i) => i.jpegBase64.length > 0),
      variant: { brand: ctx.variantInfo.brand, productName: ctx.variantInfo.product_name, variantName: ctx.variantInfo.variant_name, netContent: ctx.variantInfo.net_content, category: ctx.variantInfo.category },
      packagingVersions: ctx.versions
        .filter((v) => trustedVersionIds.has(v.id))
        .map((v) => ({ id: v.id, label: v.label, state: v.state, referenceIds: ctx.references.filter((r) => r.packagingVersionId === v.id && r.status === "verified").map((r) => r.id), features: { ...(ctx.features.all ?? {}), ...(ctx.features[v.id] ?? {}) } })),
      referenceImages,
      patterns: ctx.patternRows.map((p) => ({ ...p, features: {} })),
      devScenario: ctx.devScenario
    };
    // Phase 36: never a comparison without scan photos (e.g. a stored photo that couldn't be read back): nothing is
    // sent, and the engine decides from what it has (no AI comparison evidence → no positive verdict).
    if (compareCtx.images.length > 0) {
      // Through the usage guard: budgeted, circuit-broken, at most one controlled retry inside the adapter.
      const r = await guardedCompare(scanId, compareCtx);
      parsed = r.parsed;
      aiRuns.push({ attempt: 1, output: parsed.ok ? parsed.value : null, valid: parsed.ok, error: parsed.ok ? null : parsed.error });
      // An OPERATIONAL failure (provider, configuration, rate limit, budget, unusable answer) is not an authenticity
      // outcome: no verdict is produced or stored; the scan goes back to capturing with its evidence intact.
      if (r.failure) throw aiScanError(r.failure);
    }
  }

  stages.set({
    ...(willCompare ? { references: { status: "done" as const } } : {}),
    patterns: identified ? { status: "done", note: STAGE_NOTES.patternsChecked } : { status: "skipped", note: STAGE_NOTES.notAvailable },
    resolve: { status: "active" }
  });
  await stages.flush();
  const result = verify({
    rules: ctx.rules,
    modelVersion: provider.modelVersion(),
    now: new Date().toISOString(),
    identification: ctx.identity.identification,
    images,
    barcode: ctx.identity.barcode,
    manufacturerVerification: { status: "not_available" }, // no manufacturer adapters yet (PRD §14)
    packagingVersions: ctx.versions,
    references: ctx.references,
    patterns: ctx.patterns,
    ai: parsed,
    inspection
  });
  // Internal diagnostics: why catalogue candidates were selected, rejected or left ambiguous (audit only — never shown
  // to the person scanning; ids and rule names, no reference images or private reference data).
  const m = ctx.identity.match;
  result.audit.identityMatch = { status: m.status, plausible: m.plausible, candidates: m.diagnostics.filter((d) => d.decision !== "rejected" || d.reasons.some((r) => !r.startsWith("brand"))).slice(0, 10) };
  return { result, variantId: ctx.identity.identification.variantId, aiRuns };
}

/** PRD §11: exact variant first. Barcode identifies; visual text cross-checks. */
async function identify(
  tx: Tx,
  barcode: { value: string; status: string; matched_variant_id: string | null } | null,
  observed: Record<string, string>
): Promise<{ identification: Identification; barcode: BarcodeResult; match: MatchResult }> {
  const { ids: visual, match } = await visualCandidates(tx, observed);
  const methods: Identification["methods"] = [];
  let variantId: string | null = null;
  let barcodeResult: BarcodeResult = { status: "not_captured" };

  if (barcode?.matched_variant_id) {
    if (visual.length === 1 && visual[0] !== barcode.matched_variant_id) {
      const [other] = await tx<{ name: string }[]>`select p.brand || ' ' || p.name as name from public.product_variants v
        join public.products p on p.id = v.product_id where v.id = ${barcode.matched_variant_id}`;
      variantId = visual[0] ?? null;
      methods.push("visual");
      barcodeResult = { status: "belongs_to_other_product", otherProduct: other?.name ?? "another product" };
    } else {
      variantId = barcode.matched_variant_id;
      methods.push("barcode");
      if (visual.includes(variantId)) methods.push("visual");
      barcodeResult = { status: "matches_expected" };
    }
  } else {
    if (barcode) barcodeResult = { status: barcode.status === "lookup_failed" ? "lookup_failed" : "unknown_barcode" };
    if (visual.length === 1) {
      variantId = visual[0] ?? null;
      methods.push("visual");
    } else if (visual.length > 1) {
      return { identification: { status: "ambiguous_variant", variantId: null, category: null, methods: ["visual"] }, barcode: barcodeResult, match };
    }
  }
  if (!variantId) return { identification: { status: observed.observed_brand || observed.observed_product_name || barcode ? "unsupported_product" : "not_identified", variantId: null, category: null, methods }, barcode: barcodeResult, match };

  const [v] = await tx<{ is_supported: boolean; category: ProductCategory }[]>`
    select v.is_supported, p.category from public.product_variants v join public.products p on p.id = v.product_id where v.id = ${variantId}`;
  if (!v?.is_supported) return { identification: { status: "unsupported_product", variantId: null, category: v?.category ?? null, methods }, barcode: barcodeResult, match };
  return { identification: { status: "identified", variantId, category: v.category, methods }, barcode: barcodeResult, match };
}

/**
 * Catalogue candidates for what the photos printed (lib/catalogue/matching.ts: tolerant of naming variations,
 * decisive on size / flavour / formulation / brand, ambiguous rather than guessing). Returns one id when matched,
 * several when ambiguous, none otherwise — plus internal diagnostics (never shown to the person scanning).
 */
async function visualCandidates(tx: Tx, observed: Record<string, string>): Promise<{ ids: string[]; match: MatchResult }> {
  const catalogue = await tx<CatalogueVariant[]>`
    select v.id as "variantId", p.brand, p.name as "productName", v.name as "variantName", v.net_content as "netContent", m.name as manufacturer,
           v.is_supported as "isSupported",
           coalesce((select array_agg(f.value #>> '{}') from public.expected_features f where f.variant_id = v.id and f.feature_key = 'name_alias' and jsonb_typeof(f.value) = 'string'), '{}') as aliases
    from public.product_variants v join public.products p on p.id = v.product_id left join public.manufacturers m on m.id = p.manufacturer_id`;
  const match = matchCatalogue({
    brand: observed.observed_brand, productName: observed.observed_product_name, netContent: observed.observed_net_content,
    variant: observed.observed_variant, manufacturer: observed.observed_manufacturer
  }, catalogue);
  return { ids: match.variantId ? [match.variantId] : match.status === "ambiguous" ? match.plausible : [], match };
}

async function persistResult(scanId: string, out: PipelineOutput, status: "completed" | "awaiting_auth") {
  const r = out.result;
  await asService(async (tx) => {
    for (const run of out.aiRuns) {
      await tx`insert into public.ai_analysis_runs (scan_id, stage, model_version, prompt_version, attempt, output, output_valid, error)
               values (${scanId}, 'compare', ${r.audit.modelVersion ?? "none"}, 'compare-v1', ${run.attempt}, ${run.output === null ? null : tx.json(run.output as never)}, ${run.valid}, ${run.error})`;
    }
    const [res] = await tx<{ id: string }[]>`
      insert into public.verification_results (scan_id, verdict, confidence, user_message, next_action, safety_notice, rule_version,
        model_version, initial_assessment, final_assessment, review_required, audit)
      values (${scanId}, ${r.verdict}, ${r.confidence}, ${r.userMessage}, ${r.nextAction}, ${r.safetyNotice}, ${r.audit.ruleVersion},
        ${r.audit.modelVersion}, ${r.audit.initialAssessment}, ${r.audit.finalAssessment}, ${r.review.required}, ${tx.json(r.audit as never)})
      returning id`;
    if (!res) throw new Error("result insert failed");
    for (const [i, c] of r.checks.entries()) {
      await tx`insert into public.verification_checks (result_id, position, check_group, status, summary, details)
               values (${res.id}, ${i}, ${c.group}, ${c.status}, ${c.summary}, ${tx.json(c.details)})`;
    }
    for (const c of r.audit.conflicts) {
      await tx`insert into public.evidence_conflicts (result_id, kind, description, resolution, resolved_by)
               values (${res.id}, ${c.kind}, ${c.description}, ${c.resolution}, ${c.resolvedBy ?? null})`;
    }
    if (r.review.required) {
      await tx`insert into public.admin_reviews (subject_type, subject_id, reasons) values ('scan', ${scanId}, ${r.review.reasons})`;
    }
    // PRD §21: user scan intelligence → "Emerging Pattern — Pending Review". Never a confirmed counterfeit.
    // Independence is counted per verified account in refresh_cluster (repeat scans by one user count once).
    if (out.variantId) {
      const signatures = [...new Set(r.audit.findings.filter((f) => f.source === "ai" && f.severity !== "minor").map((f) => `${f.group}:${f.field}`))];
      for (const sig of signatures) {
        const [c] = await tx<{ id: string }[]>`
          insert into public.emerging_anomaly_clusters (variant_id, signature, scan_count) values (${out.variantId}, ${sig}, 0)
          on conflict (variant_id, signature) do update set last_seen_at = now() returning id`;
        if (c) await tx`insert into public.emerging_anomaly_cluster_scans (cluster_id, scan_id) values (${c.id}, ${scanId}) on conflict do nothing`;
      }
    }
    await tx`update public.scans set status = ${status}, variant_id = ${out.variantId}, completed_at = now() where id = ${scanId}`;
    await refreshClustersForScan(tx, scanId);
  });
}

// ---------------------------------------------------------------- after verification
/** Attaches the pre-auth scan to the verified user (PRD §5 step 9). */
export async function claimScan(userId: string, scanId: string, token: string): Promise<boolean> {
  return asUser(userId, async (tx) => {
    const [row] = await tx<{ ok: boolean }[]>`select public.claim_scan(${scanId}, ${token}) as ok`;
    if (!row?.ok) return false;
    return true;
  }).then(async (ok) => {
    if (ok) {
      await asService(async (tx) => {
        await tx`update public.scans set status = 'completed' where id = ${scanId} and status = 'awaiting_auth'`;
        await refreshClustersForScan(tx, scanId); // the scan now belongs to a verified account, so it can count
      });
    }
    return ok;
  });
}

export interface ResultDto {
  scanId: string;
  verdict: VerificationResult["verdict"];
  confidence: VerificationResult["confidence"];
  userMessage: string;
  nextAction: string;
  safetyNotice: string | null;
  productName: string | null;
  checks: { group: string; status: "pass" | "warn" | "fail" | "not_checked"; summary: string; details: string[] }[];
  resolvedConflicts: { kind: string; description: string }[];
  imageIds: string[];
  /** Labels for each photo (Front, Back…), same order as imageIds. */
  imageLabels: string[];
  /** Raw photos removed by the retention policy (structured evidence and verdict remain). */
  photosDeleted: boolean;
  verificationId: string;
  checkedAt: string;
  /** What the inspection collected and couldn't establish (null for results stored before it existed). */
  inspection: { summary: { detail: string; label: string; state: string; stateLabel: string }[]; limitations: { code: string; text: string }[] } | null;
}

/** Runs as the user: RLS guarantees only the owner (or staff) can read it. */
export async function getResult(userId: string, scanId: string): Promise<ResultDto | null> {
  return asUser(userId, async (tx) => {
    const [r] = await tx<{ id: string; verdict: ResultDto["verdict"]; confidence: ResultDto["confidence"]; user_message: string; next_action: string; safety_notice: string | null; created_at: Date; audit: VerificationResult["audit"]; variant_id: string | null }[]>`
      select r.id, r.verdict, r.confidence, r.user_message, r.next_action, r.safety_notice, r.created_at, r.audit, s.variant_id
      from public.verification_results r join public.scans s on s.id = r.scan_id where r.scan_id = ${scanId}`;
    if (!r) return null;
    const checks = await tx<{ check_group: string; status: ResultDto["checks"][number]["status"]; summary: string; details: string[] }[]>`
      select check_group, status, summary, details from public.verification_checks where result_id = ${r.id} order by position`;
    const images = await tx<{ id: string; requested_view: CaptureRequest | null }[]>`
      select id, requested_view from public.scan_images where scan_id = ${scanId} and usable and purged_at is null order by created_at`;
    const evidence = await tx<{ image_id: string; item: EvidenceItem }[]>`select image_id, item from public.scan_evidence where scan_id = ${scanId}`;
    const [pt] = await tx<{ packaging_type: PackagingType | null }[]>`select packaging_type from public.scans where id = ${scanId}`;
    const seen = await tx<{ image_id: string; value: SurfaceObservation }[]>`
      select image_id, value from public.extracted_features where scan_id = ${scanId} and feature_key = ${SURFACE_KEY}`;
    const [{ purged } = { purged: 0 }] = await tx<{ purged: number }[]>`select count(*)::int as purged from public.scan_images where scan_id = ${scanId} and purged_at is not null`;
    let productName: string | null = null;
    if (r.variant_id) {
      const [p] = await tx<{ name: string }[]>`select p.brand || ' ' || p.name || ' · ' || v.net_content as name
        from public.product_variants v join public.products p on p.id = v.product_id where v.id = ${r.variant_id}`;
      productName = p?.name ?? null;
    }
    return {
      scanId,
      verdict: r.verdict,
      confidence: r.confidence,
      userMessage: r.user_message,
      nextAction: r.next_action,
      safetyNotice: r.safety_notice,
      productName,
      checks: checks.map((c) => ({ group: c.check_group, status: c.status, summary: c.summary, details: c.details })),
      resolvedConflicts: (r.audit.conflicts ?? []).filter((c) => c.resolution === "resolved" && c.kind !== "barcode_vs_packaging").map((c) => ({ kind: c.kind, description: c.description })),
      imageIds: images.map((i) => i.id),
      imageLabels: images.map((i) => viewLabel(viewOf(evidence.filter((e) => e.image_id === i.id).map((e) => e.item), null, seen.filter((o) => o.image_id === i.id).map((o) => o.value)), pt?.packaging_type ?? null)),
      photosDeleted: purged > 0 && images.length === 0,
      verificationId: r.id.slice(0, 8).toUpperCase(),
      checkedAt: r.created_at.toISOString(),
      inspection: r.audit.inspection ? { summary: r.audit.inspection.summary, limitations: r.audit.inspection.limitations } : null
    };
  });
}

export async function getScanImage(userId: string, scanId: string, imageId: string): Promise<Uint8Array | null> {
  const row = await asUser(userId, async (tx) => {
    const [i] = await tx<{ storage_path: string }[]>`select storage_path from public.scan_images where id = ${imageId} and scan_id = ${scanId} and purged_at is null`;
    return i ?? null;
  });
  return row ? storage().get("scan-images", row.storage_path) : null;
}

/** Pre-auth status check for the loading screen: scan status and neutral stage progress (no verdict exposed). */
export async function scanStatus(scanId: string, access: Access): Promise<{ status: string; stages: StageState[] | null }> {
  return asService(async (tx) => {
    const s = await authorise(tx, scanId, access);
    const [row] = await tx<{ analysis_stages: StageState[] | null }[]>`select analysis_stages from public.scans where id = ${scanId}`;
    return { status: s.status, stages: row?.analysis_stages ?? null };
  });
}

/**
 * Restoring the scanner after a page reload (no AI request, nothing written): the scan's status and, while it is
 * still capturing, the same progress the last upload returned. Owner or pre-auth token holder only (authorise);
 * a completed, analysing or expired scan returns its status without progress, so the client starts afresh.
 */
export async function scanResume(scanId: string, access: Access): Promise<{ status: string; progress: ProgressDto | null }> {
  const s = await asService((tx) => authorise(tx, scanId, access));
  if (s.status !== "capturing") return { status: s.status, progress: null };
  return { status: s.status, progress: await progress(scanId, null) };
}

/** True when this requester may act on the scan (same rule as every scan route). Never throws for "not yours". */
export async function canAccessScan(scanId: string, access: Access): Promise<{ ok: boolean; status: string | null }> {
  try {
    const s = await asService((tx) => authorise(tx, scanId, access));
    return { ok: true, status: s.status };
  } catch (e) {
    if (e instanceof ScanError && e.code === "not_found") return { ok: false, status: null };
    throw e;
  }
}
