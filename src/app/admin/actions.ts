"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { anomalyTitle, EVIDENCE_SOURCES, isTrustedSource, productNameParts, SOURCE_NOT_RECORDED, suggestFromProductName, TRUSTED_SOURCES } from "@/lib/admin/presentation";
import { buildReferenceUploads, missingRequiredViews, PROVENANCE_KIND_FIELD, PROVENANCE_UPLOAD_FIELD, REFERENCE_VIEWS, uploadField, uploadFieldsFromForm, viewLabel, type ReferenceUploads, type ReferenceView } from "@/lib/references/intake";
import { attachUploads, readyVerifier } from "@/lib/server/reference-uploads";
import { finalPathFor } from "@/lib/references/upload-token";
import { expiryBeforeManufacture, parsePackDate, type DatePrecision } from "@/lib/references/dates";
import { buildEvidenceUploads } from "@/lib/intelligence/evidence-uploads";
import { RulesSchema } from "@/lib/verification/rules";
import { openRequestGroups } from "./queries";
import { adminErrorMessage, requireAdmin, requireStaff, StaffFacingError, type Staff } from "@/lib/server/admin";
import { auth } from "@/lib/server/auth";
import { asUser, type Tx } from "@/lib/server/db";
import { storage } from "@/lib/server/storage";
import { checkReference, consistencyFor, currentFingerprint, saveCheck, verifyReading } from "@/lib/server/reference-ai";
import { adminAiStatus } from "@/lib/server/ai-guard";
import { validGtin } from "@/lib/references/extraction";

/**
 * Admin mutations (PRD §40). Next.js server actions are POST-only with an Origin check (CSRF).
 * Every write runs as the staff user: RLS decides admin-only vs reviewer, triggers enforce
 * integrity (no auto-trust, human-only pattern confirmation, immutable rules) and log the actor.
 */
type Guard = typeof requireStaff;
const s = (fd: FormData, k: string) => { const v = fd.get(k); return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined; };
const uuid = z.string().uuid();

/** Work to do around a mutation's transaction (e.g. storage copies that must be undone if it rolls back). */
type Hooks = { onError: (() => Promise<void>)[]; afterCommit: (() => Promise<void>)[] };
const newHooks = (): Hooks => ({ onError: [], afterCommit: [] });
async function runHooks(fns: (() => Promise<void>)[]) {
  for (const f of fns) await f().catch(() => undefined);
}

async function run(guard: Guard, back: string, fn: (tx: Tx, staff: Staff) => Promise<string | undefined>, hooks: Hooks = newHooks()): Promise<never> {
  const staff = await guard();
  let msg: string;
  try {
    msg = (await asUser(staff.userId, (tx) => fn(tx, staff))) ?? "Saved.";
  } catch (e) {
    await runHooks(hooks.onError);
    if (e instanceof z.ZodError) msg = `Invalid input: ${e.issues[0]?.path.join(".")} ${e.issues[0]?.message}`;
    else msg = adminErrorMessage(e);
    redirect(`${back}${back.includes("?") ? "&" : "?"}error=${encodeURIComponent(msg)}`);
  }
  await runHooks(hooks.afterCommit);
  revalidatePath("/admin", "layout");
  redirect(`${back}${back.includes("?") ? "&" : "?"}ok=${encodeURIComponent(msg)}`);
}

/** Like run(), but the success destination is chosen by the mutation (e.g. the record it just created). */
async function runTo(guard: Guard, errorBack: string, fn: (tx: Tx, staff: Staff) => Promise<{ back: string; msg: string }>, hooks: Hooks = newHooks()): Promise<never> {
  const staff = await guard();
  let out: { back: string; msg: string };
  try {
    out = await asUser(staff.userId, (tx) => fn(tx, staff));
  } catch (e) {
    await runHooks(hooks.onError);
    const msg = e instanceof z.ZodError ? `Invalid input: ${e.issues[0]?.path.join(".")} ${e.issues[0]?.message}` : adminErrorMessage(e);
    redirect(`${errorBack}${errorBack.includes("?") ? "&" : "?"}error=${encodeURIComponent(msg)}`);
  }
  await runHooks(hooks.afterCommit);
  revalidatePath("/admin", "layout");
  redirect(`${out.back}${out.back.includes("?") ? "&" : "?"}ok=${encodeURIComponent(out.msg)}`);
}

// ---------------------------------------------------------------- catalogue (admin only by RLS)
export async function createManufacturer(fd: FormData) {
  const d = z.object({ name: z.string().min(2).max(160), country: z.string().max(60).optional(), website: z.string().url().optional() })
    .parse({ name: s(fd, "name"), country: s(fd, "country"), website: s(fd, "website") });
  await run(requireAdmin, "/admin/catalogue", async (tx) => {
    await tx`insert into public.manufacturers (name, country, website) values (${d.name}, ${d.country ?? null}, ${d.website ?? null})`;
    return "Manufacturer added.";
  });
}

export async function setManufacturerVerified(fd: FormData) {
  const id = uuid.parse(s(fd, "id"));
  const verified = s(fd, "verified") === "true";
  await run(requireAdmin, "/admin/catalogue", async (tx) => {
    await tx`update public.manufacturers set is_verified = ${verified} where id = ${id}`;
    return verified ? "Manufacturer marked verified." : "Manufacturer verification removed.";
  });
}

const CATEGORY = z.enum(["packaged_food", "cosmetics", "personal_care", "consumer_goods", "medicine", "other"]);
export async function createProduct(fd: FormData) {
  const d = z.object({ manufacturerId: uuid, brand: z.string().min(1).max(120), name: z.string().min(1).max(160), category: CATEGORY })
    .parse({ manufacturerId: s(fd, "manufacturerId"), brand: s(fd, "brand"), name: s(fd, "name"), category: s(fd, "category") });
  await run(requireAdmin, "/admin/catalogue", async (tx) => {
    await tx`insert into public.products (manufacturer_id, brand, name, category) values (${d.manufacturerId}, ${d.brand}, ${d.name}, ${d.category})`;
    return "Product added.";
  });
}

const PACKAGING = z.enum(["sachet_pouch", "box_carton", "bottle", "jar", "can", "tube", "blister_flat", "other_unknown"]);
export async function createVariant(fd: FormData) {
  const d = z.object({ productId: uuid, name: z.string().min(1).max(120), netContent: z.string().min(1).max(40), packagingType: PACKAGING, region: z.string().max(60).optional() })
    .parse({ productId: s(fd, "productId"), name: s(fd, "name"), netContent: s(fd, "netContent"), packagingType: s(fd, "packagingType"), region: s(fd, "region") });
  await run(requireAdmin, "/admin/catalogue", async (tx) => {
    await tx`insert into public.product_variants (product_id, name, net_content, packaging_type, region) values (${d.productId}, ${d.name}, ${d.netContent}, ${d.packagingType}, ${d.region ?? null})`;
    return "Variant added. Add packaging versions and trusted references, then mark it supported.";
  });
}

const SOURCE = z.enum(["manufacturer", "manufacturer_security", "internal_verified", "official_brand", "authorized_distributor", "product_database", "social_media", "user_submission", "other"]);
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const back = (path: string, key: "ok" | "error", msg: string) => `${path}${path.includes("?") ? "&" : "?"}${key}=${encodeURIComponent(msg)}`;

