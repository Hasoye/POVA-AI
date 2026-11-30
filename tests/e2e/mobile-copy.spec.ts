import type { Page } from "@playwright/test";
import { expect, test } from "./pw";
import { installScriptedCamera, showView } from "./support/scripted-camera";

/**
 * Phase 31.3 — contextual instruction copy (presentation only). Lighting guidance mentions the flashlight only when
 * this device has one and it is off; every instruction fits inside the existing pill (max two lines, no overflow).
 */
const DARK = { rgb: [12, 12, 12] as [number, number, number], seed: 0 };
const guidance = (page: Page) => page.getByTestId("camera-guidance");

/** A torch capability on the (scripted) camera track, like a phone with a flashlight. */
async function withTorch(page: Page) {
  await page.addInitScript(() => {
    const proto = MediaStreamTrack.prototype;
    const caps = proto.getCapabilities;
    const settings = proto.getSettings;
    let on = false;
    proto.getCapabilities = function () { return { ...(caps ? caps.call(this) : {}), torch: true } as MediaTrackCapabilities; };
    proto.getSettings = function () { return { ...settings.call(this), torch: on } as MediaTrackSettings; };
    proto.applyConstraints = function (c?: MediaTrackConstraints) {
      const t = (c?.advanced?.[0] as { torch?: boolean } | undefined)?.torch;
      if (typeof t === "boolean") on = t;
      return Promise.resolve();
    };
  });
}
async function openDark(page: Page) {
  await installScriptedCamera(page);
  await page.goto("/scan");
  await expect.poll(() => page.getByTestId("camera-capture").getAttribute("data-camera"), { timeout: 10_000 }).toBe("ready");
  await showView(page, DARK);
  await page.getByTestId("scanner-start").click();
}

test("low light with a flashlight that is off: 'Find better light or use the flashlight'; once it's on: 'Move somewhere brighter'", async ({ page }) => {
  await withTorch(page);
  await openDark(page);
  const flash = page.getByTestId("flash");
  await expect(flash).toBeEnabled();
  await expect(guidance(page)).toHaveText("Find better light or use the flashlight", { timeout: 8000 });
  await flash.click();
  await expect(flash).toHaveAttribute("aria-pressed", "true");
  await expect(guidance(page)).toHaveText("Move somewhere brighter", { timeout: 8000 });
  await expect(page.getByTestId("flash")).toBeVisible(); // the existing control stays where it was (top left)
});

test("low light on a device without a flashlight: 'Move somewhere brighter' (the flashlight is never suggested)", async ({ page }) => {
  await openDark(page);
  await expect(page.getByTestId("flash")).toBeDisabled();
  await expect(guidance(page)).toHaveText("Move somewhere brighter", { timeout: 8000 });
  await page.waitForTimeout(1500);
  await expect(guidance(page)).not.toContainText("flashlight");
});

const LONGEST = [
  "Show manufacturer details (usually on the back)",
  "Show the product name (usually on the front)",
  "Show the expiry date (check the bottom or back)",
  "Show the barcode (check the back or side)",
  "Find better light or use the flashlight",
  "We need a clearer photo — keep still for a moment"
];
for (const [w, h] of [[320, 568], [375, 812], [390, 844], [430, 932]] as const) {
  test(`instruction pill ${w}×${h}: the longest copy stays inside the pill — max two lines, no clipping or overflow`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await installScriptedCamera(page);
    await page.goto("/scan");
    await expect.poll(() => page.getByTestId("camera-capture").getAttribute("data-camera"), { timeout: 10_000 }).toBe("ready");
    const pill = guidance(page);
    const before = await page.getByTestId("scan-frame").boundingBox();
    for (const text of LONGEST) {
      const m = await pill.evaluate((el, t) => {
        const span = el.querySelector("span:last-of-type") as HTMLElement;
        span.textContent = t; // measure the real pill with this copy (layout check only)
        const lh = parseFloat(getComputedStyle(span).lineHeight);
        const r = el.getBoundingClientRect();
        return { lines: Math.round(span.scrollHeight / lh), clipped: span.scrollHeight > span.clientHeight + 1, overflowX: el.scrollWidth > el.clientWidth + 1, left: r.left, right: r.right };
      }, text);
      expect(m.lines, text).toBeLessThanOrEqual(2);
      expect(m.clipped, text).toBe(false);
      expect(m.overflowX, text).toBe(false);
      expect(m.left).toBeGreaterThanOrEqual(0);
      expect(m.right).toBeLessThanOrEqual(w);
    }
    // The scanning frame (four wide corners) doesn't move.
    expect(await page.getByTestId("scan-frame").boundingBox()).toEqual(before);
    await expect(page.getByTestId("scan-frame").locator("span")).toHaveCount(4);
  });
}
