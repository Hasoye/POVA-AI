import path from "node:path";
import { expect, test } from "./pw";
import { desktopScan, uniq } from "./helpers";

/**
 * Phase 35 — "Notify us about product": a small link on the status line (right-aligned, the icon stays centred) that
 * scrolls to the existing form on the same page. No navigation, reload, modal or request; form values kept.
 */
const UNKNOWN = path.join(import.meta.dirname, "fixtures", "unknown-product.jpg");

test("Notify us about product: placement at 320–1440 px, same-page scroll, values kept, reduced motion, keyboard", async ({ page }) => {
  await desktopScan(page, UNKNOWN, { email: `nl.${uniq()}@example.com`, username: `nl_${uniq()}` });
  await expect(page.getByTestId("result-page")).toHaveAttribute("data-view", "product-not-found");
  for (const [w, h] of [[320, 640], [375, 812], [390, 844], [430, 932], [768, 1024], [1440, 900]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.reload();
    await page.evaluate(() => window.scrollTo(0, 0));
    const at = `${w}px`;
    const link = page.getByTestId("notify-link");
    await expect(link, at).toHaveText("Notify us about product");
    const [l, icon, title, summary] = await Promise.all([link.boundingBox(), page.getByTestId("not-found-icon").boundingBox(),
      page.locator("h1").boundingBox(), page.getByTestId("inspection-summary").boundingBox()]);
    if (!l || !icon || !title || !summary) throw new Error("missing box");
    // 41–44, 46: right edge of the content, on the icon's line, never overlapping it; icon and heading centred.
    expect(Math.abs(l.x + l.width - (summary.x + summary.width)), at).toBeLessThanOrEqual(2);
    expect(Math.abs(l.y + l.height / 2 - (icon.y + icon.height / 2)), at).toBeLessThanOrEqual(3);
    expect(l.x, at).toBeGreaterThan(icon.x + icon.width + 4);
    const mid = summary.x + summary.width / 2;
    expect(Math.abs(icon.x + icon.width / 2 - mid), at).toBeLessThanOrEqual(2);
    expect(Math.abs(title.x + title.width / 2 - mid), at).toBeLessThanOrEqual(2);
    // 45: existing purple link styling, small, no filled background.
    const st = await link.evaluate((e) => ({ color: getComputedStyle(e).color, bg: getComputedStyle(e).backgroundColor, size: parseFloat(getComputedStyle(e).fontSize) }));
    expect(st.bg, at).toBe("rgba(0, 0, 0, 0)");
    expect(st.size, at).toBeLessThanOrEqual(14);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), at).toBeLessThanOrEqual(1);
    if (w === 375 || w === 1440) await page.screenshot({ path: `test-results/screens/phase35-notify-link-${w}.png` });
  }

  // 47–53: same page, no reload, no request, values kept; heading visible below the sticky bar.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByTestId("request-product").fill("My typed product");
  const marker = await page.evaluate(() => { (window as unknown as { __marker: number }).__marker = 42; return location.href; });
  let requests = 0;
  page.on("request", (r) => { if (r.resourceType() === "document" || r.method() === "POST") requests++; /* link prefetches of other pages are not page requests */ });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByTestId("notify-link").click();
  const heading = page.getByRole("heading", { name: "Notify us about this product" });
  await expect.poll(async () => { const b = await heading.boundingBox(); return b ? b.y : -1; }).toBeGreaterThan(60);
  await expect(heading).toBeInViewport();
  expect(await page.evaluate(() => (window as unknown as { __marker?: number }).__marker)).toBe(42); // no reload
  expect(page.url()).toBe(marker); // no navigation
  await expect(page.getByTestId("request-product")).toHaveValue("My typed product");
  await expect(page.getByTestId("request-scan-photo")).toBeVisible(); // the attached scan photo stays
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(requests).toBe(0);
  await expect(heading).toBeFocused(); // keyboard / screen reader land on the form
  await page.screenshot({ path: "test-results/screens/phase35-notify-after-scroll-390.png" });

  // 54: reduced motion → instant jump.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByTestId("notify-link").click();
  await expect(heading).toBeInViewport({ timeout: 200 });

  // 55: keyboard — the link is focusable and Enter works.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByTestId("notify-link").focus();
  await page.keyboard.press("Enter");
  await expect(heading).toBeInViewport();

  // 56, 58: after submitting, the form is gone — and so is the shortcut.
  await page.getByTestId("request-submit").click().catch(() => undefined);
  await expect(page.getByTestId("request-done")).toBeVisible();
  await expect(page.getByTestId("notify-link")).toHaveCount(0);
});