/** Source, batch and evidence fields shared by every reference form (ReferenceFields). */
/** Every source / evidence field is optional. A blank source is stored as "Other · Not recorded" (never trusted). */
const PRECISION = z.enum(["day", "month"]);
const ReferenceDetails = z.object({
  sourceType: SOURCE.optional(), sourceName: z.string().min(1).max(160).optional(), sourceUrl: z.string().url().optional(),
  acquisitionMethod: z.string().max(300).optional(), acquiredAt: DATE.optional(), region: z.string().max(60).optional(), notes: z.string().max(2000).optional(),
  batchLot: z.string().max(80).optional(), manufacturedOn: DATE.optional(), expiresOn: DATE.optional(),
  /** Source precision of the dates above ("month" = only month and year were printed; the stored day is the 1st). */
  manufacturedPrecision: PRECISION.optional(), expiryPrecision: PRECISION.optional()
});
type ReferenceDetails = z.infer<typeof ReferenceDetails>;
/** Batch dates as typed or as printed ("08/2026", "15/08/2026", "AUG 2026"…), kept at their precision. */
const referenceDetailsFrom = (fd: FormData) => {
  const made = parsePackDate(s(fd, "manufacturedOn"));
  const exp = parsePackDate(s(fd, "expiresOn"));
  return {
    sourceType: s(fd, "sourceType"), sourceName: s(fd, "sourceName"), sourceUrl: s(fd, "sourceUrl"),
    acquisitionMethod: s(fd, "acquisitionMethod"), acquiredAt: s(fd, "acquiredAt"), region: s(fd, "region"), notes: s(fd, "notes"),
    batchLot: s(fd, "batchLot"),
    manufacturedOn: made && made !== "invalid" ? made.iso : made === "invalid" ? "invalid" : undefined,
    expiresOn: exp && exp !== "invalid" ? exp.iso : exp === "invalid" ? "invalid" : undefined,
    manufacturedPrecision: made && made !== "invalid" ? made.precision : undefined,
    expiryPrecision: exp && exp !== "invalid" ? exp.precision : undefined
  };
};
/** Friendly, field-level messages for the reference fields (no raw schema paths). */
function referenceDetailsProblem(d: Record<string, string | undefined>): string | null {
  if (d.sourceType && !SOURCE.safeParse(d.sourceType).success) return "Choose a valid source type.";
  if ((d.sourceName?.length ?? 0) > 160) return "The source name is too long.";
  if (d.sourceUrl && !z.string().url().safeParse(d.sourceUrl).success) return "Enter a valid source link, starting with https://";
  if ((d.batchLot?.length ?? 0) > 80) return "The batch / lot number is too long.";
  if (d.manufacturedOn === "invalid") return "Enter the manufacture date as printed, e.g. 08/2026 or 15/08/2026.";
  if (d.expiresOn === "invalid") return "Enter the expiry date as printed, e.g. 08/2028 or 15/08/2028.";
  const at = (iso?: string, p?: string) => (iso ? { iso, precision: (p ?? "day") as DatePrecision } : null);
  if (expiryBeforeManufacture(at(d.manufacturedOn, d.manufacturedPrecision), at(d.expiresOn, d.expiryPrecision))) return "The expiry date must be on or after the manufacture date.";
  return null;
}

/** Records the source precision of a reference's batch dates (only "month" is stored; a full date needs nothing). */
async function setDatePrecision(tx: Tx, referenceId: string, d: Pick<ReferenceDetails, "manufacturedOn" | "expiresOn" | "manufacturedPrecision" | "expiryPrecision">, fresh = false) {
  if (!fresh) await tx`delete from public.reference_feature_values where reference_id = ${referenceId} and feature_key in ('manufactured_precision', 'expiry_precision')`;
  if (d.manufacturedOn && d.manufacturedPrecision === "month") {
    await tx`insert into public.reference_feature_values (reference_id, feature_key, value) values (${referenceId}, 'manufactured_precision', ${tx.json("month")})`;
  }
  if (d.expiresOn && d.expiryPrecision === "month") {
    await tx`insert into public.reference_feature_values (reference_id, feature_key, value) values (${referenceId}, 'expiry_precision', ${tx.json("month")})`;
  }
}

/**
 * The photos submitted with a reference form. Photos are uploaded one by one beforehand (see reference-uploads.ts);
 * the form carries only signed grants, each verified here for this staff member and for the exact slot (view) it was
 * issued for. Verified uploads are then attached: copied out of staging/ to their final paths, and the returned
 * paths are the ones the rows store. A photo already attached anywhere is refused, so nothing is reused.
 */
async function verifiedUploads(tx: Tx, fd: FormData, staff: Staff, hooks: Hooks, opts: { requireViews?: boolean } = {}): Promise<ReferenceUploads> {
  const r = buildReferenceUploads(uploadFieldsFromForm(fd), s(fd, PROVENANCE_KIND_FIELD), readyVerifier(staff.userId), opts);
  if (!r.ok) throw new StaffFacingError(r.errors.join(" "));
  const items = [
    ...r.uploads.photos.map((p) => ({ bucket: "reference-assets" as const, stagingPath: p.path })),
    ...(r.uploads.provenance ? [{ bucket: "reference-provenance" as const, stagingPath: r.uploads.provenance.path }] : [])
  ];
  if (items.length === 0) return r.uploads;
  const finals = items.map((i) => finalPathFor(i.stagingPath));
  const used = await tx`select 1 from public.reference_assets where storage_path = any(${finals})
    union all select 1 from public.reference_provenance_assets where storage_path = any(${finals}) limit 1`;
  if (used.length) throw new StaffFacingError("A photo here was already used for another reference. Upload it again.");
  const attached = await attachUploads(items);
  if (!attached.ok) throw new StaffFacingError("A photo is no longer available. Upload it again.");
  hooks.onError.push(attached.onError);
  hooks.afterCommit.push(attached.afterCommit);
  return {
    photos: r.uploads.photos.map((p) => ({ ...p, path: finalPathFor(p.path) })),
    provenance: r.uploads.provenance ? { ...r.uploads.provenance, path: finalPathFor(r.uploads.provenance.path) } : null
  };
}

/**
 * Inserts one genuine reference for a packaging version: its source, the labelled photos (view = the slot each was
 * uploaded in) and, separately, any proof of purchase. Always Pending — trust only ever comes from a deliberate verification.
 */
async function insertReference(tx: Tx, staff: Staff, packagingVersionId: string, d: ReferenceDetails, uploads: ReferenceUploads): Promise<string> {
  const [src] = await tx<{ id: string }[]>`insert into public.reference_sources (source_type, name, url, country_region, notes)
    values (${d.sourceType ?? "other"}, ${d.sourceName ?? SOURCE_NOT_RECORDED}, ${d.sourceUrl ?? null}, ${d.region ?? null}, ${null}) returning id`;
  const [ref] = await tx<{ id: string }[]>`insert into public.genuine_references (packaging_version_id, source_id, status, acquisition_method, acquired_at, country_region, uploaded_by, notes, batch_lot, manufactured_on, expires_on)
    values (${packagingVersionId}, ${src?.id ?? null}, 'pending', ${d.acquisitionMethod ?? null}, ${d.acquiredAt ?? null}, ${d.region ?? null}, ${staff.userId}, ${d.notes ?? null},
            ${d.batchLot ?? null}, ${d.manufacturedOn ?? null}, ${d.expiresOn ?? null}) returning id`;
  if (!ref) throw new Error("insert failed");
  await setDatePrecision(tx, ref.id, d, true);
  for (const photo of uploads.photos) {
    await tx`insert into public.reference_assets (reference_id, storage_path, view, mime_type, bytes) values (${ref.id}, ${photo.path}, ${photo.view}, 'image/jpeg', ${photo.bytes})`;
  }
  if (uploads.provenance) {
    // Separate table and bucket: comparison code reads only reference_assets, so this can never be sent as packaging imagery.
    await tx`insert into public.reference_provenance_assets (reference_id, kind, storage_path, mime_type, bytes, uploaded_by)
      values (${ref.id}, ${uploads.provenance.kind}, ${uploads.provenance.path}, 'image/jpeg', ${uploads.provenance.bytes}, ${staff.userId})`;
  }
  return ref.id;
}

/**
 * "Add product" — one simple form. Underneath it still creates (or reuses) the manufacturer and product, then the
 * variant, its first packaging version and a Pending trusted reference from the labelled packaging photos, all in one
 * transaction: the same rows the catalogue has always used, so nothing about the data model changes.
 */
