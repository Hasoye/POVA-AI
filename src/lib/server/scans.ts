import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { scanProgress, verificationEligibility, viewLabel, viewOf, type BarcodeNeed, type NextView, type CaptureRequest, type EvidenceItem, type FrameEvidence, type PackagingType, type ScanProgress, type ViewKind } from "@/lib/scan/evidence";
import { initialStages, STAGE_NOTES, viewsNote, type StageKey, type StageState } from "@/lib/scan/stages";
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
import { ai } from "./ai";
import { asService, asUser, type Tx } from "./db";
import { serverEnv } from "./env";
import { forModel, processImage } from "./image";
import { storage } from "./storage";

export const PRE_AUTH_TTL_HOURS = 24; // docs/decisions.md #7
const MAX_IMAGES_PER_SCAN = 24;
const MAX_AI_ATTEMPTS = 3;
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
  barcodeNeededFor: BarcodeNeed | null;
  next: NextView | null;
}

export class ScanError extends Error {
  constructor(
    public code: "not_found" | "forbidden" | "bad_state" | "invalid_upload" | "too_many_images" | "evidence_required",
    message?: string,
    public required?: EvidenceRequired
  ) {
    super(message ?? code);
  }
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
  /** The view this photo was taken for; reused as the hint when it is replaced. */
  request: CaptureRequest | null;
}

export interface ProgressDto extends ScanProgress {
  productName: string | null;
  imageCount: number;
  lastImage: { id: string; usable: boolean; issues: string[] } | null;
  images: ViewDto[];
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

  const processed = await processImage(input.bytes);
  const imageId = randomUUID();
  const objectPath = scanImagePath(scanId, imageId, "jpg");
  await storage().put("scan-images", objectPath, processed.bytes, "image/jpeg");

  // AI frame check only on images that pass deterministic quality checks.
  const frame = processed.issues.length === 0 ? await ai().analyzeFrame(await forModel(processed.bytes), input.hint) : null;
  const issues = [...new Set([...processed.issues, ...(frame?.issues ?? [])])];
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
    if (usable && frame) {
      for (const item of frame.found) await tx`insert into public.scan_evidence (scan_id, image_id, item) values (${scanId}, ${imageId}, ${item})`;
      if (!scan.packaging_type && frame.packagingType !== "other_unknown") {
        await tx`update public.scans set packaging_type = ${frame.packagingType} where id = ${scanId}`;
      }
      if (frame.observed) {
        for (const [k, v] of Object.entries(frame.observed)) {
          if (v) await tx`insert into public.extracted_features (scan_id, image_id, feature_key, value) values (${scanId}, ${imageId}, ${"observed_" + k.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase())}, ${tx.json(v)})`;
        }
      }
      if (frame.barcode) await recordBarcode(tx, scanId, frame.barcode, imageId);
    }
  });
  } catch (e) {
    await storage().remove("scan-images", [objectPath]).catch(() => undefined); // don't orphan the stored file
    throw e;
  }
  if (replacedPath) await storage().remove("scan-images", [replacedPath]).catch(() => undefined);
  return progress(scanId, { id: imageId, usable, issues });
}

/** Removes one photo while the scan is still capturing; evidence and guidance are recalculated. */
export async function removeImage(scanId: string, access: Access, imageId: string): Promise<ProgressDto> {
  const path = await asService(async (tx) => {
    const scan = await authorise(tx, scanId, access);
    if (scan.status !== "capturing") throw new ScanError("bad_state");
    const [row] = await tx<{ storage_path: string }[]>`delete from public.scan_images where id = ${imageId} and scan_id = ${scanId} returning storage_path`;
    if (!row) throw new ScanError("not_found");
    const [{ n } = { n: 0 }] = await tx<{ n: number }[]>`select count(*)::int as n from public.scan_images where scan_id = ${scanId}`;
    if (n === 0) await tx`update public.scans set packaging_type = null where id = ${scanId}`;
    return row.storage_path;
  });
  await storage().remove("scan-images", [path]).catch(() => undefined);
  return progress(scanId, null);
}

