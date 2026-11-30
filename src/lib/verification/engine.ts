import type { AiComparisonOutput, ParsedAi } from "./ai-output";
import type { Rules } from "./rules";
import {
  severityRank,
  type BarcodeResult,
  type CheckGroup,
  type Confidence,
  type CounterfeitPatternRef,
  type DiscardedEvidence,
  type EvidenceConflict,
  type Finding,
  type GenuineReference,
  type Identification,
  type ManufacturerVerification,
  type MatchStrength,
  type NextAction,
  type PackagingVersionRef,
  type ScanImage,
  type Severity,
  type VerificationCheck,
  type VerificationResult,
  type InspectionAudit,
  type Verdict
} from "./types";


/** A barcode was attempted from the photos but couldn't be read. It supports identification; it never proves authenticity. */
export const BARCODE_NOT_AVAILABLE = "Barcode — Not available";
export const BARCODE_NOT_AVAILABLE_DETAIL = "We couldn't read a barcode from the provided photos.";

/**
 * Deterministic verification engine (PRD §25–§36).
 * Inputs are evidence; rules decide. Conflicts are resolved, never averaged.
 */
export interface VerificationInput {
  rules: Rules;
  modelVersion: string | null;
  now: string;
  identification: Identification;
  images: ScanImage[];
  barcode: BarcodeResult;
  manufacturerVerification: ManufacturerVerification;
  packagingVersions: PackagingVersionRef[];
  references: GenuineReference[];
  patterns: CounterfeitPatternRef[];
  /** null when no AI comparison ran (e.g. barcode-only input). */
  ai: ParsedAi | null;
  /**
   * The physical inspection (optional for older callers). positiveAllowed=false (a required detail or face could not
   * be established) caps the outcome at "review recommended"; conflictingDetails (the photos disagree on the
   * product's details and no barcode settled it) is an unresolved conflict. Missing evidence is never a finding.
   */
  inspection?: InspectionAudit & { conflictingDetails?: boolean };
}

type Comparison = AiComparisonOutput["versionComparisons"][number];

const STRENGTH_RANK: Record<MatchStrength, number> = { strong: 3, partial: 2, weak: 1, none: 0 };
const ACCEPTED_STATES = new Set(["current", "previous_in_circulation"]);
const VERDICT_STEP: Partial<Record<Verdict, number>> = { strong_match: 0, review_recommended: 1, major_mismatch: 2 };

export const USER_MESSAGES: Record<Verdict, string> = {
  verified_by_manufacturer: "The manufacturer's own verification confirmed this product.",
  strong_match: "No major concerns were found against the trusted references available.",
  review_recommended: "More verification is recommended before relying on the product.",
  major_mismatch:
    "Important details don't match trusted references. Don't rely on, buy or use this product until it's independently verified.",
  unable_to_verify:
    "There is not enough reliable evidence to make an assessment. This does not mean the product is fake."
};

const INSPECTION_FLOOR = "Inspection incomplete";
export const LIMITED_MESSAGE =
  "No differences were found in what we could inspect, but some details couldn't be established, so this result can't confirm the product.";

const HIGH_RISK_NOTICE =
  "A visual check alone can't confirm this product is safe to use. Confirm with a pharmacist, the manufacturer or another trusted source.";

