import { describe, expect, it } from "vitest";
import { matchCatalogue, quantity, sameQuantity, type CatalogueVariant } from "@/lib/catalogue/matching";
import { compareReference, type RegisteredProduct } from "@/lib/references/consistency";
import { expiryBeforeManufacture, formatPackDate, packDateFromParts, parsePackDate } from "@/lib/references/dates";
import { emptyExtraction, ReferenceExtraction, toSuggestions, validGtin } from "@/lib/references/extraction";

// ---------------------------------------------------------------- controlled catalogue fixtures (fictional)
const v = (variantId: string, brand: string, productName: string, netContent: string, over: Partial<CatalogueVariant> = {}): CatalogueVariant =>
  ({ variantId, brand, productName, variantName: "Standard", netContent, manufacturer: null, isSupported: true, ...over });
const CATALOGUE: CatalogueVariant[] = [
  v("dairy-500", "Demo Dairy", "Yoghurt Drink", "500 ml", { manufacturer: "Demo Dairy Ltd" }),
  v("dairy-1l", "Demo Dairy", "Yoghurt Drink", "1 L", { manufacturer: "Demo Dairy Ltd" }),
  v("custard-vanilla", "Fictive", "Custard Powder", "1 kg", { variantName: "Vanilla" }),
  v("custard-milk", "Fictive", "Instant Milk Custard", "700 g"),
  v("custard-straw", "Fictive", "Custard Powder", "1 kg", { variantName: "Strawberry" }),
  v("lotion", "Nivea", "Nourishing Body Lotion", "400 ml", { aliases: ["Body Milk Nourishing"] }),
  v("cream-disabled", "Glow", "Night Cream", "50 ml", { isSupported: false })
];
const match = (o: Parameters<typeof matchCatalogue>[0]) => matchCatalogue(o, CATALOGUE);

describe("catalogue matching: correct and tolerant", () => {
  it("exact product and variant", () => {
    expect(match({ brand: "Demo Dairy", productName: "Yoghurt Drink", netContent: "500 ml" })).toMatchObject({ status: "matched", variantId: "dairy-500" });
  });
  it("reasonable naming differences: case, punctuation, brand and size repeated in the printed name, word order", () => {
    expect(match({ brand: "DEMO DAIRY", productName: "Demo Dairy Yoghurt-Drink 500ML", netContent: "500ML" }).variantId).toBe("dairy-500");
    expect(match({ brand: null, productName: "Demo Dairy Drink Yoghurt", netContent: "0.5 L" }).variantId).toBe("dairy-500");
    expect(match({ brand: "Nivea", productName: "Nivea Body Lotion Nourishing", netContent: "400ml" }).variantId).toBe("lotion");
    expect(match({ brand: "Nivea", productName: "Body Milk Nourishing", netContent: "400 ml" }).variantId).toBe("lotion"); // registered alias
  });
  it("size is compared as a quantity: 1 L = 1000 ml; different sizes of the same product are different variants", () => {
    expect(match({ brand: "Demo Dairy", productName: "Yoghurt Drink", netContent: "1000 ml" }).variantId).toBe("dairy-1l");
    expect(sameQuantity("1 kg", "1000g")).toBe(true);
    expect(sameQuantity("700 g", "1 kg")).toBe(false);
    expect(quantity("20 tablets")).toEqual({ base: "count", amount: 20 });
  });
  it("missing barcode is fine; an unreadable size with two sizes registered stays ambiguous (never a guess)", () => {
    const r = match({ brand: "Demo Dairy", productName: "Yoghurt Drink", netContent: null });
    expect(r.status).toBe("ambiguous");
    expect(r.plausible.sort()).toEqual(["dairy-1l", "dairy-500"]);
  });
  it("different flavours / formulations: decisive when printed, ambiguous when not", () => {
    expect(match({ brand: "Fictive", productName: "Custard Powder", netContent: "1 kg", variant: "Vanilla" }).variantId).toBe("custard-vanilla");
    expect(match({ brand: "Fictive", productName: "Vanilla Custard Powder", netContent: "1kg" }).variantId).toBe("custard-vanilla"); // variant in the name
    const unknown = match({ brand: "Fictive", productName: "Custard Powder", netContent: "1 kg" });
    expect(unknown.status).toBe("ambiguous");
    expect(match({ brand: "Fictive", productName: "Custard Powder", netContent: "1 kg", variant: "Chocolate" }).status).toBe("no_match");
  });
  it("similar but materially different variants are never matched (1 kg Vanilla Custard ≠ 700 g Instant Milk Custard)", () => {
    const r = match({ brand: "Fictive", productName: "Instant Milk Custard", netContent: "1 kg" });
    expect(r.status).toBe("no_match");
    expect(r.diagnostics.find((d) => d.variantId === "custard-milk")?.reasons.join(" ")).toMatch(/size differs/);
  });
  it("brand or manufacturer alone never selects a product", () => {
    expect(match({ brand: "Fictive", productName: "Gravy Granules", netContent: "1 kg" }).status).toBe("no_match");
    expect(match({ brand: null, productName: null, manufacturer: "Demo Dairy Ltd" }).status).toBe("insufficient");
    expect(match({ brand: "Other Brand", productName: "Yoghurt Drink", netContent: "500 ml" }).status).toBe("no_match");
  });
  it("disabled products are still identified (so the result can say 'not supported'), never silently skipped", () => {
    const r = match({ brand: "Glow", productName: "Night Cream", netContent: "50 ml" });
    expect(r.variantId).toBe("cream-disabled");
    expect(r.diagnostics.find((d) => d.variantId === "cream-disabled")?.reasons).toContain("not enabled for scanning");
  });
  it("a newly registered product is matched as soon as it is in the catalogue", () => {
    const withNew = [...CATALOGUE, v("new-tea", "Leafy", "Green Tea Bags", "25 sachets")];
    expect(matchCatalogue({ brand: "Leafy", productName: "Green Tea", netContent: "25 Sachets" }, withNew).variantId).toBe("new-tea");
  });
  it("explains every decision (internal diagnostics only)", () => {
    const r = match({ brand: "Demo Dairy", productName: "Yoghurt Drink", netContent: "500 ml" });
    expect(r.diagnostics.find((d) => d.variantId === "dairy-500")?.reasons).toEqual(expect.arrayContaining(["brand matches", "name matches", "size matches"]));
    expect(r.diagnostics.find((d) => d.variantId === "dairy-1l")?.decision).toBe("rejected");
  });
});

