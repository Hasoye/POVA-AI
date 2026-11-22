"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { validateImageUpload, MAX_UPLOAD_BYTES } from "@/lib/security/upload";
import { RulesSchema } from "@/lib/verification/rules";
import { adminErrorMessage, requireAdmin, requireStaff, type Staff } from "@/lib/server/admin";
import { auth } from "@/lib/server/auth";
import { asUser, type Tx } from "@/lib/server/db";
import { processImage } from "@/lib/server/image";
import { storage } from "@/lib/server/storage";

/**
 * Admin mutations (PRD §40). Next.js server actions are POST-only with an Origin check (CSRF).
 * Every write runs as the staff user: RLS decides admin-only vs reviewer, triggers enforce
 * integrity (no auto-trust, human-only pattern confirmation, immutable rules) and log the actor.
 */
type Guard = typeof requireStaff;
const s = (fd: FormData, k: string) => { const v = fd.get(k); return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined; };
const uuid = z.string().uuid();

async function run(guard: Guard, back: string, fn: (tx: Tx, staff: Staff) => Promise<string | undefined>): Promise<never> {
  const staff = await guard();
  let msg: string;
  try {
    msg = (await asUser(staff.userId, (tx) => fn(tx, staff))) ?? "Saved.";
  } catch (e) {
    if (e instanceof z.ZodError) msg = `Invalid input: ${e.issues[0]?.path.join(".")} ${e.issues[0]?.message}`;
    else msg = adminErrorMessage(e);
    redirect(`${back}${back.includes("?") ? "&" : "?"}error=${encodeURIComponent(msg)}`);
  }
  revalidatePath("/admin", "layout");
  redirect(`${back}${back.includes("?") ? "&" : "?"}ok=${encodeURIComponent(msg)}`);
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

export async function setVariantSupported(fd: FormData) {
  const id = uuid.parse(s(fd, "id"));
  const supported = s(fd, "supported") === "true";
  await run(requireAdmin, `/admin/variants/${id}`, async (tx) => {
    await tx`update public.product_variants set is_supported = ${supported} where id = ${id}`;
    return supported ? "Variant is now supported for scanning." : "Variant is no longer supported.";
  });
}

const VERSION_STATE = z.enum(["current", "previous_in_circulation", "retired", "pending_unknown"]);
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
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
const SOURCE = z.enum(["manufacturer", "manufacturer_security", "internal_verified", "official_brand", "authorized_distributor", "product_database", "social_media", "user_submission", "other"]);
export async function createReference(fd: FormData) {
  const d = z.object({
    variantId: uuid, packagingVersionId: uuid, sourceType: SOURCE, sourceName: z.string().min(2).max(160), sourceUrl: z.string().url().optional(),
    acquisitionMethod: z.string().max(300).optional(), acquiredAt: DATE.optional(), region: z.string().max(60).optional(), notes: z.string().max(2000).optional()
  }).parse({ variantId: s(fd, "variantId"), packagingVersionId: s(fd, "packagingVersionId"), sourceType: s(fd, "sourceType"), sourceName: s(fd, "sourceName"), sourceUrl: s(fd, "sourceUrl"), acquisitionMethod: s(fd, "acquisitionMethod"), acquiredAt: s(fd, "acquiredAt"), region: s(fd, "region"), notes: s(fd, "notes") });
  const files = fd.getAll("images").filter((f): f is File => f instanceof File && f.size > 0).slice(0, 6);
  const images: Uint8Array[] = [];
  for (const f of files) {
    const b = new Uint8Array(await f.arrayBuffer());
    if (f.size > MAX_UPLOAD_BYTES || !validateImageUpload(b).ok) redirect(`/admin/variants/${d.variantId}?error=${encodeURIComponent("Images must be JPEG, PNG or WebP under 10 MB.")}`);
    images.push(b);
  }
  await run(requireStaff, `/admin/variants/${d.variantId}`, async (tx, staff) => {
    const [src] = await tx<{ id: string }[]>`insert into public.reference_sources (source_type, name, url, country_region, notes)
      values (${d.sourceType}, ${d.sourceName}, ${d.sourceUrl ?? null}, ${d.region ?? null}, ${null}) returning id`;
    const [ref] = await tx<{ id: string }[]>`insert into public.genuine_references (packaging_version_id, source_id, status, acquisition_method, acquired_at, country_region, uploaded_by, notes)
      values (${d.packagingVersionId}, ${src?.id ?? null}, 'pending', ${d.acquisitionMethod ?? null}, ${d.acquiredAt ?? null}, ${d.region ?? null}, ${staff.userId}, ${d.notes ?? null}) returning id`;
    if (!ref) throw new Error("insert failed");
    for (const [i, b] of images.entries()) {
      const processed = await processImage(b);
      const p = `${ref.id}/${randomUUID()}.jpg`;
      await storage().put("reference-assets", p, processed.bytes, "image/jpeg");
      await tx`insert into public.reference_assets (reference_id, storage_path, view, mime_type, bytes) values (${ref.id}, ${p}, ${i === 0 ? "front" : "detail"}, 'image/jpeg', ${processed.bytes.length})`;
    }
    return "Reference added as Pending. A reviewer must verify it before it is used.";
  });
}

export async function reviewReference(fd: FormData) {
  const d = z.object({ id: uuid, back: z.string().startsWith("/admin"), to: z.enum(["reviewed", "verified", "rejected", "archived"]), method: z.string().max(300).optional() })
    .parse({ id: s(fd, "id"), back: s(fd, "back"), to: s(fd, "to"), method: s(fd, "method") });
  await run(requireStaff, d.back, async (tx, staff) => {
    if (d.to === "verified") {
      if (!d.method) throw new Error("ERROR: a verification method is required to verify a reference");
      await tx`update public.genuine_references set status = 'verified', verified_by = ${staff.userId}, verification_method = ${d.method} where id = ${d.id}`;
    } else {
      await tx`update public.genuine_references set status = ${d.to} where id = ${d.id}`;
    }
    return `Reference marked ${d.to}.`;
  });
}

// ---------------------------------------------------------------- Counterfeit Intelligence (PRD §18–§20, §44)
export async function createPattern(fd: FormData) {
  const d = z.object({ variantId: uuid, versionId: uuid.optional(), title: z.string().min(3).max(160), description: z.string().min(3).max(2000), sourceUrl: z.string().url().optional(), platform: z.string().max(60).optional(), originalSourceId: uuid.optional() })
    .parse({ variantId: s(fd, "variantId"), versionId: s(fd, "versionId"), title: s(fd, "title"), description: s(fd, "description"), sourceUrl: s(fd, "sourceUrl"), platform: s(fd, "platform"), originalSourceId: s(fd, "originalSourceId") });
  await run(requireStaff, "/admin/intelligence", async (tx, staff) => {
    const [p] = await tx<{ id: string }[]>`insert into public.counterfeit_patterns (variant_id, observed_against_version_id, title, description, created_by)
      values (${d.variantId}, ${d.versionId ?? null}, ${d.title}, ${d.description}, ${staff.userId}) returning id`;
    if (d.sourceUrl && p) {
      const [src] = await tx<{ id: string }[]>`insert into public.public_intelligence_sources (platform, url, original_source_id) values (${d.platform ?? "web"}, ${d.sourceUrl}, ${d.originalSourceId ?? null}) returning id`;
      await tx`insert into public.counterfeit_reports (pattern_id, public_source_id, summary) values (${p.id}, ${src?.id ?? null}, ${d.originalSourceId ? "Repost of an existing source (not independent evidence)" : "Public signal"})`;
    }
    return "Pattern recorded as Reported. It cannot affect verdicts until a reviewer corroborates or confirms it.";
  });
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
      values (${c.variant_id}, ${`Emerging pattern: ${c.signature}`}, ${`Seen in ${c.scan_count} user scans. Promoted from an anomaly cluster for investigation.`}, 'under_review', ${staff.userId}, ${staff.userId}) returning id`;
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
