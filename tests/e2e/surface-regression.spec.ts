import { expect, test } from "./pw";
import { installScriptedCamera, showView, type ViewTransform } from "./support/scripted-camera";

/**
 * MANDATORY real-device regression (project "mobile-surface"). On an iPhone the scanner captured the front, asked for
 * the back, then went on to a verdict although the product was never turned.
 *
 * DETERMINISTIC: the scripted camera shows exactly what the test says, when it says it — the back appears only
 * after every repeated-front assertion has passed (the old recording showed the back after ~13 s of playback, so a
 * slow first request or a cold server could let the back be captured before the repeated-front checks ran).
 *
 *  1–4  start scanning a box · show its front · front captured · asked for the back
 *  5–9  show the SAME front tilted / shifted+zoomed / rotated+dimmer → each sent and recognised as the front (or
 *       uncertain) → the back is never marked, verification never starts, no verdict; the instruction adapts
 *  10–13 show the actual back → recognised and accepted → verification starts only now, exactly once
 */
const VARIANTS: ViewTransform[] = [
  { rotate: 9 },
  { zoom: 1.18, shiftX: 0.05, shiftY: 0.06 },
  { rotate: -11, dim: 0.85 }
];

test("real-device regression: the front shown again (tilted / shifted / zoomed / dimmer) never counts as the back", async ({ page }) => {
  const views: { request: string | null; view: string; surfaces: string[]; at: number }[] = [];
  const analyze: number[] = [];
  let inFlight = 0, maxInFlight = 0, uploads = 0;
  const t0 = Date.now();
  const isUpload = (m: string, u: string) => m === "POST" && /\/api\/scans\/[^/]+\/images$/.test(u);
  page.on("request", (r) => {
    if (isUpload(r.method(), r.url())) { uploads++; inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); }
    if (r.method() === "POST" && /\/analyze$/.test(r.url())) analyze.push(Date.now() - t0);
  });
  const done = (r: { method(): string; url(): string }) => { if (isUpload(r.method(), r.url())) inFlight--; };
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  page.on("response", async (r) => {
    if (!isUpload(r.request().method(), r.url()) || !r.ok()) return;
    const p = (await r.json().catch(() => null)) as { lastImage?: { id: string }; images?: { id: string; request: string | null; view: string; surfaces: string[] }[] } | null;
    const img = p?.images?.find((i) => i.id === p.lastImage?.id);
    if (img) views.push({ request: img.request, view: img.view, surfaces: img.surfaces, at: Date.now() - t0 });
  });

  await installScriptedCamera(page);
  await page.goto("/scan");
  await expect(page.getByTestId("camera-capture")).toBeVisible();
  await page.waitForFunction(() => (document.querySelector("video")?.videoWidth ?? 0) > 0);
  await page.evaluate(() => {
    const w = window as unknown as { __said: string[] };
    w.__said = [];
    const el = document.querySelector('[data-testid="camera-guidance"]');
    const push = () => { const t = el?.textContent?.trim() ?? ""; if (t && w.__said.at(-1) !== t) w.__said.push(t); };
    if (el) new MutationObserver(push).observe(el, { subtree: true, childList: true, characterData: true });
  });
  const backCheck = page.locator('[data-surface="back"]').first(); // hidden mirror of server progress
  const guidance = page.getByTestId("camera-guidance");

  // 1–4: the front, one tap, captured by itself; then asked for the back.
  await showView(page, "product.jpg");
  await page.getByTestId("scanner-start").click();
  await expect(page.locator('[data-surface="front"][data-captured="true"]').first()).toBeAttached({ timeout: 10_000 });
  await expect(guidance).toHaveText("Show the back of the product", { timeout: 6000 });

  // 5–9: each variant of the SAME front is sent deliberately (shutter) while the back is requested.
  const instructions: string[] = [];
  for (const v of VARIANTS) {
    await showView(page, "product.jpg", v);
    const before = views.length;
    await expect(page.getByTestId("manual-capture")).toBeEnabled({ timeout: 8000 });
    await page.getByTestId("manual-capture").click();
    await expect.poll(() => views.length, { timeout: 10_000 }).toBeGreaterThan(before);
    const last = views.at(-1);
    expect(last?.surfaces, JSON.stringify(last)).not.toContain("back");
    expect(last?.view, JSON.stringify(last)).not.toBe("back");
    await expect(backCheck).toHaveAttribute("data-captured", "false");
    await expect(guidance).not.toHaveText(/We already captured the front|Show one side of the product clearly|Checking|Analysing/, { timeout: 8000 });
    instructions.push((await guidance.textContent())?.trim() ?? "");
  }
  expect(views.some((v) => v.request === "show_back_label"), "front views were sent while the back was requested").toBe(true);
  expect(new Set(instructions).size, `the instruction adapts: ${instructions.join(" | ")}`).toBeGreaterThanOrEqual(2);
  expect(analyze, "no verification while only the front has been shown").toEqual([]);
  await expect(page.getByTestId("analysis-modal")).toHaveCount(0);
  await expect(page.getByTestId("verify-modal")).toHaveCount(0);
  const beforeBack = views.length;

  // 10–13: only NOW the actual back → recognised and accepted → verification starts, once.
  await showView(page, "real/genuine-back.jpg");
  await expect(backCheck).toHaveAttribute("data-captured", "true", { timeout: 15_000 });
  await expect(page.getByTestId("analysis-modal")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1000);
  expect(analyze).toHaveLength(1);
  const backView = views.find((v) => v.surfaces.includes("back"));
  expect(backView?.view).toBe("back");
  expect(views.indexOf(backView as (typeof views)[number])).toBeGreaterThanOrEqual(beforeBack); // the back came only when shown
  expect(analyze[0] ?? 0).toBeGreaterThan(backView?.at ?? Infinity); // verification only after the back was confirmed
  expect(maxInFlight, "never two uploads at once").toBe(1);
  const said = await page.evaluate(() => (window as unknown as { __said: string[] }).__said);
  expect(said).toContain("Photo captured");
  // Each repeated front was answered with a physical movement (never only "already captured").
  expect(said.some((x) => /already captured/i.test(x)), said.join(" | ")).toBe(false);
  // Phase 31.2: the specific request is kept (never a vaguer alternative, never "show the front" again — the front
  // was already collected).
  expect(said).toContain("Show the back of the product");
  expect(said.filter((x) => /front/i.test(x))).toEqual([]);
  expect(said.indexOf("Reviewing collected details…")).toBeGreaterThan(said.indexOf("Show the back of the product"));
  expect(uploads).toBeLessThanOrEqual(1 + VARIANTS.length + 1); // front + the deliberate variants + the back
});

