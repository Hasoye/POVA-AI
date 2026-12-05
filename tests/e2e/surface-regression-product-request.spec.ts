import { execFileSync } from "node:child_process";
import { devOtp, enterOtp, uniq } from "./helpers";
import { expect, test } from "./pw";
import { installScriptedCamera, showView } from "./support/scripted-camera";

/**
 * Phase 40A final remediation — Product Not Found from the LIVE CAMERA path (scripted camera, mobile project
 * "mobile-surface"). The camera flow itself is not changed; this only follows it to the request form and proves the
 * submission is saved in the database before "Thank you" is shown. The steps up to the analysis are the same as the
 * existing round-pack regression in surface-regression.spec.ts.
 */
const sql = (q: string) => execFileSync("psql", [process.env.DATABASE_URL ?? "", "-Atc", q], { encoding: "utf8" }).trim();

test("camera scan → Product not found → request saved (database-confirmed) with the scan photo", async ({ page }) => {
  await installScriptedCamera(page);
  await page.goto("/scan");
  await page.waitForFunction(() => (document.querySelector("video")?.videoWidth ?? 0) > 0);
  await showView(page, "unknown-product.jpg");
  await page.getByTestId("scanner-start").click();
  await expect(page.locator('[data-surface="front"][data-captured="true"]').first()).toBeAttached({ timeout: 10_000 });
  await showView(page, "unknown-product-back.jpg");
  await page.waitForTimeout(3000);
  if (!(await page.locator('[data-surface="back"][data-captured="true"]').count())) {
    await expect(page.getByTestId("manual-capture")).toBeEnabled({ timeout: 8000 });
    await page.getByTestId("manual-capture").click();
  }
  await expect(page.locator('[data-surface="back"][data-captured="true"]').first()).toBeAttached({ timeout: 15_000 });
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 60_000 });
  const email = `cam.${uniq()}@example.com`;
  await page.getByTestId("channel-email").click();
  await page.getByTestId("contact-input").fill(email);
  await page.getByTestId("username-input").fill(`cam_${uniq()}`);
  await page.getByTestId("continue").click();
  await enterOtp(page, await devOtp(page, "email", email));
  await page.waitForURL(/\/result\//, { timeout: 20_000 });
  await expect(page.getByTestId("result-page")).toHaveAttribute("data-view", "product-not-found");
  const scan = /\/result\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await expect(page.getByTestId("request-scan-photo")).toBeVisible();
  await expect(page.getByTestId("request-email")).toHaveValue(email);
  const sent = page.waitForResponse((r) => r.request().method() === "POST" && /\/request$/.test(r.url()));
  await page.getByTestId("request-submit").click();
  expect((await sent).status()).toBe(201);
  await expect(page.getByTestId("request-done")).toHaveAttribute("data-state", "saved");
  expect(sql(`select count(*) from public.product_verification_requests where scan_id = '${scan}'`)).toBe("1");
  expect(sql(`select count(*) from public.product_verification_request_images i join public.product_verification_requests r on r.id = i.request_id where r.scan_id = '${scan}'`)).toBe("1");
  await page.screenshot({ path: "test-results/screens/request-reliability-camera-saved.png", fullPage: true });
});
