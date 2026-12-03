import { expect, test } from "./pw";
import type { Page } from "@playwright/test";
import { answer, choice, originalSide, other } from "./game-helpers";

// Phase 39: the game is switched off unless the server has GAME_ENABLED=true. These suites check the complete
// Phase 38 game with it switched on: `GAME_ENABLED=true bash scripts/e2e.sh game-` (game migration applied).
test.skip(process.env.GAME_ENABLED !== "true", "game switched off (GAME_ENABLED is not true)");

const noOverflow = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), "no sideways scroll").toBeLessThanOrEqual(1);

for (const [width, height] of [[320, 568], [375, 667], [390, 844], [430, 932]] as const) {
  test(`game mobile ${width}×${height}: stacked products, floating Am I right, result first, no horizontal overflow`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/game");
    const orig = await originalSide(page);
    const choices = page.getByTestId("game-choice");
    await expect(choices).toHaveCount(2);
    const [a, b] = [await choices.nth(0).boundingBox(), await choices.nth(1).boundingBox()];
    expect((b?.y ?? 0)).toBeGreaterThan((a?.y ?? 0) + (a?.height ?? 0)); // stacked
    expect(a?.width ?? 0).toBeGreaterThan(width - 48); // nearly full width with gutters
    await noOverflow(page);
    const confirm = page.getByTestId("game-confirm");
    await expect(confirm).toHaveCount(0); // only after a selection
    await choice(page, other(orig)).click();
    expect((await confirm.boundingBox())?.width ?? 0).toBeGreaterThan(width - 48);
    // Floating: fixed to the bottom of the screen wherever the player is in the list.
    expect(await confirm.evaluate((b) => getComputedStyle(b).position)).toBe("fixed");
    for (const y of [0, 99999]) {
      await page.evaluate((top) => window.scrollTo(0, top), y);
      const r = await confirm.evaluate((b) => b.getBoundingClientRect().toJSON() as DOMRect);
      expect(r.bottom).toBeLessThanOrEqual(height - 7); // 8px gap; 1px tolerance for sub-pixel scroll rounding at DPR 3
      expect(r.top).toBeGreaterThan(height - 100);
    }
    // At the bottom of the page the CTA doesn't cover the second product.
    const second = await choices.nth(1).evaluate((c) => c.getBoundingClientRect().bottom);
    const ctaTop = await confirm.evaluate((b) => b.getBoundingClientRect().top);
    expect(second).toBeLessThanOrEqual(ctaTop);
    await page.evaluate(() => window.scrollTo(0, 0));
    if (width === 390) await page.screenshot({ path: "test-results/screens/game-mobile-selected.png" });
    await confirm.click(); // the simulated counterfeit → incorrect
    await expect(page.getByTestId("game-differences")).toBeVisible();
    await expect(confirm).toHaveCount(0); // gone once answered
    await noOverflow(page);
    if (width === 390) await page.screenshot({ path: "test-results/screens/game-mobile-incorrect.png", fullPage: true });
    await page.getByTestId("game-next").click();
    await answer(page, true);
    if (width === 390) await page.screenshot({ path: "test-results/screens/game-mobile-correct.png", fullPage: true });
    await expect(page.getByTestId("streak-dialog")).toHaveCount(0); // result first, never the streak mid-game
    await noOverflow(page);
  });
}

