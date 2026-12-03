import { execFileSync } from "node:child_process";
import { expect, test } from "./pw";
import type { Page } from "@playwright/test";

/**
 * Phase 39 — "Play game" and "Find vendor" are visible coming-soon items with a "Soon" pill, not links; and the game
 * is switched off on the server (GAME_ENABLED is not "true"): /game goes home and every game endpoint is unavailable.
 */
const token = (page: Page, v: string) => page.evaluate((val) => {
  const p = document.createElement("span"); p.style.color = val; document.body.appendChild(p);
  const c = getComputedStyle(p).color; p.remove(); return c;
}, v);
const box = async (page: Page, sel: string) => {
  const b = await page.locator(sel).boundingBox();
  if (!b) throw new Error(`no box for ${sel}`);
  return b;
};
/** The label's own text box (excluding the pill), via a DOM Range over its first text node. */
const labelBox = (page: Page, testId: string, scope = "header nav[aria-label='Main']") => page.locator(`${scope} [data-testid="${testId}"]`).first().evaluate((el) => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const node = walker.nextNode();
  const r = document.createRange(); r.selectNodeContents(node as Node);
  const b = r.getBoundingClientRect();
  return { x: b.x, y: b.y, right: b.right, bottom: b.bottom, height: b.height };
});
const sql = (q: string) => execFileSync("psql", [process.env.DATABASE_URL ?? "", "-Atc", q], { encoding: "utf8" }).trim();

test("nav (desktop): Play game · Find vendor with identical Soon pills at the top-right; both inert; layout kept", async ({ page }) => {
  const navigations: string[] = [];
  page.on("framenavigated", (f) => { if (f === page.mainFrame()) navigations.push(f.url()); });
  await page.goto("/");
  const nav = page.locator("header nav[aria-label='Main']");
  await expect(nav.locator(":scope > *")).toHaveText([/^Play game/, /^Find vendor/, "Contact"]); // signed out: no My scans
  const pills = page.locator("header").getByTestId("soon-pill");
  await expect(pills).toHaveCount(2);
  await expect(pills).toHaveText(["Soon", "Soon"]);
  for (const [id, name] of [["nav-game", "Play game (coming soon)"], ["nav-vendor", "Find vendor (coming soon)"]] as const) {
    const item = page.locator("header").getByTestId(id);
    await expect(item).toHaveAttribute("aria-disabled", "true");
    await expect(item).toHaveAttribute("role", "link");
    await expect(item).toHaveAccessibleName(name);
    expect(await item.evaluate((e) => e.closest("a") === null && e.querySelector("a") === null && !e.hasAttribute("href"))).toBe(true);
    expect(await item.evaluate((e) => getComputedStyle(e).cursor)).toBe("default");
  }
  // Same look for both pills: light-purple background, purple text, small rounded pill.
  const styles = await pills.evaluateAll((els) => els.map((e) => { const c = getComputedStyle(e); return { bg: c.backgroundColor, color: c.color, size: c.fontSize, radius: c.borderTopLeftRadius, pad: c.padding, h: e.getBoundingClientRect().height }; }));
  expect(styles[0]).toEqual(styles[1]);
  expect(styles[0]?.bg).toBe(await token(page, "var(--purple-50)"));
  expect(styles[0]?.color).toBe(await token(page, "var(--purple)"));
  expect(parseFloat(styles[0]?.size ?? "0")).toBeGreaterThanOrEqual(11);
  // Labels stay on the same line as Contact (pills don't push them), pills sit above each label's right end.
  const header = await box(page, "header");
  const contact = await page.locator("header nav[aria-label='Main'] > span[aria-disabled]:not([data-soon])").boundingBox();
  for (const [i, id] of [[0, "nav-game"], [1, "nav-vendor"]] as const) {
    const l = await labelBox(page, id);
    const p = await pills.nth(i).boundingBox();
    if (!p || !contact) throw new Error("missing boxes");
    expect(Math.abs((l.y + l.height / 2) - (contact.y + contact.height / 2)), `${id} aligned with Contact`).toBeLessThanOrEqual(1);
    expect(p.y + p.height, `${id} pill above the label`).toBeLessThanOrEqual(l.y + 1);
    expect(l.y - (p.y + p.height), `${id} pill attached`).toBeLessThanOrEqual(6);
    expect(Math.abs(p.x + p.width - l.right), `${id} pill at the label's right end`).toBeLessThanOrEqual(8);
    expect(p.x, `${id} pill doesn't run left of its label`).toBeGreaterThanOrEqual(l.x);
    expect(p.y, `${id} pill inside the header`).toBeGreaterThanOrEqual(header.y);
  }
  expect(header.height, "header height unchanged (Phase 38: 89px at 1440)").toBeLessThanOrEqual(89);
  await page.locator("header").screenshot({ path: "test-results/screens/nav-desktop-soon-pills.png" });

  // Clicking either does nothing: no navigation, no redirect, no pop-up; not in the tab order.
  const before = navigations.length;
  // force: Playwright itself treats them as disabled (aria-disabled) and would otherwise refuse to click.
  await page.locator("header").getByTestId("nav-game").click({ force: true });
  await page.locator("header").getByTestId("nav-vendor").click({ force: true });
  await page.waitForTimeout(400);
  expect(navigations.length).toBe(before);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  const focusable = await page.locator("header [data-soon]").evaluateAll((els) => els.map((e) => (e as HTMLElement).tabIndex));
  expect(focusable).toEqual([-1, -1]);
  // The rest of the navigation still works.
  await page.locator("header").getByRole("link", { name: /Try it for free/ }).click();
  await page.waitForURL(/\/scan$/);
});

