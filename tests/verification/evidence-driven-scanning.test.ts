import { describe, expect, it } from "vitest";
import { scanProgress, verificationEligibility, type FrameEvidence, type PackagingType, type Surface } from "@/lib/scan/evidence";
import { NO_EVIDENCE_FRAMES, type InspectionAttempt, type InspectedFrame, type ObjectiveId } from "@/lib/scan/inspection";
import { verify } from "@/lib/verification/engine";
import { baseInput } from "./fixtures";

/**
 * Phase 31.2 — evidence-driven scanning without endless loops (real-device findings: an unfamiliar product gave
 * usable photos with NO evidence and the scanner kept asking; a barcode that couldn't be found kept being asked for).
 */
const f = (found: FrameEvidence["found"], surface: Surface | null, extra: Partial<InspectedFrame> = {}): InspectedFrame => ({
  frameId: Math.random().toString(36), issues: [], found,
  surfaces: surface ? [{ surface, confidence: "high", visibility: "full" }] : [{ surface: "other", confidence: "low", visibility: "partial" }],
  ...extra
});
/** A valid but empty AI reading: usable photo, nothing identifiable (what the dev stand-in returns for real packs). */
const EMPTY = () => f([], null);
const FRONT = () => f(["product_identity", "packaging"], "front");
const BACK = () => f(["manufacturer"], "back");
const tries = (objective: ObjectiveId, n: number, extra: Partial<InspectionAttempt> = {}): InspectionAttempt[] =>
  Array.from({ length: n }, (_, i) => ({ objective, achieved: false, productive: false, instruction: `try ${i}`, ...extra }));
const run = (type: PackagingType, frames: InspectedFrame[], attempts: InspectionAttempt[] = [], need: "identification" | "conflict" | null = null) =>
  scanProgress({ packagingType: type, structure: "confirmed", frames, requireBatchExpiry: false, attempts, budgetLeft: null, barcodeNeededFor: need });

describe("valid empty AI readings never loop", () => {
  it("usable photos with nothing readable are reported as such (noEvidence) — not as progress", () => {
    const p = run("other_unknown", [EMPTY(), EMPTY()], tries("front", 2));
    expect(p.inspection.noEvidence).toBe(true);
    expect(p.inspection.complete).toBe(false);
    expect(p.items.every((i) => !i.captured)).toBe(true);
  });
  it(`after ${NO_EVIDENCE_FRAMES} such photos the inspection stops (bounded), and can only lead to 'unable to verify'`, () => {
    const frames = Array.from({ length: NO_EVIDENCE_FRAMES }, EMPTY);
    const attempts = [...tries("front", 3), ...tries("back", NO_EVIDENCE_FRAMES - 3)];
    const p = run("other_unknown", frames, attempts);
    expect(p.inspection.complete).toBe(true);
    expect(p.inspection.noEvidence).toBe(true);
    expect(p.positiveAllowed).toBe(false);
    expect(verificationEligibility(p)).toMatchObject({ allowed: true, mode: "with_limitations" });
    expect(p.inspection.limitations.map((l) => l.code)).toContain("identity_unclear");
  });
  it("a photo with something readable lifts the bound (the scan continues normally)", () => {
    const frames = [...Array.from({ length: NO_EVIDENCE_FRAMES }, EMPTY), FRONT()];
    const p = run("box_carton", frames, [...tries("front", 3), ...tries("back", NO_EVIDENCE_FRAMES - 3), { objective: "front", achieved: true, productive: true, instruction: "x" }]);
    expect(p.inspection.noEvidence).toBe(false);
    expect(p.inspection.complete).toBe(false);
    expect(p.inspection.current).toBe("back");
  });
});

describe("previously collected evidence is kept and not asked for again", () => {
  it("front captured → the back is asked for; unsuccessful captures don't send it back to the front", () => {
    const p = run("box_carton", [FRONT(), EMPTY(), EMPTY()], [{ objective: "front", achieved: true, productive: true, instruction: "x" }, ...tries("back", 2)]);
    expect(p.inspection.current).not.toBe("front");
    expect(p.items.find((i) => i.item === "product_identity")?.captured).toBe(true);
    expect(p.next?.short).not.toMatch(/front/i);
  });
  it("instructions are the plain wording (no 'rotate slowly' without saying what to show)", () => {
    expect(run("box_carton", []).next?.short ?? "Show the front of the product").toBe("Show the front of the product");
    expect(run("box_carton", [FRONT()]).next?.short).toBe("Show the back of the product");
    expect(run("box_carton", [FRONT(), BACK()]).next?.short).toBe("Show the barcode (check the back or side)");
    for (const t of ["box_carton", "jar", "bottle", "sachet_pouch", "other_unknown"] as const) {
      const said = run(t, [FRONT(), BACK()], tries("barcode", 2)).next?.short ?? "";
      expect(said).not.toMatch(/^Slowly rotate|already captured|Turn around/i);
      expect(said.length).toBeLessThanOrEqual(52);
    }
  });
});

