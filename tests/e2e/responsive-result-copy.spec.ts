import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./pw";
import { desktopScan, uniq } from "./helpers";

/**
 * Phase 32 — Product not found / Notify us copy and layout, mobile-first (320–430 px) and desktop. One unknown-product
 * scan, then the same page measured at each width: short copy, at most two lines where required, no clipping, no
 * horizontal overflow, tappable actions, a modest neutral icon, and the evidence checklist + limitations kept.
 */
const UNKNOWN = path.join(import.meta.dirname, "fixtures", "unknown-product.jpg");
const lines = (page: Page, testId: string) => page.getByTestId(testId).evaluate((el) => {
  const lh = parseFloat(getComputedStyle(el).lineHeight) || 1;
  return Math.round(el.getBoundingClientRect().height / lh);
});

test("Product not found + Notify us: concise copy and responsive layout at 320 / 375 / 390 / 430 px and desktop", async ({ page }) => {
  await desktopScan(page, UNKNOWN, { email: `rc.${uniq()}@example.com`, username: `rc_${uniq()}` });
  await expect(page.getByTestId("result-page")).toHaveAttribute("data-view", "product-not-found");
  for (const [w, h] of [[320, 640], [375, 812], [390, 844], [430, 932], [1440, 900]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.reload();
    await expect(page.getByTestId("request-scan-photo")).toBeVisible();
    const at = `${w}px`;
    // Status: one icon, one heading, one line of body text (two lines max on phones).
    const icon = await page.getByTestId("not-found-icon").boundingBox();
    expect(icon?.width, at).toBeGreaterThanOrEqual(32);
    expect(icon?.width, at).toBeLessThanOrEqual(40);
    await expect(page.getByTestId("not-fake-note")).toHaveText("Not in our verified database yet. This doesn’t mean it’s fake.");
    if (w >= 375) expect(await lines(page, "not-fake-note"), at).toBeLessThanOrEqual(2);
    // Evidence checklist and limitations stay.
    await expect(page.getByTestId("inspection-summary").locator("[data-detail]").first()).toBeVisible();
    // Phase 33: evidence and limitation texts are left-aligned, each icon centred on its text's FIRST line.
    for (const li of await page.getByTestId("inspection-summary").locator("li").all()) {
      const r = await li.evaluate((el) => {
        const text = el.querySelector("span:last-child") as HTMLElement;
        const icon = el.firstElementChild as HTMLElement;
        const t = text.getBoundingClientRect(), i = icon.getBoundingClientRect();
        const lh = parseFloat(getComputedStyle(text).lineHeight);
        return { align: getComputedStyle(text).textAlign, firstLineMid: t.top + lh / 2, iconMid: i.top + i.height / 2, textLeft: t.left, iconRight: i.right };
      });
      expect(["left", "start"], at).toContain(r.align);
      expect(Math.abs(r.firstLineMid - r.iconMid), at).toBeLessThanOrEqual(2.5);
      expect(r.textLeft, at).toBeGreaterThan(r.iconRight);
    }
    // Notify us: short intro (two lines max on phones), short helpers.
    await expect(page.getByTestId("request-intro")).toHaveText("We’ll review this product and notify you.");
    expect(await lines(page, "request-intro"), at).toBeLessThanOrEqual(w >= 375 ? 1 : 2);
    await expect(page.getByTestId("request-upload-hint")).toHaveText("2 more images · JPG, PNG, WebP · 10 MB each");
    if (w >= 375) expect(await lines(page, "request-upload-hint"), at).toBe(1);
    await expect(page.getByTestId("request-email-hint")).toHaveText("We’ll email you when it’s available.");
    if (w >= 375) expect(await lines(page, "request-email-hint"), at).toBe(1);
    // The scan photo row: thumbnail + actions only, compact, actions reachable.
    await expect(page.getByTestId("request-scan-photo")).not.toContainText(/Photo from your scan|Attached automatically/);
    const row = await page.getByTestId("request-scan-photo").boundingBox();
    expect(row?.height ?? 0, at).toBeLessThanOrEqual(80);
    for (const id of ["request-scan-photo-replace", "request-scan-photo-remove", "request-upload", "request-submit"]) {
      const b = await page.getByTestId(id).boundingBox();
      expect((b?.height ?? 0) >= 24 && (b?.width ?? 0) >= 24, `${id} at ${at}`).toBe(true);
    }
    await expect(page.getByRole("button", { name: "Replace the photo from your scan" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Remove the photo from your scan" })).toBeVisible();
    // No horizontal overflow; nothing clipped.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), at).toBe(true);
    for (const id of ["not-fake-note", "request-intro", "request-upload-hint", "request-email-hint"]) {
      expect(await page.getByTestId(id).evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `${id} at ${at}`).toBe(true);
    }
    if (w === 375) await page.screenshot({ path: "test-results/screens/phase33-product-not-found-375.png", fullPage: true });
    if (w === 1440) await page.screenshot({ path: "test-results/screens/phase33-product-not-found-desktop.png", fullPage: true });
  }
  // Dynamic count, unchanged limits.
  await page.getByTestId("request-scan-photo-remove").click();
  await expect(page.getByTestId("request-upload-hint")).toHaveText("Up to 3 images · JPG, PNG, WebP · 10 MB each");
});
