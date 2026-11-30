import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { retryChecklist, RETRY_TIPS } from "@/lib/scan/evidence";
import { RequestInput, MAX_REQUEST_IMAGES } from "@/lib/server/user-actions";

describe("retry checklist (shared by mobile sheet and desktop retry card)", () => {
  it("leads with what actually failed, then the next step, then legibility", () => {
    const items = retryChecklist(["glare"], { short: "Show the back label" });
    expect(items).toEqual([RETRY_TIPS.glare, "Show the back label", "Make sure all text and labels are visible"]);
  });
  it("dynamic: different failures give different guidance", () => {
    expect(retryChecklist(["too_far"], null)[0]).toMatch(/slightly closer/);
    expect(retryChecklist(["blur"], null)[0]).toMatch(/steady/);
    expect(retryChecklist(["out_of_frame"], null)[0]).toMatch(/inside the frame/);
  });
  it("deduplicates (blur + motion blur) and caps at four lines", () => {
    const items = retryChecklist(["blur", "motion_blur", "glare", "too_far", "poor_lighting"], { short: "Show the barcode" });
    expect(new Set(items).size).toBe(items.length);
    expect(items.length).toBeLessThanOrEqual(4);
  });
  it("text_hidden is not repeated by the generic reminder; unknown issues are ignored", () => {
    expect(retryChecklist(["text_hidden", "nonsense"], null)).toEqual(["Make sure all text and labels are visible"]);
  });
});

describe("product request input", () => {
  it("accepts a name, optional manufacturer and a normalised email", () => {
    const r = RequestInput.parse({ productName: "  Golden Penny Semovita ", notifyEmail: " Ada@Example.COM " });
    expect(r).toMatchObject({ productName: "Golden Penny Semovita", notifyEmail: "ada@example.com" });
  });
  it("rejects a too-short name and an invalid email", () => {
    expect(RequestInput.safeParse({ productName: "a" }).success).toBe(false);
    expect(RequestInput.safeParse({ productName: "Milo", notifyEmail: "not-an-email" }).success).toBe(false);
  });
  it("allows at most three extra images", () => expect(MAX_REQUEST_IMAGES).toBe(3));
});
