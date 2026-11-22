import { z } from "zod";
import type { PatternStatus, ProductCategory, Severity, SourceType } from "./types";

/**
 * Versioned verification rules (PRD §45). Stored in `verification_rule_versions`;
 * this is the seed default. Every scan stores the rule version it used.
 * Critical behaviour lives here, not inside an AI prompt.
 */
export const RulesSchema = z.object({
  version: z.string().min(1),
  /** PRD §12 tiers. Lower = more trusted. Tiers above maxTrustedTier never count as genuine references. */
  sourceTrustTier: z.record(z.string(), z.number().int().min(1).max(9)),
  maxTrustedTier: z.number().int(),
  /** Tiers at or below this count as "strong" for confidence purposes. */
  strongTrustTier: z.number().int(),
  /** Only these reference statuses can be used for comparison. */
  usableReferenceStatuses: z.array(z.string()),
  /** PRD §19: only these pattern statuses materially influence a verdict. */
  verdictAffectingPatternStatuses: z.array(z.string()),
  /** Baseline severity per field (PRD §27). AI cannot raise a known field above this. */
  fieldSeverity: z.record(z.string(), z.enum(["minor", "moderate", "major", "critical"])),
  /** Severity ceiling for AI-reported fields not in fieldSeverity. */
  unknownFieldMaxSeverity: z.enum(["minor", "moderate", "major", "critical"]),
  majorCountForMismatch: z.number().int().min(1),
  moderateCountForReview: z.number().int().min(1),
  /** Checks that must be present for these categories; missing → Review Recommended. */
  requiredGroupsByCategory: z.record(z.string(), z.array(z.string())),
  highRiskCategories: z.array(z.string()),
  /** Minimum independent comparison groups for High confidence. */
  highConfidenceMinGroups: z.number().int().min(2)
});
export type Rules = z.infer<typeof RulesSchema>;

const tiers: Record<SourceType, number> = {
  manufacturer: 1,
  manufacturer_security: 2,
  internal_verified: 3,
  official_brand: 4,
  authorized_distributor: 5,
  product_database: 6,
  social_media: 7,
  user_submission: 8,
  other: 9
};

const fieldSeverity: Record<string, Severity> = {
  // identity
  brand: "critical",
  manufacturer: "critical",
  product_name: "major",
  variant: "major",
  net_content: "major",
  // packaging
  packaging_structure: "major",
  cap_container: "major",
  seal_security_mark: "major",
  layout: "moderate",
  image_position: "moderate",
  typography: "moderate",
  colors: "moderate",
  logo_position: "moderate",
  logo: "moderate",
  label_proportions: "moderate",
  // text
  ingredients: "major",
  manufacturer_address: "major",
  safety_text: "major",
  warnings: "major",
  instructions: "moderate",
  claims: "moderate",
  wording: "moderate",
  spelling: "moderate",
  // production
  batch_format: "moderate",
  expiry_format: "moderate",
  serial_format: "major",
  // never negative alone
  print_position: "minor",
  color_lighting: "minor",
  photography: "minor",
  print_tolerance: "minor",
  wear_damage: "minor"
};

const highRisk: ProductCategory[] = ["medicine"];
const affecting: PatternStatus[] = ["corroborated", "confirmed"];

export const DEFAULT_RULES: Rules = RulesSchema.parse({
  version: "2026.11.1",
  sourceTrustTier: tiers,
  maxTrustedTier: 6,
  strongTrustTier: 4,
  usableReferenceStatuses: ["verified"],
  verdictAffectingPatternStatuses: affecting,
  fieldSeverity,
  unknownFieldMaxSeverity: "moderate",
  majorCountForMismatch: 2,
  moderateCountForReview: 2,
  requiredGroupsByCategory: {
    medicine: ["identity", "packaging", "text", "production"]
  },
  highRiskCategories: highRisk,
  highConfidenceMinGroups: 3
});
