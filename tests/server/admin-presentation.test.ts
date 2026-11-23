import { describe, expect, it } from "vitest";
import {
  actorLabel, CATEGORY_LABEL, describeActivity, greeting, label, PACKAGING_LABEL, PATTERN_STATUS, productReadiness, productNameParts, referenceCompleteness,
  overviewRange, suggestFromProductName, relativeDay, requestCoverage, requestKey, SOURCE_LABEL, type AuditLookups
} from "@/lib/admin/presentation";
import { activeHref, type NavItem } from "@/app/admin/AdminNav";

const look: AuditLookups = {
  products: new Map([["p1", "Demo Dairy Strawberry Yoghurt"]]),
  variants: new Map([["v1", "Demo Dairy Strawberry Yoghurt · 500 ml"]]),
  versions: new Map([["pv1", "Demo Dairy Strawberry Yoghurt · 500 ml · 2026 design"]])
};
const row = (object_type: string, action: string, after: Record<string, unknown> | null, before: Record<string, unknown> | null = null, actor: string | null = "u1") =>
  ({ object_type, action, after_state: after, before_state: before, actor, actor_role: "admin" });

describe("human-readable labels (stored values unchanged)", () => {
  it("formats enums for people", () => {
    expect(label(CATEGORY_LABEL, "packaged_food")).toBe("Packaged food");
    expect(label(PACKAGING_LABEL, "box_carton")).toBe("Box / carton");
    expect(label(SOURCE_LABEL, "internal_verified")).toBe("Internally verified");
    expect(label(SOURCE_LABEL, "manufacturer_security")).toBe("Manufacturer security evidence");
    expect(label(CATEGORY_LABEL, "something_new")).toBe("Something new"); // unknown values still readable
  });
  it("explains that early pattern stages never act against products", () => {
    expect(PATTERN_STATUS.reported?.meaning).toMatch(/not used against products/);
    expect(PATTERN_STATUS.under_review?.meaning).toMatch(/not used against products/);
    expect(PATTERN_STATUS.corroborated?.meaning).toMatch(/may inform/);
  });
});

describe("reference completeness", () => {
  it("counts structured views and names missing required ones", () => {
    expect(referenceCompleteness(["front", "seal_cap", "barcode"])).toEqual({ captured: 3, total: 12, missingRequired: ["Back"], complete: false });
    expect(referenceCompleteness(["front", "back"]).complete).toBe(true); // barcode / batch photos are optional
    expect(referenceCompleteness(["front", "back", "barcode", "batch_expiry"]).complete).toBe(true);
  });
  it("legacy 'detail' photos don't count as a structured view", () => {
    expect(referenceCompleteness(["front", "detail"]).captured).toBe(1);
  });
});

describe("product readiness", () => {
  const base = { isSupported: false, versions: 1, trustedRefs: 0, openRefs: 0, incompleteOpenRefs: 0 };
  it("walks the onboarding steps in order", () => {
    expect(productReadiness({ ...base, versions: 0 }).label).toBe("Missing packaging");
    expect(productReadiness({ ...base, openRefs: 1, incompleteOpenRefs: 1 }).label).toBe("Reference incomplete");
    expect(productReadiness({ ...base, openRefs: 1 }).label).toBe("Awaiting approval");
    expect(productReadiness(base).label).toBe("Missing reference");
    expect(productReadiness({ ...base, trustedRefs: 1 }).label).toBe("Scanning not enabled");
    expect(productReadiness({ ...base, trustedRefs: 1, isSupported: true })).toMatchObject({ label: "Ready for scanning", tone: "good" });
  });
  it("is never 'Ready' without a trusted reference, even if scanning was enabled", () => {
    expect(productReadiness({ ...base, isSupported: true }).label).not.toBe("Ready for scanning");
  });
});