export async function addProduct(fd: FormData) {
  const full = (s(fd, "productName") ?? "").replace(/\s+/g, " ");
  const errorBack = `/admin/catalogue?add=1&name=${encodeURIComponent(full.slice(0, 160))}`;
  const fail = (msg: string): never => redirect(back(errorBack, "error", msg));
  const suggested = suggestFromProductName(full);
  const parts = productNameParts(full, s(fd, "brand") ?? suggested.brand, s(fd, "size") ?? suggested.size);
  const category = CATEGORY.safeParse(s(fd, "category"));
  const manufacturer = (s(fd, "manufacturer") ?? "").replace(/\s+/g, " ");
  const market = s(fd, "market");
  // Optional identity details (often filled from the AI reading, always confirmed by the admin): flavour / formulation
  // and the barcode number. A variant name makes "Vanilla" and "Strawberry" of the same size distinct products.
  const variantName = (s(fd, "variantName") ?? "").replace(/\s+/g, " ") || "Standard";
  const barcode = s(fd, "barcode")?.replace(/\s+/g, "");
  if (full.length < 2 || full.length > 160) fail("Enter the product name as printed on the pack.");
  if (!parts.brand || parts.brand.length > 120) fail("Enter the brand.");
  if (!parts.size || parts.size.length > 40) fail("Enter the size, e.g. 400 ml.");
  if (!category.success) fail("Choose a category.");
  if (manufacturer.length < 2 || manufacturer.length > 160) fail("Enter the manufacturer.");
  if (market && market.length > 60) fail("The market is too long.");
  if (variantName.length > 80) fail("The variant name is too long.");
  if (barcode && !validGtin(barcode)) fail("That barcode number isn't valid — check the digits (8, 12, 13 or 14).");
  const raw = { ...referenceDetailsFrom(fd), region: market };
  const problem = referenceDetailsProblem(raw);
  if (problem) fail(problem);
  const details = ReferenceDetails.parse(raw);

  const hooks = newHooks();
  await runTo(requireAdmin, errorBack, async (tx, staff) => {
    const uploads = await verifiedUploads(tx, fd, staff, hooks);
    // A brand + name + size (+ variant) that already exists would make scan identification ambiguous.
    const [dupe] = await tx<{ id: string }[]>`
      select v.id from public.product_variants v join public.products p on p.id = v.product_id
      where lower(p.brand) = lower(${parts.brand}) and lower(p.name) = lower(${parts.name}) and lower(v.name) = lower(${variantName})
        and lower(replace(v.net_content, ' ', '')) = lower(replace(${parts.size}, ' ', '')) limit 1`;
    if (dupe) throw new StaffFacingError("This product is already in Products. Open it and use “Add updated version” for new packaging.");
    // Typed as plain text: reuse an existing manufacturer whose name matches ignoring case and spacing.
    let [m] = await tx<{ id: string }[]>`select id from public.manufacturers where lower(regexp_replace(btrim(name), '\\s+', ' ', 'g')) = lower(${manufacturer}) order by created_at limit 1`;
    m ??= (await tx<{ id: string }[]>`insert into public.manufacturers (name) values (${manufacturer}) returning id`)[0];
    let [p] = await tx<{ id: string }[]>`select id from public.products where manufacturer_id = ${m?.id ?? null} and lower(brand) = lower(${parts.brand}) and lower(name) = lower(${parts.name}) limit 1`;
    p ??= (await tx<{ id: string }[]>`insert into public.products (manufacturer_id, brand, name, category) values (${m?.id ?? null}, ${parts.brand}, ${parts.name}, ${category.data ?? "other"}) returning id`)[0];
    const [v] = await tx<{ id: string }[]>`insert into public.product_variants (product_id, name, net_content, packaging_type, region)
      values (${p?.id ?? null}, ${variantName}, ${parts.size}, ${"other_unknown"}, ${market ?? null}) returning id`;
    if (!v) throw new Error("insert failed");
    if (barcode) {
      const [taken] = await tx<{ id: string }[]>`select id from public.product_identifiers where value = ${barcode} limit 1`;
      if (taken) throw new StaffFacingError("That barcode number is already registered to another product.");
      await tx`insert into public.product_identifiers (variant_id, kind, value) values (${v.id}, 'gtin', ${barcode})`;
    }
    const [pv] = await tx<{ id: string }[]>`insert into public.packaging_versions (variant_id, label, state, region)
      values (${v.id}, ${"Current design"}, 'current', ${market ?? null}) returning id`;
    if (!pv) throw new Error("insert failed");
    const refId = await insertReference(tx, staff, pv.id, details, uploads);
    // The AI reading made while filling in the form (signed by this server, for these exact photos) is kept as the
    // reference's consistency check — an observation stored apart from the confirmed details, so the photos aren't
    // sent again. A reading of other photos is simply ignored.
    const reading = verifyReading(s(fd, "aiReading"), staff.userId);
    if (reading && reading.f === await currentFingerprint(tx, refId)) {
      await saveCheck(tx, refId, { fingerprint: reading.f, extraction: reading.x, at: new Date(reading.at).toISOString(), by: staff.userId, model: reading.m, source: "registration" });
    }
    return { back: `/admin/variants/${v.id}`, msg: "Product saved. Its reference is Pending — check the photos, then verify it." };
  }, hooks);
}

type RefRow = { id: string; status: string; packaging_version_id: string; source_type: string; source_name: string; batch_lot: string | null; manufactured_on: string | null; expires_on: string | null; region: string | null };

/**
 * "Edit product": correct a product without recreating it. Product details (name, brand, size, category,
 * manufacturer, market) are updated in place. The current reference's photos keep what isn't changed: only a slot
 * with a newly uploaded photo replaces that view (or adds a missing one) — unchanged photos are never re-uploaded.
 *  - Reference not trusted yet: changes apply to it directly (a replaced photo's old file is removed after saving).
 *  - Trusted reference: batch / date corrections apply directly; photo or source changes create a NEW Pending
 *    reference (unchanged photos copied, nothing overwritten). The trusted one stays in use until the new one is
 *    verified, which then archives it (see reviewReference).
 * Front and Back stay required; everything else stays optional.
 */
