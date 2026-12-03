/**
 * Admin presentation layer: human-readable labels, statuses and activity descriptions for stored values.
 * Pure functions only — nothing here changes stored values, verification semantics or permissions.
 */
import { REFERENCE_VIEWS, REQUIRED_VIEWS, viewLabel } from "@/lib/references/intake";

export type Tone = "good" | "warn" | "bad" | "info" | "neutral";

const titleCase = (s: string) => s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

export const CATEGORY_LABEL: Record<string, string> = {
  packaged_food: "Packaged food", cosmetics: "Cosmetics", personal_care: "Personal care", consumer_goods: "Consumer goods", medicine: "Medicine", other: "Other"
};
export const PACKAGING_LABEL: Record<string, string> = {
  sachet_pouch: "Sachet / pouch", box_carton: "Box / carton", bottle: "Bottle", jar: "Jar", can: "Can", tube: "Tube", blister_flat: "Blister / flat pack", other_unknown: "Other / not sure"
};
export const SOURCE_LABEL: Record<string, string> = {
  manufacturer: "Manufacturer", manufacturer_security: "Manufacturer security evidence", internal_verified: "Internally verified",
  official_brand: "Official brand channel", authorized_distributor: "Authorised distributor", product_database: "Product database",
  social_media: "Social media", user_submission: "User submission", other: "Other"
};
/** Source types the database counts as trusted (public.source_trust_levels.counts_as_trusted). Only these can be verified. */
export const TRUSTED_SOURCES = ["manufacturer", "manufacturer_security", "internal_verified", "official_brand", "authorized_distributor", "product_database"] as const;
export const isTrustedSource = (t: string | null | undefined) => (TRUSTED_SOURCES as readonly string[]).includes(t ?? "");
/** Name stored for a reference saved without a source. */
export const SOURCE_NOT_RECORDED = "Not recorded";
/** "Shoprite Lekki · Internally verified", or just "Not recorded" for a reference saved without a source. */
export const sourceText = (name: string, type: string) =>
  name === SOURCE_NOT_RECORDED && type === "other" ? SOURCE_NOT_RECORDED : `${name} · ${label(SOURCE_LABEL, type)}`;
export const VERSION_STATE_LABEL: Record<string, string> = {
  current: "Current", previous_in_circulation: "Previous, still in circulation", retired: "Retired", pending_unknown: "Not yet confirmed"
};
export const VERDICT_LABEL: Record<string, { label: string; tone: Tone }> = {
  verified_by_manufacturer: { label: "Verified by Manufacturer", tone: "good" },
  strong_match: { label: "Strong Match", tone: "good" },
  review_recommended: { label: "Review Recommended", tone: "warn" },
  major_mismatch: { label: "Major Mismatch", tone: "bad" },
  unable_to_verify: { label: "Unable to Verify", tone: "neutral" }
};
export const CONFIDENCE_LABEL: Record<string, string> = { high: "High confidence", moderate: "Moderate confidence", low: "Low confidence" };

