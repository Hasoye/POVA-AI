import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { classifyUpload, uploadGuidance } from "@/lib/scan/upload-inspection";

vi.mock("server-only", () => ({}));
const { processImage, uploadBlockingIssues } = await import("@/lib/server/image");

/**
 * Phase 35 — photo UPLOAD inspection. The live camera's checks (processImage().issues) are asserted unchanged on the
 * same photos: the upload pathway is separate, never a relaxed global threshold.
 */
async function label(opts: { blownShare?: number; blur?: number; dark?: boolean }): Promise<Uint8Array> {
  const w = 1200, h = 1600;
  const lines = Array.from({ length: 40 }, (_, i) => `<rect x="320" y="${260 + i * 26}" width="${300 + (i % 5) * 50}" height="6" fill="#0a0a5a"/>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <rect width="100%" height="100%" fill="${opts.dark ? "#070707" : "#1f7a3a"}"/>
    <rect x="300" y="200" width="600" height="1200" fill="${opts.dark ? "#0c0c0c" : "#2e9a4c"}" stroke="#143ca0" stroke-width="8"/>
    ${opts.dark ? "" : lines}
    ${opts.blownShare ? `<rect x="0" y="0" width="${w}" height="${h * opts.blownShare}" fill="#ffffff"/>` : ""}
  </svg>`;
  let img = sharp(Buffer.from(svg)).jpeg({ quality: 92 });
  if (opts.blur) img = sharp(await img.toBuffer()).blur(opts.blur).jpeg({ quality: 92 });
  return new Uint8Array(await img.toBuffer());
}
const gate = async (b: Uint8Array) => { const p = await processImage(b); return { camera: p.issues, upload: await uploadBlockingIssues(p.bytes, p.width, p.height) }; };

describe("upload gate vs camera checks (the camera is unchanged)", () => {
  it("a glossy pack with a LOCAL reflection (≈25% blown): the camera rejects it as before; an upload is read", async () => {
    const g = await gate(await label({ blownShare: 0.25 }));
    expect(g.camera).toContain("glare"); // unchanged camera behaviour
    expect(g.upload).toEqual([]); // the reading decides what is legible
  });
  it("glare over most of the photo is still blocked for uploads (never reaches the reading)", async () => {
    expect((await gate(await label({ blownShare: 0.7 }))).upload).toContain("glare");
  });
  it("an almost black photo and a photo with no detail are blocked for uploads too", async () => {
    expect((await gate(await label({ dark: true }))).upload).toContain("poor_lighting");
    expect((await gate(await label({ blur: 40 }))).upload).toContain("blur");
  });
  it("a clean label passes both", async () => {
    const g = await gate(await label({}));
    expect(g.camera).toEqual([]);
    expect(g.upload).toEqual([]);
  });
});

describe("classifyUpload: readable / partially readable / unusable", () => {
  it("no problem → readable", () => {
    expect(classifyUpload({ blocking: [], frameIssues: [], found: ["product_identity", "packaging"] }).state).toBe("readable");
  });
  it("local glare but the name and brand are legible → partial: kept, nothing marked as a frame problem", () => {
    const r = classifyUpload({ blocking: [], frameIssues: ["glare"], found: ["product_identity", "packaging"] });
    expect(r).toEqual({ state: "partial", issues: [], local: ["glare"] });
  });
  it("legible manufacturer details alone also keep a photo", () => {
    expect(classifyUpload({ blocking: [], frameIssues: ["blur"], found: ["manufacturer"] }).state).toBe("partial");
  });
  it("glare with only the pack shape visible → unusable (packaging alone is not legible evidence)", () => {
    expect(classifyUpload({ blocking: [], frameIssues: ["glare"], found: ["packaging"] })).toEqual({ state: "unusable", issues: ["glare"], local: [] });
  });
  it("severe problems → unusable, whatever was found", () => {
    expect(classifyUpload({ blocking: ["glare"], frameIssues: [], found: [] }).state).toBe("unusable");
  });
});

describe("uploadGuidance: one instruction from the photo's own findings", () => {
  it("names the detail the reflection hides — only when the reading reported it", () => {
    expect(uploadGuidance({ state: "partial", issues: [], local: ["glare"], unclear: [{ detail: "manufacturer", reason: "glare" }] })).toBe("Reduce glare over the manufacturer details");
    expect(uploadGuidance({ state: "partial", issues: [], local: ["glare"], unclear: [{ detail: "batch_expiry", reason: "too_small" }] })).toBe("Move closer to the batch or expiry date");
    expect(uploadGuidance({ state: "partial", issues: [], local: ["glare"], unclear: [] })).toBe("Reduce glare on the label"); // no invented location
  });
  it("different problems give different instructions (no repeated generic text)", () => {
    const texts = (["glare", "blur", "too_far", "out_of_frame", "poor_lighting"] as const).map((i) => uploadGuidance({ state: "unusable", issues: [i], local: [], unclear: [] }));
    expect(new Set(texts).size).toBe(5);
    expect(texts).not.toContain("Tilt the product slightly");
  });
  it("a readable photo with nothing unclear is never asked to be replaced", () => {
    expect(uploadGuidance({ state: "readable", issues: [], local: [], unclear: [] })).toBeNull();
  });
  it("barcode partly cut off → show the full barcode", () => {
    expect(uploadGuidance({ state: "unusable", issues: ["out_of_frame"], local: [], unclear: [{ detail: "barcode", reason: "partially_visible" }] })).toBe("Show the full barcode");
  });
});
