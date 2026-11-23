import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { scanProgress, verificationEligibility, type BarcodeNeed, type FrameEvidence } from "@/lib/scan/evidence";

const f = (found: FrameEvidence["found"]): FrameEvidence => ({ frameId: Math.random().toString(36), issues: [], found });
const front = () => f(["product_identity", "packaging"]);
const unreadableBack = () => f(["manufacturer"]);
const elig = (frames: FrameEvidence[], opts: { requireBatchExpiry?: boolean; need?: BarcodeNeed | null } = {}) =>
  verificationEligibility(scanProgress({ packagingType: "box_carton", frames, requireBatchExpiry: opts.requireBatchExpiry ?? false, barcodeNeededFor: opts.need ?? null }));
const src = (p: string) => readFileSync(p, "utf8");

describe("verification eligibility (one rule for the UI and the server gate)", () => {
  it("complete evidence → allowed", () => {
    expect(elig([front(), f(["barcode", "manufacturer"])])).toEqual({ allowed: true, mode: "complete", missing: [] });
  });
  it("front only → rejected, lists what is missing", () => {
    expect(elig([front()])).toEqual({ allowed: false, mode: null, missing: ["barcode", "manufacturer"] });
  });
  it("one unreadable barcode attempt → not yet", () => {
    expect(elig([front(), unreadableBack()]).allowed).toBe(false);
  });
  it("eligible no-barcode scan (retry threshold reached, exact variant, no conflict) → allowed without barcode", () => {
    expect(elig([front(), unreadableBack(), f([])])).toEqual({ allowed: true, mode: "without_barcode", missing: ["barcode"] });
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