export async function updateProduct(fd: FormData) {
  const variantId = uuid.safeParse(s(fd, "variantId"));
  if (!variantId.success) redirect("/admin/catalogue");
  const page = `/admin/variants/${variantId.data}`;
  const fail = (msg: string): never => redirect(back(`${page}?edit=1`, "error", msg));
  const full = (s(fd, "productName") ?? "").replace(/\s+/g, " ");
  const suggested = suggestFromProductName(full);
  const parts = productNameParts(full, s(fd, "brand") ?? suggested.brand, s(fd, "size") ?? suggested.size);
  const category = CATEGORY.safeParse(s(fd, "category"));
  const manufacturer = (s(fd, "manufacturer") ?? "").replace(/\s+/g, " ");
  const market = s(fd, "market");
  if (full.length < 2 || full.length > 160) fail("Enter the product name as printed on the pack.");
  if (!parts.brand || parts.brand.length > 120) fail("Enter the brand.");
  if (!parts.size || parts.size.length > 40) fail("Enter the size, e.g. 400 ml.");
  if (!category.success) fail("Choose a category.");
  if (manufacturer.length < 2 || manufacturer.length > 160) fail("Enter the manufacturer.");
  if (market && market.length > 60) fail("The market is too long.");
  const refIdRaw = s(fd, "refId");
  const refId = refIdRaw && uuid.safeParse(refIdRaw).success ? refIdRaw : undefined;
  const raw = { ...referenceDetailsFrom(fd), region: market };
  const problem = referenceDetailsProblem(raw);
  if (problem) fail(problem);
  const details = ReferenceDetails.parse(raw);

  const hooks = newHooks();
  await runTo(requireAdmin, `${page}?edit=1`, async (tx, staff) => {
    const [v] = await tx<{ product_id: string; brand: string; name: string; net: string; variant: string }[]>`
      select v.product_id, p.brand, p.name, v.net_content as net, v.name as variant from public.product_variants v join public.products p on p.id = v.product_id where v.id = ${variantId.data}`;
    if (!v) throw new StaffFacingError("That product no longer exists.");
    const [dupe] = await tx<{ id: string }[]>`
      select v.id from public.product_variants v join public.products p on p.id = v.product_id
      where v.id <> ${variantId.data} and lower(p.brand) = lower(${parts.brand}) and lower(p.name) = lower(${parts.name})
        and lower(v.name) = lower(${(s(fd, "variantName") ?? "").replace(/\s+/g, " ") || "Standard"})
        and lower(replace(v.net_content, ' ', '')) = lower(replace(${parts.size}, ' ', '')) limit 1`;
    if (dupe) throw new StaffFacingError("Another product already has this name, variant and size.");
    let [m] = await tx<{ id: string }[]>`select id from public.manufacturers where lower(regexp_replace(btrim(name), '\\s+', ' ', 'g')) = lower(${manufacturer}) order by created_at limit 1`;
    m ??= (await tx<{ id: string }[]>`insert into public.manufacturers (name) values (${manufacturer}) returning id`)[0];
    await tx`update public.products set manufacturer_id = ${m?.id ?? null}, brand = ${parts.brand}, name = ${parts.name}, category = ${category.data ?? "other"} where id = ${v.product_id}`;
    const variantName = (s(fd, "variantName") ?? "").replace(/\s+/g, " ") || "Standard";
    if (variantName.length > 80) throw new StaffFacingError("The variant name is too long.");
    await tx`update public.product_variants set net_content = ${parts.size}, region = ${market ?? null}, name = ${variantName} where id = ${variantId.data}`;

    let note = "";
    // Identity changed (brand, name, size or variant): every trusted reference was approved against the OLD details,
    // so each is reopened for review (audited by the status guard) and must be checked and verified again.
    const k = (x: string) => x.toLowerCase().replace(/\s+/g, "");
    if (k(v.brand) !== k(parts.brand) || k(v.name) !== k(parts.name) || k(v.net) !== k(parts.size) || k(v.variant) !== k(variantName)) {
      const reopened = await tx`update public.genuine_references r set status = 'reviewed' from public.packaging_versions pv
        where pv.id = r.packaging_version_id and pv.variant_id = ${variantId.data} and r.status = 'verified' returning r.id`;
      if (reopened.length) note += ` The product's identity changed, so ${reopened.length === 1 ? "its trusted reference needs" : `its ${reopened.length} trusted references need`} checking and verifying again.`;
    }
    if (refId) {
      const [ref] = await tx<RefRow[]>`
        select r.id, r.status::text as status, r.packaging_version_id, s.source_type::text as source_type, s.name as source_name,
               r.batch_lot, r.manufactured_on::text as manufactured_on, r.expires_on::text as expires_on, r.country_region as region
        from public.genuine_references r join public.packaging_versions pv on pv.id = r.packaging_version_id
        join public.reference_sources s on s.id = r.source_id
        where r.id = ${refId} and pv.variant_id = ${variantId.data}`;
      if (!ref) throw new StaffFacingError("That reference no longer belongs to this product.");
      const editable = ["pending", "reviewed"].includes(ref.status);
      if (!editable && ref.status !== "verified") throw new StaffFacingError("This reference can't be edited.");
      const assets = await tx<{ id: string; view: string; storage_path: string; bytes: number }[]>`
        select id, view, storage_path, bytes from public.reference_assets where reference_id = ${ref.id} and view is not null order by created_at`;
      const proofs = await tx<{ id: string; kind: string; storage_path: string; bytes: number }[]>`
        select id, kind, storage_path, bytes from public.reference_provenance_assets where reference_id = ${ref.id} order by created_at`;
      const uploads = await verifiedUploads(tx, fd, staff, hooks, { requireViews: false });
      const byView = new Map(assets.map((a) => [a.view, a]));
      // Phase 34: saved photos staff chose to remove (confirmed in the form). Optional views only — Front and Back can
      // only be replaced — and a view replaced in the same save simply takes the new photo. Stored photos are never
      // deleted (the database forbids it, PRD §53): the reference is revised instead (below).
      const required = new Set(REFERENCE_VIEWS.filter((x) => x.required).map((x) => x.view as string));
      const removed = new Set(fd.getAll("removePhoto").map(String)
        .filter((v) => byView.has(v) && !required.has(v) && !uploads.photos.some((p) => p.view === v)));
      for (const req of REFERENCE_VIEWS.filter((x) => x.required)) {
        if (!byView.has(req.view) && !uploads.photos.some((p) => p.view === req.view)) throw new StaffFacingError(`${req.label} photo is required.`);
      }
      const newType = details.sourceType ?? "other";
      const newName = details.sourceName ?? SOURCE_NOT_RECORDED;
      const sourceChanged = newType !== ref.source_type || newName !== ref.source_name;
      const photosChanged = uploads.photos.length > 0 || !!uploads.provenance || removed.size > 0;
      const precisions = new Map((await tx<{ feature_key: string; value: string }[]>`
        select feature_key, value #>> '{}' as value from public.reference_feature_values where reference_id = ${ref.id} and feature_key in ('manufactured_precision', 'expiry_precision')`).map((r) => [r.feature_key, r.value]));
      const precisionChanged = (details.manufacturedOn ? details.manufacturedPrecision ?? "day" : null) !== (ref.manufactured_on ? precisions.get("manufactured_precision") ?? "day" : null)
        || (details.expiresOn ? details.expiryPrecision ?? "day" : null) !== (ref.expires_on ? precisions.get("expiry_precision") ?? "day" : null);
      const batchChanged = precisionChanged || (details.batchLot ?? null) !== ref.batch_lot || (details.manufacturedOn ?? null) !== ref.manufactured_on || (details.expiresOn ?? null) !== ref.expires_on;

      if ((editable && removed.size === 0) || (!photosChanged && !sourceChanged)) {
        // In place: not yet trusted, or only descriptive batch / date corrections on a trusted reference.
        if (batchChanged) {
          await tx`update public.genuine_references set batch_lot = ${details.batchLot ?? null}, manufactured_on = ${details.manufacturedOn ?? null}, expires_on = ${details.expiresOn ?? null} where id = ${ref.id}`;
          await setDatePrecision(tx, ref.id, details);
        }
        if (editable && sourceChanged) {
          const [src] = await tx<{ id: string }[]>`insert into public.reference_sources (source_type, name, url, country_region) values (${newType}, ${newName}, ${details.sourceUrl ?? null}, ${market ?? null}) returning id`;
          await tx`update public.genuine_references set source_id = ${src?.id ?? null} where id = ${ref.id}`;
        }
        const replaced: { bucket: "reference-assets" | "reference-provenance"; path: string }[] = [];
        for (const photo of editable ? uploads.photos : []) {
          const old = byView.get(photo.view);
          if (old) {
            await tx`update public.reference_assets set storage_path = ${photo.path}, bytes = ${photo.bytes} where id = ${old.id}`;
            replaced.push({ bucket: "reference-assets", path: old.storage_path });
          } else {
            await tx`insert into public.reference_assets (reference_id, storage_path, view, mime_type, bytes) values (${ref.id}, ${photo.path}, ${photo.view}, 'image/jpeg', ${photo.bytes})`;
          }
        }
        if (editable && uploads.provenance) {
          const old = proofs[0];
          if (old) {
            await tx`update public.reference_provenance_assets set storage_path = ${uploads.provenance.path}, kind = ${uploads.provenance.kind}, bytes = ${uploads.provenance.bytes} where id = ${old.id}`;
            replaced.push({ bucket: "reference-provenance", path: old.storage_path });
          } else {
            await tx`insert into public.reference_provenance_assets (reference_id, kind, storage_path, mime_type, bytes, uploaded_by)
              values (${ref.id}, ${uploads.provenance.kind}, ${uploads.provenance.path}, 'image/jpeg', ${uploads.provenance.bytes}, ${staff.userId})`;
          }
        }
        hooks.afterCommit.push(async () => {
          for (const r of replaced) await storage().remove(r.bucket, [r.path]).catch(() => undefined);
        });
      } else {
        // Trusted reference with photo or source changes: a new Pending reference; nothing trusted is overwritten.
        const [src] = await tx<{ id: string }[]>`insert into public.reference_sources (source_type, name, url, country_region) values (${newType}, ${newName}, ${details.sourceUrl ?? null}, ${market ?? null}) returning id`;
        const [nref] = await tx<{ id: string }[]>`insert into public.genuine_references (packaging_version_id, source_id, status, country_region, uploaded_by, batch_lot, manufactured_on, expires_on)
          values (${ref.packaging_version_id}, ${src?.id ?? null}, 'pending', ${market ?? null}, ${staff.userId}, ${details.batchLot ?? null}, ${details.manufacturedOn ?? null}, ${details.expiresOn ?? null}) returning id`;
        if (!nref) throw new Error("insert failed");
        await setDatePrecision(tx, nref.id, details, true);
        const copies: { bucket: "reference-assets" | "reference-provenance"; path: string }[] = [];
        hooks.onError.push(async () => {
          for (const c of copies) await storage().remove(c.bucket, [c.path]).catch(() => undefined);
        });
        const copy = async (bucket: "reference-assets" | "reference-provenance", from: string) => {
          const to = `${nref.id}/${randomUUID()}.jpg`;
          if ((await storage().copy(bucket, from, to)) !== "copied") throw new StaffFacingError("A current photo couldn't be copied. Try again.");
          copies.push({ bucket, path: to });
          return to;
        };
        const fresh = new Map(uploads.photos.map((p) => [p.view, p]));
        for (const def of REFERENCE_VIEWS) {
          const up = fresh.get(def.view);
          const old = byView.get(def.view);
          if (up) await tx`insert into public.reference_assets (reference_id, storage_path, view, mime_type, bytes) values (${nref.id}, ${up.path}, ${def.view}, 'image/jpeg', ${up.bytes})`;
          else if (old && !removed.has(def.view)) await tx`insert into public.reference_assets (reference_id, storage_path, view, mime_type, bytes) values (${nref.id}, ${await copy("reference-assets", old.storage_path)}, ${def.view}, 'image/jpeg', ${old.bytes})`;
        }
        if (uploads.provenance) {
          await tx`insert into public.reference_provenance_assets (reference_id, kind, storage_path, mime_type, bytes, uploaded_by)
            values (${nref.id}, ${uploads.provenance.kind}, ${uploads.provenance.path}, 'image/jpeg', ${uploads.provenance.bytes}, ${staff.userId})`;
        } else {
          for (const pr of proofs) {
            await tx`insert into public.reference_provenance_assets (reference_id, kind, storage_path, mime_type, bytes, uploaded_by)
              values (${nref.id}, ${pr.kind}, ${await copy("reference-provenance", pr.storage_path)}, 'image/jpeg', ${pr.bytes}, ${staff.userId})`;
          }
        }
        await tx`insert into public.reference_feature_values (reference_id, feature_key, value) values (${nref.id}, 'replaces_reference', ${tx.json(ref.id)})`;
        if (removed.size) {
          await tx`insert into public.reference_feature_values (reference_id, feature_key, value)
                   values (${nref.id}, 'removed_photos', ${tx.json({ views: [...removed], from: ref.id, by: staff.userId, at: new Date().toISOString() })})`;
        }
        if (editable) {
          // The earlier capture was never trusted: archived now (kept, with its photos, for history), the revised one
          // takes its place. The status change is recorded by the database (reference_reviews) as always.
          await tx`update public.genuine_references set status = 'archived' where id = ${ref.id}`;
          note = " Photos removed: the reference was revised (the earlier capture is kept in history). Verify the revised one.";
        } else {
          note = " Photo changes are in a new reference to verify — the trusted one stays in use until then.";
        }
      }
    }
    return { back: page, msg: `Product updated.${note}` };
  }, hooks);
}

