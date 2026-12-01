import { describe, expect, it } from "vitest";
import { scanProgress, verificationEligibility, type FrameEvidence, type PackagingType, type Surface } from "@/lib/scan/evidence";
import { inspect, MAX_INSPECTION_FRAMES, OBJECTIVE_ATTEMPTS, type InspectionAttempt, type InspectedFrame, type ObjectiveId } from "@/lib/scan/inspection";
import { verify } from "@/lib/verification/engine";
import { aiOutput, baseInput, mm, REF_2026, V2026 } from "./fixtures";

/** A usable photo: its evidence, the surface it showed, and the inspection extras the frame analysis reported. */
const f = (found: FrameEvidence["found"], surface: Surface | null, extra: Partial<InspectedFrame> = {}): InspectedFrame => ({
  frameId: Math.random().toString(36), issues: [], found,
  surfaces: surface ? [{ surface, confidence: "high", visibility: "full" }] : [{ surface: "other", confidence: "low", visibility: "partial" }],
  ...extra
});
const FRONT = () => f(["product_identity", "packaging"], "front");
const BACK_MAKER = (extra: Partial<InspectedFrame> = {}) => f(["manufacturer"], "back", extra);
const failed = (objective: ObjectiveId, n: number, idle = false): InspectionAttempt[] =>
  Array.from({ length: n }, (_, i) => ({ objective, achieved: false, productive: false, instruction: `try ${i}`, idle }));
const run = (packagingType: PackagingType, frames: InspectedFrame[], attempts: InspectionAttempt[] = [], o: { batch?: boolean; budgetLeft?: number | null; need?: "identification" | "conflict" | null } = {}) =>
  scanProgress({ packagingType, structure: "confirmed", frames, requireBatchExpiry: o.batch ?? false, attempts, budgetLeft: o.budgetLeft ?? null, barcodeNeededFor: o.need ?? null });

describe("autonomous inspection: orientation and surfaces", () => {
  it("front first or back first — whichever is shown is recognised; the other is asked for", () => {
    expect(run("box_carton", [FRONT()]).inspection.current).toBe("back");
    const backFirst = run("box_carton", [f(["barcode", "manufacturer"], "back")]);
    expect(backFirst.inspection.current).toBe("front");
    expect(backFirst.next?.short).toMatch(/front/i);
    expect(run("box_carton", [f(["barcode", "manufacturer"], "back"), FRONT()]).inspection.complete).toBe(true);
  });
  it("a repeated front (any angle) never satisfies the back; uncertain sightings never count", () => {
    const p = run("box_carton", [FRONT(), FRONT(), f([], null)]);
    expect(p.inspection.objectives.find((o) => o.id === "back")?.state).toBe("pursuing");
    expect(p.surfacesComplete).toBe(false);
  });
  it("packaging-form aware wording: round packs are rotated, flat packs turned over, boxes show panels", () => {
    expect(run("jar", [FRONT()]).next?.short).toBe("Turn the jar to show the back label");
    expect(run("sachet_pouch", [FRONT()]).next?.short).toBe("Show the back of the product");
    // Not located on the faces shown so far → a movement to an area not shown yet (never "closer" before it's found).
    expect(run("box_carton", [FRONT(), BACK_MAKER()]).next?.short).toBe("Show the barcode (check the back or side)");
    expect(run("bottle", [FRONT(), BACK_MAKER()]).next?.short).toBe("Show the barcode (check the back or side)");
  });
  it("an uncertain packaging structure asks for one more distinct side (conservatively), never invents one", () => {
    const p = scanProgress({ packagingType: "other_unknown", structure: "unknown", frames: [FRONT(), f(["barcode", "manufacturer"], "back")], requireBatchExpiry: false });
    expect(p.inspection.current).toBe("another_side");
    expect(p.inspection.complete).toBe(false);
  });
});

