import { expect, test } from "./pw";
import { guidedGridScenario } from "./support/guided-grid";

/** Phase 35 — guided upload grid + partial acceptance on the desktop upload page (1440 and 768). */
for (const [w, h] of [[1440, 900], [768, 1024]] as const) {
  test(`desktop upload ${w}: Front/Back first, four optional sides after, partial vs unusable photos`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/scan");
    await expect(page.getByTestId("upload-capture")).toBeVisible();
    await guidedGridScenario(page, `desktop-${w}`);
  });
}
