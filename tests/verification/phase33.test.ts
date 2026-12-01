import { describe, expect, it } from "vitest";
import { scanProgress, type FrameEvidence, type PackagingType, type Surface } from "@/lib/scan/evidence";
import { limitationText, type InspectedFrame } from "@/lib/scan/inspection";
import { viewDetails } from "@/lib/scan/view-details";
import { compareReference, photoCorrections, type RegisteredProduct } from "@/lib/references/consistency";
import { emptyExtraction, toSuggestions, type ReferenceExtraction } from "@/lib/references/extraction";

/** Phase 33 — concise limitation wording, manufacturer guidance with an old unclear sighting, per-photo details, admin corrections. */
const f = (found: FrameEvidence["found"], surface: Surface | null, extra: Partial<InspectedFrame> = {}): InspectedFrame => ({
  frameId: Math.random().toString(36), issues: [], found,
  surfaces: surface ? [{ surface, confidence: "high", visibility: "full" }] : [{ surface: "other", confidence: "low", visibility: "partial" }],
  ...extra
});
const run = (type: PackagingType, frames: InspectedFrame[]) =>
  scanProgress({ packagingType: type, structure: "confirmed", frames, requireBatchExpiry: false, attempts: [], budgetLeft: null, barcodeNeededFor: null });

describe("assessment limitations: one short line each, every condition kept distinct", () => {
  it("the examples from the brief", () => {
    expect(limitationText("barcode_not_detected")).toBe("No barcode detected.");
    expect(limitationText("manufacturer_unreadable")).toBe("Manufacturer details unclear.");
    expect(limitationText("surfaces_incomplete")).toBe("Packaging partially inspected.");
    expect(limitationText("inspection_limit")).toBe("Inspection incomplete.");
    expect(limitationText("identity_unclear")).toBe("Product name unclear.");
  });
  it("not present / not detected / not found / unreadable / partly visible never share a text", () => {
    for (const d of ["barcode", "manufacturer", "batch_expiry"]) {
      const texts = ["absent", "not_detected", "not_found", "unreadable", "partial"].map((s) => limitationText(`${d}_${s}`));
      expect(new Set(texts).size).toBe(5);
      expect(texts.every((t) => !!t && t.length <= 60)).toBe(true);
    }
    expect(limitationText("barcode_absent")).toBe("No barcode on the packaging."); // confirmed absent only
    expect(limitationText("barcode_not_found")).toBe("Barcode not found during the scan."); // the person couldn't find it
    expect(limitationText("barcode_partial")).toBe("Barcode only partly visible.");
    expect(limitationText("something_else")).toBeNull(); // unknown codes keep their stored text
  });
});

describe("manufacturer request in the live (model-suggestion) pathway", () => {
  it("an OLDER unclear sighting no longer replaces 'Show manufacturer details (usually on the back)'", () => {
    const blurredBack = f(["barcode"], "back", { unclear: [{ detail: "manufacturer", reason: "too_small" }] });
    const later = f(["barcode"], "left_side", { suggestion: { action: "turn_over", target: "any" } });
    const p = run("box_carton", [f(["product_identity", "packaging"], "front"), blurredBack, later]);
    expect(p.inspection.current).toBe("manufacturer");
    expect(p.next?.short).toBe("Show manufacturer details (usually on the back)");
  });
  it("while the latest photo shows the manufacturer text unreadable, the fix for THAT is asked for", () => {
    const blurredBack = f(["barcode"], "back", { unclear: [{ detail: "manufacturer", reason: "too_small" }] });
    const p = run("box_carton", [f(["product_identity", "packaging"], "front"), blurredBack]);
    expect(p.next?.short).not.toBe("Show manufacturer details (usually on the back)");
  });
});

describe("per-photo details (guided upload cards)", () => {
  it("shows the values read from that photo; unclear details are never listed as read", () => {
    const d = viewDetails({ found: ["product_identity", "barcode"], observed: { brand: "Nivea", net_content: "400 ml" }, barcode: "5000000000000", unclear: [{ detail: "manufacturer", reason: "too_small" }] });
    expect(d.find((x) => x.key === "brand")).toMatchObject({ value: "Nivea", state: "read" });
    expect(d.find((x) => x.key === "barcode")).toMatchObject({ value: "5000000000000", state: "read" });
    expect(d.find((x) => x.key === "manufacturer")?.state).not.toBe("read");
  });
  it("nothing is invented: a photo with nothing read lists nothing", () => {
    expect(viewDetails({ found: [], observed: {}, barcode: null })).toEqual([]);
  });
});

describe("Correct the product details — from the stored reading, nothing saved, no AI request", () => {
  const reg: RegisteredProduct = { brand: "Peak", productName: "Instant Milk Powder", variantName: "Instant Milk", netContent: "700 g", manufacturer: "FrieslandCampina WAMCO", barcodes: [] };
  const reading = (p: Partial<ReferenceExtraction>): ReferenceExtraction => ({ ...emptyExtraction(), ...p });
  const read = (value: string, view = "front") => ({ value, status: "read" as const, view: view as never });
  it("corrects clearly different fields, keeps matching ones, ignores unclear readings", () => {
    const x = reading({ brand: read("Peak"), productName: read("Peak Vanilla Milk Powder"), netContent: read("1 kg"), variant: read("Vanilla"),
      manufacturer: { value: "Someone Else Ltd", status: "unclear", view: "back" } });
    const c = photoCorrections(reg, compareReference(reg, toSuggestions(x)));
    const by = Object.fromEntries(c.map((i) => [i.field, i]));
    expect(by.size).toMatchObject({ value: "1 kg", was: "700 g" });
    expect(by.variantName).toMatchObject({ value: "Vanilla", was: "Instant Milk" });
    expect(by.brand).toBeUndefined(); // matches → kept
    expect(by.manufacturer).toBeUndefined(); // unclear reading → never applied
    expect(by.productName?.value).toContain("1 kg"); // the full printed name carries the corrected size
  });
  it("a reading that matches the record gives no corrections", () => {
    const x = reading({ brand: read("Peak"), productName: read("Peak Instant Milk Powder 700 g"), netContent: read("700 g"), variant: read("Instant Milk") });
    expect(photoCorrections(reg, compareReference(reg, toSuggestions(x)))).toEqual([]);
  });
});