export function verify(input: VerificationInput): VerificationResult {
  const { rules, identification } = input;
  const ctx = new Ctx(input);

  // 1. Identity first: the exact variant must be known before any comparison (PRD §11).
  if (identification.status !== "identified" || !identification.variantId) {
    const unsupported = identification.status === "unsupported_product";
    return ctx.finish("unable_to_verify", {
      message: unsupported
        ? "We don't have trusted references for this product yet. " + USER_MESSAGES.unable_to_verify
        : identification.status === "ambiguous_variant"
          ? "We couldn't confirm the exact variant or size. " + USER_MESSAGES.unable_to_verify
          : USER_MESSAGES.unable_to_verify,
      nextAction: unsupported ? "request_product_verification" : "add_photos"
    });
  }

  // 2. Scan quality: poor images are never a mismatch (PRD §9).
  const usable = input.images.filter((i) => i.usable);
  if (usable.length === 0) {
    const barcodeOnly = input.images.length === 0 && identification.methods.includes("barcode");
    return ctx.finish("unable_to_verify", {
      message: barcodeOnly
        ? "Product identified. Add product photos to continue verification."
        : "The photos weren't clear enough to check. " + USER_MESSAGES.unable_to_verify,
      nextAction: "add_photos"
    });
  }

  // 3. Trusted genuine references only (PRD §12, §43). Untrusted never count.
  const versionById = new Map(input.packagingVersions.map((v) => [v.id, v]));
  const trustedRefs = input.references.filter((r) => {
    const ok =
      rules.usableReferenceStatuses.includes(r.status) &&
      tierOf(rules, r.sourceType) <= rules.maxTrustedTier &&
      versionById.has(r.packagingVersionId);
    if (!ok) ctx.discard(`reference:${r.id}`, "untrusted_source");
    return ok;
  });
  if (trustedRefs.length === 0) {
    return ctx.finish("unable_to_verify", {
      message: "We don't have trusted references for this product yet. " + USER_MESSAGES.unable_to_verify,
      nextAction: "request_product_verification"
    });
  }
  const trustedRefIds = new Set(trustedRefs.map((r) => r.id));

  // 4. AI output must be valid structured output (PRD §46). Malformed never yields a verdict.
  if (!input.ai || !input.ai.ok) {
    ctx.aiOutputValid = false;
    ctx.reviewReasons.push("AI analysis output could not be safely interpreted");
    return ctx.finish("unable_to_verify", { message: USER_MESSAGES.unable_to_verify, nextAction: "add_photos" });
  }
  const ai = input.ai.value;
  ctx.aiProposed = ai.proposedAssessment;
  const usableIds = new Set(usable.map((i) => i.id));

  // 5. Deterministic signals.
  const mv = input.manufacturerVerification;
  if (mv.status === "failed") {
    ctx.addFinding({
      group: "manufacturer",
      field: "manufacturer_security_identifier",
      severity: "critical",
      description: `Manufacturer verification failed: ${mv.reason}`,
      source: "deterministic"
    });
  }
  if (input.barcode.status === "belongs_to_other_product") {
    ctx.addFinding({
      group: "identity",
      field: "barcode",
      severity: "critical",
      description: `Barcode belongs to a different product (${input.barcode.otherProduct})`,
      source: "deterministic"
    });
  } else if (input.barcode.status === "unknown_barcode") {
    ctx.addFinding({
      group: "identity",
      field: "barcode_unknown",
      severity: "moderate",
      description: "Barcode isn't recognised for this product",
      source: "deterministic"
    });
  }

  // 6. Validate AI-referenced ids and image quality per mismatch.
  const comparisons: Comparison[] = [];
  for (const c of ai.versionComparisons) {
    if (!versionById.has(c.packagingVersionId)) {
      ctx.discard(`version:${c.packagingVersionId}`, "unknown_reference");
      continue;
    }
    const refIds = c.referenceIds.filter((r) => {
      if (!trustedRefIds.has(r)) ctx.discard(`reference:${r}`, "unknown_reference");
      return trustedRefIds.has(r);
    });
    const mismatches = c.mismatches.filter((m) => {
      const ok = m.imageIds.some((id) => usableIds.has(id));
      if (!ok) ctx.discard(`${m.field} vs ${c.packagingVersionId}`, "image_quality");
      return ok;
    });
    comparisons.push({ ...c, referenceIds: refIds, mismatches });
  }

  const toFinding = (m: Comparison["mismatches"][number]): Finding => ({
    group: m.group,
    field: m.field,
    severity: ruleSeverity(rules, m.field, m.aiSeverity),
    description: `${m.field.replace(/_/g, " ")}: expected "${m.expected}", found "${m.observed}"`,
    source: "ai"
  });

  // 7. Initial (naive) assessment: every mismatch pooled, before conflict resolution (PRD §30).
  const pooled = comparisons.flatMap((c) => c.mismatches.map(toFinding));
  ctx.initial = decideFromFindings(rules, [...ctx.findings, ...pooled], false);

  // 8. Conflict resolver — packaging versions (PRD §16, §29).
  const best = pickBestComparison(comparisons, versionById, trustedRefs, rules);
  let versionConfirmed = false;
  if (best) {
    const bestVersion = versionById.get(best.packagingVersionId);
    versionConfirmed = best.match === "strong" && !!bestVersion && ACCEPTED_STATES.has(bestVersion.state);
    ctx.packagingVersionIds = comparisons.map((c) => c.packagingVersionId);
    ctx.referencesUsed = [...new Set(comparisons.flatMap((c) => c.referenceIds))];

    for (const c of comparisons) {
      if (c === best) continue;
      const significant = c.mismatches.filter((m) => severityRank(ruleSeverity(rules, m.field, m.aiSeverity)) >= 1);
      for (const m of c.mismatches) ctx.discard(`${m.field} vs ${c.packagingVersionId}`, "legitimate_packaging_version");
      if (significant.length && versionConfirmed) {
        ctx.conflicts.push({
          kind: "version_mismatch_explained",
          description: `Differences from packaging version "${versionById.get(c.packagingVersionId)?.label}" are explained by a match to "${bestVersion?.label}"`,
          resolution: "resolved",
          resolvedBy: `packaging_version:${best.packagingVersionId}`
        });
      }
    }
    for (const m of best.mismatches) {
      const f = toFinding(m);
      if (f.severity === "minor") ctx.discard(`${m.field} vs ${best.packagingVersionId}`, "minor_difference");
      ctx.addFinding(f);
    }
    if (!versionConfirmed) {
      ctx.floors.push("Packaging version could not be confirmed against an accepted legitimate version");
      if (bestVersion && !ACCEPTED_STATES.has(bestVersion.state)) {
        ctx.reviewReasons.push(`Closest packaging reference is ${bestVersion.state.replace(/_/g, " ")}`);
      }
    }
  }

  // Visual vs text conflict (PRD §28): strong text agreement blocks visual-only majors from condemning.
  const visualMajors = ctx.findings.filter((f) => f.group === "packaging" && f.severity === "major");
  const visualModerates = ctx.findings.filter((f) => f.group === "packaging" && f.severity === "moderate");
  if (ai.textAgreement === "strong" && (visualMajors.length || visualModerates.length)) {
    ctx.conflicts.push({
      kind: "visual_vs_text",
      description: "Packaging looks different but the printed text strongly matches the trusted reference",
      resolution: "unresolved"
    });
    for (const f of visualMajors) f.severity = "moderate";
  }

  if (input.barcode.status === "matches_expected" && ctx.findings.some((f) => f.group === "packaging" && severityRank(f.severity) >= 2)) {
    ctx.conflicts.push({
      kind: "barcode_vs_packaging",
      description: "Barcode matches the expected product but packaging differs. A copied barcode can appear on a counterfeit.",
      resolution: "resolved",
      resolvedBy: "rule:barcode_match_not_authenticity"
    });
  }

  // 9. Counterfeit Intelligence (PRD §18–§21). Separate layer; only actionable statuses count.
  const patternById = new Map(input.patterns.map((p) => [p.id, p]));
  const bestVersion = best ? versionById.get(best.packagingVersionId) : undefined;
  for (const m of ai.counterfeitMatches) {
    const p = patternById.get(m.patternId);
    if (!p || p.status === "rejected") {
      ctx.discard(`pattern:${m.patternId}`, "unknown_reference");
      continue;
    }
    const counted = rules.verdictAffectingPatternStatuses.includes(p.status) && m.strength !== "weak" && m.strength !== "none";
    const record = { patternId: p.id, status: p.status, strength: m.strength, counted };
    ctx.patternMatches.push(record);
    if (!rules.verdictAffectingPatternStatuses.includes(p.status)) {
      ctx.discard(`pattern:${p.id}`, "pattern_status_not_actionable");
      if (m.strength === "strong") ctx.reviewReasons.push("Scan matches an unverified counterfeit report — needs review");
      continue;
    }
    if (!counted) continue;

    if (m.strength === "partial") {
      ctx.floors.push("A suspicious pattern partially matches but is not conclusive");
      continue;
    }
    // Strong match to an actionable pattern. Can legitimate references explain it?
    if (versionConfirmed && bestVersion && best) {
      const legitDate = bestVersion.validFrom ?? bestVersion.verifiedAt ?? null;
      const bestTier = Math.min(...best.referenceIds.map((r) => tierOf(rules, trustedRefs.find((x) => x.id === r)?.sourceType)));
      const newer = legitDate !== null && legitDate > p.statusAt;
      const different = p.observedAgainstVersionId !== bestVersion.id;
      if (newer && different && bestTier <= rules.strongTrustTier) {
        ctx.discard(`pattern:${p.id}`, "superseded_by_newer_legitimate_packaging");
        record.counted = false;
        ctx.conflicts.push({
          kind: "counterfeit_vs_legitimate",
          description: "A known counterfeit pattern matched, but newer trusted packaging explains the match",
          resolution: "resolved",
          resolvedBy: `packaging_version:${bestVersion.id}`
        });
        continue;
      }
      ctx.conflicts.push({
        kind: "counterfeit_vs_legitimate",
        description: "Scan matches both a known counterfeit pattern and a legitimate packaging version",
        resolution: "unresolved"
      });
      ctx.reviewReasons.push("Trusted evidence contradicts a counterfeit pattern");
      continue;
    }
    ctx.addFinding({
      group: "counterfeit_intelligence",
      field: `pattern:${p.id}`,
      severity: p.status === "confirmed" ? "critical" : "major",
      description: `Matches a ${p.status} counterfeit pattern`,
      source: "deterministic"
    });
  }

  if (mv.status === "verified" && ctx.findings.some((f) => severityRank(f.severity) >= 2)) {
    ctx.conflicts.push({
      kind: "trusted_sources_disagree",
      description: "Manufacturer verification succeeded but other trusted evidence conflicts",
      resolution: "unresolved"
    });
    ctx.reviewReasons.push("Trusted sources directly contradict each other");
  }

  // 10. Minimum evidence (PRD §34): identity + a meaningful packaging/text comparison.
  const compared = new Set<CheckGroup>(comparisons.length ? ai.groupsCompared : []);
  if (identification.methods.length) compared.add("identity");
  ctx.groupsCompared = compared;
  if (!compared.has("packaging") && !compared.has("text")) {
    return ctx.finish("unable_to_verify", {
      message: "We need clearer photos of the packaging and label. " + USER_MESSAGES.unable_to_verify,
      nextAction: "add_photos"
    });
  }
  const category = identification.category ?? "other";
  for (const g of rules.requiredGroupsByCategory[category] ?? []) {
    if (!compared.has(g as CheckGroup)) ctx.floors.push(`Important check missing: ${g}`);
  }

  // 11. Final decision.
  // Inspection limits: what couldn't be established lowers what the evidence can SUPPORT (never a negative finding).
  const insp = input.inspection;
  if (insp?.conflictingDetails) {
    ctx.conflicts.push({ kind: "photo_details_disagree", description: "The photos show different product details and no barcode confirmed which is right", resolution: "unresolved" });
  }
  if (insp && !insp.positiveAllowed) ctx.floors.push(`${INSPECTION_FLOOR}: ${insp.limitations.map((l) => l.text).join(" ") || "some required details could not be established"}`);
  if (ctx.conflicts.some((c) => c.resolution === "unresolved")) ctx.floors.push("Evidence conflicts remain unresolved");
  let verdict = decideFromFindings(rules, ctx.findings, ctx.floors.length > 0);

  // Weak evidence can't condemn on AI findings alone.
  if (verdict === "major_mismatch" && ai.evidenceQuality === "poor") {
    const deterministicCritical = ctx.findings.some((f) => f.source === "deterministic" && f.severity === "critical");
    if (!deterministicCritical) {
      verdict = "review_recommended";
      ctx.reviewReasons.push("Possible mismatch found on low-quality evidence");
    }
  }
  if (verdict === "strong_match" && mv.status === "verified") verdict = "verified_by_manufacturer";

  // 12. Review triggers (PRD §55).
  if (ai.confidence === "low") ctx.reviewReasons.push("AI confidence is low");
  const a = VERDICT_STEP[ai.proposedAssessment];
  const b = VERDICT_STEP[verdict === "verified_by_manufacturer" ? "strong_match" : verdict];
  if (a !== undefined && b !== undefined && Math.abs(a - b) >= 2) ctx.reviewReasons.push("AI assessment conflicts with deterministic checks");

  const nextAction: NextAction =
    verdict === "major_mismatch" ? "do_not_rely_until_verified" : verdict === "review_recommended" ? "verify_further_before_use" : "none";
  // Review only because the inspection couldn't establish everything (no difference found): say exactly that.
  const limitedOnly = verdict === "review_recommended" && ctx.findings.length === 0 && ctx.floors.every((f) => f.startsWith(INSPECTION_FLOOR));
  return ctx.finish(verdict, { message: limitedOnly ? LIMITED_MESSAGE : USER_MESSAGES[verdict], nextAction, ai });
}