test("game mobile: leaderboard sheet slides up, scrolls inside, locks the page, closes", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  const rows = Array.from({ length: 12 }, (_, i) => ({ rank: i + 1, name: `player_${i + 1}`, points: 400 - i * 10 }));
  await page.route("**/api/game/state", (route) => route.fulfill({ json: { mode: "guest", username: null, stats: null, rank: null, players: 12, leaderboard: rows } }));
  await page.goto("/game");
  await originalSide(page);
  await page.getByTestId("game-stats").getByTestId("game-leaderboard").click();
  const lb = page.getByTestId("leaderboard-dialog");
  await expect(lb).toBeVisible();
  await expect(lb).toHaveAttribute("data-state", "open");
  await page.waitForTimeout(350); // slide-up finished
  const box = await lb.boundingBox();
  expect(Math.round((box?.y ?? 0) + (box?.height ?? 0))).toBe(667); // anchored to the bottom
  expect(Math.round(box?.width ?? 0)).toBe(375);
  expect(box?.y ?? 0).toBeGreaterThan(0); // never taller than the screen
  await page.screenshot({ path: "test-results/screens/game-mobile-leaderboard.png" });
  const body = page.getByTestId("leaderboard-body");
  expect(await body.evaluate((b) => b.scrollHeight > b.clientHeight)).toBe(true);
  await body.evaluate((b) => b.scrollBy(0, 300));
  await expect.poll(() => body.evaluate((b) => b.scrollTop)).toBeGreaterThan(0);
  await expect(lb.getByRole("heading", { name: "Leaderboard" })).toBeInViewport(); // header stays visible
  expect(await page.evaluate(() => [getComputedStyle(document.body).overflow, getComputedStyle(document.documentElement).overflow])).toEqual(["hidden", "hidden"]);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.mouse.click(187, 30); // tap the dimmed page
  await expect(lb).toHaveAttribute("data-state", "closing");
  await expect(lb).toHaveCount(0);
  await page.getByTestId("game-stats").getByTestId("game-leaderboard").click();
  await expect(lb).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(lb).toHaveCount(0);
});

test("game mobile: streak sheet appears only after the game is complete", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/game");
  for (let i = 0; i < 5; i++) {
    await answer(page, true);
    await expect(page.getByTestId("streak-dialog")).toHaveCount(0);
    await page.getByTestId("game-next").click();
  }
  await expect(page.getByTestId("game-final-score")).toHaveText("You got 5 out of 5");
  const streak = page.getByTestId("streak-dialog");
  await expect(streak).toBeVisible({ timeout: 4000 });
  await page.waitForTimeout(350);
  const s = await streak.boundingBox();
  expect(Math.round((s?.y ?? 0) + (s?.height ?? 0))).toBe(844);
  await expect(streak.locator("li")).toHaveCount(7);
  await expect(streak).toContainText("1-day streak!");
  await page.screenshot({ path: "test-results/screens/game-mobile-streak.png" });
  await page.keyboard.press("Escape");
  await expect(streak).toHaveCount(0);
  await noOverflow(page);
});

test("game mobile: nav stays opaque and the menu still renders", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/game");
  await page.evaluate(() => window.scrollTo(0, 400));
  const alpha = await page.evaluate(() => {
    const h = document.querySelector("header") as HTMLElement;
    return Math.min(...[...getComputedStyle(h).backgroundImage.matchAll(/rgba?\(([^)]+)\)/g)].map((m) => Number((m[1] ?? "").split(",")[3] ?? 1)));
  });
  expect(alpha).toBeGreaterThanOrEqual(0.95);
  await page.getByRole("button", { name: "Open menu" }).click();
  await expect(page.getByTestId("mobile-menu")).toBeVisible();
  await page.screenshot({ path: "test-results/screens/game-mobile-menu-scrolled.png" });
});

test("game mobile (switched on): /game opens the game; the menu keeps Play game as a coming-soon label", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "Open menu" }).click();
  await expect(page.getByTestId("mobile-menu").getByRole("link", { name: "Play game (coming soon)" })).toHaveAttribute("aria-disabled", "true");
  await page.goto("/game");
  await expect(page.getByRole("heading", { level: 1, name: "Spot the original" })).toBeVisible();
  await expect(page.getByTestId("footer-game")).toHaveAttribute("href", "/game");
  await noOverflow(page);
  await page.screenshot({ path: "test-results/screens/game-mobile-default.png", fullPage: true });
});
