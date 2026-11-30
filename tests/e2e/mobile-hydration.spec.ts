import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./pw";
import { desktopScan, uniq } from "./helpers";

/**
 * Hydration: server HTML and the first client render must match on every main page (a real iPhone reported a
 * hydration mismatch). Collects React's hydration errors (dev wording and production minified codes 418/423/425)
 * and any page error, on a phone viewport, signed out and signed in.
 */
const UNKNOWN = path.join(import.meta.dirname, "fixtures", "unknown-product.jpg");
const UNKNOWN_BACK = path.join(import.meta.dirname, "fixtures", "unknown-product-back.jpg");
const HYDRATION = /hydrat|did not match|Minified React error #(418|419|423|425)|server rendered HTML/i;

function watch(page: Page) {
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && HYDRATION.test(m.text())) errors.push(m.text()); });
  page.on("pageerror", (e) => { if (HYDRATION.test(String(e))) errors.push(String(e)); });
  return errors;
}

test("mobile hydration: main pages render identically on the server and the client", async ({ page }) => {
  const errors = watch(page);
  for (const url of ["/", "/scan", "/game", "/history", "/contact", "/privacy", "/terms"]) {
    const res = await page.goto(url);
    if (res && res.status() === 404) continue;
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(400);
  }
  // Mobile navigation (menu open/close) after hydration.
  await page.goto("/");
  await page.getByRole("button", { name: "Open menu" }).click();
  await expect(page.getByTestId("mobile-menu")).toBeVisible();
  expect(errors, errors.join("\n")).toEqual([]);
  // iOS Safari must not rewrite numbers/dates/addresses in the server HTML before hydration.
  await expect(page.locator('meta[name="format-detection"]')).toHaveAttribute("content", /telephone=no.*date=no.*address=no.*email=no/);
});

test("mobile hydration: signed in, product not found result + prefilled request form", async ({ page }) => {
  const errors = watch(page);
  await page.setViewportSize({ width: 1280, height: 900 }); // desktop upload path to reach a result quickly
  await desktopScan(page, UNKNOWN, { email: `hyd.${uniq()}@example.com`, username: `hyd_${uniq()}` }, UNKNOWN_BACK);
  await expect(page.getByTestId("result-page")).toHaveAttribute("data-view", "product-not-found");
  await page.setViewportSize({ width: 390, height: 844 });
  for (const url of [page.url(), "/", "/history", "/scan"]) {
    await page.goto(url);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(400);
  }
  expect(errors, errors.join("\n")).toEqual([]);
});