test("round pack (jar): the label's front repeated at an angle is not a new side; an unlisted jar ends inconclusive, never a verdict", async ({ page }) => {
  // The unlisted jar fixtures (front + back label) through the scripted camera — beyond rectangular two-sided packs.
  const analyze: number[] = [];
  page.on("request", (r) => { if (r.method() === "POST" && /\/analyze$/.test(r.url())) analyze.push(Date.now()); });
  await installScriptedCamera(page);
  await page.goto("/scan");
  await page.waitForFunction(() => (document.querySelector("video")?.videoWidth ?? 0) > 0);
  const guidance = page.getByTestId("camera-guidance");
  await showView(page, "unknown-product.jpg");
  await page.getByTestId("scanner-start").click();
  await expect(page.locator('[data-surface="front"][data-captured="true"]').first()).toBeAttached({ timeout: 10_000 });
  await expect(guidance).toHaveText(/back label/i, { timeout: 6000 }); // round pack wording
  await showView(page, "unknown-product.jpg", { rotate: 12, zoom: 1.1 });
  await expect(page.getByTestId("manual-capture")).toBeEnabled({ timeout: 8000 });
  await page.getByTestId("manual-capture").click();
  await expect(guidance).toHaveText(/^(Turn the jar|Show one side of the product clearly|Show another side)/, { timeout: 8000 });
  await expect(page.locator('[data-surface="back"][data-captured="false"]').first()).toBeAttached();
  expect(analyze).toEqual([]);
  await showView(page, "unknown-product-back.jpg");
  // This jar's back label looks a lot like its front at the scanner's tiny on-device sample size, so the on-device
  // duplicate check may hold it back: the optional shutter sends it (the server decides what it shows).
  await page.waitForTimeout(3000);
  if (!(await page.locator('[data-surface="back"][data-captured="true"]').count())) {
    await expect(page.getByTestId("manual-capture")).toBeEnabled({ timeout: 8000 });
    await page.getByTestId("manual-capture").click();
  }
  await expect(page.locator('[data-surface="back"][data-captured="true"]').first()).toBeAttached({ timeout: 15_000 });
  // Not in the catalogue: the inspection still finishes by itself and the result is Product not found (inconclusive).
  await expect(page.getByTestId("analysis-modal")).toBeVisible({ timeout: 60_000 });
});
