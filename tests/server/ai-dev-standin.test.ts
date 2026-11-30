import { readFileSync } from "node:fs";
import sharp, { type Sharp } from "sharp";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { createDevStandinProvider } = await import("@/lib/server/ai-dev-standin");

const solid = async (r: number, g: number, b: number) =>
  (await sharp({ create: { width: 64, height: 80, channels: 3, background: { r, g, b } } }).jpeg().toBuffer()).toString("base64");
const F = "tests/e2e/fixtures/";
/** A fixture as the scanner would send it: cropped to the camera frame, re-encoded, optionally transformed. */
const photo = async (file: string, op: (s: Sharp) => Sharp = (s) => s) =>
  (await op(sharp(readFileSync(F + file)).resize(640, 852, { fit: "cover" })).jpeg({ quality: 80 }).toBuffer()).toString("base64");
const surfaceOf = (f: Awaited<ReturnType<ReturnType<typeof createDevStandinProvider>["analyzeFrame"]>>) =>
  f?.surfaces.filter((s) => s.confidence !== "low").map((s) => s.surface) ?? [];

describe("development AI stand-in (test double for the vision model)", () => {
  const p = createDevStandinProvider("test");
  beforeAll(async () => { await p.analyzeFrame(await solid(1, 2, 3), null); }, 60_000); // builds the fixture registry once

  it("can never be created in production", () => {
    expect(() => createDevStandinProvider("production")).toThrow(/never available in production/);
  });

  it("recognises the surface from the photo, never from the request", async () => {
    const front = await photo("product.jpg");
    const back = await photo("real/genuine-back.jpg");
    // Asked for the back, shown the front → it is the front (this used to be answered from the request).
    for (const hint of ["show_front", "show_back_label", "show_barcode", null]) {
      expect(surfaceOf(await p.analyzeFrame(front, hint)), String(hint)).toEqual(["front"]);
      expect(surfaceOf(await p.analyzeFrame(back, hint)), String(hint)).toEqual(["back"]);
    }
    expect(await p.analyzeFrame(front, "show_back_label")).toMatchObject({ found: ["product_identity", "packaging"], barcode: null });
    expect(await p.analyzeFrame(back, "show_front")).toMatchObject({ found: ["barcode", "manufacturer", "batch_expiry"], barcode: "6151100000017" });
  });

  it("a tilted, shifted, zoomed or dimmer front stays the front (or is uncertain) — never the back", async () => {
    const variants = [
      (s: Sharp) => s.rotate(9, { background: "#d8d8dc" }).resize(640, 852, { fit: "cover" }),
      (s: Sharp) => s.rotate(-12, { background: "#9a9a9a" }).resize(640, 852, { fit: "cover" }),
      (s: Sharp) => s.resize(760, 1012).extract({ left: 60, top: 80, width: 640, height: 852 }),
      (s: Sharp) => s.linear(0.7, 0)
    ];
    for (const [file, wrong] of [["product.jpg", "back"], ["unknown-product.jpg", "back"], ["real/genuine-back.jpg", "front"]] as const) {
      for (const v of variants) {
        const seen = surfaceOf(await p.analyzeFrame(await photo(file, v), "show_back_label"));
        expect(seen, file).not.toContain(wrong);
      }
    }
  });

  it("an unrecognisable photo is an uncertain view with nothing legible (no invented surface or evidence)", async () => {
    const noise = (await sharp({ create: { width: 640, height: 852, channels: 3, background: "#808080", noise: { type: "gaussian", mean: 128, sigma: 40 } } }).jpeg().toBuffer()).toString("base64");
    expect(await p.analyzeFrame(noise, "show_back_label")).toMatchObject({ found: [], surfaces: [{ confidence: "low" }], packagingConfidence: "low" });
    expect(await p.analyzeFrame(await solid(240, 240, 240), "show_front")).toMatchObject({ found: [], surfaces: [{ confidence: "low" }] });
  });

  it("colour test photos drive fixed paths, independent of the request", async () => {
    for (const hint of ["show_front", "show_back_label"]) {
      expect(await p.analyzeFrame(await solid(200, 30, 200), hint)).toMatchObject({ packagingType: "sachet_pouch", surfaces: [{ surface: "front" }] });
      expect(await p.analyzeFrame(await solid(30, 60, 210), hint)).toMatchObject({ found: ["manufacturer"], surfaces: [{ surface: "back" }] });
    }
  });

  it("reads the legal manufacturer from the back (not the brand)", async () => {
    expect((await p.analyzeFrame(await photo("real/genuine-back.jpg"), null))?.observed?.manufacturer).toBe("Demo Dairy Ltd");
    expect((await p.analyzeFrame(await photo("product.jpg"), null))?.observed?.manufacturer).toBeNull(); // not printed on the front
    expect((await p.analyzeFrame(await photo("unknown-product-back.jpg"), null))?.observed).toMatchObject({ manufacturer: "Mystery Labs Ltd", brand: "Unlisted Brand" });
  });
});