describe("autonomous inspection: evidence recovery", () => {
  it("a visible but unreadable detail gets a TARGETED instruction from what the photo showed", () => {
    expect(run("sachet_pouch", [FRONT(), BACK_MAKER({ unclear: [{ detail: "barcode", reason: "too_small" }] })]).next?.short).toBe("Bring the barcode slightly closer");
    expect(run("sachet_pouch", [FRONT(), BACK_MAKER({ unclear: [{ detail: "barcode", reason: "glare" }] })]).next?.short).toBe("Tilt the product slightly");
    expect(run("bottle", [FRONT(), BACK_MAKER({ unclear: [{ detail: "barcode", reason: "curved" }] })]).next?.short).toBe("Turn the bottle to show the whole barcode");
    expect(run("sachet_pouch", [FRONT(), BACK_MAKER({ unclear: [{ detail: "barcode", reason: "partially_visible" }] })]).next?.short).toBe("Show the whole barcode");
    expect(run("box_carton", [FRONT(), f(["barcode"], "back", { unclear: [{ detail: "manufacturer", reason: "dark" }] })]).next?.short).toBe("Move somewhere brighter");
  });
  it("the detail being held up right now takes priority (e.g. batch/expiry glimpsed while the barcode is pursued)", () => {
    const p = run("box_carton", [FRONT(), BACK_MAKER({ unclear: [{ detail: "batch_expiry", reason: "too_small" }] })], [], { batch: true });
    expect(p.inspection.current).toBe("batch_expiry");
    expect(p.next?.short).toBe("Bring the batch or expiry date slightly closer");
  });
  it("a detail recovered after guidance is captured, and the inspection completes with no limitation", () => {
    const p = run("sachet_pouch", [FRONT(), BACK_MAKER({ unclear: [{ detail: "barcode", reason: "too_small" }] }), f(["barcode", "manufacturer"], "back")]);
    expect(p.inspection.evidence.barcode).toBe("captured");
    expect(p.inspection.complete).toBe(true);
    expect(p.inspection.limitations).toEqual([]);
  });
  it("a detail still unreadable after its bounded attempts is left behind and reported as unreadable (not absent)", () => {
    const p = run("sachet_pouch", [FRONT(), BACK_MAKER({ unclear: [{ detail: "barcode", reason: "glare" }] })], failed("barcode", OBJECTIVE_ATTEMPTS.barcode));
    expect(p.inspection.complete).toBe(true);
    expect(p.inspection.evidence.barcode).toBe("unreadable");
    expect(p.inspection.limitations.map((l) => l.text)).toContain("The barcode could not be read clearly.");
  });
  it("the model's suggestion is used only when valid for the objective and the packaging form", () => {
    // Phase 32: a detail not seen yet is first asked for with its usual location; the model's valid suggestion is
    // used once that request has been tried without result.
    const withTilt = [FRONT(), BACK_MAKER({ suggestion: { action: "tilt_towards", target: "barcode" } })];
    expect(run("sachet_pouch", withTilt).next?.short).toBe("Show the barcode (check the back or side)");
    const asked: InspectionAttempt[] = [{ objective: "barcode", achieved: false, productive: false, instruction: "Show the barcode (check the back or side)" }];
    const tilt = run("sachet_pouch", withTilt, asked);
    expect(tilt.next?.short).toBe("Tilt the product slightly");
    // Rotating a flat pouch isn't a thing: refused, the deterministic wording is used instead.
    const deterministic = run("sachet_pouch", [FRONT(), BACK_MAKER()]).next?.short;
    expect(deterministic).toBe("Show the barcode (check the back or side)"); // the plain request first (Phase 31.2)
    expect(run("sachet_pouch", [FRONT(), BACK_MAKER({ suggestion: { action: "rotate_slowly", target: "barcode" } })]).next?.short).toBe(deterministic);
    // A suggestion for some other detail doesn't steer this objective.
    expect(run("sachet_pouch", [FRONT(), BACK_MAKER({ suggestion: { action: "show_lid", target: "batch_expiry" } })]).next?.short).toBe(deterministic);
  });
  it("instructions adapt: never the same line again after it failed, and only fixed phrases (no model text)", () => {
    const seen = new Set<string>();
    const history: InspectionAttempt[] = [];
    for (let n = 0; n < OBJECTIVE_ATTEMPTS.barcode; n++) {
      const text = run("box_carton", [FRONT(), BACK_MAKER()], history).next?.short ?? "";
      expect(seen.has(text), `${text} (after ${[...seen].join(" | ")})`).toBe(false);
      seen.add(text);
      expect(text.length).toBeLessThanOrEqual(52);
      history.push({ objective: "barcode", achieved: false, productive: false, instruction: text });
    }
  });
});