/**
 * "Add updated version": the manufacturer changed the legitimate packaging. Adds a new packaging version with its own
 * Pending reference. Earlier versions are never overwritten or retired: a version that was Current becomes
 * "Previous, still in circulation", which scan verification accepts exactly as before.
 */
export async function addUpdatedVersion(fd: FormData) {
  const variantId = uuid.safeParse(s(fd, "variantId"));
  if (!variantId.success) redirect("/admin/catalogue");
  const page = `/admin/variants/${variantId.data}`;
  const fail = (msg: string): never => redirect(back(page, "error", msg));
  const versionLabel = s(fd, "versionLabel") ?? "";
  const validFrom = s(fd, "validFrom");
  if (versionLabel.length < 1 || versionLabel.length > 120) fail("Name this packaging version, e.g. 2027 redesign.");
  if (validFrom && !DATE.safeParse(validFrom).success) fail("Enter a valid date.");
  const raw = referenceDetailsFrom(fd);
  const problem = referenceDetailsProblem(raw);
  if (problem) fail(problem);
  const details = ReferenceDetails.parse(raw);

  const hooks = newHooks();
  await run(requireAdmin, page, async (tx, staff) => {
    const uploads = await verifiedUploads(tx, fd, staff, hooks);
    const [v] = await tx<{ region: string | null }[]>`select region from public.product_variants where id = ${variantId.data}`;
    if (!v) throw new StaffFacingError("That product no longer exists.");
    await tx`update public.packaging_versions set state = 'previous_in_circulation', last_reviewed_at = now() where variant_id = ${variantId.data} and state = 'current'`;
    const [pv] = await tx<{ id: string }[]>`insert into public.packaging_versions (variant_id, label, state, region, valid_from)
      values (${variantId.data}, ${versionLabel}, 'current', ${v.region}, ${validFrom ?? null}) returning id`;
    if (!pv) throw new Error("insert failed");
    await insertReference(tx, staff, pv.id, { ...details, region: details.region ?? v.region ?? undefined }, uploads);
    return "Updated version added. Its reference is Pending — the previous version stays recognised.";
  }, hooks);
}

/**
 * Scan availability (product_variants.is_supported — the field scan identification already checks). Disabled products
 * keep everything (references, history) but aren't identified for new customer scans; enabling restores them.
 */
export async function setVariantSupported(fd: FormData) {
  const id = uuid.parse(s(fd, "id"));
  const supported = s(fd, "supported") === "true";
  const backTo = s(fd, "back") === "/admin/catalogue" ? "/admin/catalogue" : `/admin/variants/${id}`;
  await run(requireAdmin, backTo, async (tx) => {
    await tx`update public.product_variants set is_supported = ${supported} where id = ${id}`;
    return supported ? "Scanning enabled." : "Scanning disabled.";
  });
}

/**
 * Delete a product (admin only, confirmed in the UI). Only a product with no history can go: the database function
 * refuses — and changes nothing — if any customer scan, barcode match, request, counterfeit intelligence, anomaly or
 * reference review points at it. Its setup and reference photos are removed; audit logs are kept.
 */
export async function deleteProduct(fd: FormData) {
  const id = uuid.parse(s(fd, "variantId"));
  const hooks = newHooks();
  await run(requireAdmin, "/admin/catalogue", async (tx) => {
    let removed: { bucket: string; storage_path: string }[];
    try {
      removed = await tx<{ bucket: string; storage_path: string }[]>`select * from public.delete_unused_product_variant(${id})`;
    } catch (e) {
      const m = e instanceof Error ? e.message : "";
      if (/product_has_history/.test(m)) throw new StaffFacingError("This product has scan or request history, so it can't be deleted. Disable it instead.");
      if (/product_not_found/.test(m)) throw new StaffFacingError("That product no longer exists.");
      throw e;
    }
    // Stored photos go only after the database change has committed.
    hooks.afterCommit.push(async () => {
      for (const r of removed) await storage().remove(r.bucket as "reference-assets" | "reference-provenance", [r.storage_path]).catch(() => undefined);
    });
    return "Product deleted.";
  }, hooks);
}

const VERSION_STATE = z.enum(["current", "previous_in_circulation", "retired", "pending_unknown"]);
export async function createPackagingVersion(fd: FormData) {
  const d = z.object({ variantId: uuid, label: z.string().min(1).max(120), state: VERSION_STATE, region: z.string().max(60).optional(), validFrom: DATE.optional(), validTo: DATE.optional(), notes: z.string().max(1000).optional() })
    .parse({ variantId: s(fd, "variantId"), label: s(fd, "label"), state: s(fd, "state"), region: s(fd, "region"), validFrom: s(fd, "validFrom"), validTo: s(fd, "validTo"), notes: s(fd, "notes") });
  await run(requireAdmin, `/admin/variants/${d.variantId}`, async (tx) => {
    await tx`insert into public.packaging_versions (variant_id, label, state, region, valid_from, valid_to, notes)
             values (${d.variantId}, ${d.label}, ${d.state}, ${d.region ?? null}, ${d.validFrom ?? null}, ${d.validTo ?? null}, ${d.notes ?? null})`;
    return "Packaging version added.";
  });
}

