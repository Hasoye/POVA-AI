import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "./pw";

/**
 * Phase 33 — guided upload (desktop; the mobile gallery uses the same component and logic): Front and Back first,
 * several files in one drop, one card per photo with what was read from it, optional views by packaging, no global
 * mini-check row.
 */
const FRONT = path.join(import.meta.dirname, "fixtures", "product.jpg");
const BACK = path.join(import.meta.dirname, "fixtures", "real", "genuine-back.jpg");

for (const [w, h] of [[1440, 900], [768, 1024]] as const) {
  test(`guided upload ${w}×${h}: two files dropped at once → Front and Back cards with their own readings; optional views offered`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    let creates = 0;
    page.on("request", (r) => { if (r.method() === "POST" && /\/api\/scans$/.test(r.url())) creates++; });
    await page.goto("/scan");
    await expect(page.getByTestId("upload-capture")).toBeVisible();
    await expect(page.getByTestId("ai-checks")).toBeHidden(); // no global mini-check row
    const files = [FRONT, BACK].map((p) => ({ name: path.basename(p), b64: readFileSync(p).toString("base64") }));
    const dt = await page.evaluateHandle((list) => {
      const d = new DataTransfer();
      for (const f of list) d.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: "image/jpeg" }));
      return d;
    }, files);
    const card = page.getByTestId("upload-capture").locator("> div").first();
    await card.dispatchEvent("dragover", { dataTransfer: dt });
    await card.dispatchEvent("drop", { dataTransfer: dt });
    await expect(page.getByTestId("view-card")).toHaveCount(2, { timeout: 20_000 });
    expect(creates).toBe(1); // one scan for both photos
    await expect(page.locator('[data-testid="view-card"][data-slot="front"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="view-card"][data-slot="back"]')).toHaveCount(1);
    // Each card shows the actual values read from THAT photo (dev stand-in: Demo Dairy fixtures).
    await expect(page.locator('[data-testid="view-card"][data-slot="back"] [data-detail="barcode"][data-state="read"]')).toContainText(/\d{8,}/);
    for (const c of await page.getByTestId("view-card").all()) {
      await expect(c.getByTestId("replace-view")).toBeVisible();
      await expect(c.getByTestId("remove-view")).toBeVisible();
    }
    await expect(page.getByTestId("view-misplaced")).toHaveCount(0);
    // Phase 35: the four optional sides appear as boxes in the same grid (no separate optional buttons).
    for (const k of ["left", "right", "top", "bottom"]) await expect(page.getByTestId(`slot-${k}`)).toBeVisible();
    await expect(page.getByTestId("optional-views")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: `test-results/screens/phase33-guided-upload-${w}.png`, fullPage: true });
  });
}
