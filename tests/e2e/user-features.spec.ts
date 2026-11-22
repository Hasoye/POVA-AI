import path from "node:path";
import { expect, newClient, test } from "./pw";
import { desktopScan, devOtp, enterOtp, uniq, uploadFrontAndBack } from "./helpers";

const PHOTO = path.join(import.meta.dirname, "fixtures", "product.jpg");
const UNKNOWN = path.join(import.meta.dirname, "fixtures", "unknown-product.jpg");

test("history, report, sign out and returning-user login keep the same account (PRD §6, §37, §38)", async ({ page }) => {
  const email = `hist.${uniq()}@example.com`;
  const username = `Hist_${uniq()}`;
  const first = await desktopScan(page, PHOTO, { email, username });
  await desktopScan(page, PHOTO); // session reuse: no verification needed

  // Scan history lists both, newest first, with verdict + confidence + thumbnail + link.
  await page.getByTestId("nav-history").click();
  await expect(page.getByTestId("history-page")).toBeVisible();
  await expect(page.getByText(`Signed in as ${username}`)).toBeVisible();
  const items = page.getByTestId("history-item");
  await expect(items).toHaveCount(2);
  await expect(items.first()).toContainText("Demo Dairy Yoghurt Drink");
  await expect(items.first()).toContainText("Strong Match");
  await expect(items.first()).toContainText("High confidence");
  await expect(page.getByText(/\d+\s?%/)).toHaveCount(0);
  expect(await items.first().locator("img").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  // Desktop: two cards per row, equal size. Sign out is not on this page (it lives in the navigation).
  const [a, b] = [await items.nth(0).boundingBox(), await items.nth(1).boundingBox()];
  expect(a && b && Math.abs(a.y - b.y) < 2 && b.x > a.x + a.width && Math.abs(a.width - b.width) < 2 && Math.abs(a.height - b.height) < 2).toBe(true);
  await expect(page.locator("main").getByTestId("sign-out")).toHaveCount(0);
  await expect(page.locator("main").getByText("Sign out")).toHaveCount(0);
  await expect(page.getByTestId("history-verify-another")).toBeVisible();
  await page.screenshot({ path: "test-results/screens/history-1440.png", fullPage: true });
  for (const [w, h] of [[1280, 800], [768, 1024], [375, 812]] as const) {
    await page.setViewportSize({ width: w, height: h });
    const [p, q] = [await items.nth(0).boundingBox(), await items.nth(1).boundingBox()];
    if (w >= 768) expect(p && q && Math.abs(p.y - q.y) < 2, `two columns at ${w}`).toBe(true);
    else expect(p && q && q.y > p.y + p.height - 1 && Math.abs(p.x - q.x) < 2, "one column at 375").toBe(true);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await page.screenshot({ path: `test-results/screens/history-${w}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  // Whole card opens the result.
  await items.nth(1).click();
  await expect(page.getByTestId("result-page")).toBeVisible();
  await page.goto("/history");

  // Report the first scan; it enters as unverified and can only be filed once.
  await page.goto(first);
  await page.getByTestId("report-link").click();
  await page.getByTestId("report-where").fill("Market stall");
  await page.getByTestId("report-files").setInputFiles(PHOTO);
  await page.getByTestId("report-submit").click();
  await expect(page.getByTestId("report-done")).toContainText("never publicly name a seller");
  await page.goto(first);
  await expect(page.getByTestId("report-link")).toHaveText("You reported this product");

  // Sign out → history is gated; sign back in with the same email and a different username → same account kept.
  await page.goto("/history");
  await page.locator("header").getByTestId("sign-out").click(); // site navigation
  await page.waitForURL("/");
  await page.goto("/history");
  await expect(page.getByText("Verify with a product scan")).toBeVisible();
  await page.goto("/scan");
  await uploadFrontAndBack(page, PHOTO);
  await page.getByTestId("verify-now").click();
  await page.getByTestId("channel-email").click();
  await page.getByTestId("contact-input").fill(email);
  await page.getByTestId("username-input").fill(`other_${uniq()}`);
  await page.getByTestId("continue").click();
  await enterOtp(page, await devOtp(page, "email", email));
  await page.waitForURL(/\/result\//);
  await page.goto("/history");
  await expect(page.getByText(`Signed in as ${username}`)).toBeVisible();
  await expect(page.getByTestId("history-item")).toHaveCount(3);
});

test("unsupported product → Unable to Verify → request product verification (PRD §39)", async ({ page }) => {
  await desktopScan(page, UNKNOWN, { email: `req.${uniq()}@example.com`, username: `req_${uniq()}` });
  await expect(page.getByTestId("result-page")).toHaveAttribute("data-verdict", "unable_to_verify");
  await expect(page.getByRole("heading", { name: "Product not found" })).toBeVisible();
  await expect(page.getByText(/does not mean it is fake/).first()).toBeVisible();
  await page.getByTestId("request-product").fill("Mystery Cream 50 ml");
  await page.getByTestId("request-submit").click();
  await expect(page.getByTestId("request-done")).toContainText("Thank you");
  await page.reload();
  await expect(page.getByTestId("request-done")).toBeVisible(); // remembered
});

test("another user can't report or request on a scan they don't own", async ({ page, browser, baseURL }) => {
  const url = await desktopScan(page, PHOTO, { email: `own.${uniq()}@example.com`, username: `own_${uniq()}` });
  const scanId = url.split("/result/")[1];
  const ctx = await newClient(browser, { baseURL });
  const other = await ctx.newPage();
  await desktopScan(other, PHOTO, { email: `oth.${uniq()}@example.com`, username: `oth_${uniq()}` });
  const origin = baseURL ?? "";
  const rep = await other.request.post(`/api/scans/${scanId}/report`, { headers: { origin }, multipart: { notes: "x" } });
  expect(rep.status()).toBe(404);
  const req = await other.request.post(`/api/scans/${scanId}/request`, { headers: { origin }, data: { productName: "abc" } });
  expect(req.status()).toBe(404);
  await other.goto(`/report/${scanId}`);
  await expect(other.getByTestId("report-form")).toHaveCount(0);
  await ctx.close();
});
