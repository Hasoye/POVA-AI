import path from "node:path";
import { expect, test } from "./pw";
import type { Page } from "@playwright/test";
import { desktopScan, uniq } from "./helpers";

/**
 * Phase 38 — "My scans" in the header: always visible to a signed-in user (including on /history itself), and shown
 * in the brand purple active state there — the same treatment as "Play game" on /game — after client navigation,
 * a direct visit and a refresh, on desktop and in the mobile menu. Signed-out behaviour is unchanged.
 */
const PHOTO = path.join(import.meta.dirname, "fixtures", "product.jpg");
const purple = (page: Page) => page.evaluate(() => {
  const p = document.createElement("span"); p.style.color = "var(--purple)"; document.body.appendChild(p);
  const c = getComputedStyle(p).color; p.remove(); return c;
});
const colour = (page: Page, testId: string) => page.locator("header").getByTestId(testId).evaluate((e) => getComputedStyle(e).color);

async function expectMyScansActive(page: Page) {
  const link = page.locator("header").getByTestId("nav-history");
  await expect(link).toBeVisible();
  await expect(link).toHaveText("My scans");
  await expect(link).toHaveAttribute("aria-current", "page");
  expect(await colour(page, "nav-history")).toBe(await purple(page));
  await expect(page.locator("header").getByTestId("nav-game")).not.toHaveAttribute("aria-current", "page");
}

test("nav: My scans stays visible and turns purple on /history (client nav, direct visit, refresh, mobile menu)", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await expect(page.locator("header").getByTestId("nav-history")).toHaveCount(0); // signed out: no My scans
  await desktopScan(page, PHOTO, { email: `nav.${uniq()}@example.com`, username: `nav_${uniq()}` });

  // Elsewhere: visible, inactive (muted like other links).
  await page.goto("/");
  const link = page.locator("header").getByTestId("nav-history");
  await expect(link).toBeVisible();
  await expect(link).not.toHaveAttribute("aria-current", "page");
  const inactive = await colour(page, "nav-history");
  expect(inactive).not.toBe(await purple(page));

  // Client-side navigation.
  await link.click();
  await page.waitForURL(/\/history$/);
  await expectMyScansActive(page);
  await page.screenshot({ path: "test-results/screens/nav-my-scans-active-desktop.png" });
  // Refresh.
  await page.reload();
  await expectMyScansActive(page);
  // Direct visit in a fresh tab.
  const direct = await page.context().newPage();
  await direct.goto("/history");
  await expectMyScansActive(direct);
  await direct.close();

  // Play game keeps its own active state, using the same colour.
  await page.locator("header").getByTestId("nav-game").click();
  await page.waitForURL(/\/game$/);
  await expect(page.locator("header").getByTestId("nav-game")).toHaveAttribute("aria-current", "page");
  expect(await colour(page, "nav-game")).toBe(await purple(page));
  await expect(page.locator("header").getByTestId("nav-history")).toBeVisible();
  await expect(page.locator("header").getByTestId("nav-history")).not.toHaveAttribute("aria-current", "page");
  // Back to My scans from the game page (client navigation).
  await page.locator("header").getByTestId("nav-history").click();
  await page.waitForURL(/\/history$/);
  await expectMyScansActive(page);

  // Mobile menu: My scans present and marked active on /history, like Play game on /game.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole("button", { name: "Open menu" }).click();
  const menu = page.getByTestId("mobile-menu");
  await expect(menu.getByTestId("menu-link")).toHaveText(["Play game", "Contact", "My scans"]);
  const active = menu.locator('[aria-current="page"]');
  await expect(active).toHaveText("My scans");
  const mine = await active.evaluate((e) => ({ color: getComputedStyle(e).color, dot: getComputedStyle(e, "::after").backgroundColor + getComputedStyle(e, "::before").backgroundColor }));
  await page.screenshot({ path: "test-results/screens/nav-my-scans-active-mobile.png" });
  await page.goto("/game");
  await page.getByRole("button", { name: "Open menu" }).click();
  const gameActive = page.getByTestId("mobile-menu").locator('[aria-current="page"]');
  await expect(gameActive).toHaveText("Play game");
  const game = await gameActive.evaluate((e) => ({ color: getComputedStyle(e).color, dot: getComputedStyle(e, "::after").backgroundColor + getComputedStyle(e, "::before").backgroundColor }));
  expect(mine).toEqual(game); // identical active treatment
});