export async function updatePackagingVersionState(fd: FormData) {
  const d = z.object({ id: uuid, variantId: uuid, state: VERSION_STATE }).parse({ id: s(fd, "id"), variantId: s(fd, "variantId"), state: s(fd, "state") });
  await run(requireAdmin, `/admin/variants/${d.variantId}`, async (tx) => {
    await tx`update public.packaging_versions set state = ${d.state}, last_reviewed_at = now() where id = ${d.id}`;
    return "Packaging version updated.";
  });
}

export async function addIdentifier(fd: FormData) {
  const d = z.object({ variantId: uuid, kind: z.enum(["gtin", "ean13", "ean8", "upc", "other"]), value: z.string().regex(/^[0-9A-Za-z-]{4,64}$/) })
    .parse({ variantId: s(fd, "variantId"), kind: s(fd, "kind"), value: s(fd, "value") });
  await run(requireAdmin, `/admin/variants/${d.variantId}`, async (tx) => {
    await tx`insert into public.product_identifiers (variant_id, kind, value) values (${d.variantId}, ${d.kind}, ${d.value})`;
    return "Identifier added.";
  });
}

export async function addExpectedFeature(fd: FormData) {
  const d = z.object({ variantId: uuid, packagingVersionId: uuid.optional(), key: z.string().regex(/^[a-z_]{2,48}$/), value: z.string().min(1).max(2000) })
    .parse({ variantId: s(fd, "variantId"), packagingVersionId: s(fd, "packagingVersionId"), key: s(fd, "key"), value: s(fd, "value") });
  let value: unknown;
  try { value = JSON.parse(d.value); } catch { value = d.value; }
  await run(requireStaff, `/admin/variants/${d.variantId}`, async (tx) => {
    await tx`insert into public.expected_features (variant_id, packaging_version_id, feature_key, value) values (${d.variantId}, ${d.packagingVersionId ?? null}, ${d.key}, ${tx.json(value as never)})`;
    return "Feature added.";
  });
}

// ---------------------------------------------------------------- genuine references + provenance (PRD §12, §15, §42, §43)
export async function createReference(fd: FormData) {
  const ids = z.object({ variantId: uuid, packagingVersionId: uuid }).parse({ variantId: s(fd, "variantId"), packagingVersionId: s(fd, "packagingVersionId") });
  const page = `/admin/variants/${ids.variantId}`;
  const raw = referenceDetailsFrom(fd);
  const problem = referenceDetailsProblem(raw);
  if (problem) redirect(back(page, "error", problem));
  const details = ReferenceDetails.parse(raw);
  const hooks = newHooks();
  await run(requireStaff, page, async (tx, staff) => {
    // Structured photos: each view comes from its own upload slot, never from upload order. Proof of purchase is separate.
    const uploads = await verifiedUploads(tx, fd, staff, hooks);
    // The version must belong to this variant (a redesign is its own packaging version; nothing is overwritten).
    const [version] = await tx<{ id: string }[]>`select id from public.packaging_versions where id = ${ids.packagingVersionId} and variant_id = ${ids.variantId}`;
    if (!version) throw new Error("ERROR: that packaging version does not belong to this variant");
    await insertReference(tx, staff, version.id, details, uploads);
    return "Reference added as Pending. Check the photos, then mark it verified when you're satisfied it's genuine.";
  }, hooks);
}

/**
 * "Continue reference": add photos for views not yet captured on a reference that isn't trusted yet.
 * Same validation and private storage as intake; a view that already has a photo is never replaced, and trusted
 * (verified), rejected or archived references can't be changed.
 */
export async function addReferencePhotos(fd: FormData) {
  const d = z.object({ id: uuid, back: z.string().startsWith("/admin") }).parse({ id: s(fd, "id"), back: s(fd, "back") });
  const hooks = newHooks();
  await run(requireStaff, d.back, async (tx, staff) => {
    if (fd.get(PROVENANCE_UPLOAD_FIELD)) throw new StaffFacingError("Proof of purchase can't be added here.");
    const [ref] = await tx<{ status: string }[]>`select status::text as status from public.genuine_references where id = ${d.id}`;
    if (!ref) throw new StaffFacingError("That reference no longer exists.");
    if (!["pending", "reviewed"].includes(ref.status)) throw new StaffFacingError("Only references awaiting approval can be completed.");
    const existing = new Set((await tx<{ view: string | null }[]>`select view from public.reference_assets where reference_id = ${d.id}`).map((r) => r.view));
    // A view that already has a photo is never replaced, so its upload isn't attached at all.
    for (const v of existing) if (v && REFERENCE_VIEWS.some((x) => x.view === v)) fd.delete(uploadField(v as ReferenceView));
    const uploads = await verifiedUploads(tx, fd, staff, hooks, { requireViews: false });
    if (uploads.photos.length === 0) throw new StaffFacingError(existing.size ? "Those views are already captured." : "Choose at least one photo to add.");
    const fresh = uploads.photos;
    for (const photo of fresh) {
      await tx`insert into public.reference_assets (reference_id, storage_path, view, mime_type, bytes) values (${d.id}, ${photo.path}, ${photo.view}, 'image/jpeg', ${photo.bytes})`;
    }
    return `${fresh.length} ${fresh.length === 1 ? "photo" : "photos"} added. The reference stays awaiting approval until you verify it.`;
  }, hooks);
}

/** "Check photos": an AI reading of a reference's photos, stored and compared with the product details. Never approves. */
export async function checkReferenceConsistency(fd: FormData) {
  const d = z.object({ id: uuid, back: z.string().startsWith("/admin") }).parse({ id: s(fd, "id"), back: s(fd, "back") });
  await run(requireAdmin, d.back, async (tx, staff) => {
    const [ref] = await tx<{ status: string }[]>`select status::text as status from public.genuine_references where id = ${d.id}`;
    if (!ref) throw new StaffFacingError("That reference no longer exists.");
    if (!["pending", "reviewed"].includes(ref.status)) throw new StaffFacingError("Only references awaiting approval are checked here.");
    const r = await checkReference(tx, staff, d.id);
    // Limit reached, outage, timeout or an unreadable answer: the check is optional — say so plainly (Phase 34).
    if (!r.ok) throw new StaffFacingError(r.error === "no_photos" || r.error === "analysis_in_progress" ? r.message : "AI check unavailable. You can review the details manually.");
    const c = await consistencyFor(tx, d.id);
    return c.report?.blocked ? "Photos checked: some details don't match the product — see below."
      : c.report?.summary === "nothing_readable" ? "Photos checked: no details could be read. Compare them yourself before verifying."
      : c.report?.summary === "needs_attention" ? "Photos checked: please look at the highlighted details." : "Photos checked: the details match the product.";
  });
}

