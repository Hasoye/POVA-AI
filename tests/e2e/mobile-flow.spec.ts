import { expect, test } from "./pw";
import { devOtp, enterOtp, expectNoManualBarcodeEntry, noHorizontalOverflow, uniq } from "./helpers";

test("mobile: landing → guided camera scan → analysis → verify → result", async ({ page }) => {
  await page.goto("/");
  await noHorizontalOverflow(page);
  await page.screenshot({ path: "test-results/screens/mobile-landing.png", fullPage: true });
  await page.getByTestId("start-scan").click();

  await expect(page.getByTestId("camera-capture")).toBeVisible();
  await expect(page.getByText(/how many sides/i)).toHaveCount(0); // PRD §7: no side-count question
  await expect(page.locator('[data-evidence="barcode"]')).toBeVisible(); // evidence checks, not views
  await expectNoManualBarcodeEntry(page);
  await page.waitForFunction(() => {
    const v = document.querySelector("video");
    return !!v && v.videoWidth > 0;
  });
  await page.screenshot({ path: "test-results/screens/mobile-camera.png" });
  await page.getByTestId("tap-to-scan").click();
  await expect(page.getByText(/Scanning product|Product scanned/).first()).toBeVisible();
  await expect(page.getByTestId("verify-now")).toBeVisible({ timeout: 40_000 }); // capture stops once evidence suffices
  await expect(page.locator('[data-evidence="manufacturer"][data-captured="true"]')).toBeVisible();
  await page.screenshot({ path: "test-results/screens/mobile-scanned.png" });

  await page.getByTestId("verify-now").click();
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: "test-results/screens/mobile-verify.png" });
  const phone = `+23481${Math.floor(10000000 + Math.random() * 89999999)}`;
  await page.getByTestId("contact-input").fill(phone);
  await page.getByTestId("username-input").fill(`amara_${uniq()}`);
  await page.getByTestId("continue").click();
  await expect(page.getByRole("heading", { name: "Verify your phone" })).toBeVisible();
  await page.screenshot({ path: "test-results/screens/mobile-otp.png" });
  await enterOtp(page, await devOtp(page, "phone", phone));
  await page.waitForURL(/\/result\//, { timeout: 15_000 });
  await expect(page.getByTestId("result-page")).toHaveAttribute("data-verdict", "strong_match");
  // Mobile: the answer first — verdict, confidence and reason come before the product photos.
  const hero = await page.getByTestId("result-hero").boundingBox();
  const photo = await page.locator('img[alt^="Your photo 1"]').boundingBox();
  expect(hero && photo && hero.y + hero.height <= photo.y).toBe(true);
  await expect(page.getByTestId("result-hero").getByTestId("confidence")).toHaveText("High confidence");
  await noHorizontalOverflow(page);
  await page.screenshot({ path: "test-results/screens/mobile-result.png", fullPage: true });
});