/** Barcodes come only from product photos (locked MVP rule: no manual barcode entry). */
async function recordBarcode(tx: Tx, scanId: string, value: string, imageId: string) {
  const [hit] = await tx<{ variant_id: string }[]>`select variant_id from public.product_identifiers where value = ${value} limit 1`;
  await tx`insert into public.barcode_results (scan_id, value, entry, status, matched_variant_id, image_id)
           values (${scanId}, ${value}, 'detected', ${hit ? "matches_expected" : "unknown_barcode"}, ${hit?.variant_id ?? null}, ${imageId})`;
}

async function progress(scanId: string, lastImage: ProgressDto["lastImage"]): Promise<ProgressDto> {
  return asService(async (tx) => {
    const [scan] = await tx<{ packaging_type: PackagingType | null }[]>`select packaging_type from public.scans where id = ${scanId}`;
    const images = await tx<{ id: string; quality_issues: string[]; requested_view: CaptureRequest | null }[]>`
      select id, quality_issues, requested_view from public.scan_images where scan_id = ${scanId} order by created_at`;
    const evidence = await tx<{ image_id: string; item: EvidenceItem }[]>`select image_id, item from public.scan_evidence where scan_id = ${scanId}`;
    const ident = await barcodeIdentity(tx, scanId);
    const frames: FrameEvidence[] = images.map((i) => ({
      frameId: i.id,
      issues: i.quality_issues as FrameEvidence["issues"],
      found: evidence.filter((e) => e.image_id === i.id).map((e) => e.item)
    }));
    // A barcode read from a photo counts as barcode evidence.
    if (ident.value) frames.push({ frameId: "barcode", issues: [], found: ["barcode"] });
    const visual = await visualIdentity(tx, scanId);
    const p = scanProgress({
      packagingType: scan?.packaging_type ?? "other_unknown",
      frames,
      // Category rules (e.g. medicines need batch/expiry) apply whether the product was identified by barcode or visually.
      requireBatchExpiry: (ident.category ?? visual.category) === "medicine",
      barcodeNeededFor: ident.value ? null : visual.need
    });
    const type = scan?.packaging_type ?? null;
    const views: ViewDto[] = frames.filter((f) => f.frameId !== "barcode").map((f, i) => {
      const request = images[i]?.requested_view ?? null;
      const usable = f.issues.length === 0;
      const view = viewOf(usable ? f.found : [], request);
      return { id: f.frameId, view, label: viewLabel(view, type), usable, issues: f.issues, found: usable ? f.found : [], request };
    });
    return { ...p, productName: ident.productName, imageCount: images.length, lastImage, images: views };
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
    where f.scan_id = ${scanId} and f.feature_key in ('observed_brand', 'observed_product_name', 'observed_net_content')`;
  const norm = (v: unknown) => String(v).replace(/\s+/g, "").toLowerCase();
  const byKey = new Map<string, Set<string>>();
  const latest: Record<string, string> = {};
  for (const r of rows) {
    (byKey.get(r.feature_key) ?? byKey.set(r.feature_key, new Set()).get(r.feature_key))?.add(norm(r.value));
    latest[r.feature_key] = String(r.value);
  }
  if ([...byKey.values()].some((s) => s.size > 1)) return { need: "conflict", category: null };
  const candidates = await visualCandidates(tx, latest);
  if (candidates.length !== 1) return { need: "identification", category: null };
  const [v] = await tx<{ is_supported: boolean; category: ProductCategory }[]>`
    select v.is_supported, p.category from public.product_variants v join public.products p on p.id = v.product_id where v.id = ${candidates[0] ?? null}`;
  return v?.is_supported ? { need: null, category: v.category } : { need: "identification", category: v?.category ?? null };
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
  async flush() {
    const value = this.stages;
    await asService((tx) => tx`update public.scans set analysis_stages = ${tx.json(value as never)} where id = ${this.scanId}`);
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

  if (enforceEligibility) {
    const p = await progress(scanId, null);
    const eligibility = verificationEligibility(p);
    if (!eligibility.allowed) {
      await asService((tx) => tx`update public.scans set status = 'capturing' where id = ${scanId} and status = 'analyzing'`);
      throw new ScanError("evidence_required", undefined, { missing: eligibility.missing, barcodeNeededFor: p.barcodeNeededFor, next: p.next });
    }
  }

  const stages = new StageTracker(scanId);
  try {
    stages.set({ identify: { status: "active" } });
    await stages.flush();
    const result = await runPipeline(scanId, stages);
    const status = scan.user_id ? "completed" : "awaiting_auth";
    stages.set({ resolve: { status: "done" }, prepare: { status: "active" } });
    await stages.flush();
    await persistResult(scanId, result, status);
    stages.set({ prepare: { status: "done" } });
    await stages.flush();
    return { status, stages: stages.value };
  } catch (e) {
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

async function runPipeline(scanId: string, stages: StageTracker): Promise<PipelineOutput> {
  const provider = ai();
  const ctx = await asService(async (tx) => {
    const rules = await loadRules(tx);
    const imgs = await tx<{ id: string; storage_path: string; usable: boolean | null; quality_issues: string[] }[]>`
      select id, storage_path, usable, quality_issues from public.scan_images where scan_id = ${scanId} order by created_at`;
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
    for (let attempt = 1; attempt <= MAX_AI_ATTEMPTS; attempt++) {
      parsed = await provider.compare(compareCtx);
      aiRuns.push({ attempt, output: parsed.ok ? parsed.value : null, valid: parsed.ok, error: parsed.ok ? null : parsed.error });
      if (parsed.ok) break;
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
    ai: parsed
  });
  return { result, variantId: ctx.identity.identification.variantId, aiRuns };
}

/** PRD §11: exact variant first. Barcode identifies; visual text cross-checks. */
async function identify(
  tx: Tx,
  barcode: { value: string; status: string; matched_variant_id: string | null } | null,
  observed: Record<string, string>
): Promise<{ identification: Identification; barcode: BarcodeResult }> {
  const visual = await visualCandidates(tx, observed);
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
      return { identification: { status: "ambiguous_variant", variantId: null, category: null, methods: ["visual"] }, barcode: barcodeResult };
    }
  }
  if (!variantId) return { identification: { status: observed.observed_brand || barcode ? "unsupported_product" : "not_identified", variantId: null, category: null, methods }, barcode: barcodeResult };

  const [v] = await tx<{ is_supported: boolean; category: ProductCategory }[]>`
    select v.is_supported, p.category from public.product_variants v join public.products p on p.id = v.product_id where v.id = ${variantId}`;
  if (!v?.is_supported) return { identification: { status: "unsupported_product", variantId: null, category: v?.category ?? null, methods }, barcode: barcodeResult };
  return { identification: { status: "identified", variantId, category: v.category, methods }, barcode: barcodeResult };
}

async function visualCandidates(tx: Tx, observed: Record<string, string>): Promise<string[]> {
  const brand = observed.observed_brand;
  const name = observed.observed_product_name;
  if (!brand || !name) return [];
  const net = (observed.observed_net_content ?? "").replace(/\s+/g, "").toLowerCase();
  const rows = await tx<{ id: string; net: string }[]>`
    select v.id, lower(replace(v.net_content, ' ', '')) as net from public.product_variants v join public.products p on p.id = v.product_id
    where lower(p.brand) = lower(${brand}) and lower(p.name) = lower(${name})`;
  const exact = net ? rows.filter((r) => r.net === net) : rows;
  return exact.map((r) => r.id);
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
      imageLabels: images.map((i) => viewLabel(viewOf(evidence.filter((e) => e.image_id === i.id).map((e) => e.item), i.requested_view), pt?.packaging_type ?? null)),
      photosDeleted: purged > 0 && images.length === 0,
      verificationId: r.id.slice(0, 8).toUpperCase(),
      checkedAt: r.created_at.toISOString()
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