describe("autonomous inspection: missing evidence and completion", () => {
  it("no barcode: after its bounded attempts the inspection completes by itself — no button, no confirmation", () => {
    const frames = [FRONT(), BACK_MAKER()];
    expect(run("sachet_pouch", frames, failed("barcode", OBJECTIVE_ATTEMPTS.barcode - 1)).inspection.complete).toBe(false);
    const p = run("sachet_pouch", frames, failed("barcode", OBJECTIVE_ATTEMPTS.barcode));
    expect(p.inspection.complete).toBe(true);
    expect(p.inspection.completion).toBe("no_further_opportunities");
    expect(verificationEligibility(p).mode).toBe("with_limitations");
    expect(p.inspection.evidence.barcode).toBe("not_detected"); // never "absent" just because it wasn't seen
    expect(p.inspection.limitations.map((l) => l.text)).toEqual(["No barcode was detected during inspection."]);
    expect(p.next).toBeNull();
  });
  it("idle attempts (a held view, nothing sent) count — a stationary product never traps the person", () => {
    expect(run("sachet_pouch", [FRONT(), BACK_MAKER()], failed("barcode", OBJECTIVE_ATTEMPTS.barcode, true)).inspection.complete).toBe(true);
  });
  it("productive photos don't use up an objective; unproductive ones do; attempts survive photo replacement", () => {
    const productive = Array.from({ length: 5 }, () => ({ objective: "barcode" as const, achieved: false, productive: true, instruction: "x" }));
    expect(run("sachet_pouch", [FRONT(), BACK_MAKER()], productive).inspection.objectives.find((o) => o.id === "barcode")?.state).toBe("pursuing");
    // Attempts are inputs (durable server records), not derived from the current photos: removing a photo doesn't reset them.
    expect(run("sachet_pouch", [FRONT(), BACK_MAKER()], failed("barcode", 3)).inspection.objectives.find((o) => o.id === "barcode")?.state).toBe("exhausted");
  });
  it("multiple unavailable categories: each is left behind in turn, then verification on what exists", () => {
    const attempts = [...failed("barcode", 3), ...failed("manufacturer", 3), ...failed("batch_expiry", 3)];
    const p = run("box_carton", [FRONT(), f([], "back")], attempts, { batch: true });
    expect(p.inspection.complete).toBe(true);
    expect(p.inspection.summary.map((s) => [s.detail, s.state])).toEqual([
      ["product_identity", "captured"], ["manufacturer", "not_detected"], ["packaging", "captured"], ["barcode", "not_detected"], ["batch_expiry", "not_detected"]
    ]);
    expect(p.positiveAllowed).toBe(false);
  });
  it("'not present' only when reliably established (reported absent on enough distinct faces), then never requested", () => {
    const once = run("sachet_pouch", [f(["product_identity", "packaging"], "front"), BACK_MAKER({ absent: ["barcode"] })]);
    expect(once.inspection.evidence.barcode).not.toBe("absent"); // one face isn't enough
    const both = run("sachet_pouch", [f(["product_identity", "packaging"], "front", { absent: ["barcode"] }), BACK_MAKER({ absent: ["barcode"] })]);
    expect(both.inspection.evidence.barcode).toBe("absent");
    expect(both.inspection.complete).toBe(true); // nothing asks for it any more
    expect(both.inspection.limitations.map((l) => l.text)).toEqual(["No barcode is printed on the packaging."]);
    // A box has more faces: two aren't enough to call it absent.
    expect(run("box_carton", [f(["product_identity", "packaging"], "front", { absent: ["barcode"] }), BACK_MAKER({ absent: ["barcode"] })]).inspection.evidence.barcode).not.toBe("absent");
  });
  it("global bound: at most MAX_INSPECTION_FRAMES analysed photos, whatever the objectives say", () => {
    const productive = Array.from({ length: MAX_INSPECTION_FRAMES }, () => ({ objective: "barcode" as const, achieved: false, productive: true, instruction: "x" }));
    expect(run("box_carton", [FRONT(), BACK_MAKER()], productive).inspection.complete).toBe(true);
  });
  it("request budget: with only the verification reserve left the inspection completes (and says so)", () => {
    const p = run("box_carton", [FRONT(), BACK_MAKER()], [], { budgetLeft: 0 });
    expect(p.inspection.complete).toBe(true);
    expect(p.inspection.completion).toBe("budget");
    expect(p.inspection.limitations.map((l) => l.code)).toContain("inspection_limit");
  });
  it("never completes without a single usable photo (poor photos say nothing about the product)", () => {
    const blurred: InspectedFrame = { frameId: "b", issues: ["blur"], found: [] };
    expect(run("box_carton", [blurred], failed("front", 9)).inspection.complete).toBe(false);
  });
  it("products without conventional packaging (unknown form): generic, physically sensible guidance only", () => {
    const p = scanProgress({ packagingType: "other_unknown", structure: "unknown", frames: [f(["product_identity"], "front")], requireBatchExpiry: false });
    expect(p.next?.short).toMatch(/^(Show|Turn|Bring|Hold)/);
    expect(p.next?.short).not.toMatch(/lid|seal|rotate/i);
  });
  it("extra details: recorded when legible; one recovery attempt when seen but unreadable; never required", () => {
    const p = run("box_carton", [FRONT(), f(["barcode", "manufacturer"], "back", { extras: ["ingredients"], unclear: [{ detail: "security_feature", reason: "glare" }] })]);
    expect(p.inspection.current).toBe("detail:security_feature");
    expect(p.next?.short).toBe("Tilt the product slightly");
    const after = run("box_carton", [FRONT(), f(["barcode", "manufacturer"], "back", { extras: ["ingredients"], unclear: [{ detail: "security_feature", reason: "glare" }] })], failed("detail:security_feature", 1));
    expect(after.inspection.complete).toBe(true);
    expect(after.inspection.summary.map((s) => `${s.label}: ${s.stateLabel}`)).toEqual(expect.arrayContaining(["Ingredients: Captured", "Security marking: Unreadable"]));
    expect(after.inspection.limitations).toEqual([]); // optional details don't limit the assessment
    expect(after.positiveAllowed).toBe(true);
  });
  it("the summary shows only relevant categories (batch/expiry only when required or seen)", () => {
    const p = run("box_carton", [FRONT(), f(["barcode", "manufacturer"], "back")]);
    expect(p.inspection.summary.map((s) => s.detail)).toEqual(["product_identity", "manufacturer", "packaging", "barcode"]);
    expect(p.inspection.summary.find((s) => s.detail === "packaging")?.stateLabel).toBe("Inspected");
  });
  it("is pure: same inputs, same instruction", () => {
    const input = { packagingType: "box_carton" as const, structure: "confirmed" as const, frames: [FRONT()], attempts: [], required: ["product_identity", "packaging", "barcode", "manufacturer"] as const, requiredSurfaces: ["front", "back"] as Surface[], extraViews: 0 };
    expect(inspect({ ...input, required: [...input.required] })).toEqual(inspect({ ...input, required: [...input.required] }));
  });
});

