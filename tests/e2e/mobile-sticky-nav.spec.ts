import { expect, test } from "./pw";
import type { Page } from "@playwright/test";

/**
 * Phase 39 — homepage mobile header: stays at the top while scrolling; once the hero "Verify product" button has
 * gone up behind it, a compact "Verify now" appears immediately left of the hamburger (12px gap) and goes to the
 * same place as the hero button. Hidden again when the hero button is back in view.
 */
const header = (page: Page) => page.locator("header");
const compact = (page: Page) => page.getByTestId("nav-compact-cta");
const hero = (page: Page) => page.getByTestId("start-scan");

async function measure(page: Page) {
  return page.evaluate(() => {
    const r = (el: Element | null) => { const b = el?.getBoundingClientRect(); return b ? { x: b.x, y: b.y, right: b.right, bottom: b.bottom, w: b.width, h: b.height } : null; };
    const h = document.querySelector("header");
    const menuButton = h?.querySelector('button[aria-controls="mobile-menu"]') ?? null;
    return {
      header: r(h), cta: r(document.querySelector('[data-testid="nav-compact-cta"]')), menuButton: r(menuButton), icon: r(menuButton?.querySelector("svg") ?? null),
      logo: r(h?.querySelector('a[aria-label="P.O.V.A home"]') ?? null), hero: r(document.querySelector("[data-hero-cta]")),
      scrollY: window.scrollY, overflow: document.documentElement.scrollWidth - window.innerWidth
    };
  });
}
const visible = (page: Page) => compact(page).getAttribute("data-visible");
/** Scrolls so the hero button's bottom edge sits `offset` px below the header's bottom (negative = behind it). */
async function scrollHeroTo(page: Page, offset: number) {
  await page.evaluate((o) => {
    const hb = document.querySelector("header")?.getBoundingClientRect().height ?? 0;
    const cta = document.querySelector("[data-hero-cta]")?.getBoundingClientRect();
    if (cta) window.scrollTo(0, window.scrollY + cta.bottom - hb - o);
  }, offset);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

for (const [w, h] of [[320, 640], [375, 667], [390, 844], [430, 932]] as const) {
  test(`mobile sticky header ${w}px: stays on top; compact Verify now after the hero button; 12px from the hamburger`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    const api: string[] = [];
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    page.on("request", (q) => api.push(new URL(q.url()).pathname + new URL(q.url()).search));

    // Initial: the hero button is visible, the compact one is not (and can't be reached).
    const m0 = await measure(page);
    await expect(hero(page)).toBeInViewport();
    expect(await visible(page)).toBe("false");
    await expect(compact(page)).toBeHidden(); // visibility: hidden → not shown, not focusable, not announced
    expect(m0.header?.y).toBe(0);
    await page.screenshot({ path: `test-results/screens/home-mobile-${w}-initial.png` });

    // Past the hero button: header still on top, compact button shown, nothing else moved.
    await scrollHeroTo(page, -4);
    await expect.poll(() => visible(page)).toBe("true");
    await expect(compact(page)).toBeVisible();
    await expect(compact(page)).toHaveText("Verify now");
    await expect(compact(page)).toHaveAttribute("href", "/scan");
    const m1 = await measure(page);
    if (!m1.header || !m1.cta || !m1.icon || !m1.menuButton || !m1.logo) throw new Error("missing boxes");
    expect(m1.scrollY).toBeGreaterThan(0);
    expect(m1.header.y).toBe(0); // sticky
    expect(m1.header.h).toBe(m0.header?.h); // same height: no jump
    expect(m1.menuButton).toEqual(m0.menuButton); // hamburger unchanged
    expect(m1.logo).toEqual(m0.logo);
    expect(m1.cta.right).toBeLessThanOrEqual(m1.menuButton.x + 10.5); // immediately left of the hamburger…
    expect(m1.icon.x - m1.cta.right, "gap from Verify now to the hamburger icon").toBeCloseTo(12, 1); // …12px gap
    expect(m1.cta.x).toBeGreaterThan(m1.logo.right + 8);
    expect(Math.abs((m1.cta.y + m1.cta.h / 2) - (m1.menuButton.y + m1.menuButton.h / 2))).toBeLessThanOrEqual(1);
    expect(m1.cta.h).toBeGreaterThanOrEqual(36);
    expect(m1.cta.bottom).toBeLessThanOrEqual(m1.header.bottom);
    expect(m1.overflow).toBeLessThanOrEqual(0);
    // Readable and fully shown; a 44px-tall touch target.
    const t = await compact(page).evaluate((e) => ({ size: parseFloat(getComputedStyle(e).fontSize), clipped: e.scrollWidth > e.clientWidth, bg: getComputedStyle(e).backgroundColor, color: getComputedStyle(e).color, radius: getComputedStyle(e).borderTopLeftRadius, weight: getComputedStyle(e).fontWeight }));
    const heroStyle = await hero(page).evaluate((e) => ({ bg: getComputedStyle(e).backgroundColor, color: getComputedStyle(e).color, radius: getComputedStyle(e).borderTopLeftRadius, weight: getComputedStyle(e).fontWeight, family: getComputedStyle(e).fontFamily }));
    expect(t.size).toBeGreaterThanOrEqual(14);
    expect(t.clipped).toBe(false);
    expect({ bg: t.bg, color: t.color, radius: t.radius, weight: t.weight }).toEqual({ bg: heroStyle.bg, color: heroStyle.color, radius: heroStyle.radius, weight: heroStyle.weight });
    const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-testid="nav-compact-cta"]') !== null, { x: m1.cta.x + m1.cta.w / 2, y: m1.cta.y - 3 });
    expect(hit, "touch target extends above the visible button").toBe(true);
    await page.screenshot({ path: `test-results/screens/home-mobile-${w}-scrolled.png` });

    // Further down and at the very bottom: still on top, still shown.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(async () => (await measure(page)).header?.y).toBe(0);
    expect(await visible(page)).toBe("true");

    // No flicker: crossing the edge one pixel at a time switches exactly once each way.
    await scrollHeroTo(page, 6);
    await expect.poll(() => visible(page)).toBe("false");
    await compact(page).evaluate((e) => {
      const w = window as unknown as { __flips: number };
      w.__flips = 0;
      new MutationObserver(() => { w.__flips++; }).observe(e, { attributes: true, attributeFilter: ["data-visible"] });
    });
    for (let o = 6; o >= -6; o--) await scrollHeroTo(page, o);
    await expect.poll(() => visible(page)).toBe("true");
    for (let o = -6; o <= 6; o++) await scrollHeroTo(page, o);
    await expect.poll(() => visible(page)).toBe("false");
    expect(await page.evaluate(() => (window as unknown as { __flips: number }).__flips)).toBe(2);

    // Back at the hero: hidden again.
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => visible(page)).toBe("false");
    await expect(compact(page)).toBeHidden();
    await expect(hero(page)).toBeInViewport();
    await page.screenshot({ path: `test-results/screens/home-mobile-${w}-back-at-hero.png` });

    // Appearing never requested anything (no scan session, AI call or prefetch); only a tap does.
    expect(api.filter((p) => p.startsWith("/api/") || p.startsWith("/scan")), api.join("\n")).toEqual([]);
  });
}

