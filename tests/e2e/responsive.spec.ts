import path from "node:path";
import { expect, test } from "./pw";
import { expectNoManualBarcodeEntry, noHorizontalOverflow, solidPng } from "./helpers";

const SIZES = [
  { name: "mobile-375", width: 375, height: 812 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "laptop-1280", width: 1280, height: 800 },
  { name: "desktop-1440", width: 1440, height: 900 }
];

for (const s of SIZES) {
  test(`responsive ${s.name}: landing and scan upload have no overflow`, async ({ page }) => {
    await page.setViewportSize({ width: s.width, height: s.height });
    await page.goto("/");
    await noHorizontalOverflow(page);
    await page.screenshot({ path: `test-results/screens/${s.name}-landing.png`, fullPage: true });
    await page.goto("/scan");
    // Desktop-width browsers (and touch devices without a camera) use photo upload.
    if (s.width >= 768) await expect(page.getByTestId("upload-capture")).toBeVisible();
    await page.waitForTimeout(300);
    await noHorizontalOverflow(page);
    await page.screenshot({ path: `test-results/screens/${s.name}-scan.png`, fullPage: true });
    if (s.width >= 768) {
      await page.getByTestId("file-input").setInputFiles(path.join(import.meta.dirname, "fixtures", "product.jpg"));
      await expect(page.locator('[data-evidence="product_identity"][data-captured="true"]')).toBeVisible();
      await expect(page.getByTestId("view-card")).toHaveCount(1);
      await expect(page.getByTestId("next-action")).toBeVisible();
      await noHorizontalOverflow(page);
      await page.screenshot({ path: `test-results/screens/${s.name}-upload-front.png`, fullPage: true });
    } else {
      // Mobile: camera stays primary; photo upload is the secondary path and offers a way back.
      await expect(page.getByTestId("camera-capture")).toBeVisible();
      await expect(page.getByTestId("ai-checks")).toBeVisible();
      await expectNoManualBarcodeEntry(page);
      await page.getByRole("button", { name: "Add photos manually" }).first().click();
      await expect(page.getByTestId("upload-capture")).toBeVisible();
      await expect(page.getByTestId("back-to-camera")).toBeVisible();
      await page.getByTestId("file-input").setInputFiles(path.join(import.meta.dirname, "fixtures", "product.jpg"));
      await expect(page.getByTestId("view-card")).toHaveCount(1);
      await page.getByTestId("file-input").setInputFiles(path.join(import.meta.dirname, "fixtures", "product.jpg"));
      await expect(page.getByTestId("view-card")).toHaveCount(2);
      await noHorizontalOverflow(page);
      await page.screenshot({ path: `test-results/screens/${s.name}-upload-ready.png`, fullPage: true });
      // Same no-manual-entry rule on mobile: an unreadable barcode only ever asks for a closer photo.
      await page.locator('[data-testid="view-card"][data-view="back"]').getByTestId("remove-view").click();
      await page.getByTestId("file-input").setInputFiles(await solidPng(page, "#1e3fd0", "back.png", true));
      await expect(page.getByTestId("next-title")).toHaveText("One more detail needed: Barcode");
      await expect(page.getByTestId("next-action")).toHaveText(/Upload barcode photo/);
      await expectNoManualBarcodeEntry(page);
      await noHorizontalOverflow(page);
      await page.screenshot({ path: `test-results/screens/${s.name}-upload-barcode-needed.png`, fullPage: true });
      await page.getByTestId("back-to-camera").click();
      await expect(page.getByTestId("camera-capture")).toBeVisible();
      await expectNoManualBarcodeEntry(page);
    }
  });
}
