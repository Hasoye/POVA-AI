import { mkdirSync } from "node:fs";
import { test } from "./pw";

/**
 * Phase 39 — homepage visual regression capture. Takes full-page homepage screenshots at fixed viewports so a
 * before/after comparison can be made (HOME_SHOT_DIR picks the folder). Only the top navigation may differ.
 */
const DIR = process.env.HOME_SHOT_DIR ?? "test-results/screens/home";
const SIZES = [[1440, 900], [1280, 800], [320, 640], [375, 667], [390, 844], [430, 932]] as const;

for (const [w, h] of SIZES) {
  test(`homepage capture ${w}×${h}`, async ({ page }) => {
    mkdirSync(DIR, { recursive: true });
    await page.setViewportSize({ width: w, height: h });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await page.evaluate(() => document.fonts.ready);
    await page.waitForLoadState("networkidle");
    await page.screenshot({ path: `${DIR}/home-${w}x${h}-full.png`, fullPage: true, animations: "disabled" });
    await page.screenshot({ path: `${DIR}/home-${w}x${h}-top.png`, animations: "disabled" });
  });
}
