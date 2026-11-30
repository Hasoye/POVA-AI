import { describe, expect, it } from "vitest";
import { scanProgress } from "@/lib/scan/evidence";
import { MAX_UPLOAD_BYTES, scanImagePath, validateImageUpload } from "@/lib/security/upload";

describe("adaptive scanning (PRD §7–§10)", () => {
  it("flat product: front then back is enough; stops asking", () => {
    const seen = (surface: "front" | "back") => [{ surface, confidence: "high" as const, visibility: "full" as const }];
    const p = scanProgress({
      packagingType: "sachet_pouch",
      requireBatchExpiry: false,
      frames: [
        { frameId: "1", issues: [], found: ["product_identity", "packaging"], surfaces: seen("front") },
        { frameId: "2", issues: [], found: ["barcode", "manufacturer"], surfaces: seen("back") }
      ]
    });
    expect(p.sufficient).toBe(true);
    expect(p.nextRequest).toBeNull();
  });

  it("asks for the exact missing detail, not a side number", () => {
    const seen = (surface: "front" | "back") => [{ surface, confidence: "high" as const, visibility: "full" as const }];
    const p = scanProgress({ packagingType: "box_carton", requireBatchExpiry: false, frames: [
      { frameId: "1", issues: [], found: ["product_identity", "packaging"], surfaces: seen("front") },
      { frameId: "2", issues: [], found: ["manufacturer"], surfaces: seen("back") }] });
    expect(p.nextRequest).toBe("show_barcode");
    expect(p.items.find((i) => i.item === "barcode")?.captured).toBe(false);
  });

  it("bottle asks for the back label first, then to rotate", () => {
    const seen = (surface: "front" | "back") => [{ surface, confidence: "high" as const, visibility: "full" as const }];
    const front = { frameId: "1", issues: [], found: ["product_identity", "packaging"] as ("product_identity" | "packaging")[], surfaces: seen("front") };
    expect(scanProgress({ packagingType: "bottle", requireBatchExpiry: false, frames: [front] }).nextRequest).toBe("show_back_label");
    const p = scanProgress({ packagingType: "bottle", requireBatchExpiry: false, frames: [front, { frameId: "2", issues: [], found: [], surfaces: seen("back") }] });
    expect(p.nextRequest).toBe("rotate_slowly");
  });

  it("poor-quality frames never count as evidence and give guidance", () => {
    const p = scanProgress({ packagingType: "jar", requireBatchExpiry: false, frames: [{ frameId: "1", issues: ["glare"], found: ["product_identity", "packaging", "barcode", "manufacturer"] }] });
    expect(p.sufficient).toBe(false);
    expect(p.guidance).toBe("Tilt the product slightly.");
  });

  it("medicines require batch/expiry", () => {
    const seen = (surface: "front" | "back") => [{ surface, confidence: "high" as const, visibility: "full" as const }];
    const p = scanProgress({ packagingType: "box_carton", requireBatchExpiry: true, frames: [
      { frameId: "1", issues: [], found: ["product_identity", "packaging"], surfaces: seen("front") },
      { frameId: "2", issues: [], found: ["barcode", "manufacturer"], surfaces: seen("back") }] });
    expect(p.nextRequest).toBe("show_bottom");
  });

  it("offers fallbacks after repeated unproductive frames", () => {
    const frames = Array.from({ length: 6 }, (_, i) => ({ frameId: String(i), issues: ["blur" as const], found: [] }));
    expect(scanProgress({ packagingType: "other_unknown", requireBatchExpiry: false, frames }).offerFallbacks).toBe(true);
  });
});

describe("upload security (PRD §50, §58)", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
  it("accepts real images by magic bytes", () => {
    expect(validateImageUpload(png)).toEqual({ ok: true, type: "image/png", ext: "png" });
  });
  it("rejects wrong type even if named .jpg", () => {
    expect(validateImageUpload(new TextEncoder().encode("<?php echo 1; ?>"))).toEqual({ ok: false, reason: "unsupported_type" });
    expect(validateImageUpload(new TextEncoder().encode("<svg onload=alert(1)>"))).toEqual({ ok: false, reason: "unsupported_type" });
  });
  it("rejects oversized uploads", () => {
    const big = new Uint8Array(MAX_UPLOAD_BYTES + 1);
    big.set(png);
    expect(validateImageUpload(big)).toEqual({ ok: false, reason: "too_large" });
  });
  it("rejects path traversal", () => {
    const u = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
    expect(scanImagePath(u, u, "png")).toBe(`${u}/${u}.png`);
    expect(() => scanImagePath("../../etc", u, "png")).toThrow();
    expect(() => scanImagePath(u, u, "php")).toThrow();
  });
});