describe("pack dates keep their precision (never an invented day)", () => {
  it("month/year as printed", () => {
    for (const t of ["08/2026", "8-2026", "2026-08", "AUG 2026", "Aug/26", "08.26"]) expect(parsePackDate(t), t).toEqual({ iso: "2026-08-01", precision: "month" });
  });
  it("full dates (DD/MM/YYYY and ISO), validated", () => {
    expect(parsePackDate("15/08/2026")).toEqual({ iso: "2026-08-15", precision: "day" });
    expect(parsePackDate("2026-08-15")).toEqual({ iso: "2026-08-15", precision: "day" });
    expect(parsePackDate("31/02/2026")).toBe("invalid");
    expect(parsePackDate("13/2026")).toBe("invalid");
    expect(parsePackDate("soon")).toBe("invalid");
    expect(parsePackDate("")).toBeNull(); // unknown / not printed
  });
  it("displayed at source precision", () => {
    expect(formatPackDate("2026-08-01", "month")).toBe("08/2026");
    expect(formatPackDate("2026-08-15", "day")).toBe("15/08/2026");
  });
  it("order check at the coarser precision", () => {
    expect(expiryBeforeManufacture({ iso: "2026-08-01", precision: "month" }, { iso: "2026-08-01", precision: "month" })).toBe(false);
    expect(expiryBeforeManufacture({ iso: "2026-08-15", precision: "day" }, { iso: "2026-08-01", precision: "month" })).toBe(false); // same month
    expect(expiryBeforeManufacture({ iso: "2027-01-01", precision: "month" }, { iso: "2026-12-01", precision: "month" })).toBe(true);
  });
  it("from an extraction: a day only when printed", () => {
    expect(packDateFromParts({ year: 2028, month: 8, day: null })).toEqual({ iso: "2028-08-01", precision: "month" });
    expect(packDateFromParts({ year: 2028, month: null, day: null })).toBeNull();
  });
});

const field = (value: string | null, status: "read" | "unclear" | "not_visible" = value ? "read" : "not_visible", view: "front" | "back" | "none" = value ? "front" : "none") => ({ value, status, view });
function reading(over: Partial<ReferenceExtraction> = {}): ReferenceExtraction {
  return ReferenceExtraction.parse({ ...emptyExtraction(), ...over });
}

