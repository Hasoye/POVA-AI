/**
 * Core verification types (PRD §25–§34).
 * The engine is deterministic: AI output is evidence, backend rules decide the verdict.
 */

export const VERDICTS = [
  "verified_by_manufacturer",
  "strong_match",
  "review_recommended",
  "major_mismatch",
  "unable_to_verify"
] as const;
export type Verdict = (typeof VERDICTS)[number];

export const CONFIDENCE = ["high", "moderate", "low"] as const;
export type Confidence = (typeof CONFIDENCE)[number];

export const SEVERITIES = ["minor", "moderate", "major", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const severityRank = (s: Severity): number => SEVERITIES.indexOf(s);

export type CheckGroup = "identity" | "packaging" | "text" | "production" | "manufacturer" | "counterfeit_intelligence";

/** PRD §12 trust hierarchy. Lower number = more trusted. */
export const SOURCE_TYPES = [
  "manufacturer",          // 1
  "manufacturer_security", // 2
  "internal_verified",     // 3
  "official_brand",        // 4
  "authorized_distributor",// 5
  "product_database",      // 6
  "social_media",          // 7
  "user_submission",       // 8
  "other"
] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

export type ReferenceStatus = "pending" | "reviewed" | "verified" | "rejected" | "archived";
export type PackagingVersionState = "current" | "previous_in_circulation" | "retired" | "pending_unknown";
export type PatternStatus = "reported" | "under_review" | "corroborated" | "confirmed" | "rejected";
export type MatchStrength = "strong" | "partial" | "weak" | "none";

export type ProductCategory = "packaged_food" | "cosmetics" | "personal_care" | "consumer_goods" | "medicine" | "other";

export interface PackagingVersionRef {
  id: string;
  label: string;
  state: PackagingVersionState;
  validFrom?: string | null;
  verifiedAt?: string | null;
  region?: string | null;
}

export interface GenuineReference {
  id: string;
  packagingVersionId: string;
  sourceType: SourceType;
  status: ReferenceStatus;
  verifiedAt?: string | null;
}

export interface CounterfeitPatternRef {
  id: string;
  status: PatternStatus;
  /** When the pattern was last confirmed/corroborated — used for freshness. */
  statusAt: string;
  /** Packaging version the pattern was observed against, if known. */
  observedAgainstVersionId?: string | null;
}

export type IdentificationStatus = "identified" | "ambiguous_variant" | "unsupported_product" | "not_identified";

export interface Identification {
  status: IdentificationStatus;
  variantId: string | null;
  category: ProductCategory | null;
  /** How identity was established. Barcode alone is identity, never authenticity. */
  methods: ("barcode" | "visual" | "text")[];
}

export type BarcodeResult =
  | { status: "matches_expected" }
  | { status: "belongs_to_other_product"; otherProduct: string }
  | { status: "unknown_barcode" }
  | { status: "not_captured" }
  | { status: "lookup_failed" };

/** Result of a manufacturer-controlled verification mechanism (PRD §14). Never produced by the AI. */
export type ManufacturerVerification =
  | { status: "verified"; method: string; identifier: string }
  | { status: "failed"; method: string; identifier: string; reason: string }
  | { status: "not_available" }
  | { status: "provider_error" };

export interface ScanImage {
  id: string;
  usable: boolean;
  issues: ("blur" | "motion_blur" | "poor_lighting" | "glare" | "too_far" | "out_of_frame" | "text_hidden")[];
}

export interface VerificationCheck {
  group: CheckGroup;
  status: "pass" | "warn" | "fail" | "not_checked";
  /** Plain-language summary for the primary result view (no AI jargon). */
  summary: string;
  details: string[];
}

export interface EvidenceConflict {
  kind:
    | "version_mismatch_explained"
    | "counterfeit_vs_legitimate"
    | "barcode_vs_packaging"
    | "visual_vs_text"
    | "trusted_sources_disagree"
    | "photo_details_disagree";
  description: string;
  resolution: "resolved" | "unresolved";
  resolvedBy?: string;
}

export interface DiscardedEvidence {
  item: string;
  reason:
    | "image_quality"
    | "legitimate_packaging_version"
    | "unknown_reference"
    | "untrusted_source"
    | "pattern_status_not_actionable"
    | "superseded_by_newer_legitimate_packaging"
    | "minor_difference";
}

export interface Finding {
  group: CheckGroup;
  field: string;
  severity: Severity;
  description: string;
  source: "ai" | "deterministic";
}

export type NextAction =
  | "add_photos"
  | "request_product_verification"
  | "verify_further_before_use"
  | "do_not_rely_until_verified"
  | "none";

export interface VerificationResult {
  verdict: Verdict;
  confidence: Confidence;
  checks: VerificationCheck[];
  userMessage: string;
  nextAction: NextAction;
  safetyNotice: string | null;
  review: { required: boolean; reasons: string[] };
  audit: {
    ruleVersion: string;
    modelVersion: string | null;
    timestamp: string;
    variantId: string | null;
    packagingVersionIds: string[];
    referencesUsed: string[];
    barcode: BarcodeResult["status"];
    manufacturerVerification: ManufacturerVerification["status"];
    counterfeitMatches: { patternId: string; status: PatternStatus; strength: MatchStrength; counted: boolean }[];
    aiProposedAssessment: Verdict | null;
    initialAssessment: Verdict;
    finalAssessment: Verdict;
    findings: Finding[];
    conflicts: EvidenceConflict[];
    discarded: DiscardedEvidence[];
    aiOutputValid: boolean;
    /** What the inspection collected and could not establish (absent on results stored before 2026-11-26). */
    inspection?: InspectionAudit;
    /** Internal: catalogue matching outcome and per-candidate reasons (staff/audit only). */
    identityMatch?: { status: string; plausible: string[]; candidates: { variantId: string; decision: string; score: number; reasons: string[] }[] };
  };
}

/** The physical inspection as it stood when verification started. Never evidence of authenticity by itself. */
export interface InspectionAudit {
  completion: "all_evidence" | "no_further_opportunities" | "budget" | null;
  summary: { detail: string; label: string; state: string; stateLabel: string }[];
  limitations: { code: string; text: string }[];
  positiveAllowed: boolean;
}