export const REFERENCE_STATUS: Record<string, { label: string; tone: Tone }> = {
  pending: { label: "Awaiting approval", tone: "warn" }, reviewed: { label: "Checked, awaiting approval", tone: "warn" },
  verified: { label: "Trusted reference", tone: "good" }, rejected: { label: "Rejected", tone: "bad" }, archived: { label: "Archived", tone: "neutral" }
};
/** Pattern lifecycle (stored values unchanged). Only Corroborated/Confirmed can inform verdicts; neither stage alone decides one. */
export const PATTERN_STATUS: Record<string, { label: string; tone: Tone; meaning: string }> = {
  reported: { label: "Reported", tone: "neutral", meaning: "Unverified claim — not used against products." },
  under_review: { label: "Under review", tone: "warn", meaning: "Being investigated — not used against products." },
  corroborated: { label: "Corroborated", tone: "info", meaning: "Independent evidence — may inform verification." },
  confirmed: { label: "Confirmed", tone: "bad", meaning: "Investigated and confirmed — informs verification." },
  rejected: { label: "Rejected", tone: "neutral", meaning: "Investigated and rejected — never used." }
};
export const CLUSTER_STATUS: Record<string, { label: string; tone: Tone }> = {
  pending_review: { label: "Needs investigation", tone: "warn" }, promoted: { label: "Promoted to pattern", tone: "info" }, dismissed: { label: "Dismissed", tone: "neutral" }
};
export const REVIEW_STATUS: Record<string, { label: string; tone: Tone }> = {
  open: { label: "Needs review", tone: "warn" }, in_progress: { label: "In progress", tone: "info" }, closed: { label: "Closed", tone: "neutral" }
};
export const REQUEST_STATUS: Record<string, { label: string; tone: Tone }> = {
  unverified: { label: "New", tone: "warn" }, under_review: { label: "Being sourced", tone: "info" }, actioned: { label: "Done", tone: "good" }, dismissed: { label: "Dismissed", tone: "neutral" }
};
export const REVIEW_SUBJECT: Record<string, string> = {
  scan: "Scan needing review", user_report: "Customer report", anomaly_cluster: "Repeated scan anomaly",
  genuine_reference: "Reference", counterfeit_pattern: "Counterfeit pattern", public_source: "Public source"
};

export const label = (map: Record<string, string>, v: string | null | undefined) => (v ? (map[v] ?? titleCase(v)) : "—");
export function status(map: Record<string, { label: string; tone: Tone }>, v: string | null | undefined): { label: string; tone: Tone } {
  return (v && map[v]) || { label: v ? titleCase(v) : "—", tone: "neutral" };
}

// ---------------------------------------------------------------- reference completeness
export interface Completeness { captured: number; total: number; missingRequired: string[]; complete: boolean }
/** Photo completeness against the structured views (legacy "detail" photos don't count towards a view). */
export function referenceCompleteness(views: (string | null)[]): Completeness {
  const have = new Set(views.filter((v): v is string => !!v));
  const known = REFERENCE_VIEWS.filter((v) => have.has(v.view));
  const missingRequired = REQUIRED_VIEWS.filter((v) => !have.has(v)).map((v) => viewLabel(v));
  return { captured: known.length, total: REFERENCE_VIEWS.length, missingRequired, complete: missingRequired.length === 0 };
}

// ---------------------------------------------------------------- product readiness
export interface ProductCounts { isSupported: boolean; versions: number; trustedRefs: number; openRefs: number; incompleteOpenRefs: number }
/** One clear scan-readiness label per product variant (presentation of existing data; nothing is changed). */
export function productReadiness(c: ProductCounts): { label: string; tone: Tone; hint: string } {
  if (c.versions === 0) return { label: "Missing packaging", tone: "warn", hint: "Add the packaging this product is sold in." };
  if (c.trustedRefs === 0) {
    if (c.incompleteOpenRefs > 0) return { label: "Reference incomplete", tone: "warn", hint: "Required photos are missing." };
    if (c.openRefs > 0) return { label: "Awaiting approval", tone: "warn", hint: "Check the photos and verify the reference." };
    return { label: "Missing reference", tone: "warn", hint: "Add genuine packaging photos." };
  }
  if (!c.isSupported) return { label: "Scanning not enabled", tone: "neutral", hint: "Trusted — enable scanning when ready." };
  return { label: "Ready for scanning", tone: "good", hint: "Customers can verify this product." };
}

// ---------------------------------------------------------------- simple product form → catalogue model
const SIZE_RE = /(\d+(?:[.,]\d+)?\s?(?:ml|cl|l|ltr|litres?|liters?|g|kg|mg|mcg|oz|fl\s?oz|tablets?|caplets?|capsules?|sachets?|pcs|pieces|pack|count|ct))\s*$/i;

