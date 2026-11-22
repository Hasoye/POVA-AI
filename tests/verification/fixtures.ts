import type { AiComparisonOutput } from "@/lib/verification/ai-output";
import type { VerificationInput } from "@/lib/verification/engine";
import { DEFAULT_RULES } from "@/lib/verification/rules";

export const V2025 = "pv-2025";
export const V2026 = "pv-2026";
export const REF_2025 = "ref-2025-internal";
export const REF_2026 = "ref-2026-mfr";

export function aiOutput(over: Partial<AiComparisonOutput> = {}): AiComparisonOutput {
  return {
    schemaVersion: "1",
    evidenceQuality: "good",
    groupsCompared: ["identity", "packaging", "text"],
    versionComparisons: [{ packagingVersionId: V2026, referenceIds: [REF_2026], match: "strong", mismatches: [] }],
    counterfeitMatches: [],
    textAgreement: "strong",
    alternativeExplanations: [],
    proposedAssessment: "strong_match",
    confidence: "high",
    recommendedNextCapture: null,
    ...over
  };
}

export function baseInput(over: Partial<VerificationInput> = {}, ai: AiComparisonOutput | null = aiOutput()): VerificationInput {
  return {
    rules: DEFAULT_RULES,
    modelVersion: "test-model",
    now: "2026-11-21T12:00:00.000Z",
    identification: { status: "identified", variantId: "var-250ml", category: "packaged_food", methods: ["barcode", "visual"] },
    images: [
      { id: "img-front", usable: true, issues: [] },
      { id: "img-back", usable: true, issues: [] }
    ],
    barcode: { status: "matches_expected" },
    manufacturerVerification: { status: "not_available" },
    packagingVersions: [
      { id: V2025, label: "2025 design", state: "previous_in_circulation", validFrom: "2025-01-01" },
      { id: V2026, label: "2026 design", state: "current", validFrom: "2026-03-01" }
    ],
    references: [
      { id: REF_2025, packagingVersionId: V2025, sourceType: "internal_verified", status: "verified" },
      { id: REF_2026, packagingVersionId: V2026, sourceType: "manufacturer", status: "verified" }
    ],
    patterns: [],
    ai: ai ? { ok: true, value: ai } : null,
    ...over
  };
}

export const mm = (field: string, aiSeverity: "minor" | "moderate" | "major" | "critical" = "moderate", group: "identity" | "packaging" | "text" | "production" = "packaging", imageIds = ["img-front"]) => ({
  group,
  field,
  observed: "observed",
  expected: "expected",
  aiSeverity,
  imageIds
});