export async function reviewReference(fd: FormData) {
  const d = z.object({ id: uuid, back: z.string().startsWith("/admin"), to: z.enum(["reviewed", "verified", "rejected", "archived"]), method: z.string().max(300).optional() })
    .parse({ id: s(fd, "id"), back: s(fd, "back"), to: s(fd, "to"), method: s(fd, "method") });
  await run(requireStaff, d.back, async (tx, staff) => {
    if (d.to === "verified") {
      if (!d.method) throw new Error("ERROR: a verification method is required to verify a reference");
      // Completeness guard (server-side, same transaction): an incomplete reference can never become trusted.
      // Only reference_assets count — proof of purchase lives elsewhere and optional views aren't required.
      const views = (await tx<{ view: string | null }[]>`select view from public.reference_assets where reference_id = ${d.id}`).map((r) => r.view);
      const missing = missingRequiredViews(views);
      if (missing.length) {
        throw new StaffFacingError(`Complete the required product photos before verifying this reference. Missing: ${missing.map((v) => viewLabel(v)).join(", ")}.`);
      }
      // Consistency guard: the photos must have been compared with the CURRENT product details (an AI reading of the
      // exact current photos, compared deterministically), and no material conflict may remain — e.g. photos of a
      // 1 kg Vanilla pack can't become the trusted reference of a 700 g Instant Milk variant. Only if the AI service is
      // unavailable may staff record that they compared every detail themselves (audited). AI never verifies anything.
      const c = await consistencyFor(tx, d.id);
      if (c.report?.blocked && !c.stale) {
        const what = c.report.items.filter((i) => i.material).map((i) => `${i.label}: ${i.note}`).join(" ");
        throw new StaffFacingError(`These photos don't match the product details. ${what} Correct the product details or replace the photos, then check again.`);
      }
      if (!c.check || c.stale) {
        // Phase 33: without a current AI reading (never checked, photos changed, AI limit reached, outage, timeout or a
        // failed read), staff can still approve — but only by explicitly confirming their own field-by-field comparison.
        // It is recorded as a MANUAL comparison (who, when, which exact photos, why no AI reading was used); no AI check
        // is ever recorded for it. A current conflicting reading (above) still blocks: correct the details first.
        if (s(fd, "manualCheck") !== "confirmed") {
          throw new StaffFacingError(c.stale ? "The photos changed since they were checked. Check them again, or confirm you compared every detail yourself."
            : "Check the photos against the product details, or confirm you compared every detail yourself.");
        }
        const service = await adminAiStatus().catch(() => ({ state: "unavailable" as const, diag: null }));
        await tx`insert into public.reference_feature_values (reference_id, feature_key, value)
                 values (${d.id}, 'manual_consistency_check', ${tx.json({
                   by: staff.userId, at: new Date().toISOString(), fingerprint: await currentFingerprint(tx, d.id),
                   aiCheck: c.stale ? "stale" : "none", aiService: service.state, method: "manual"
                 })})`;
      }
      // A reference saved without a (trusted) source can't be verified as it stands — the database guard refuses it.
      // Staff may state the trusted source as part of verifying; it is recorded as a new source row (audited) in the
      // same update, and the database still checks its trust tier. A reference whose source is already trusted keeps it.
      const sourceType = s(fd, "sourceType");
      const [current] = await tx<{ source_type: string }[]>`select s.source_type::text as source_type from public.genuine_references r join public.reference_sources s on s.id = r.source_id where r.id = ${d.id}`;
      if (sourceType && current && !isTrustedSource(current.source_type)) {
        if (!(TRUSTED_SOURCES as readonly string[]).includes(sourceType)) throw new StaffFacingError("Choose a trusted source to verify this reference.");
        const name = (s(fd, "sourceName") ?? SOURCE_NOT_RECORDED).slice(0, 160);
        const [src] = await tx<{ id: string }[]>`insert into public.reference_sources (source_type, name) values (${sourceType}, ${name}) returning id`;
        await tx`update public.genuine_references set source_id = ${src?.id ?? null}, status = 'verified', verified_by = ${staff.userId}, verification_method = ${d.method} where id = ${d.id}`;
      } else {
        await tx`update public.genuine_references set status = 'verified', verified_by = ${staff.userId}, verification_method = ${d.method} where id = ${d.id}`;
      }
      if (c.check && !c.stale) {
        // Phase 34: an AI-assisted review is recorded as such (which reading, of which exact photos) — kept apart from
        // a manual comparison, so the two are never confused. The AI reading itself never approves anything.
        await tx`insert into public.reference_feature_values (reference_id, feature_key, value)
                 values (${d.id}, 'review_method', ${tx.json({ method: "ai_assisted", by: staff.userId, at: new Date().toISOString(), checkAt: c.check.at, fingerprint: c.check.fingerprint, summary: c.report?.summary ?? null })})`;
      }
      // A reference created by Edit product to replace a trusted one takes over: the one it replaces is archived
      // (kept for history, no longer used) once this one is verified — never before.
      const [rep] = await tx<{ old: string }[]>`
        select f.value #>> '{}' as old from public.reference_feature_values f
        join public.genuine_references n on n.id = f.reference_id
        join public.genuine_references o on o.id = (f.value #>> '{}')::uuid and o.packaging_version_id = n.packaging_version_id
        where f.reference_id = ${d.id} and f.feature_key = 'replaces_reference' and o.status = 'verified' limit 1`;
      if (rep?.old) await tx`update public.genuine_references set status = 'archived' where id = ${rep.old}`;
    } else {
      await tx`update public.genuine_references set status = ${d.to} where id = ${d.id}`;
    }
    return `Reference marked ${d.to}.`;
  });
}

// ---------------------------------------------------------------- Counterfeit Intelligence (PRD §18–§20, §44)
/**
 * "+ Add counterfeit evidence": staff record evidence found outside customer scans (a physical counterfeit, a
 * manufacturer or distributor warning, a public report, a social-media lead…). It always starts as Reported and can't
 * affect verdicts until a person corroborates or confirms it. An online source is linked as a public source; a repost
 * is linked to its original so it is never counted as independent evidence. Photos are uploaded one by one beforehand
 * into the counterfeit-evidence bucket (never the genuine-reference or proof-of-purchase ones); the form carries only
 * grants that are valid for counterfeit evidence, and verification never reads these photos.
 */
export async function createPattern(fd: FormData) {
  const errorBack = "/admin/intelligence?add=1";
  const fail = (msg: string): never => redirect(back(errorBack, "error", msg));
  const raw = { variantId: s(fd, "variantId"), versionId: s(fd, "versionId"), title: s(fd, "title"), description: s(fd, "description"), evidenceSource: s(fd, "evidenceSource"), sourceUrl: s(fd, "sourceUrl"), originalSourceId: s(fd, "originalSourceId") };
  if (!raw.variantId || !uuid.safeParse(raw.variantId).success) fail("Choose the product.");
  if (!raw.title || raw.title.length < 3 || raw.title.length > 160) fail("Say what looks counterfeit (3–160 characters).");
  if (!raw.description || raw.description.length < 3 || raw.description.length > 2000) fail("Add a short description.");
  const source = EVIDENCE_SOURCES.find((x) => x.key === raw.evidenceSource);
  if (!source) return fail("Choose where the evidence came from.");
  // A URL and the original-or-repost question only apply to online sources (never to a physical sample).
  const url = source.online ? raw.sourceUrl : undefined;
  if (url && !z.string().url().max(2000).safeParse(url).success) fail("Enter a valid source link, starting with https://");
  const originalSourceId = url && raw.originalSourceId && uuid.safeParse(raw.originalSourceId).success ? raw.originalSourceId : undefined;

  const hooks = newHooks();
  await runTo(requireStaff, errorBack, async (tx, staff) => {
    const photos = buildEvidenceUploads(fd, readyVerifier(staff.userId));
    if (!photos.ok) throw new StaffFacingError(photos.error);
    let finals: string[] = [];
    if (photos.paths.length) {
      finals = photos.paths.map(finalPathFor);
      const used = await tx`select 1 from public.counterfeit_pattern_assets where storage_path = any(${finals}) limit 1`;
      if (used.length) throw new StaffFacingError("A photo here was already recorded. Upload it again.");
      const attached = await attachUploads(photos.paths.map((p) => ({ bucket: "counterfeit-assets" as const, stagingPath: p })));
      if (!attached.ok) throw new StaffFacingError("A photo is no longer available. Upload it again.");
      hooks.onError.push(attached.onError);
      hooks.afterCommit.push(attached.afterCommit);
    }
    const [p] = await tx<{ id: string }[]>`insert into public.counterfeit_patterns (variant_id, observed_against_version_id, title, description, created_by)
      values (${raw.variantId ?? null}, ${raw.versionId ?? null}, ${raw.title ?? ""}, ${raw.description ?? ""}, ${staff.userId}) returning id`;
    if (!p) throw new Error("insert failed");
    await tx`insert into public.counterfeit_pattern_features (pattern_id, feature_key, value) values (${p.id}, 'evidence_source', ${tx.json(source.key)})`;
    if (url) {
      const [src] = await tx<{ id: string }[]>`insert into public.public_intelligence_sources (platform, url, original_source_id) values (${source.label}, ${url}, ${originalSourceId ?? null}) returning id`;
      await tx`insert into public.counterfeit_reports (pattern_id, public_source_id, summary) values (${p.id}, ${src?.id ?? null}, ${originalSourceId ? "Repost of an existing source (not independent evidence)" : `${source.label} (unverified)`})`;
    }
    for (const path of finals) {
      await tx`insert into public.counterfeit_pattern_assets (pattern_id, storage_path, mime_type) values (${p.id}, ${path}, 'image/jpeg')`;
    }
    return { back: "/admin/intelligence", msg: "Evidence recorded as Reported. It can't affect verification until it's corroborated or confirmed." };
  }, hooks);
}