/** Suggests brand (first word) and size (trailing quantity) from a full product name as printed on the pack. */
export function suggestFromProductName(full: string): { brand: string; size: string } {
  const t = full.trim().replace(/\s+/g, " ");
  const size = t.match(SIZE_RE)?.[1]?.trim() ?? "";
  const brand = t.split(" ")[0] ?? "";
  return { brand: size && t === size ? "" : brand, size };
}

/**
 * The catalogue stores brand, product name and size separately (scan identification matches each exactly).
 * From the full name the operator types, the product name is what remains after the brand prefix and the size suffix.
 */
export function productNameParts(full: string, brand: string, size: string): { brand: string; name: string; size: string } {
  const b = brand.trim().replace(/\s+/g, " ");
  const z = size.trim().replace(/\s+/g, " ");
  let name = full.trim().replace(/\s+/g, " ");
  if (z && name.toLowerCase().endsWith(z.toLowerCase())) name = name.slice(0, name.length - z.length).trim();
  if (b && name.toLowerCase().startsWith(`${b.toLowerCase()} `)) name = name.slice(b.length).trim();
  name = name.replace(/[\s·,–-]+$/u, "").trim();
  return { brand: b, name: name || full.trim(), size: z };
}

// ---------------------------------------------------------------- product requests
export type RequestCoverage =
  | { state: "not_in_products"; label: string; tone: Tone; action: "add_product" }
  | { state: "no_reference"; label: string; tone: Tone; action: "create_reference" }
  | { state: "not_enabled"; label: string; tone: Tone; action: "open_product" }
  | { state: "supported"; label: string; tone: Tone; action: "open_product" };
export function requestCoverage(match: { isSupported: boolean; trustedRefs: number } | null): RequestCoverage {
  if (!match) return { state: "not_in_products", label: "Not supported", tone: "warn", action: "add_product" };
  if (match.trustedRefs === 0) return { state: "no_reference", label: "Product exists · No trusted reference", tone: "warn", action: "create_reference" };
  if (!match.isSupported) return { state: "not_enabled", label: "Trusted reference · Scanning not enabled", tone: "info", action: "open_product" };
  return { state: "supported", label: "Supported", tone: "good", action: "open_product" };
}
/** Normalises a requested product name for grouping (case, spacing, punctuation). */
export const requestKey = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// ---------------------------------------------------------------- dates / greeting
const TZ = "Africa/Lagos";
export function greeting(now: Date = new Date()): string {
  const h = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: TZ }).format(now));
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}
export function day(d: Date | string | null | undefined): string {
  return d ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: TZ }).format(new Date(d)) : "—";
}
export function dayTime(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const date = new Date(d);
  return `${new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: TZ }).format(date)} · ${new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: TZ }).format(date)}`;
}
/** "today", "yesterday", or a short date. */
export function relativeDay(d: Date | string | null | undefined, now: Date = new Date()): string {
  if (!d) return "—";
  const f = (x: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(x);
  const target = f(new Date(d));
  if (target === f(now)) return "today";
  if (target === f(new Date(now.getTime() - 86_400_000))) return "yesterday";
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: TZ }).format(new Date(d));
}

// ---------------------------------------------------------------- activity log
const NOUN: Record<string, string> = {
  manufacturers: "Manufacturer", products: "Product", product_variants: "Product variant", packaging_versions: "Packaging version",
  product_identifiers: "Product identifier", expected_features: "Expected product feature", reference_sources: "Reference source",
  genuine_references: "Trusted reference", reference_feature_values: "Reference feature", reference_provenance_assets: "Proof of purchase",
  counterfeit_patterns: "Counterfeit pattern", counterfeit_pattern_features: "Pattern evidence note", emerging_anomaly_clusters: "Scan anomaly",
  user_roles: "Staff role", manufacturer_members: "Manufacturer membership", verification_rule_versions: "Verification rule version",
  source_trust_levels: "Source trust level", system_config: "System setting", admin_reviews: "Review", review_decisions: "Review decision",
  ai_pricing_versions: "AI rate card", finance_assumption_versions: "Financial assumptions version", ai_billed_amounts: "Confirmed AI bill"
};
export interface AuditRow {
  action: string; object_type: string; actor: string | null; actor_role: string;
  before_state: Record<string, unknown> | null; after_state: Record<string, unknown> | null;
}
export interface AuditLookups { products: Map<string, string>; variants: Map<string, string>; versions: Map<string, string> }
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);