describe("AI reading of reference photos is validated, never trusted blindly", () => {
  it("barcode check digits: invalid readings are listed as unreadable, not used", () => {
    expect(validGtin("4006381333931")).toBe(true);
    expect(validGtin("4006381333932")).toBe(false);
    const s = toSuggestions(reading({ barcodes: [{ digits: "4006381333931", view: "back" }, { digits: "4006381333932", view: "back" }] }));
    expect(s.barcodes).toEqual(["4006381333931"]);
    expect(s.unreadableBarcodes).toEqual(["4006381333932"]);
  });
  it("missing and unreadable values stay missing / unclear — never filled in", () => {
    const s = toSuggestions(reading({ brand: field("Demo Dairy"), manufacturer: field("Demo D", "unclear", "back"),
      expiry: { text: "EXP 08/2028", day: null, month: 8, year: 2028, status: "read", view: "back" } }));
    expect(s.productName).toEqual({ value: null, status: "not_visible", view: null });
    expect(s.manufacturer.status).toBe("unclear");
    expect(s.expiry.date).toEqual({ iso: "2028-08-01", precision: "month" });
    expect(s.manufactured.date).toBeNull();
  });
  it("an impossible printed date is downgraded to unclear (no corrected or invented date)", () => {
    const s = toSuggestions(reading({ expiry: { text: "31/02/2028", day: 31, month: 2, year: 2028, status: "read", view: "back" } }));
    expect(s.expiry).toMatchObject({ date: null, status: "unclear" });
  });
  it("rejects anything outside the schema (malformed or injected output)", () => {
    expect(ReferenceExtraction.safeParse({ ...emptyExtraction(), approve: true }).success).toBe(false);
    expect(ReferenceExtraction.safeParse({ ...emptyExtraction(), category: { value: "trusted", status: "read" } }).success).toBe(false);
  });
});

const REG: RegisteredProduct = { brand: "Fictive", productName: "Instant Milk Custard", variantName: "Standard", netContent: "700 g", manufacturer: "Fictive Foods Plc", barcodes: [] };
const state = (r: ReturnType<typeof compareReference>, key: string) => r.items.find((i) => i.key === key)?.state;

describe("reference ⇄ product consistency", () => {
  it("photos of a 1 kg Vanilla Custard Powder can't become the reference of a 700 g Instant Milk Custard", () => {
    const r = compareReference(REG, toSuggestions(reading({
      brand: field("Fictive"), productName: field("Vanilla Custard Powder"), netContent: field("1 kg"), variant: field("Vanilla"), manufacturer: field("Fictive Foods Plc", "read", "back")
    })));
    expect(r.blocked).toBe(true);
    expect(state(r, "size")).toBe("conflict");
    expect(state(r, "product")).toBe("conflict");
    expect(r.items.find((i) => i.key === "size")?.note).toBe("The photos show 1 kg, the product is registered as 700 g.");
  });
  it("consistent photos (naming variations tolerated) → no block", () => {
    const r = compareReference(REG, toSuggestions(reading({ brand: field("FICTIVE"), productName: field("Fictive Instant Milk Custard 700g"), netContent: field("0.7 kg"), manufacturer: field("Fictive Foods PLC", "read", "back") })));
    expect(r.blocked).toBe(false);
    expect(r.summary).toBe("consistent");
  });
  it("unreadable or missing details never block on their own (optional evidence)", () => {
    const r = compareReference(REG, toSuggestions(reading({ brand: field("Fictive"), productName: field("Instant Milk Custard"), netContent: field("7?? g", "unclear") })));
    expect(r.blocked).toBe(false);
    expect(state(r, "size")).toBe("unreadable");
    expect(state(r, "barcode")).toBe("missing");
    expect(state(r, "manufacturer")).toBe("missing");
    expect(compareReference(REG, toSuggestions(emptyExtraction())).summary).toBe("nothing_readable");
  });
  it("a different barcode or a different named variant is a material conflict; a barcode not yet registered is not", () => {
    const withBarcode = { ...REG, barcodes: ["5000112637922"] };
    expect(compareReference(withBarcode, toSuggestions(reading({ barcodes: [{ digits: "4006381333931", view: "back" }] }))).blocked).toBe(true);
    expect(compareReference(REG, toSuggestions(reading({ barcodes: [{ digits: "4006381333931", view: "back" }] }))).blocked).toBe(false);
    const flavoured = { ...REG, productName: "Custard Powder", netContent: "1 kg", variantName: "Strawberry" };
    expect(state(compareReference(flavoured, toSuggestions(reading({ productName: field("Custard Powder"), variant: field("Vanilla"), netContent: field("1 kg") }))), "variant")).toBe("conflict");
  });
  it("uncertain observations are surfaced, not blocked (e.g. a variant the record doesn't name)", () => {
    const r = compareReference(REG, toSuggestions(reading({ brand: field("Fictive"), productName: field("Instant Milk Custard"), netContent: field("700 g"), variant: field("Banana") })));
    expect(r.blocked).toBe(false);
    expect(state(r, "variant")).toBe("uncertain");
    expect(r.summary).toBe("needs_attention");
  });
});