describe("verification integrity with an incomplete inspection", () => {
  const limited = { completion: "no_further_opportunities" as const, summary: [], limitations: [{ code: "manufacturer_not_detected", text: "No manufacturer details were detected during inspection." }], positiveAllowed: false };
  it("a limited inspection can never produce a positive verdict — at most 'review', with an honest message", () => {
    const r = verify(baseInput({ inspection: limited }));
    expect(r.verdict).toBe("review_recommended");
    expect(r.userMessage).toMatch(/some details couldn't be established/);
    expect(r.audit.inspection?.limitations).toEqual(limited.limitations);
  });
  it("missing evidence alone is never a counterfeit finding (no findings, never major mismatch)", () => {
    const r = verify(baseInput({ inspection: limited, barcode: { status: "not_captured" } }));
    expect(r.verdict).not.toBe("major_mismatch");
    expect(r.audit.findings).toEqual([]);
  });
  it("a verified discrepancy is still reported as one, limitations or not", () => {
    const r = verify(baseInput({ inspection: limited }, aiOutput({
      textAgreement: "partial",
      versionComparisons: [{ packagingVersionId: V2026, referenceIds: [REF_2026], match: "partial", mismatches: [mm("packaging_structure", "major"), mm("cap_container", "major")] }]
    })));
    expect(r.verdict).toBe("major_mismatch");
  });
  it("conflicting photo details with no barcode to settle them → unresolved conflict → never positive", () => {
    const r = verify(baseInput({ inspection: { ...limited, positiveAllowed: true, limitations: [], conflictingDetails: true } }));
    expect(r.verdict).toBe("review_recommended");
    expect(r.audit.conflicts.map((c) => c.kind)).toContain("photo_details_disagree");
  });
  it("a complete inspection changes nothing (positive verdicts stay possible)", () => {
    expect(verify(baseInput({ inspection: { ...limited, limitations: [], positiveAllowed: true } })).verdict).toBe("strong_match");
  });
});
