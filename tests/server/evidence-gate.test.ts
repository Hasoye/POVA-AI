import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { scanProgress, verificationEligibility, type BarcodeNeed, type FrameEvidence, type PackagingType, type StructureConfidence, type Surface, type SurfaceObservation } from "@/lib/scan/evidence";

type Seen = Partial<SurfaceObservation> & { surface: Surface };
/** A photo with its evidence and the surface(s) it was observed to show (default: front if it carries the identity, else back). */
const f = (found: FrameEvidence["found"], seen?: Seen[] | null, issues: FrameEvidence["issues"] = []): FrameEvidence => ({
  frameId: Math.random().toString(36), issues, found,
  surfaces: seen === null ? undefined : (seen ?? [{ surface: found.includes("product_identity") ? "front" : "back" }]).map((o) => ({ confidence: "high", visibility: "full", ...o }))
});
const front = () => f(["product_identity", "packaging"]);
const unreadableBack = () => f(["manufacturer"]);
const elig = (frames: FrameEvidence[], opts: { requireBatchExpiry?: boolean; need?: BarcodeNeed | null } = {}) =>
  verificationEligibility(scanProgress({ packagingType: "box_carton", frames, requireBatchExpiry: opts.requireBatchExpiry ?? false, barcodeNeededFor: opts.need ?? null }));
const src = (p: string) => readFileSync(p, "utf8");

describe("verification eligibility (one rule for the UI and the server gate)", () => {
  it("complete evidence → allowed", () => {
    expect(elig([front(), f(["barcode", "manufacturer"])])).toEqual({ allowed: true, mode: "complete", missing: [], missingSurfaces: [] });
  });
  it("front only → rejected, lists what is missing", () => {
    expect(elig([front()])).toEqual({ allowed: false, mode: null, missing: ["barcode", "manufacturer"], missingSurfaces: ["back"] });
  });
  it("one unreadable barcode attempt → not yet", () => {
    expect(elig([front(), unreadableBack()]).allowed).toBe(false);
  });
  it("no-barcode scan: not before the barcode has had its bounded attempts; then allowed WITH limitations (no button)", () => {
    expect(elig([front(), unreadableBack(), f([])]).allowed).toBe(false); // two photos: still worth another try
    const tried = (n: number) => Array.from({ length: n }, () => ({ objective: "barcode" as const, achieved: false, productive: false, instruction: "Show the barcode" }));
    const p = (n: number, need: BarcodeNeed | null = null) =>
      scanProgress({ packagingType: "box_carton", frames: [front(), unreadableBack(), f([])], requireBatchExpiry: false, barcodeNeededFor: need, attempts: tried(n) });
    expect(verificationEligibility(p(2)).allowed).toBe(false);
    expect(verificationEligibility(p(3))).toEqual({ allowed: true, mode: "with_limitations", missing: ["barcode"], missingSurfaces: [] });
    // Exact variant, no conflict: a positive verdict stays POSSIBLE (as before) — the engine decides.
    expect(p(3).positiveAllowed).toBe(true);
    // Identity depends on the barcode: verification may run, but can never be positive on these photos.
    expect(p(3, "identification").positiveAllowed).toBe(false);
    expect(p(3, "conflict").positiveAllowed).toBe(false);
  });
  it("exact product can't be identified → rejected", () => {
    expect(elig([front(), unreadableBack(), f([])], { need: "identification" })).toMatchObject({ allowed: false, missing: ["barcode"] });
  });
  it("photos conflict → rejected", () => {
    expect(elig([front(), unreadableBack(), f([])], { need: "conflict" }).allowed).toBe(false);
  });
  it("mandatory category evidence missing (medicine batch/expiry) → rejected", () => {
    expect(elig([front(), unreadableBack(), f([])], { requireBatchExpiry: true })).toMatchObject({ allowed: false, missing: ["barcode", "batch_expiry"] });
  });
  it("blurred photos never count toward the retry threshold", () => {
    const blurred: FrameEvidence = { frameId: "b", issues: ["blur"], found: [] };
    expect(elig([front(), unreadableBack(), blurred, blurred]).allowed).toBe(false);
  });
});

