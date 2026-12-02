import { expect, test } from "./pw";
import { installScriptedCamera, showView } from "./support/scripted-camera";

/**
 * Phase 33 — hands-free scanner: full-screen camera (no white band), the X closes at once and releases everything,
 * and one camera stream per scanner session. Scripted camera (deterministic); a desktop browser engine stands in for
 * a phone — this is NOT a physical-device check.
 */
const POUCH_FRONT = { rgb: [200, 60, 200] as [number, number, number], seed: 0 };

for (const [w, h] of [[320, 568], [375, 667], [390, 844], [430, 932]] as const) {
  test(`full-screen camera ${w}×${h}: camera reaches the bottom edge, no white band, controls inside the safe area`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await installScriptedCamera(page);
    await page.goto("/scan");
    await expect.poll(() => page.getByTestId("camera-capture").getAttribute("data-camera"), { timeout: 10_000 }).toBe("ready");
    const cam = await page.getByTestId("camera-view").boundingBox();
    expect(cam).not.toBeNull();
    expect(Math.abs((cam?.y ?? 0) + (cam?.height ?? 0) - h)).toBeLessThanOrEqual(1); // fills to the bottom
    // Nothing white below the camera.
    const below = await page.evaluate((y) => {
      const el = document.elementFromPoint(10, y - 2) as HTMLElement | null;
      return el?.closest('[data-testid="camera-view"]') ? "camera" : el ? getComputedStyle(el).backgroundColor : "none";
    }, h);
    expect(below).toBe("camera");
    const start = await page.getByTestId("scanner-start").boundingBox();
    expect((start?.y ?? 0) + (start?.height ?? 0)).toBeLessThanOrEqual(h - 8);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
    if (w === 390) await page.screenshot({ path: "test-results/screens/phase33-camera-fullscreen-390.png" });
  });
}

test("the X closes at once: camera tracks stopped, no upload or navigation back afterwards", async ({ page }) => {
  await installScriptedCamera(page);
  let afterClose = 0, closed = false;
  page.on("request", (r) => { if (closed && r.method() === "POST" && /\/api\/scans/.test(r.url())) afterClose++; });
  await page.goto("/scan");
  await expect.poll(() => page.getByTestId("camera-capture").getAttribute("data-camera"), { timeout: 10_000 }).toBe("ready");
  await showView(page, POUCH_FRONT);
  await page.getByTestId("scanner-start").click();
  // One camera stream for the session so far.
  expect(await page.evaluate(() => (window as unknown as { __gum: number }).__gum)).toBe(1);
  const t0 = Date.now();
  closed = true;
  await page.getByTestId("close-scanner").click();
  await expect(page.getByTestId("camera-capture")).toHaveCount(0, { timeout: 1500 }); // gone at once (dark cover while "/" loads)
  const closeMs = Date.now() - t0;
  expect(closeMs).toBeLessThan(1500);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __liveTracks: () => number }).__liveTracks())).toBe(0);
  await page.waitForURL((u) => u.pathname === "/");
  await page.waitForTimeout(1500);
  expect(new URL(page.url()).pathname).toBe("/"); // no reopening or navigation back to the scanner
  expect(afterClose).toBe(0); // no late upload
  test.info().annotations.push({ type: "close-ms", description: String(closeMs) });
});

/**
 * Phase 34 — one tap on the X closes, also while a bottom sheet is open. Root cause of "needs two taps": the sheets'
 * full-screen tap-to-dismiss layer (z-index 40) covered the X (z-index 3), so the first tap only dismissed the sheet.
 * A raw touch at the X's position (what a finger does — no Playwright actionability help) must close at once.
 */
const UNREADABLE = (seed: number) => ({ rgb: [128, 128, 128] as [number, number, number], seed });
async function tapX(page: import("@playwright/test").Page) {
  const b = await page.getByTestId("close-scanner").boundingBox();
  if (!b) throw new Error("no X");
  await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
}
test("one tap on the X closes while the 'can't read this product' sheet is open (no second tap)", async ({ page }) => {
  await installScriptedCamera(page);
  let uploads = 0, closed = false, afterClose = 0;
  page.on("request", (r) => { if (r.method() === "POST" && /\/images$/.test(r.url())) { uploads++; if (closed) afterClose++; } });
  await page.goto("/scan");
  await expect.poll(() => page.getByTestId("camera-capture").getAttribute("data-camera"), { timeout: 10_000 }).toBe("ready");
  await showView(page, UNREADABLE(0));
  await page.getByTestId("scanner-start").click();
  await expect.poll(() => uploads, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  await showView(page, UNREADABLE(1));
  await expect(page.getByTestId("stall-sheet")).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: "test-results/screens/phase34-sheet-open-x-visible.png" });
  closed = true;
  await tapX(page); // ONE tap
  await expect(page.getByTestId("camera-capture")).toHaveCount(0, { timeout: 1500 });
  await page.waitForURL((u) => u.pathname === "/", { timeout: 5000 });
  await expect.poll(() => page.evaluate(() => (window as unknown as { __liveTracks: () => number }).__liveTracks())).toBe(0);
  await page.waitForTimeout(1500);
  expect(new URL(page.url()).pathname).toBe("/");
  expect(afterClose).toBe(0);
});

test("one tap on the X closes during active capture / analysis (raw touch)", async ({ page }) => {
  await installScriptedCamera(page);
  let analysing = false;
  await page.route("**/api/scans/*/images", async (route) => { analysing = true; await new Promise((r) => setTimeout(r, 1500)); await route.continue().catch(() => undefined); });
  await page.goto("/scan");
  await expect.poll(() => page.getByTestId("camera-capture").getAttribute("data-camera"), { timeout: 10_000 }).toBe("ready");
  await showView(page, POUCH_FRONT);
  await page.getByTestId("scanner-start").click();
  await expect.poll(() => analysing, { timeout: 15_000 }).toBe(true); // an image is being analysed right now
  await tapX(page);
  await expect(page.getByTestId("camera-capture")).toHaveCount(0, { timeout: 1500 });
  await page.waitForURL((u) => u.pathname === "/", { timeout: 5000 });
  await page.waitForTimeout(2000); // the late answer must not reopen the scanner or navigate
  expect(new URL(page.url()).pathname).toBe("/");
});
