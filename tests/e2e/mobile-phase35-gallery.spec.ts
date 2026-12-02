import { expect, test } from "./pw";
import { installScriptedCamera } from "./support/scripted-camera";
import { guidedGridScenario } from "./support/guided-grid";

/** Phase 35 — the same guided grid in the mobile gallery (opened from the camera screen; the camera itself untouched). */
for (const [w, h] of [[320, 640], [375, 812], [390, 844], [430, 932]] as const) {
  test(`mobile gallery ${w}: two-column grid, optional sides after Front/Back, partial vs unusable`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await installScriptedCamera(page);
    await page.goto("/scan");
    await expect.poll(() => page.getByTestId("camera-capture").getAttribute("data-camera"), { timeout: 10_000 }).toBe("ready");
    await page.getByTestId("open-gallery").click();
    await expect(page.getByTestId("upload-capture")).toBeVisible();
    await guidedGridScenario(page, `mobile-${w}`);
  });
}
