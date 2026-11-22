import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { createDevStandinProvider } = await import("@/lib/server/ai-dev-standin");

const solid = async (r: number, g: number, b: number) =>
  (await sharp({ create: { width: 64, height: 80, channels: 3, background: { r, g, b } } }).jpeg().toBuffer()).toString("base64");

describe("development AI stand-in (test fixtures)", () => {
  it("can never be created in production", () => {
    expect(() => createDevStandinProvider("production")).toThrow(/never available in production/);
  });

  it("magenta front = Demo Dairy pouch (adaptive pouch path)", async () => {
    const p = createDevStandinProvider("test");
    expect(await p.analyzeFrame(await solid(200, 30, 200), "show_front")).toMatchObject({ packagingType: "sachet_pouch", found: ["product_identity", "packaging"] });
    // the hook applies to the front only; a magenta back photo is not a pouch front
    expect((await p.analyzeFrame(await solid(200, 30, 200), "show_back_label"))?.packagingType).not.toBe("sachet_pouch");
  });

  it("default frame = Demo Dairy carton", async () => {
    const p = createDevStandinProvider("development");
    expect((await p.analyzeFrame(await solid(240, 240, 240), "show_front"))?.packagingType).toBe("box_carton");
  });
});