test("mobile sticky header: the menu still opens and closes with Verify now shown; Verify now opens the same flow as the hero", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const heroHref = await hero(page).getAttribute("href");
  await scrollHeroTo(page, -20);
  await expect.poll(() => visible(page)).toBe("true");
  await page.getByRole("button", { name: "Open menu" }).click();
  const menu = page.getByTestId("mobile-menu");
  await expect(menu).toBeVisible();
  const m = await measure(page);
  const mb = await menu.boundingBox();
  expect(Math.abs((mb?.y ?? 0) - (m.header?.bottom ?? 0))).toBeLessThanOrEqual(1); // directly under the sticky header (its 1px border)
  await page.screenshot({ path: "test-results/screens/home-mobile-scrolled-menu-open.png" });
  await page.getByRole("button", { name: "Close menu" }).click();
  await expect(menu).toHaveCount(0);
  await expect(compact(page)).toBeVisible();
  expect(await compact(page).getAttribute("href")).toBe(heroHref);
  await compact(page).tap();
  await page.waitForURL(/\/scan$/);
  // The same existing entry as the hero button: the scanner opens (only because of the tap).
  await expect(page.getByRole("button", { name: "Close scanner" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Upload photos from gallery" })).toBeVisible();
});

test("mobile sticky header: right after a refresh and across rotation the compact button matches the hero's visibility", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto("/");
  await scrollHeroTo(page, -40);
  await expect.poll(() => visible(page)).toBe("true");
  await page.reload();
  await page.waitForLoadState("networkidle");
  const heroGone = await page.evaluate(() => (document.querySelector("[data-hero-cta]")?.getBoundingClientRect().bottom ?? 0) <= (document.querySelector("header")?.getBoundingClientRect().height ?? 0));
  await expect.poll(() => visible(page)).toBe(String(heroGone));
  // Landscape (wider than the mobile breakpoint): the desktop header — no compact button at all.
  await page.setViewportSize({ width: 667, height: 375 });
  await page.setViewportSize({ width: 812, height: 375 });
  await expect(compact(page)).toBeHidden();
  expect(await compact(page).evaluate((e) => getComputedStyle(e).display)).toBe("none");
  // Back to portrait, scrolled past the hero: shown again.
  await page.setViewportSize({ width: 375, height: 667 });
  await scrollHeroTo(page, -10);
  await expect.poll(() => visible(page)).toBe("true");
  await scrollHeroTo(page, 10);
  await expect.poll(() => visible(page)).toBe("false");
});

test("mobile sticky header: reduced motion — no transition; desktop never shows the compact button", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const longest = () => compact(page).evaluate((e) => Math.max(...getComputedStyle(e).transitionDuration.split(",").map((d) => parseFloat(d))));
  expect(await longest()).toBeLessThanOrEqual(0.001); // effectively instant
  await page.emulateMedia({ reducedMotion: "no-preference" });
  expect(await longest()).toBeGreaterThan(0.1);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => window.scrollTo(0, 1500));
  await page.waitForTimeout(300);
  expect(await compact(page).evaluate((e) => getComputedStyle(e).display)).toBe("none");
  await expect(header(page).getByRole("link", { name: /Try it for free/ })).toBeVisible();
});