describe("simple product form → catalogue fields", () => {
  it("suggests brand (first word) and size (trailing quantity) from the name on the pack", () => {
    expect(suggestFromProductName("Nivea Nourishing Body Lotion 400 ml")).toEqual({ brand: "Nivea", size: "400 ml" });
    expect(suggestFromProductName("Panadol Extra 20 tablets")).toEqual({ brand: "Panadol", size: "20 tablets" });
    expect(suggestFromProductName("Peak Milk 400g")).toEqual({ brand: "Peak", size: "400g" });
    expect(suggestFromProductName("Indomie Chicken")).toEqual({ brand: "Indomie", size: "" });
    expect(suggestFromProductName("  ")).toEqual({ brand: "", size: "" });
  });
  it("stores the product name without the brand prefix and size suffix", () => {
    expect(productNameParts("Nivea Nourishing Body Lotion 400 ml", "Nivea", "400 ml")).toEqual({ brand: "Nivea", name: "Nourishing Body Lotion", size: "400 ml" });
    // A corrected multi-word brand is honoured.
    expect(productNameParts("Johnson's Baby Oil 200 ml", "Johnson's Baby", "200 ml").name).toBe("Oil");
    // Case and spacing differences are tolerated.
    expect(productNameParts("NIVEA  Soft Cream 100ml", "Nivea", "100ml").name).toBe("Soft Cream");
    // A name that doesn't start with the brand keeps its wording.
    expect(productNameParts("Body Lotion 400 ml", "Nivea", "400 ml").name).toBe("Body Lotion");
    // Never empty: falls back to the full name.
    expect(productNameParts("Nivea", "Nivea", "").name).toBe("Nivea");
  });
});

describe("product requests", () => {
  it("groups names regardless of case and punctuation", () => {
    expect(requestKey("  CeraVe   Moisturising-Lotion! ")).toBe(requestKey("cerave moisturising lotion"));
  });
  it("maps coverage to the next step", () => {
    expect(requestCoverage(null)).toMatchObject({ label: "Not supported", action: "add_product" });
    expect(requestCoverage({ isSupported: false, trustedRefs: 0 })).toMatchObject({ label: "Product exists · No trusted reference", action: "create_reference" });
    expect(requestCoverage({ isSupported: true, trustedRefs: 2 })).toMatchObject({ state: "supported" });
  });
});

describe("activity log in plain language", () => {
  it("describes inserts with readable subjects instead of table names and UUIDs", () => {
    const a = describeActivity(row("product_variants", "insert", { id: "x", product_id: "p1", name: "Strawberry", net_content: "500 ml" }), look);
    expect(a).toEqual({ title: "Product variant added", subject: "Demo Dairy Strawberry Yoghurt · Strawberry · 500 ml" });
    expect(describeActivity(row("manufacturers", "update", { name: "Demo Dairy Ltd" }, { name: "Demo Dairy" }), look)).toEqual({ title: "Manufacturer updated", subject: "Demo Dairy Ltd" });
    expect(describeActivity(row("verification_rule_versions", "insert", { version: "2026.11.1" }, null, null), look)).toEqual({ title: "Verification rule version created", subject: "2026.11.1" });
  });
  it("names meaningful state changes", () => {
    expect(describeActivity(row("genuine_references", "update", { status: "verified", packaging_version_id: "pv1", batch_lot: "B1" }, { status: "pending" }), look))
      .toEqual({ title: "Trusted reference verified", subject: "Demo Dairy Strawberry Yoghurt · 500 ml · 2026 design · batch B1" });
    expect(describeActivity(row("verification_rule_versions", "update", { is_active: true, version: "2026.12.1" }, { is_active: false }), look).title).toBe("Verification rule version activated");
    expect(describeActivity(row("counterfeit_patterns", "update", { status: "confirmed", title: "Logo spacing" }, { status: "reported" }), look).title).toBe("Counterfeit pattern marked confirmed");
    expect(describeActivity(row("product_variants", "update", { is_supported: true, product_id: "p1" }, { is_supported: false }), look).title).toBe("Scanning enabled for product");
  });
  it("describes review events with what was queued or decided", () => {
    expect(describeActivity(row("admin_reviews", "insert", { subject_type: "user_report" }, null, null), look)).toEqual({ title: "Queued for human review", subject: "Customer report" });
    expect(describeActivity(row("review_decisions", "insert", { decision: "result_upheld" }), look)).toEqual({ title: "Review decision recorded", subject: "Result upheld" });
  });
  it("labels the actor; system changes say System", () => {
    expect(actorLabel(null, new Map(), "service")).toBe("System");
    expect(actorLabel("u1", new Map([["u1", "dev-admin@pova.test"]]), "admin")).toBe("dev-admin@pova.test");
    expect(actorLabel("u2", new Map(), "admin")).toBe("Admin");
  });
});