// ---------------------------------------------------------------------------

function tierOf(rules: Rules, sourceType: string | undefined): number {
  return (sourceType && rules.sourceTrustTier[sourceType]) || 9;
}

export function ruleSeverity(rules: Rules, field: string, aiSeverity: Severity): Severity {
  const known = rules.fieldSeverity[field];
  if (known) return known;
  return severityRank(aiSeverity) <= severityRank(rules.unknownFieldMaxSeverity) ? aiSeverity : rules.unknownFieldMaxSeverity;
}

function decideFromFindings(rules: Rules, findings: Finding[], reviewFloor: boolean): Verdict {
  const count = (s: Severity) => findings.filter((f) => f.severity === s).length;
  if (count("critical") > 0 || count("major") >= rules.majorCountForMismatch) return "major_mismatch";
  if (reviewFloor || count("major") > 0 || count("moderate") >= rules.moderateCountForReview) return "review_recommended";
  return "strong_match";
}

function pickBestComparison(
  comparisons: Comparison[],
  versions: Map<string, PackagingVersionRef>,
  refs: GenuineReference[],
  rules: Rules
): Comparison | undefined {
  const score = (c: Comparison) => {
    const v = versions.get(c.packagingVersionId);
    const severe = c.mismatches.reduce((n, m) => n + severityRank(ruleSeverity(rules, m.field, m.aiSeverity)), 0);
    const tier = Math.min(9, ...c.referenceIds.map((r) => tierOf(rules, refs.find((x) => x.id === r)?.sourceType)));
    const date = v?.validFrom ?? v?.verifiedAt ?? "";
    return [STRENGTH_RANK[c.match], v && ACCEPTED_STATES.has(v.state) ? 1 : 0, -severe, -tier, date] as const;
  };
  return [...comparisons].sort((x, y) => {
    const a = score(x);
    const b = score(y);
    for (let i = 0; i < a.length; i++) {
      const ai = a[i] ?? 0;
      const bi = b[i] ?? 0;
      if (ai !== bi) return ai > bi ? -1 : 1;
    }
    return 0;
  })[0];
}