describe("optional barcode: 'Can't find it?'", () => {
  it("is offered only while the barcode is the current objective", () => {
    expect(run("box_carton", [FRONT()]).inspection.skippable).toEqual([]);
    expect(run("box_carton", [FRONT(), BACK()]).inspection.skippable).toEqual(["barcode"]);
  });
  it("ends the barcode objective at once — recorded as 'not found', never as 'not printed'", () => {
    const p = run("box_carton", [FRONT(), BACK()], tries("barcode", 1, { skipped: true }));
    const o = p.inspection.objectives.find((x) => x.id === "barcode");
    expect(o?.state).toBe("exhausted");
    expect(p.inspection.evidence.barcode).toBe("not_detected");
    expect(p.inspection.evidence.barcode).not.toBe("absent");
    expect(p.inspection.current).not.toBe("barcode");
  });
  it("doesn't loop: with the rest collected, the scan can finish", () => {
    const p = run("box_carton", [FRONT(), BACK(), f([], "left_side")], [...tries("barcode", 1, { skipped: true })]);
    expect(p.inspection.complete).toBe(true);
    expect(p.inspection.limitations.map((l) => l.code)).toContain("barcode_not_found");
    expect(verificationEligibility(p).allowed).toBe(true);
  });
  it("keeps every existing restriction: a barcode needed to identify or settle a conflict is never waived", () => {
    const p = run("box_carton", [FRONT(), BACK(), f([], "left_side")], tries("barcode", 1, { skipped: true }), "conflict");
    expect(p.positiveAllowed).toBe(false);
    expect(verificationEligibility(p).mode).toBe("with_limitations");
  });
});

describe("no unsupported verdicts", () => {
  it("an inspection that read nothing can never produce a positive or counterfeit verdict", () => {
    const limited = { completion: "no_further_opportunities" as const, summary: [], positiveAllowed: false,
      limitations: [{ code: "identity_unclear", text: "The product name could not be read clearly." }] };
    const r = verify(baseInput({ inspection: limited, barcode: { status: "not_captured" } }));
    expect(["strong_match", "verified_by_manufacturer", "major_mismatch"]).not.toContain(r.verdict);
  });
});

describe("removing photos is not 'unreadable'", () => {
  it("a scan whose photos once showed something stays a normal scan after they are removed", () => {
    const p = run("box_carton", [], [{ objective: "front", achieved: true, productive: true, instruction: "x" }, ...tries("back", 2)]);
    expect(p.inspection.noEvidence).toBe(false);
  });
});

describe("contextual copy (Phase 31.3)", () => {
  it("a new surface is asked for as a surface; once the front is seen but the name not read, the name is asked for", () => {
    expect(run("box_carton", [EMPTY()]).next?.short).toBe("Show the front of the product");
    expect(run("box_carton", [f(["packaging"], "front")]).next?.short).toBe("Show the product name (usually on the front)");
  });
  it("details are asked for with a usual location (a suggestion), and every instruction stays short", () => {
    expect(run("box_carton", [FRONT(), BACK()]).next?.short).toBe("Show the barcode (check the back or side)");
    for (const t of ["box_carton", "jar", "bottle", "sachet_pouch", "other_unknown"] as const) {
      for (const p of [run(t, [FRONT(), f(["barcode"], "back")]), run(t, [FRONT(), BACK()], tries("barcode", 3))]) {
        expect((p.next?.short ?? "").length).toBeLessThanOrEqual(52);
      }
    }
  });
});

describe("manufacturer location guidance in the live pathway (Phase 32)", () => {
  it("the contextual request wins over a generic movement the model suggested", () => {
    const back = f(["barcode"], "back", { suggestion: { action: "turn_over", target: "any" } });
    const p = run("box_carton", [FRONT(), back]);
    expect(p.inspection.current).toBe("manufacturer");
    expect(p.next?.short).toBe("Show manufacturer details (usually on the back)");
    expect(p.next?.short.length).toBeLessThanOrEqual(52);
  });
  it("after that request was tried without result, the movement and area search take over (no repetition)", () => {
    const back = f(["barcode"], "back", { suggestion: { action: "show_side", target: "manufacturer" } });
    const p = run("box_carton", [FRONT(), back], [{ objective: "manufacturer", achieved: false, productive: false, instruction: "Show manufacturer details (usually on the back)" }]);
    expect(p.next?.short).not.toBe("Show manufacturer details (usually on the back)");
  });
});