describe("physical surface gate (real-device regression: verified while the back was never shown)", () => {
  const gate = (frames: FrameEvidence[], type: PackagingType = "box_carton", structure: StructureConfidence = "confirmed", opts: { requireBatchExpiry?: boolean } = {}) =>
    verificationEligibility(scanProgress({ packagingType: type, structure, frames, requireBatchExpiry: opts.requireBatchExpiry ?? false }));
  const everything = ["product_identity", "packaging", "barcode", "manufacturer"] as const;

  it("front only → rejected, even when the front carries every piece of evidence", () => {
    expect(gate([f([...everything], [{ surface: "front" }])])).toMatchObject({ allowed: false, missing: [], missingSurfaces: ["back"] });
  });
  it("back requested but the front shown again (tilted / shifted / relit) → still rejected", () => {
    const again = [f([...everything], [{ surface: "front" }]), f(["product_identity"], [{ surface: "front", confidence: "medium" }]), f([], [{ surface: "front" }])];
    expect(gate(again)).toMatchObject({ allowed: false, missingSurfaces: ["back"] });
  });
  it("repeated photos of one surface never satisfy a missing one", () => {
    const fronts = Array.from({ length: 6 }, () => f(["product_identity", "packaging"], [{ surface: "front" }]));
    expect(gate([...fronts, f(["barcode", "manufacturer"], [{ surface: "front" }])]).allowed).toBe(false);
  });
  it("uncertain surface classifications never count (low confidence, or medium but partly hidden)", () => {
    const fr = f(["product_identity", "packaging"]);
    expect(gate([fr, f(["barcode", "manufacturer"], [{ surface: "back", confidence: "low" }])]).missingSurfaces).toEqual(["back"]);
    expect(gate([fr, f(["barcode", "manufacturer"], [{ surface: "back", confidence: "medium", visibility: "partial" }])]).missingSurfaces).toEqual(["back"]);
    expect(gate([fr, f(["barcode", "manufacturer"], [{ surface: "back", confidence: "medium", visibility: "full" }])]).allowed).toBe(true);
  });
  it("no surface information at all (e.g. the AI answered without it) → nothing confirmed → rejected", () => {
    expect(gate([f(["product_identity", "packaging"], null), f(["barcode", "manufacturer"], null)]).allowed).toBe(false);
  });
  it("a poor-quality photo confirms no surface and no evidence", () => {
    expect(gate([f(["product_identity", "packaging"]), f(["barcode", "manufacturer"], [{ surface: "back" }], ["glare"])]).allowed).toBe(false);
  });
  it("the actual back confirmed + all evidence → allowed; removing the back photo → rejected again", () => {
    const fr = f(["product_identity", "packaging"]);
    const bk = f(["barcode", "manufacturer"]);
    expect(gate([fr, bk])).toEqual({ allowed: true, mode: "complete", missing: [], missingSurfaces: [] });
    expect(gate([fr])).toMatchObject({ allowed: false, missingSurfaces: ["back"] });
  });
  it("surfaces alone are not enough either: required evidence must be there too", () => {
    expect(gate([f(["product_identity", "packaging"]), f([], [{ surface: "back" }])])).toMatchObject({ allowed: false, missing: ["barcode", "manufacturer"], missingSurfaces: [] });
    expect(gate([f(["product_identity", "packaging"]), f(["barcode", "manufacturer"])], "box_carton", "confirmed", { requireBatchExpiry: true })).toMatchObject({ allowed: false, missing: ["batch_expiry"] });
  });
  it("two surfaces in one photo count only when each is clearly shown", () => {
    const corner = f(["product_identity", "packaging", "barcode", "manufacturer"], [{ surface: "front" }, { surface: "back", confidence: "low", visibility: "partial" }]);
    expect(gate([corner]).allowed).toBe(false);
    const both = f(["product_identity", "packaging", "barcode", "manufacturer"], [{ surface: "front" }, { surface: "back" }]);
    expect(gate([both]).allowed).toBe(true);
  });
  it("uncertain packaging structure → one more distinct surface, never an assumed two-face pack", () => {
    const fr = f(["product_identity", "packaging"]);
    const bk = f(["barcode", "manufacturer"]);
    expect(gate([fr, bk], "other_unknown", "unknown")).toMatchObject({ allowed: false, missingSurfaces: ["another_view"] });
    expect(gate([fr, bk], "box_carton", "tentative").allowed).toBe(false);
    expect(gate([fr, bk, f([], [{ surface: "left_side" }])], "other_unknown", "unknown").allowed).toBe(true);
    expect(gate([fr, bk, f([], [{ surface: "front" }])], "other_unknown", "unknown").allowed).toBe(false); // the front again is not "another" view
  });
  it("flexible two-face pouch, carton and round bottle all need their front and back", () => {
    for (const type of ["sachet_pouch", "box_carton", "bottle", "jar", "tube", "can"] as const) {
      expect(gate([f(["product_identity", "packaging", "barcode", "manufacturer"])], type).allowed, type).toBe(false);
      expect(gate([f(["product_identity", "packaging"]), f(["barcode", "manufacturer"])], type).allowed, type).toBe(true);
    }
  });
  it("'verify with the evidence we have' never skips a required surface", () => {
    // Barcode unreadable twice, but every photo is of the front: the continuation is not offered.
    const p = scanProgress({ packagingType: "box_carton", structure: "confirmed", requireBatchExpiry: false,
      frames: [f(["product_identity", "packaging"]), f(["manufacturer"], [{ surface: "front" }]), f([], [{ surface: "front" }])] });
    expect(p.canContinueWithoutBarcode).toBe(false);
    expect(verificationEligibility(p).allowed).toBe(false);
  });
  it("a client that claims completion can't pass the shared rule (it re-derives from surfaces)", () => {
    const forged = { sufficient: true, canContinueWithoutBarcode: true, items: [], surfaces: [{ surface: "front" as const, label: "Front", required: true, confirmed: true }, { surface: "back" as const, label: "Back", required: true, confirmed: false }] };
    expect(verificationEligibility(forged).allowed).toBe(false);
    expect(verificationEligibility({ sufficient: true, canContinueWithoutBarcode: false, items: [], surfaces: [] }).allowed).toBe(false);
  });
});

