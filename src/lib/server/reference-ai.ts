import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { compareReference, photoCorrections, type ConsistencyReport, type Correction, type RegisteredProduct } from "@/lib/references/consistency";
import { ReferenceExtraction, toSuggestions, type Suggestions } from "@/lib/references/extraction";
import type { Staff } from "./admin";
import { ai } from "./ai";
import { guardedExtract } from "./ai-guard";
import { publicAiError } from "./ai-errors";
import type { Tx } from "./db";
import { serverEnv } from "./env";
import { forModel } from "./image";
import { readyVerifier } from "./reference-uploads";
import { storage } from "./storage";

/**
 * AI-assisted reference reading for administrators (server side).
 *
 *  • extractFromUploads — Add / Edit product: reads the photos staff have just uploaded (their signed ready grants),
 *    in ONE request, and returns suggestions for the form plus a signed record of what was read. Nothing is saved.
 *  • checkReference — a saved reference: reads its photos and stores the reading as a "consistency_check" next to the
 *    reference (reference_feature_values), keyed by a fingerprint of the exact photos (view + content hash).
 *  • consistencyFor — the deterministic comparison of the stored reading with the CURRENT product details.
 *
 * The same photos are never read twice: readings are reused by fingerprint (in-process cache, the stored check, or the
 * signed record submitted with Add product). AI readings are observations kept apart from confirmed details; they
 * never change a reference's status, enable scanning or establish authenticity.
 */
const MAX_PHOTOS = 8;
const CACHE_MS = 30 * 60_000;
const cache = new Map<string, { at: number; extraction: ReferenceExtraction }>();
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

export type ExtractFailure = { ok: false; status: number; error: string; message: string; diag?: string };
const failure = (status: number, error: string, message: string, diag?: string): ExtractFailure => ({ ok: false, status, error, message, diag });

/** Fingerprint of an exact set of labelled photos (order-independent). */
export function photoFingerprint(photos: { view: string; bytes: Uint8Array }[]): string {
  return fingerprintOf(photos.map((p) => ({ view: p.view, hash: sha(p.bytes) })));
}
const fingerprintOf = (photos: { view: string; hash: string }[]) => sha(photos.map((p) => `${p.view}:${p.hash}`).sort().join("|"));

/**
 * Content hash per stored photo, kept in memory (Phase 33): reference photo paths are unique (random UUID) and uploads
 * never overwrite (upsert: false), so a path's bytes can't change. Admin pages compute the photo fingerprint of every
 * reference awaiting approval on each render — without this they downloaded every photo again each time.
 * Only successful reads are kept; a missing photo is looked up again next time.
 */
const HASH_CACHE_MAX = 4000;
const hashByPath = new Map<string, string>();
async function photoHash(path: string): Promise<string | null> {
  const hit = hashByPath.get(path);
  if (hit) return hit;
  const bytes = await storage().get("reference-assets", path);
  if (!bytes) return null;
  const h = sha(bytes);
  if (hashByPath.size >= HASH_CACHE_MAX) hashByPath.delete(hashByPath.keys().next().value as string);
  hashByPath.set(path, h);
  return h;
}
/** Same value as photoFingerprint(await referencePhotos(tx, id)), without re-downloading photos already hashed. */
export async function currentFingerprint(tx: Tx, referenceId: string): Promise<string> {
  const assets = await tx<{ view: string | null; storage_path: string }[]>`
    select view, storage_path from public.reference_assets where reference_id = ${referenceId} and view is not null order by created_at`;
  const hashes = await Promise.all(assets.map(async (a) => ({ view: a.view as string, hash: await photoHash(a.storage_path) })));
  return fingerprintOf(hashes.filter((h): h is { view: string; hash: string } => !!h.hash && !!h.view));
}