/** Readable "what happened" + "to what" for one audit row. The raw row stays available as technical detail. */
export function describeActivity(r: AuditRow, look: AuditLookups): { title: string; subject: string | null } {
  const noun = NOUN[r.object_type] ?? titleCase(r.object_type);
  const after = r.after_state ?? {};
  const before = r.before_state ?? {};
  const s = { ...before, ...after };
  let title = r.action === "insert" ? `${noun} added` : r.action === "delete" ? `${noun} removed` : `${noun} updated`;
  if (r.object_type === "verification_rule_versions" && r.action === "insert") title = "Verification rule version created";
  if (r.action === "update" && before.status !== after.status && str(after.status)) {
    const to = String(after.status);
    if (r.object_type === "genuine_references") title = to === "verified" ? "Trusted reference verified" : `Trusted reference marked ${status(REFERENCE_STATUS, to).label.toLowerCase()}`;
    else if (r.object_type === "counterfeit_patterns") title = `Counterfeit pattern marked ${status(PATTERN_STATUS, to).label.toLowerCase()}`;
    else if (r.object_type === "emerging_anomaly_clusters") title = to === "promoted" ? "Scan anomaly promoted to a pattern" : to === "dismissed" ? "Scan anomaly dismissed" : title;
    else if (r.object_type === "admin_reviews") title = to === "closed" ? "Review closed" : title;
  }
  if (r.object_type === "admin_reviews" && r.action === "insert") title = "Queued for human review";
  if (r.object_type === "review_decisions" && r.action === "insert") title = "Review decision recorded";
  if (r.object_type === "verification_rule_versions" && r.action === "update" && after.is_active !== before.is_active) {
    title = after.is_active ? "Verification rule version activated" : "Verification rule version deactivated";
  }
  if (r.object_type === "product_variants" && r.action === "update" && after.is_supported !== before.is_supported) {
    title = after.is_supported ? "Scanning enabled for product" : "Scanning disabled for product";
  }
  if (r.object_type === "manufacturers" && r.action === "update" && after.is_verified !== before.is_verified) {
    title = after.is_verified ? "Manufacturer marked verified" : "Manufacturer verification removed";
  }

  let subject: string | null = null;
  switch (r.object_type) {
    case "manufacturers": subject = str(s.name); break;
    case "products": subject = [str(s.brand), str(s.name)].filter(Boolean).join(" ") || null; break;
    case "product_variants": {
      const product = look.products.get(String(s.product_id ?? "")) ?? null;
      subject = [product, [str(s.name), str(s.net_content)].filter(Boolean).join(" · ")].filter(Boolean).join(" · ") || null;
      break;
    }
    case "packaging_versions": subject = [look.variants.get(String(s.variant_id ?? "")), str(s.label)].filter(Boolean).join(" · ") || null; break;
    case "product_identifiers": case "expected_features": subject = [look.variants.get(String(s.variant_id ?? "")), str(s.value) ?? str(s.feature_key)].filter(Boolean).join(" · ") || null; break;
    case "genuine_references": subject = [look.versions.get(String(s.packaging_version_id ?? "")), str(s.batch_lot) ? `batch ${String(s.batch_lot)}` : null].filter(Boolean).join(" · ") || null; break;
    case "reference_sources": subject = [str(s.name), s.source_type ? label(SOURCE_LABEL, String(s.source_type)) : null].filter(Boolean).join(" · ") || null; break;
    case "counterfeit_patterns": subject = str(s.title); break;
    case "emerging_anomaly_clusters": subject = str(s.signature); break;
    case "verification_rule_versions": subject = str(s.version); break;
    case "system_config": subject = str(s.key); break;
    case "user_roles": subject = str(s.role) ? titleCase(String(s.role)) : null; break;
    case "admin_reviews": subject = s.subject_type ? label(REVIEW_SUBJECT, String(s.subject_type)) : null; break;
    case "review_decisions": subject = str(s.decision) ? titleCase(String(s.decision)) : null; break;
    default: subject = null;
  }
  return { title, subject };
}
export function actorLabel(actor: string | null, names: Map<string, string>, role: string): string {
  if (!actor) return "System";
  return names.get(actor) ?? (role === "admin" ? "Admin" : role === "reviewer" ? "Reviewer" : "Staff member");
}

