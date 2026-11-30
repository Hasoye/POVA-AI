import type { Page } from "@playwright/test";
import { expect, test } from "./pw";
import { installScriptedCamera, showView } from "./support/scripted-camera";

/**
 * SIMULATED scanner-lifecycle timings: Chromium, scripted camera, local production server, dev AI stand-in (no real
 * provider latency). NOT iPhone measurements. Logs one "[perf]" JSON line and enforces regression budgets for the
 * parts the app controls (scan session, camera start, capture pacing) — never for AI inference time.
 */
const BUDGET = { pageToStartEnabled: 1500, tapToFirstCapture: 700, newSurfaceToCapture: 1500 };

function track(page: Page) {
  const marks: Record<string, number> = {};
  const t0 = Date.now();
  const mark = (k: string) => { marks[k] ??= Date.now() - t0; };
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/api\/scans$/.test(r.url())) mark("createScanSent");
    if (r.method() === "POST" && /\/images$/.test(r.url())) { if (marks.firstUpload === undefined) mark("firstUpload"); else if (marks.backShown !== undefined) mark("secondUpload"); }
  });
  page.on("requestfinished", (r) => {
    if (r.method() === "POST" && /\/api\/scans$/.test(r.url())) mark("createScanDone");
    if (r.method() === "POST" && /\/images$/.test(r.url())) mark("firstUploadDone");
  });
  return { marks, mark, get: (k: string) => marks[k] ?? Number.NaN };
}

test("scanner lifecycle timings (simulated) stay within budget", async ({ page }) => {
  const t = track(page);
  await installScriptedCamera(page);
  await page.goto("/scan");
  t.mark("pageLoaded");
  await showView(page, "product.jpg");
  await page.waitForFunction(() => (document.querySelector("video")?.videoWidth ?? 0) > 0);
  t.mark("videoReady");
  await expect(page.getByTestId("scanner-start")).toBeEnabled();
  t.mark("startEnabled");
  await page.waitForTimeout(Number(process.env.PERF_IDLE_MS ?? 600)); // the person reads the instruction; the scanner already measures steadiness
  await page.getByTestId("scanner-start").click();
  t.mark("tap");
  await expect.poll(() => t.marks.firstUpload, { timeout: 10_000 }).toBeDefined();
  await expect(page.locator('[data-surface="front"][data-captured="true"]').first()).toBeAttached({ timeout: 10_000 });
  await showView(page, "real/genuine-back.jpg");
  t.mark("backShown");
  await expect.poll(() => t.marks.secondUpload, { timeout: 10_000 }).toBeDefined();
  const client = await page.evaluate(() => Object.fromEntries(performance.getEntriesByType("mark").filter((m) => m.name.startsWith("pova:")).map((m) => [m.name.slice(5), Math.round(m.startTime)])));
  const r = {
    pageToVideo: t.get("videoReady") - t.get("pageLoaded"),
    pageToStartEnabled: t.get("startEnabled") - t.get("pageLoaded"),
    tapToFirstCapture: t.get("firstUpload") - t.get("tap"),
    firstUploadRoundTrip: t.get("firstUploadDone") - t.get("firstUpload"),
    newSurfaceToCapture: t.get("secondUpload") - t.get("backShown"),
    createScan: t.get("createScanDone") - t.get("createScanSent"),
    // Phase 31.1: the scan is created by the tap (not on page load), so it is now part of tap → first capture.
    tapToScanCreated: (client.scan_created ?? Number.NaN) - (client.tap ?? Number.NaN),
    createdBeforeTap: (client.scan_created ?? 0) < (client.tap ?? 0) || t.get("createScanSent") < t.get("startEnabled"),
    client
  };
  console.log(`[perf] ${JSON.stringify(r)}`);
  // Client diagnostics are recorded for every lifecycle point.
  for (const k of ["page", "scan_created", "camera", "first_frame", "tap", "capture", "analysed"]) expect(client[k], k).toBeGreaterThan(0);
  expect(r.createdBeforeTap, "no scan is created before the tap").toBe(false);
  expect(r.pageToStartEnabled).toBeLessThanOrEqual(BUDGET.pageToStartEnabled);
  expect(r.tapToFirstCapture).toBeLessThanOrEqual(BUDGET.tapToFirstCapture);
  expect(r.newSurfaceToCapture).toBeLessThanOrEqual(BUDGET.newSurfaceToCapture);
});

test("wide and narrow packs are captured automatically (the guide never needs the product to fill a fixed box)", async ({ page }) => {
  const t = track(page);
  await installScriptedCamera(page);
  await page.goto("/scan");
  await page.waitForFunction(() => (document.querySelector("video")?.videoWidth ?? 0) > 0);
  // A short, wide pack (e.g. a refill pouch or a wide box lying down).
  await showView(page, "product.jpg", { scaleX: 1.05, scaleY: 0.42 });
  await page.getByTestId("scanner-start").click();
  await expect.poll(() => t.marks.firstUpload, { timeout: 6000 }).toBeDefined();
  await expect.poll(() => t.marks.firstUploadDone, { timeout: 10_000 }).toBeDefined();
  // A long, narrow pack (e.g. a tube or a tall bottle) — a different view, captured too.
  t.mark("backShown");
  await showView(page, "real/genuine-back.jpg", { scaleX: 0.42, scaleY: 1 });
  await expect.poll(() => t.marks.secondUpload, { timeout: 8000 }).toBeDefined();
  // The guide spans most of the width on a phone.
  const frame = await page.getByTestId("scan-frame").boundingBox();
  const vw = page.viewportSize()?.width ?? 0;
  expect((frame?.width ?? 0) / vw).toBeGreaterThanOrEqual(0.84);
});

test("after a repeated side the instruction is a physical movement, never only 'already captured'", async ({ page }) => {
  await installScriptedCamera(page);
  await page.goto("/scan");
  await page.waitForFunction(() => (document.querySelector("video")?.videoWidth ?? 0) > 0);
  await showView(page, "product.jpg");
  await page.getByTestId("scanner-start").click();
  await expect(page.locator('[data-surface="front"][data-captured="true"]').first()).toBeAttached({ timeout: 10_000 });
  await showView(page, "product.jpg", { rotate: 10, zoom: 1.1 });
  await expect(page.getByTestId("manual-capture")).toBeEnabled({ timeout: 8000 });
  await page.getByTestId("manual-capture").click();
  const g = page.getByTestId("camera-guidance");
  await expect(g).not.toHaveText(/Checking|Analysing/, { timeout: 8000 });
  await expect(g).not.toHaveText(/already captured/i);
  await expect(g).toHaveText(/^(Turn|Show|Bring|Keep|Tilt|Move)/);
});