async function read(staffId: string, all: { view: string; bytes: Uint8Array }[]): Promise<{ ok: true; extraction: ReferenceExtraction; fingerprint: string; reused: boolean } | ExtractFailure> {
  const fingerprint = photoFingerprint(all);
  // At most MAX_PHOTOS go to the model: the front, back, barcode and batch/expiry views first (the most informative).
  const order = ["front", "back", "barcode", "batch_expiry"];
  const rank = (v: string) => { const i = order.indexOf(v); return i < 0 ? order.length : i; };
  const photos = [...all].sort((a, b) => rank(a.view) - rank(b.view)).slice(0, MAX_PHOTOS);
  const hit = cache.get(fingerprint);
  if (hit && Date.now() - hit.at < CACHE_MS) return { ok: true, extraction: hit.extraction, fingerprint, reused: true };
  const images = await Promise.all(photos.map(async (p) => ({ view: p.view, jpegBase64: await forModel(p.bytes) })));
  const r = await guardedExtract(staffId, images);
  if (!r.ok) {
    const pub = publicAiError(r);
    const message = r.kind === "budget" ? "Today's limit for reading photos with AI is reached. Fill in the details yourself, or try again tomorrow."
      : r.kind === "busy" ? "Already reading photos — wait a moment." : r.kind === "malformed" ? "The photos couldn't be read. Fill in the details yourself."
      : "Reading photos with AI isn't available right now. Fill in the details yourself.";
    return failure(pub.http, pub.error, message, r.diag);
  }
  for (const [k, v] of cache) if (Date.now() - v.at > CACHE_MS) cache.delete(k);
  cache.set(fingerprint, { at: Date.now(), extraction: r.extraction });
  return { ok: true, extraction: r.extraction, fingerprint, reused: false };
}

// ---------------------------------------------------------------- signed record of a reading (Add product)