export async function setPatternStatus(fd: FormData) {
  const d = z.object({ id: uuid, to: z.enum(["under_review", "corroborated", "confirmed", "rejected"]), note: z.string().max(1000).optional() })
    .parse({ id: s(fd, "id"), to: s(fd, "to"), note: s(fd, "note") });
  await run(requireStaff, "/admin/intelligence", async (tx, staff) => {
    await tx`update public.counterfeit_patterns set status = ${d.to}, status_changed_by = ${staff.userId} where id = ${d.id}`;
    if (d.note) await tx`insert into public.counterfeit_pattern_features (pattern_id, feature_key, value) values (${d.id}, 'review_note', ${tx.json(d.note)})`;
    return `Pattern marked ${d.to.replace("_", " ")}.`;
  });
}

// ---------------------------------------------------------------- human review (PRD §55)
export async function decideReview(fd: FormData) {
  const d = z.object({ id: uuid, decision: z.enum(["result_upheld", "result_should_change", "needs_more_evidence", "dismissed", "actioned"]), notes: z.string().max(2000).optional(), close: z.enum(["true", "false"]).optional() })
    .parse({ id: s(fd, "id"), decision: s(fd, "decision"), notes: s(fd, "notes"), close: s(fd, "close") });
  await run(requireStaff, `/admin/reviews/${d.id}`, async (tx, staff) => {
    await tx`insert into public.review_decisions (review_id, decided_by, decision, notes) values (${d.id}, ${staff.userId}, ${d.decision}, ${d.notes ?? null})`;
    const close = d.close !== "false";
    await tx`update public.admin_reviews set status = ${close ? "closed" : "in_progress"}, assigned_to = ${staff.userId}, closed_at = ${close ? new Date() : null} where id = ${d.id}`;
    // Keep the subject's intake status in step for user reports.
    const [rv] = await tx<{ subject_type: string; subject_id: string }[]>`select subject_type, subject_id from public.admin_reviews where id = ${d.id}`;
    if (rv?.subject_type === "user_report") {
      const status = d.decision === "dismissed" ? "dismissed" : d.decision === "actioned" ? "actioned" : "under_review";
      await tx`update public.user_product_reports set status = ${status} where id = ${rv.subject_id}`;
    }
    return close ? "Decision recorded and review closed." : "Decision recorded.";
  });
}

export async function resolveCluster(fd: FormData) {
  const d = z.object({ id: uuid, action: z.enum(["dismiss", "promote"]), reviewId: uuid.optional() }).parse({ id: s(fd, "id"), action: s(fd, "action"), reviewId: s(fd, "reviewId") });
  await run(requireStaff, d.reviewId ? `/admin/reviews/${d.reviewId}` : "/admin/intelligence", async (tx, staff) => {
    if (d.action === "dismiss") {
      await tx`update public.emerging_anomaly_clusters set status = 'dismissed' where id = ${d.id}`;
      return "Cluster dismissed.";
    }
    const [c] = await tx<{ variant_id: string; signature: string; scan_count: number }[]>`select variant_id, signature, scan_count from public.emerging_anomaly_clusters where id = ${d.id}`;
    if (!c) throw new Error("not found");
    // Promotion creates an Under Review pattern — never Confirmed (PRD §21).
    const [p] = await tx<{ id: string }[]>`insert into public.counterfeit_patterns (variant_id, title, description, status, status_changed_by, created_by)
      values (${c.variant_id}, ${anomalyTitle(c.signature)}, ${`Seen in ${c.scan_count} customer scans. Promoted from Detected from scans for investigation.`}, 'under_review', ${staff.userId}, ${staff.userId}) returning id`;
    await tx`update public.emerging_anomaly_clusters set status = 'promoted', promoted_pattern_id = ${p?.id ?? null} where id = ${d.id}`;
    await tx`insert into public.counterfeit_reports (pattern_id, cluster_id, summary) values (${p?.id ?? null}, ${d.id}, 'Repeated anomaly in user scans')`;
    return "Promoted to a pattern Under Review.";
  });
}

export async function setRequestStatus(fd: FormData) {
  const d = z.object({ id: uuid, status: z.enum(["under_review", "actioned", "dismissed"]) }).parse({ id: s(fd, "id"), status: s(fd, "status") });
  await run(requireStaff, "/admin/requests", async (tx) => {
    await tx`update public.product_verification_requests set status = ${d.status} where id = ${d.id}`;
    return "Request updated.";
  });
}

/**
 * Product Requests, per product group: "Done" (actioned) or "Dismiss" (dismissed) closes every OPEN request in that
 * group. The group is recomputed on the server from its key (the same grouping the page and Overview use), so only
 * that product's open requests change; records are kept, never deleted, and closed ones drop out of open demand.
 */
export async function setRequestGroupStatus(fd: FormData) {
  const d = z.object({ key: z.string().min(3).max(300), status: z.enum(["actioned", "dismissed"]) }).parse({ key: s(fd, "key"), status: s(fd, "status") });
  await run(requireStaff, "/admin/requests", async (tx) => {
    const group = (await openRequestGroups(tx)).find((g) => g.key === d.key);
    if (!group || group.ids.length === 0) throw new StaffFacingError("Those requests are already closed.");
    const closed = await tx`update public.product_verification_requests set status = ${d.status}
      where id = any(${group.ids}) and status in ('unverified', 'under_review') returning id`;
    const n = closed.length;
    return `${group.name}: ${n} ${n === 1 ? "request" : "requests"} ${d.status === "actioned" ? "marked done" : "dismissed"}.`;
  });
}

export async function setRetentionHold(fd: FormData) {
  const d = z.object({ scanId: uuid, reviewId: uuid, hold: z.enum(["true", "false"]), reason: z.string().max(300).optional() })
    .parse({ scanId: s(fd, "scanId"), reviewId: s(fd, "reviewId"), hold: s(fd, "hold"), reason: s(fd, "reason") });
  await run(requireStaff, `/admin/reviews/${d.reviewId}`, async (tx) => {
    const hold = d.hold === "true";
    // Column privileges allow staff to change only the hold fields on a scan.
    await tx`update public.scans set retention_hold = ${hold}, retention_hold_reason = ${hold ? d.reason ?? "Investigation" : null} where id = ${d.scanId}`;
    return hold ? "Photos will be kept for the investigation." : "Hold lifted. Photos follow the normal retention policy.";
  });
}

// ---------------------------------------------------------------- verification rules (PRD §45) — admin only, versioned, immutable
export async function createRuleVersion(fd: FormData) {
  const raw = s(fd, "rules") ?? "";
  const notes = s(fd, "notes");
  let parsed: ReturnType<typeof RulesSchema.safeParse>;
  try { parsed = RulesSchema.safeParse(JSON.parse(raw)); } catch { redirect(`/admin/rules?error=${encodeURIComponent("Rules must be valid JSON.")}`); }
  if (!parsed.success) redirect(`/admin/rules?error=${encodeURIComponent(`Rules failed validation: ${parsed.error.issues[0]?.path.join(".")} ${parsed.error.issues[0]?.message}`)}`);
  const rules = parsed.data;
  await run(requireAdmin, "/admin/rules", async (tx, staff) => {
    await tx`insert into public.verification_rule_versions (version, rules, created_by, notes) values (${rules.version}, ${tx.json(rules as never)}, ${staff.userId}, ${notes ?? null})`;
    return `Rule version ${rules.version} created (not active yet).`;
  });
}

export async function activateRuleVersion(fd: FormData) {
  const id = uuid.parse(s(fd, "id"));
  await run(requireAdmin, "/admin/rules", async (tx) => {
    await tx`update public.verification_rule_versions set is_active = false where is_active and id <> ${id}`;
    await tx`update public.verification_rule_versions set is_active = true where id = ${id}`;
    return "Rule version activated. New scans use it; past scans keep the version they used.";
  });
}

export async function adminSignOut() {
  await auth().signOut();
  redirect("/admin/login");
}
