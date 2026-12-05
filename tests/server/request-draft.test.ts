import { beforeEach, describe, expect, it } from "vitest";
import { clearAllRequestDrafts, readRequestDraft, saveRequestDraft } from "@/lib/request-draft";

/** Phase 40A release candidate — browser drafts of the Product Not Found form: minimal, per account, per scan. */
class MemoryStorage {
  private m = new Map<string, string>();
  get length() { return this.m.size; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
  dump() { return Object.fromEntries(this.m); }
}
let mem: MemoryStorage;
beforeEach(() => { mem = new MemoryStorage(); (globalThis as unknown as { window: unknown }).window = { sessionStorage: mem }; });

describe("request drafts", () => {
  it("keeps only the product name and manufacturer — never an email", () => {
    saveRequestDraft("ownerA", "scan1", { p: "Cream", m: "Labs" });
    expect(readRequestDraft("ownerA", "scan1")).toEqual({ p: "Cream", m: "Labs" });
    expect(JSON.stringify(mem.dump())).not.toMatch(/@/);
    expect(Object.keys(mem.dump())[0]).not.toMatch(/scan1.*scan1/);
  });
  it("is isolated per scan", () => {
    saveRequestDraft("ownerA", "scan1", { p: "One", m: "" });
    expect(readRequestDraft("ownerA", "scan2")).toBeNull();
  });
  it("another account in the same tab never sees — and deletes — the previous account's drafts", () => {
    saveRequestDraft("ownerA", "scan1", { p: "Private name", m: "" });
    expect(readRequestDraft("ownerB", "scan1")).toBeNull();
    expect(Object.keys(mem.dump())).toHaveLength(0);
  });
  it("expires after 24 hours; clearing both fields removes it; legacy unscoped drafts are removed", () => {
    saveRequestDraft("ownerA", "scan1", { p: "Old", m: "" }, Date.now() - 25 * 3_600_000);
    expect(readRequestDraft("ownerA", "scan1")).toBeNull();
    saveRequestDraft("ownerA", "scan2", { p: "x", m: "" });
    saveRequestDraft("ownerA", "scan2", { p: " ", m: "" });
    mem.setItem("pova:request-draft:scan3", JSON.stringify({ p: "a", e: "someone@example.com" }));
    readRequestDraft("ownerA", "scan2");
    expect(Object.keys(mem.dump())).toHaveLength(0);
  });
  it("sign-out clears every draft", () => {
    saveRequestDraft("ownerA", "scan1", { p: "a", m: "" });
    saveRequestDraft("ownerA", "scan2", { p: "b", m: "" });
    clearAllRequestDrafts();
    expect(Object.keys(mem.dump())).toHaveLength(0);
  });
});