class Ctx {
  findings: Finding[] = [];
  conflicts: EvidenceConflict[] = [];
  discarded: DiscardedEvidence[] = [];
  reviewReasons: string[] = [];
  floors: string[] = [];
  patternMatches: VerificationResult["audit"]["counterfeitMatches"] = [];
  packagingVersionIds: string[] = [];
  referencesUsed: string[] = [];
  groupsCompared = new Set<CheckGroup>();
  aiProposed: Verdict | null = null;
  aiOutputValid = true;
  initial: Verdict | null = null;

  constructor(private readonly input: VerificationInput) {}

  discard(item: string, reason: DiscardedEvidence["reason"]) {
    this.discarded.push({ item, reason });
  }

  addFinding(f: Finding) {
    if (f.severity === "minor") return; // PRD §27: minor differences alone never generate a negative verdict
    this.findings.push(f);
  }

  finish(verdict: Verdict, opts: { message: string; nextAction: NextAction; ai?: AiComparisonOutput }): VerificationResult {
    const { input } = this;
    const confidence = this.confidence(verdict, opts.ai);
    const highRisk = input.rules.highRiskCategories.includes(input.identification.category ?? "");
    return {
      verdict,
      confidence,
      checks: this.checks(),
      userMessage: opts.message,
      nextAction: opts.nextAction,
      safetyNotice: highRisk && verdict !== "verified_by_manufacturer" ? HIGH_RISK_NOTICE : null,
      review: { required: this.reviewReasons.length > 0, reasons: [...new Set(this.reviewReasons)] },
      audit: {
        ruleVersion: input.rules.version,
        modelVersion: input.modelVersion,
        timestamp: input.now,
        variantId: input.identification.variantId,
        packagingVersionIds: this.packagingVersionIds,
        referencesUsed: this.referencesUsed,
        barcode: input.barcode.status,
        manufacturerVerification: input.manufacturerVerification.status,
        counterfeitMatches: this.patternMatches,
        aiProposedAssessment: this.aiProposed,
        initialAssessment: this.initial ?? verdict,
        finalAssessment: verdict,
        findings: this.findings,
        conflicts: this.conflicts,
        discarded: this.discarded,
        aiOutputValid: this.aiOutputValid,
        ...(input.inspection ? { inspection: { completion: input.inspection.completion, summary: input.inspection.summary, limitations: input.inspection.limitations, positiveAllowed: input.inspection.positiveAllowed } } : {})
      }
    };
  }

