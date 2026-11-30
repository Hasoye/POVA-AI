import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));
const { composePrefill } = await import("@/lib/server/user-actions");

const row = (k: string, v: unknown) => ({ feature_key: `observed_${k}`, value: v });

describe("Product not found prefill (from what the scan already read)", () => {
  it("product name = brand + product name + size, as printed; manufacturer = the legal manufacturer", () => {
    expect(composePrefill([row("brand", "Unlisted Brand"), row("product_name", "Mystery Cream"), row("net_content", "50 ml"), row("manufacturer", "Mystery Labs Ltd")]))
      .toEqual({ productName: "Unlisted Brand Mystery Cream 50 ml", manufacturerName: "Mystery Labs Ltd" });
  });
  it("never invents: no product name read → empty (a brand or a size alone is not a product name); no manufacturer → empty", () => {
    expect(composePrefill([row("brand", "Unlisted Brand"), row("net_content", "50 ml")])).toEqual({ productName: "", manufacturerName: "" });
    expect(composePrefill([])).toEqual({ productName: "", manufacturerName: "" });
  });
  it("the brand is never used as the manufacturer", () => {
    expect(composePrefill([row("brand", "Demo Dairy"), row("product_name", "Yoghurt Drink")]).manufacturerName).toBe("");
  });
  it("doesn't repeat the brand or size when the printed name already contains them", () => {
    expect(composePrefill([row("brand", "Milo"), row("product_name", "Milo Energy Drink 400g"), row("net_content", "400g")]).productName).toBe("Milo Energy Drink 400g");
  });
  it("uses the value most photos agree on (latest on a tie), ignoring non-text values", () => {
    const rows = [row("product_name", "Mystery Creme"), row("product_name", "Mystery Cream"), row("product_name", "mystery  cream"), row("product_name", 42), row("brand", null)];
    expect(composePrefill(rows).productName).toBe("mystery cream");
  });
});

describe("prefill wiring", () => {
  const actions = readFileSync("src/lib/server/user-actions.ts", "utf8");
  const page = readFileSync("src/app/result/[id]/page.tsx", "utf8");
  const form = readFileSync("src/components/RequestVerificationForm.tsx", "utf8");
  const route = readFileSync("src/app/api/scans/[id]/request/route.ts", "utf8");
  it("server-side, from the stored scan, owner-only; no AI call", () => {
    expect(actions).toMatch(/requestPrefill\(userId: string, scanId: string\)[\s\S]*?asUser\(userId[\s\S]*?user_id = \$\{userId\}/);
    expect(actions).not.toMatch(/requestPrefill[\s\S]{0,1500}ai\(\)/);
    expect(page).toMatch(/await requestPrefill\(userId, r\.scanId\)/);
  });
  it("only usable, unpurged photos; the confirmed front first", () => {
    expect(actions).toMatch(/i\.usable and i\.purged_at is null\s*order by\s*exists \([^)]*'front'[^)]*'high'\) desc/);
  });
  it("the kept scan photo is sent by id and copied server-side from the private scan store (never re-uploaded or made public)", () => {
    expect(form).toMatch(/body\.set\("scanImageId", scanImage\.id\)/);
    expect(form).toMatch(/src=\{`\/api\/scans\/\$\{scanId\}\/images\/\$\{scanImage\.id\}`\}/);
    expect(route).toMatch(/if \(kept !== undefined && !UUID_RE\.test\(kept\)\) return fail\(400, "invalid_input"\);/);
    expect(actions).toMatch(/where id = \$\{scanImageId\} and scan_id = \$\{scanId\} and usable and purged_at is null/);
    expect(actions).toMatch(/storage\(\)\.put\("request-images"/);
  });
  it("initial values only: what the person types is never overwritten", () => {
    expect(form).toMatch(/useState\(prefill\?\.productName \?\? ""\)/);
    expect(form).not.toMatch(/useEffect\([^)]*prefill/);
  });
});
