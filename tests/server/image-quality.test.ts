import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { processImage } = await import("@/lib/server/image");

async function synth(opts: { bg: number; label?: number; blur?: number; blown?: boolean; w?: number; h?: number }): Promise<Uint8Array> {
  const w = opts.w ?? 1200;
  const h = opts.h ?? 1600;
  const lines = Array.from({ length: 40 }, (_, i) => `<rect x="320" y="${260 + i * 26}" width="${300 + (i % 5) * 50}" height="6" fill="#0a0a5a"/>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <rect width="100%" height="100%" fill="rgb(${opts.bg},${opts.bg},${opts.bg})"/>
    <rect x="300" y="200" width="600" height="1200" fill="rgb(${opts.label ?? 248},${opts.label ?? 248},${opts.label ?? 250})" stroke="#143ca0" stroke-width="8"/>
    ${lines}
    ${opts.blown ? `<rect x="0" y="0" width="${w}" height="${h * 0.6}" fill="#ffffff"/>` : ""}
  </svg>`;
  let img = sharp(Buffer.from(svg)).jpeg({ quality: 92 });
  if (opts.blur) img = sharp(await img.toBuffer()).blur(opts.blur).jpeg({ quality: 92 });
  return new Uint8Array(await img.toBuffer());
}

describe("image processing & quality checks (PRD §9, §50)", () => {
  it("sharp, well-lit white packaging passes (not mistaken for glare)", async () => {
    expect((await processImage(await synth({ bg: 230 }))).issues).toEqual([]);
  });
  it("blurry photo is flagged", async () => {
    expect((await processImage(await synth({ bg: 230, blur: 14 }))).issues).toContain("blur");
  });
  it("dark photo is flagged", async () => {
    expect((await processImage(await synth({ bg: 10, label: 30 }))).issues).toContain("poor_lighting");
  });
  it("blown-out highlights are flagged as glare", async () => {
    expect((await processImage(await synth({ bg: 230, blown: true }))).issues).toContain("glare");
  });
  it("real-AI evaluation photos: washed-out label is glare; genuine white packs are not", async () => {
    const { readFileSync } = await import("node:fs");
    const load = (f: string) => new Uint8Array(readFileSync(`tests/ai-eval/fixtures/${f}.jpg`));
    expect((await processImage(load("glare-front"))).issues).toContain("glare");
    for (const f of ["genuine2026-front", "genuine2026-back", "older2025-front", "sticker2026-front", "newer2027-back"]) {
      expect((await processImage(load(f))).issues, f).toEqual([]);
    }
    expect((await processImage(load("blurry-front"))).issues).toContain("blur");
  });
  it("tiny image is flagged as too far", async () => {
    expect((await processImage(await synth({ bg: 230, w: 240, h: 300 }))).issues).toContain("too_far");
  });
  it("strips metadata (EXIF/GPS) and bounds size", async () => {
    const withExif = await sharp(await synth({ bg: 230, w: 3000, h: 4000 }))
      .withMetadata({ exif: { IFD0: { Make: "TestPhone", Copyright: "secret-location" } } })
      .jpeg()
      .toBuffer();
    const out = await processImage(new Uint8Array(withExif));
    const meta = await sharp(Buffer.from(out.bytes)).metadata();
    expect(meta.exif).toBeUndefined();
    expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(2000);
    expect(Buffer.from(out.bytes).includes(Buffer.from("secret-location"))).toBe(false);
  });
});