test("nav (mobile menu): both items show Soon at the label's top-right, are inert, and the menu still works", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "Open menu" }).click();
  const menu = page.getByTestId("mobile-menu");
  await expect(menu.getByTestId("menu-link")).toHaveText([/^Play game/, /^Find vendor/, "Contact"]);
  const pills = menu.getByTestId("soon-pill");
  await expect(pills).toHaveText(["Soon", "Soon"]);
  for (const i of [0, 1]) {
    const row = menu.getByTestId("menu-link").nth(i);
    await expect(row).toHaveAttribute("aria-disabled", "true");
    const l = await row.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el.querySelector("span")?.firstChild as Node); const b = r.getBoundingClientRect(); return { right: b.right, top: b.top, mid: b.top + b.height / 2 }; });
    const p = await pills.nth(i).boundingBox();
    const rb = await row.boundingBox();
    if (!p || !rb) throw new Error("missing boxes");
    expect(p.x).toBeGreaterThanOrEqual(l.right); // to the right of the label…
    expect(p.x - l.right).toBeLessThanOrEqual(6);
    expect(p.y + p.height / 2).toBeLessThan(l.mid); // …raised to its top-right corner
    expect(p.y).toBeGreaterThanOrEqual(rb.y - 1); // inside its own row
    expect(rb.height).toBeGreaterThanOrEqual(44);
  }
  await page.screenshot({ path: "test-results/screens/nav-mobile-menu-soon-pills.png" });
  await menu.getByTestId("menu-link").nth(0).click({ force: true });
  await menu.getByTestId("menu-link").nth(1).click({ force: true });
  await page.waitForTimeout(300);
  await expect(page).toHaveURL(/\/$/);
  await expect(menu).toBeVisible(); // nothing happened
  await page.getByRole("button", { name: "Close menu" }).click();
  await expect(menu).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test.describe("game switched off (GAME_ENABLED missing/false/invalid on the server)", () => {
  test.skip(process.env.GAME_ENABLED === "true", "this run has the game switched on");

  test("direct /game visits go home; nothing of the game loads, plays or calls the server", async ({ page }) => {
    const seen: string[] = [];
    page.on("request", (q) => {
      const u = new URL(q.url());
      if (u.pathname.startsWith("/api/game") || u.pathname.startsWith("/game") || u.pathname.endsWith(".mp3")) seen.push(`${q.method()} ${u.pathname}${u.search}`);
    });
    // Client-side attempts to switch it on do nothing.
    await page.addInitScript(() => { try { localStorage.setItem("GAME_ENABLED", "true"); localStorage.setItem("pova.game.music", "on"); } catch { /* ignore */ } });
    const res = await page.goto("/game?GAME_ENABLED=true");
    await expect(page).toHaveURL(/\/$/);
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("You just bought it?");
    await expect(page.getByTestId("game-page")).toHaveCount(0);
    await expect(page.locator("audio")).toHaveCount(0);
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    await page.locator("header").getByTestId("nav-game").click({ force: true });
    await page.mouse.wheel(0, 2000); // the footer (with its Play game text) comes into view
    await page.waitForTimeout(800);
    // Only the redirected document request itself; no game API, rounds, images, music or prefetch.
    expect(seen.filter((s) => !/^GET \/game\?GAME_ENABLED=true$/.test(s)), seen.join("\n")).toEqual([]);
  });

  test("every game endpoint answers 404 game_unavailable, whatever the request says", async ({ page }) => {
    await page.goto("/");
    const origin = new URL(page.url()).origin;
    const tricks = { origin, "content-type": "application/json", "x-game-enabled": "true", cookie: "GAME_ENABLED=true", "x-forwarded-host": "admin" };
    const calls: [string, string, unknown][] = [
      ["POST", "/api/game/round", {}],
      ["POST", "/api/game/round?GAME_ENABLED=true", { seen: [], enabled: true }],
      ["POST", "/api/game/answer", { round: "00000000-0000-4000-8000-000000000001", choice: 0 }],
      ["POST", "/api/game/answer?enabled=1", { round: "x", choice: 1, GAME_ENABLED: "true" }],
      ["GET", "/api/game/state", undefined],
      ["GET", "/api/game/state?GAME_ENABLED=true", undefined]
    ];
    for (const [method, url, data] of calls) {
      for (let i = 0; i < 3; i++) {
        const res = await page.request.fetch(url, { method, headers: tricks, data });
        expect([url, res.status()]).toEqual([url, 404]);
        expect(await res.json()).toEqual({ error: "game_unavailable" });
        expect(res.headers()["cache-control"]).toBe("no-store");
      }
    }
    // Without its migration the app is fine, and the endpoints above never touched the database or the rate limiter.
    if (process.env.E2E_GAME_MIGRATION === "absent") {
      expect(sql("select coalesce(to_regclass('public.game_rounds')::text, 'absent') || ',' || coalesce(to_regclass('public.game_players')::text, 'absent')")).toBe("absent,absent");
    }
    expect(sql("select count(*) from public.rate_limits where bucket like 'game-%'")).toBe("0");
  });
});