  private confidence(verdict: Verdict, ai?: AiComparisonOutput): Confidence {
    if (verdict === "unable_to_verify" || !ai) return "low";
    const { rules } = this.input;
    const groups = new Set(this.groupsCompared);
    const mv = this.input.manufacturerVerification.status;
    if (mv === "verified" || mv === "failed") groups.add("manufacturer");
    const bestTier = Math.min(
      9,
      ...this.referencesUsed.map((r) => tierOf(rules, this.input.references.find((x) => x.id === r)?.sourceType))
    );
    const unresolved = this.conflicts.some((c) => c.resolution === "unresolved");
    const deterministicCritical = this.findings.some((f) => f.source === "deterministic" && f.severity === "critical");

    let c: Confidence;
    if (
      groups.size >= rules.highConfidenceMinGroups &&
      bestTier <= rules.strongTrustTier &&
      ai.evidenceQuality === "good" &&
      !unresolved &&
      ai.confidence !== "low"
    ) c = "high";
    else if (ai.evidenceQuality === "poor" || bestTier > rules.strongTrustTier || groups.size < 2 || ai.confidence === "low") c = "low";
    else c = "moderate";

    if (deterministicCritical && c === "low") c = "moderate";
    const highRisk = rules.highRiskCategories.includes(this.input.identification.category ?? "");
    if (highRisk && verdict === "strong_match" && c === "high") c = "moderate";
    return c;
  }