// ---------------------------------------------------------------- overview date range
export type RangeKey = "daily" | "weekly" | "monthly" | "custom";
export const RANGE_OPTIONS: { key: RangeKey; label: string }[] = [
  { key: "daily", label: "Daily" }, { key: "weekly", label: "Weekly" }, { key: "monthly", label: "Monthly" }, { key: "custom", label: "Custom" }
];
export const DEFAULT_RANGE: RangeKey = "weekly";
const MAX_CUSTOM_DAYS = 366;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Lagos calendar date (YYYY-MM-DD) of an instant. */
const lagosDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(d);
/** Start of a Lagos calendar day as an instant. Africa/Lagos is UTC+01:00 all year (no daylight saving). */
const lagosMidnight = (isoDay: string) => new Date(`${isoDay}T00:00:00+01:00`);
const addDays = (isoDay: string, n: number) => lagosDay(new Date(lagosMidnight(isoDay).getTime() + n * 86_400_000 + 3_600_000));

export interface OverviewRange {
  key: RangeKey;
  /** Inclusive start / exclusive end instants used in queries. */
  start: Date; end: Date;
  /** Inclusive Lagos calendar days, for the date inputs and the label. */
  from: string; to: string;
  label: string;
  error: string | null;
}

/**
 * Overview time range. Daily = today; Weekly = the last 7 days; Monthly = the last 30 days (all including today, Lagos time);
 * Custom = an inclusive from/to pair of days. An invalid custom range falls back to Weekly with an error to show.
 */
export function overviewRange(params: { range?: string; from?: string; to?: string }, now: Date = new Date()): OverviewRange {
  const today = lagosDay(now);
  const build = (key: RangeKey, from: string, to: string, error: string | null = null): OverviewRange => {
    const fmt = (d: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: TZ }).format(lagosMidnight(d));
    return { key, start: lagosMidnight(from), end: lagosMidnight(addDays(to, 1)), from, to, label: from === to ? fmt(from) : `${fmt(from)} – ${fmt(to)}`, error };
  };
  const key = (RANGE_OPTIONS.some((o) => o.key === params.range) ? params.range : DEFAULT_RANGE) as RangeKey;
  if (key === "daily") return build("daily", today, today);
  if (key === "monthly") return build("monthly", addDays(today, -29), today);
  if (key === "custom") {
    const { from, to } = params;
    const fallback = (msg: string) => ({ ...build("weekly", addDays(today, -6), today, msg), key: "custom" as const, from: from && ISO_DAY.test(from) ? from : addDays(today, -6), to: to && ISO_DAY.test(to) ? to : today });
    if (!from || !to) return { ...fallback("Choose a start and end date."), error: from || to ? "Choose a start and end date." : null };
    if (!ISO_DAY.test(from) || !ISO_DAY.test(to) || Number.isNaN(lagosMidnight(from).getTime()) || Number.isNaN(lagosMidnight(to).getTime())) return fallback("Enter valid dates.");
    if (from > to) return fallback("The start date must be on or before the end date.");
    if (from > today) return fallback("The start date can't be in the future.");
    if ((lagosMidnight(to).getTime() - lagosMidnight(from).getTime()) / 86_400_000 + 1 > MAX_CUSTOM_DAYS) return fallback(`Choose a range of ${MAX_CUSTOM_DAYS} days or fewer.`);
    return build("custom", from, to);
  }
  return build("weekly", addDays(today, -6), today);
}

