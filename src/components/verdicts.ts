/** PRD §59 user-facing verdict labels and tones, shared by result and history. */
export const VERDICT_LABEL: Record<string, { label: string; tone: "good" | "bad" | "review" | "neutral" }> = {
  verified_by_manufacturer: { label: "Verified by Manufacturer", tone: "good" },
  strong_match: { label: "Strong Match", tone: "good" },
  review_recommended: { label: "Review Recommended", tone: "review" },
  major_mismatch: { label: "Major Mismatch", tone: "bad" },
  unable_to_verify: { label: "Unable to Verify", tone: "neutral" }
};
export const capitalise = (s: string) => (s ? s[0]?.toUpperCase() + s.slice(1) : s);