describe("dates", () => {
  it("greets by Lagos time of day", () => {
    expect(greeting(new Date("2026-11-23T08:00:00Z"))).toBe("Good morning"); // 09:00 WAT
    expect(greeting(new Date("2026-11-23T13:30:00Z"))).toBe("Good afternoon"); // 14:30 WAT
    expect(greeting(new Date("2026-11-23T19:00:00Z"))).toBe("Good evening");
  });
  it("says today / yesterday", () => {
    const now = new Date("2026-11-23T12:00:00Z");
    expect(relativeDay("2026-11-23T01:00:00Z", now)).toBe("today");
    expect(relativeDay("2026-11-22T12:00:00Z", now)).toBe("yesterday");
    expect(relativeDay("2026-11-18T12:00:00Z", now)).toBe("18 Nov");
  });
});

describe("admin navigation", () => {
  const items: NavItem[] = [
    { href: "/admin", label: "Overview", match: ["/admin"] },
    { href: "/admin/catalogue", label: "Products", match: ["/admin/catalogue", "/admin/variants"] },
    { href: "/admin/references", label: "Trusted References", match: ["/admin/references"] },
    { href: "/admin/reviews", label: "Scan Reviews", match: ["/admin/reviews"] }
  ];
  it("has exactly one active item, including on detail pages", () => {
    expect(activeHref("/admin", items)).toBe("/admin");
    expect(activeHref("/admin/variants/123", items)).toBe("/admin/catalogue");
    expect(activeHref("/admin/reviews/abc", items)).toBe("/admin/reviews");
    expect(activeHref("/admin/references", items)).toBe("/admin/references");
    expect(activeHref("/admin/referencesX", items)).toBeNull(); // no prefix false-positives
  });
});

describe("overview date range (Lagos time)", () => {
  // 23 Nov 2026, 17:30 in Lagos.
  const now = new Date("2026-11-23T16:30:00Z");
  it("daily = today, from Lagos midnight", () => {
    const r = overviewRange({ range: "daily" }, now);
    expect([r.from, r.to]).toEqual(["2026-11-23", "2026-11-23"]);
    expect(r.start.toISOString()).toBe("2026-11-22T23:00:00.000Z");
    expect(r.end.toISOString()).toBe("2026-11-23T23:00:00.000Z");
    expect(r.label).toBe("23 Nov 2026");
  });
  it("weekly = last 7 days and is the default; monthly = last 30 days", () => {
    expect(overviewRange({}, now)).toMatchObject({ key: "weekly", from: "2026-11-17", to: "2026-11-23", label: "17 Nov 2026 – 23 Nov 2026" });
    expect(overviewRange({ range: "nonsense" }, now).key).toBe("weekly");
    expect(overviewRange({ range: "monthly" }, now)).toMatchObject({ from: "2026-10-25", to: "2026-11-23" });
  });
  it("custom uses an inclusive day range", () => {
    const r = overviewRange({ range: "custom", from: "2026-11-01", to: "2026-11-10" }, now);
    expect(r).toMatchObject({ key: "custom", error: null, from: "2026-11-01", to: "2026-11-10" });
    expect(r.start.toISOString()).toBe("2026-10-31T23:00:00.000Z");
    expect(r.end.toISOString()).toBe("2026-11-10T23:00:00.000Z"); // end of 10 Nov
  });
  it("invalid custom ranges fall back to the last 7 days with a clear message", () => {
    expect(overviewRange({ range: "custom", from: "2026-11-10", to: "2026-11-01" }, now).error).toMatch(/start date must be on or before/);
    expect(overviewRange({ range: "custom", from: "2026-12-01", to: "2026-12-02" }, now).error).toMatch(/future/);
    expect(overviewRange({ range: "custom", from: "2024-01-01", to: "2026-11-01" }, now).error).toMatch(/366 days/);
    expect(overviewRange({ range: "custom", from: "2026-13-45", to: "2026-11-01" }, now).error).toBeTruthy();
    const empty = overviewRange({ range: "custom" }, now);
    expect(empty).toMatchObject({ key: "custom", error: null }); // just opened: no error yet
    expect(empty.start.toISOString()).toBe("2026-11-16T23:00:00.000Z");
  });
});