// ---------------------------------------------------------------- intelligence
/** Plain names for the packaging fields the AI comparison reports (cluster signatures are `group:field`). */
const FIELD_NAME: Record<string, string> = {
  brand: "Brand name", manufacturer: "Manufacturer details", product_name: "Product name", variant: "Variant name", net_content: "Size",
  packaging_structure: "Pack shape", cap_container: "Cap or container", seal_security_mark: "Seal or security mark", layout: "Label layout",
  image_position: "Image position", typography: "Lettering", colors: "Colours", logo_position: "Logo position", logo: "Logo",
  label_proportions: "Label proportions", ingredients: "Ingredients text", manufacturer_address: "Manufacturer address", safety_text: "Safety text",
  warnings: "Warnings", instructions: "Instructions", claims: "Claims", wording: "Wording", spelling: "Spelling", batch_format: "Batch number format",
  expiry_format: "Expiry date format", serial_format: "Serial number format", print_position: "Print position", color_lighting: "Colour",
  photography: "Photo", print_tolerance: "Print quality", wear_damage: "Wear or damage"
};
/** "packaging:logo_position" → "Logo position repeatedly different". */
export function anomalyTitle(signature: string): string {
  const field = signature.includes(":") ? signature.slice(signature.indexOf(":") + 1) : signature;
  const name = FIELD_NAME[field] ?? titleCase(field || "Packaging detail");
  return `${name} repeatedly different`;
}

/** Pattern titles promoted before plain naming ("Emerging pattern: packaging:logo_position") are shown in plain words. */
export function patternTitle(title: string): string {
  const m = /^Emerging pattern: (\S+:\S+)$/.exec(title);
  return m?.[1] ? anomalyTitle(m[1]) : title;
}

/** How staff learned about counterfeit evidence recorded by hand (stored as a pattern feature; no schema change). */
export const EVIDENCE_SOURCES = [
  { key: "physical_sample", label: "Physical sample", online: false },
  { key: "manufacturer", label: "Manufacturer", online: true },
  { key: "authorized_distributor", label: "Authorised distributor", online: true },
  { key: "official_report", label: "Official / public report", online: true },
  { key: "customer_report", label: "Customer report", online: false },
  { key: "social_media", label: "Social media", online: true },
  { key: "other", label: "Other", online: true }
] as const;
export type EvidenceSource = (typeof EVIDENCE_SOURCES)[number]["key"];
export const evidenceSourceLabel = (k: string) => EVIDENCE_SOURCES.find((s) => s.key === k)?.label ?? titleCase(k);

export interface PatternEvidence { clusterScans: number; clusterUsers: number; customerReports: number; publicSources: number; reposts: number; manualSources: string[]; photos: number }
/** One short evidence line, e.g. "9 scans (6 users) + Physical sample". Reposts are shown but never counted as independent sources. */
export function evidenceSummary(e: PatternEvidence): string {
  const parts: string[] = [];
  if (e.clusterScans) parts.push(`${e.clusterScans} ${e.clusterScans === 1 ? "scan" : "scans"} (${e.clusterUsers} ${e.clusterUsers === 1 ? "user" : "users"})`);
  if (e.customerReports) parts.push(`${e.customerReports} customer ${e.customerReports === 1 ? "report" : "reports"}`);
  for (const s of [...new Set(e.manualSources)]) parts.push(evidenceSourceLabel(s));
  const originals = e.publicSources - e.reposts;
  if (originals > 0) parts.push(`${originals} online ${originals === 1 ? "source" : "sources"}`);
  if (e.reposts) parts.push(`${e.reposts} ${e.reposts === 1 ? "repost" : "reposts"} (not independent)`);
  if (e.photos) parts.push(`${e.photos} ${e.photos === 1 ? "photo" : "photos"}`);
  return parts.length ? parts.join(" + ") : "Staff note";
}