interface Signed { f: string; x: ReferenceExtraction; m: string; s: string; at: number }
const secret = () => serverEnv().SESSION_SECRET;
const sign = (payload: string) => createHmac("sha256", secret()).update(`pova:extraction:${payload}`).digest("base64url");
export function signReading(staffId: string, fingerprint: string, extraction: ReferenceExtraction): string {
  const payload = Buffer.from(JSON.stringify({ f: fingerprint, x: extraction, m: ai().modelVersion(), s: staffId, at: Date.now() } satisfies Signed)).toString("base64url");
  return `${payload}.${sign(payload)}`;
}
/** A reading this server signed for this staff member within 24 h, re-validated against the schema. */
export function verifyReading(token: string | undefined, staffId: string): Signed | null {
  if (!token || token.length > 40_000) return null;
  const [payload, mac] = token.split(".");
  if (!payload || !mac) return null;
  const want = Buffer.from(sign(payload));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const v = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Signed;
    if (v.s !== staffId || Date.now() - v.at > 24 * 3600_000 || typeof v.f !== "string") return null;
    const x = ReferenceExtraction.safeParse(v.x);
    return x.success ? { ...v, x: x.data } : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- Add / Edit product (uploads not saved yet)

export async function extractFromUploads(staff: Staff, tokens: unknown): Promise<{ ok: true; suggestions: Suggestions; reading: string; reused: boolean } | ExtractFailure> {
  if (!staff.isAdmin) return failure(403, "admin_only", "Only an admin can do this.");
  if (!Array.isArray(tokens) || tokens.length === 0) return failure(400, "no_photos", "Upload at least the front photo first.");
  if (tokens.length > MAX_PHOTOS) return failure(400, "too_many", `At most ${MAX_PHOTOS} photos can be read at once.`);
  const verify = readyVerifier(staff.userId);
  const photos: { view: string; bytes: Uint8Array }[] = [];
  for (const t of tokens) {
    const g = typeof t === "string" ? verify(t) : null;
    // Packaging photos only: proof of purchase and counterfeit evidence are never sent for reading.
    if (!g || g.use !== "reference" || !g.view) return failure(400, "bad_grant", "A photo is no longer available. Upload it again.");
    const bytes = await storage().get("reference-assets", g.path);
    if (!bytes) return failure(409, "missing", "A photo is no longer available. Upload it again.");
    photos.push({ view: g.view, bytes });
  }
  const r = await read(staff.userId, photos);
  if (!r.ok) return r;
  return { ok: true, suggestions: toSuggestions(r.extraction), reading: signReading(staff.userId, r.fingerprint, r.extraction), reused: r.reused };
}

// ---------------------------------------------------------------- saved references

export interface StoredCheck { fingerprint: string; extraction: ReferenceExtraction; at: string; by: string; model: string; source: "ai" | "registration" }

export async function referencePhotos(tx: Tx, referenceId: string): Promise<{ view: string; bytes: Uint8Array }[]> {
  const assets = await tx<{ view: string | null; storage_path: string }[]>`
    select view, storage_path from public.reference_assets where reference_id = ${referenceId} and view is not null order by created_at`;
  const out: { view: string; bytes: Uint8Array }[] = [];
  for (const a of assets) {
    const bytes = await storage().get("reference-assets", a.storage_path);
    if (bytes && a.view) out.push({ view: a.view, bytes });
  }
  return out;
}

export async function storedCheck(tx: Tx, referenceId: string): Promise<StoredCheck | null> {
  const [row] = await tx<{ value: StoredCheck }[]>`
    select value from public.reference_feature_values where reference_id = ${referenceId} and feature_key = 'consistency_check' order by created_at desc limit 1`;
  if (!row) return null;
  const x = ReferenceExtraction.safeParse(row.value.extraction);
  return x.success ? { ...row.value, extraction: x.data } : null;
}

export async function saveCheck(tx: Tx, referenceId: string, check: StoredCheck) {
  await tx`insert into public.reference_feature_values (reference_id, feature_key, value) values (${referenceId}, 'consistency_check', ${tx.json(check as never)})`;
}

/** Reads a saved reference's photos (unless this exact set was read before) and stores the reading. */
export async function checkReference(tx: Tx, staff: Staff, referenceId: string): Promise<{ ok: true; reused: boolean } | ExtractFailure> {
  const photos = await referencePhotos(tx, referenceId);
  if (!photos.length) return failure(400, "no_photos", "This reference has no packaging photos to check.");
  const fp = photoFingerprint(photos);
  const prev = await storedCheck(tx, referenceId);
  if (prev?.fingerprint === fp) return { ok: true, reused: true };
  const r = await read(staff.userId, photos);
  if (!r.ok) return r;
  await saveCheck(tx, referenceId, { fingerprint: r.fingerprint, extraction: r.extraction, at: new Date().toISOString(), by: staff.userId, model: ai().modelVersion(), source: "ai" });
  return { ok: true, reused: r.reused };
}

export async function registeredProduct(tx: Tx, referenceId: string): Promise<RegisteredProduct | null> {
  // One query (Phase 33: the barcode numbers come with the product instead of a second round trip).
  const [p] = await tx<{ brand: string; name: string; variant: string; net: string; manufacturer: string | null; barcodes: string[] | null }[]>`
    select p.brand, p.name, v.name as variant, v.net_content as net, m.name as manufacturer,
           (select array_agg(i.value order by i.value) from public.product_identifiers i where i.variant_id = v.id) as barcodes
    from public.genuine_references r join public.packaging_versions pv on pv.id = r.packaging_version_id
    join public.product_variants v on v.id = pv.variant_id join public.products p on p.id = v.product_id
    left join public.manufacturers m on m.id = p.manufacturer_id where r.id = ${referenceId}`;
  if (!p) return null;
  return { brand: p.brand, productName: p.name, variantName: p.variant, netContent: p.net, manufacturer: p.manufacturer, barcodes: p.barcodes ?? [] };
}

/**
 * The reference's consistency as of NOW: the stored reading (if it still matches the current photos) compared with
 * the current product details. stale = the photos changed since they were read (a new check is needed).
 */
export async function consistencyFor(tx: Tx, referenceId: string): Promise<{ check: StoredCheck | null; stale: boolean; report: ConsistencyReport | null; suggestions: Suggestions | null }> {
  // Read together (pipelined on the one connection); the fingerprint and product are only used when a check exists.
  const [check, fp, reg] = await Promise.all([storedCheck(tx, referenceId), currentFingerprint(tx, referenceId), registeredProduct(tx, referenceId)]);
  if (!check) return { check: null, stale: false, report: null, suggestions: null };
  const suggestions = toSuggestions(check.extraction);
  return { check, stale: fp !== check.fingerprint, report: reg ? compareReference(reg, suggestions) : null, suggestions };
}

/**
 * Edit-form corrections from the STORED reading of a reference's photos (Phase 33 "Correct the product details").
 * Never sends an AI request; a reading of photos that have changed since is not used (stale).
 */
export async function correctionsFor(tx: Tx, referenceId: string): Promise<{ state: "none" | "stale" | "ready"; corrections: Correction[] }> {
  const check = await storedCheck(tx, referenceId);
  if (!check) return { state: "none", corrections: [] };
  const [fp, reg] = await Promise.all([currentFingerprint(tx, referenceId), registeredProduct(tx, referenceId)]);
  if (fp !== check.fingerprint) return { state: "stale", corrections: [] };
  if (!reg) return { state: "none", corrections: [] };
  return { state: "ready", corrections: photoCorrections(reg, compareReference(reg, toSuggestions(check.extraction))) };
}
