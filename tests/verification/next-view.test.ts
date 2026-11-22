import { describe, expect, it } from "vitest";
import { scanProgress, viewLabel, viewOf, type BarcodeNeed, type FrameEvidence, type PackagingType } from "@/lib/scan/evidence";
import { parseStages, STAGE_KEYS } from "@/lib/scan/stages";

const run = (packagingType: PackagingType, frames: FrameEvidence[], requireBatchExpiry = false, barcodeNeededFor: BarcodeNeed | null = null) =>
  scanProgress({ packagingType, frames, requireBatchExpiry, barcodeNeededFor });
const f = (found: FrameEvidence["found"], issues: FrameEvidence["issues"] = []): FrameEvidence => ({ frameId: Math.random().toString(36), issues, found });

describe("adaptive next-view guidance", () => {
  it("empty: starts with the front, with a contextual action", () => {
    const p = run("other_unknown", []);
    expect(p.next).toMatchObject({ view: "front", request: "show_front", action: "Upload front view" });
    expect(p.canContinueWithoutBarcode).toBe(false);
  });

  it("flat sachet: front → back of the package (barcode + manufacturer)", () => {
    const p = run("sachet_pouch", [f(["product_identity", "packaging"])]);
    expect(p.next).toMatchObject({ view: "back", title: "Next: Back of the package", action: "Upload back view" });
    expect(p.next?.reason).toMatch(/barcode and manufacturer/);
  });

  it("carton: back first, a side panel only if the back didn't carry the details", () => {
    expect(run("box_carton", [f(["product_identity", "packaging"])]).next).toMatchObject({ view: "back", title: "Next: Back of the box" });
    const p = run("box_carton", [f(["product_identity", "packaging"]), f([])]);
    expect(p.next).toMatchObject({ view: "side", action: "Upload another side" });
  });

  it("bottle/jar: asks for the back label, then a turn", () => {
    expect(run("bottle", [f(["product_identity", "packaging"])]).next).toMatchObject({ view: "back", title: "Next: Back label", action: "Upload back label" });
    expect(run("jar", [f(["product_identity", "packaging"]), f([])]).next).toMatchObject({ view: "side", request: "rotate_slowly" });
  });

  it("unreadable barcode after the back: asks for a closer barcode photo (never typed digits)", () => {
    const p = run("sachet_pouch", [f(["product_identity", "packaging"]), f(["manufacturer"])]);
    expect(p.next).toMatchObject({ view: "barcode", request: "show_barcode", title: "One more detail needed: Barcode", action: "Upload barcode photo" });
    expect(p.next?.reason).toBe("We couldn't read the barcode clearly. Upload a closer photo of the barcode.");
    expect(p.canContinueWithoutBarcode).toBe(false);
    expect(JSON.stringify(p)).not.toMatch(/type|enter|number|digits|manual/i);
  });

  it("repeated unreadable barcode: still asks for a photo, and may continue under the normal rules", () => {
    const p = run("sachet_pouch", [f(["product_identity", "packaging"]), f(["manufacturer"]), f([])]);
    expect(p.next).toMatchObject({ view: "barcode", action: "Upload barcode photo" });
    expect(p.next?.reason).toMatch(/still couldn't read the barcode/);
    expect(p.canContinueWithoutBarcode).toBe(true);
    expect(p.sufficient).toBe(false); // continuing is not "enough evidence"; the engine decides the verdict
    expect(JSON.stringify(p)).not.toMatch(/type the|enter|digits|manual/i);
  });

  it("continuing without a barcode is only offered when the barcode is the sole missing item", () => {
    expect(run("sachet_pouch", [f(["product_identity", "packaging"]), f([]), f([])]).canContinueWithoutBarcode).toBe(false); // manufacturer missing too
    expect(run("sachet_pouch", [f(["product_identity", "packaging"])]).canContinueWithoutBarcode).toBe(false); // nothing tried yet
  });

  it("never offered when the barcode is needed to pin down the exact product/variant", () => {
    const p = run("sachet_pouch", [f(["product_identity", "packaging"]), f(["manufacturer"]), f([])], false, "identification");
    expect(p.canContinueWithoutBarcode).toBe(false);
    expect(p.next).toMatchObject({ view: "barcode", action: "Upload barcode photo" });
    expect(p.next?.reason).toMatch(/confirm exactly which product/);
  });

  it("never offered when the photos disagree on an important detail", () => {
    const p = run("sachet_pouch", [f(["product_identity", "packaging"]), f(["manufacturer"]), f([]), f([])], false, "conflict");
    expect(p.canContinueWithoutBarcode).toBe(false);
    expect(p.next?.reason).toMatch(/different product details/);
  });

  it("needs the other required evidence too (e.g. medicine batch/expiry)", () => {
    const p = run("box_carton", [f(["product_identity", "packaging"]), f(["manufacturer"]), f([])], true);
    expect(p.canContinueWithoutBarcode).toBe(false); // batch/expiry still missing
  });

  it("a readable barcode photo after failures makes evidence sufficient; removing it re-opens the request", () => {
    const front = f(["product_identity", "packaging"]);
    const back = f(["manufacturer"]);
    const code = f(["barcode"]);
    expect(run("sachet_pouch", [front, back, code]).sufficient).toBe(true);
    expect(run("sachet_pouch", [front, back]).next?.view).toBe("barcode");
  });

  it("medicine carton: batch/expiry last, pointing at the bottom/flap", () => {
    const p = run("box_carton", [f(["product_identity", "packaging"]), f(["barcode", "manufacturer"])], true);
    expect(p.next).toMatchObject({ view: "expiry", request: "show_bottom", action: "Upload expiry details" });
  });

  it("sufficiency comes from evidence, not photo count", () => {
    expect(run("sachet_pouch", [f(["product_identity", "packaging"]), f([]), f([])]).sufficient).toBe(false);
    const done = run("sachet_pouch", [f(["product_identity", "packaging", "barcode", "manufacturer"])]);
    expect(done.sufficient).toBe(true);
    expect(done.next).toBeNull();
  });

  it("removing the back re-opens the request (pure recomputation)", () => {
    const front = f(["product_identity", "packaging"]);
    const back = f(["barcode", "manufacturer"]);
    expect(run("sachet_pouch", [front, back]).sufficient).toBe(true);
    expect(run("sachet_pouch", [front]).next?.view).toBe("back");
  });

  it("a blurred photo is not evidence", () => {
    const p = run("sachet_pouch", [f(["product_identity", "packaging"], ["blur"])]);
    expect(p.next?.view).toBe("front");
  });
});

describe("camera instructions", () => {
  it("every next view carries one short camera instruction", () => {
    const cases: [PackagingType, FrameEvidence[], boolean][] = [
      ["other_unknown", [], false],
      ["sachet_pouch", [f(["product_identity", "packaging"])], false],
      ["box_carton", [f(["product_identity", "packaging"]), f([])], false],
      ["bottle", [f(["product_identity", "packaging"])], false],
      ["jar", [f(["product_identity", "packaging"]), f([])], false],
      ["sachet_pouch", [f(["product_identity", "packaging"]), f(["manufacturer"])], false],
      ["box_carton", [f(["product_identity", "packaging"]), f(["barcode", "manufacturer"])], true]
    ];
    for (const [type, frames, med] of cases) {
      const n = run(type, frames, med).next;
      expect(n?.short, `${type}`).toBeTruthy();
      expect(n?.short.length ?? 99).toBeLessThanOrEqual(40);
      expect(n?.short).not.toMatch(/\./); // a single instruction, not a paragraph
    }
    expect(run("sachet_pouch", [f(["product_identity", "packaging"])]).next?.short).toBe("Show the back of the package");
    expect(run("jar", [f(["product_identity", "packaging"]), f([])]).next?.short).toBe("Rotate slightly to show the label");
    expect(run("sachet_pouch", [f(["product_identity", "packaging"]), f(["manufacturer"])]).next?.short).toBe("Move closer to the barcode");
  });
});

describe("checkpoint targets of the next step", () => {
  it("names the evidence checkpoints the next step collects (only those still missing)", () => {
    expect(run("box_carton", []).next?.targets).toEqual(["product_identity", "packaging"]);
    expect(run("box_carton", [f(["product_identity", "packaging"])]).next?.targets).toEqual(["barcode", "manufacturer"]);
    expect(run("sachet_pouch", [f(["product_identity", "packaging"]), f(["manufacturer"])]).next?.targets).toEqual(["barcode"]);
    expect(run("box_carton", [f(["product_identity", "packaging"]), f(["barcode", "manufacturer"])], true).next?.targets).toEqual(["batch_expiry"]);
  });
});

describe("view labels", () => {
  it("infers what a photo shows from its evidence", () => {
    expect(viewOf(["product_identity", "packaging"], "show_back_label")).toBe("front");
    expect(viewOf(["barcode", "manufacturer", "batch_expiry"], null)).toBe("back");
    expect(viewOf(["manufacturer"], "show_manufacturer_details")).toBe("manufacturer");
    expect(viewOf([], "show_back_label")).toBe("back");
    expect(viewOf([], null)).toBe("extra");
    expect(viewOf(["manufacturer"], "show_barcode")).toBe("barcode"); // a barcode attempt stays labelled as one
  });
  it("uses package-appropriate names", () => {
    expect(viewLabel("back", "bottle")).toBe("Back label");
    expect(viewLabel("back", "sachet_pouch")).toBe("Back");
  });
});

describe("verification stages", () => {
  it("parses only known stages and statuses, in pipeline order", () => {
    const s = parseStages([{ key: "views", status: "done", note: "2 views reviewed" }, { key: "evil", status: "done" }, { key: "identify", status: "bogus" }]);
    expect(s?.map((x) => x.key)).toEqual([...STAGE_KEYS]);
    expect(s?.[0]).toEqual({ key: "identify", status: "pending" });
    expect(s?.[1]).toEqual({ key: "views", status: "done", note: "2 views reviewed" });
    expect(parseStages(null)).toBeNull();
  });
});