describe("no drift between frontend and server", () => {
  it("the server gate and both capture screens use verificationEligibility", () => {
    expect(src("src/lib/server/scans.ts")).toMatch(/verificationEligibility\(p\)/);
    for (const c of ["src/components/scan/UploadCapture.tsx", "src/components/scan/CameraCapture.tsx"]) {
      const s = src(c);
      expect(s, c).toMatch(/verificationEligibility\(progress\)/);
      expect(s, c).not.toMatch(/progress\??\.(sufficient|canContinueWithoutBarcode)/); // no private copy of the rule
    }
  });
});

describe("the mobile scanner holds no evidence rules of its own", () => {
  it("consumes server progress (next view) and the shared eligibility function only", () => {
    const cam = src("src/components/scan/CameraCapture.tsx");
    expect(cam).toMatch(/progress\.next/);
    expect(cam).toMatch(/verificationEligibility\(progress\)/);
    expect(cam).not.toMatch(/\b(scanProgress|nextView|requiredEvidence|MIN_BARCODE_ATTEMPTS|barcodeAttempts|requireBatchExpiry)\b/);
    expect(cam).not.toMatch(/inputMode="numeric"|barcode number/i);
  });

  it("desktop and mobile show the SAME evidence checkpoints (one component, one state), not package-side chips", () => {
    const cam = src("src/components/scan/CameraCapture.tsx");
    const upload = src("src/components/scan/UploadCapture.tsx");
    for (const c of [cam, upload]) expect(c).toMatch(/<AiChecks progress=\{progress\}/);
    expect(cam).toMatch(/current=\{currentTargets\}/);
    expect(cam).toMatch(/next\?\.targets/); // emphasis comes from the shared next step
    expect(cam).not.toMatch(/view-chip/);
    // Auto-verification is driven only by the shared eligibility over server progress, guarded to fire once.
    expect(cam).toMatch(/const complete = eligibility\?\.mode === "complete"/);
    expect(cam).toMatch(/autoStarted\.current = true;\s*onVerify\(\)/);
    expect(cam).not.toMatch(/data-testid="verify-now"/);
    const checks = src("src/components/scan/AiChecks.tsx");
    expect(checks).toMatch(/progress\?\.items/); // checkpoint state = server progress items
  });
});

describe("the public gate cannot be bypassed from the request", () => {
  const publicRoute = src("src/app/api/scans/[id]/analyze/route.ts");
  it("the public verify route reads nothing from the request (no body, query or header flags)", () => {
    expect(publicRoute).toMatch(/analyze\(id, await accessFor\(id\)\)/);
    expect(publicRoute).not.toMatch(/req\.(json|text|formData)|searchParams|headers\.get|evaluateScan|skip|force|internal/i);
  });
  it("public analyze always enforces eligibility; only the internal evaluation route can reach the ungated path", () => {
    const scans = src("src/lib/server/scans.ts");
    expect(scans).toMatch(/export async function analyze\([^)]*\)[^{]*\{\s*return runAnalysis\(scanId, access, true\);/);
    const evalRoute = src("src/app/api/internal/eval/scans/[id]/analyze/route.ts");
    expect(evalRoute).toMatch(/EVAL_INTERNAL_TOKEN/);
    expect(evalRoute).toMatch(/APP_ENV === "production"/);
    expect(evalRoute).toMatch(/timingSafeEqual/);
  });
  it("evaluateScan is imported only by the internal evaluation route", () => {
    // Cross-platform (no grep): every file under src whose contents mention evaluateScan, as forward-slash paths.
    const filesUnder = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) return filesUnder(rel);
        return e.isFile() ? [rel] : [];
      });
    const hits = filesUnder("src").filter((f) => readFileSync(f, "utf8").includes("evaluateScan")).sort();
    expect(hits).toEqual(["src/app/api/internal/eval/scans/[id]/analyze/route.ts", "src/lib/server/scans.ts"]);
  });
});