  private checks(): VerificationCheck[] {
    const { input } = this;
    const byGroup = (g: CheckGroup) => this.findings.filter((f) => f.group === g);
    const statusOf = (fs: Finding[]): VerificationCheck["status"] =>
      fs.some((f) => severityRank(f.severity) >= 2) ? "fail" : fs.length ? "warn" : "pass";
    const compared = this.groupsCompared;

    const bc = input.barcode.status;
    const barcode: VerificationCheck = {
      group: "identity",
      status: bc === "matches_expected" ? "pass" : bc === "belongs_to_other_product" ? "fail" : bc === "unknown_barcode" ? "warn" : "not_checked",
      summary: {
        matches_expected: "Barcode — matches expected product",
        belongs_to_other_product: "Barcode — belongs to a different product",
        unknown_barcode: "Barcode — not recognised for this product",
        not_captured: BARCODE_NOT_AVAILABLE,
        lookup_failed: "Barcode — couldn't be checked right now"
      }[bc],
      details: bc === "not_captured" ? [BARCODE_NOT_AVAILABLE_DETAIL] : byGroup("identity").map((f) => f.description)
    };

    const pk = byGroup("packaging");
    const packaging: VerificationCheck = compared.has("packaging")
      ? {
          group: "packaging",
          status: pk.length === 0 && this.floors.some((f) => f.startsWith("Packaging version")) ? "warn" : statusOf(pk),
          summary:
            pk.length === 0
              ? this.floors.some((f) => f.startsWith("Packaging version"))
                ? "Packaging — version couldn't be confirmed"
                : "Packaging — matches trusted reference"
              : `Packaging — ${pk.length} difference${pk.length > 1 ? "s" : ""} detected`,
          details: pk.map((f) => f.description)
        }
      : { group: "packaging", status: "not_checked", summary: "Packaging — not checked", details: [] };

    const mv = input.manufacturerVerification;
    const mfFindings = [...byGroup("manufacturer"), ...this.findings.filter((f) => f.field.startsWith("manufacturer"))];
    const manufacturer: VerificationCheck =
      mv.status === "verified"
        ? { group: "manufacturer", status: mfFindings.length ? "warn" : "pass", summary: `Manufacturer — verified via ${mv.method}`, details: mfFindings.map((f) => f.description) }
        : mv.status === "failed"
          ? { group: "manufacturer", status: "fail", summary: "Manufacturer — verification failed", details: mfFindings.map((f) => f.description) }
          : compared.has("text")
            ? { group: "manufacturer", status: statusOf(mfFindings), summary: mfFindings.length ? "Manufacturer — details differ" : "Manufacturer — matches", details: mfFindings.map((f) => f.description) }
            : { group: "manufacturer", status: "not_checked", summary: "Manufacturer — not checked", details: mv.status === "provider_error" ? ["Manufacturer service was unavailable"] : [] };

    const tx = byGroup("text").filter((f) => !f.field.startsWith("manufacturer"));
    const text: VerificationCheck = compared.has("text")
      ? { group: "text", status: statusOf(tx), summary: tx.length ? `Product information — ${tx.length} difference${tx.length > 1 ? "s" : ""} detected` : "Product information — matches", details: tx.map((f) => f.description) }
      : { group: "text", status: "not_checked", summary: "Product information — not checked", details: [] };

    const pr = byGroup("production");
    const production: VerificationCheck = compared.has("production")
      ? { group: "production", status: statusOf(pr), summary: pr.length ? "Batch/expiry — format differs" : "Batch/expiry — format matches", details: pr.map((f) => f.description) }
      : { group: "production", status: "not_checked", summary: "Batch/expiry — not checked", details: [] };

    const ci = byGroup("counterfeit_intelligence");
    const unresolvedCi = this.conflicts.some((c) => c.kind === "counterfeit_vs_legitimate" && c.resolution === "unresolved");
    const ciCheck: VerificationCheck = {
      group: "counterfeit_intelligence",
      status: ci.length ? statusOf(ci) : unresolvedCi || this.floors.some((f) => f.includes("suspicious pattern")) ? "warn" : "pass",
      summary: ci.length ? "Known counterfeit patterns — match found" : unresolvedCi ? "Known counterfeit patterns — needs review" : "Known counterfeit patterns — none matched",
      details: ci.map((f) => f.description)
    };

    return [barcode, packaging, manufacturer, text, production, ciCheck];
  }
}
