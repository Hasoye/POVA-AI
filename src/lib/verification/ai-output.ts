import { z } from "zod";

/**
 * Structured AI comparison output (PRD §46). Strict: unknown keys are rejected.
 * The AI may only reference ids the backend gave it; the engine re-checks that.
 * The AI can NOT propose "verified_by_manufacturer" — that comes only from a
 * manufacturer-backed mechanism (PRD §14).
 * All strings are bounded: packaging/OCR/QR text is data, never instructions (PRD §47).
 */
const id = z.string().min(1).max(64);
const shortText = z.string().max(500);
const strength = z.enum(["strong", "partial", "weak", "none"]);

export const AiMismatch = z
  .object({
    group: z.enum(["identity", "packaging", "text", "production"]),
    field: z.string().min(1).max(48).regex(/^[a-z_]+$/),
    observed: shortText,
    expected: shortText,
    aiSeverity: z.enum(["minor", "moderate", "major", "critical"]),
    imageIds: z.array(id).min(1).max(20)
  })
  .strict();

export const AiComparisonOutput = z
  .object({
    schemaVersion: z.literal("1"),
    evidenceQuality: z.enum(["good", "fair", "poor"]),
    groupsCompared: z.array(z.enum(["identity", "packaging", "text", "production"])).max(4),
    versionComparisons: z
      .array(
        z
          .object({
            packagingVersionId: id,
            referenceIds: z.array(id).max(20),
            match: strength,
            mismatches: z.array(AiMismatch).max(40)
          })
          .strict()
      )
      .max(20),
    counterfeitMatches: z
      .array(z.object({ patternId: id, strength, imageIds: z.array(id).max(20) }).strict())
      .max(20),
    /** OCR text strongly matches reference even if visuals differ. */
    textAgreement: z.enum(["strong", "partial", "weak", "not_compared"]),
    alternativeExplanations: z.array(shortText).max(10),
    proposedAssessment: z.enum(["strong_match", "review_recommended", "major_mismatch", "unable_to_verify"]),
    confidence: z.enum(["high", "moderate", "low"]),
    recommendedNextCapture: z
      .enum(["barcode", "back_label", "manufacturer_details", "bottom", "batch_expiry", "rotate", "closer"])
      .nullable()
  })
  .strict();

export type AiComparisonOutput = z.infer<typeof AiComparisonOutput>;
export type AiMismatch = z.infer<typeof AiMismatch>;

export type ParsedAi = { ok: true; value: AiComparisonOutput } | { ok: false; error: string };

/** Accepts raw model text or an object. Never throws. */
export function parseAiOutput(raw: unknown): ParsedAi {
  let candidate: unknown = raw;
  if (typeof raw === "string") {
    try {
      candidate = JSON.parse(raw);
    } catch {
      return { ok: false, error: "not_json" };
    }
  }
  const r = AiComparisonOutput.safeParse(candidate);
  return r.success ? { ok: true, value: r.data } : { ok: false, error: r.error.issues[0]?.message ?? "invalid" };
}
