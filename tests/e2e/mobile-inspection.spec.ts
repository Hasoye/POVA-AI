import type { Page } from "@playwright/test";
import { expect, test } from "./pw";
import { devOtp, enterOtp, uniq } from "./helpers";
import { installScriptedCamera, showView } from "./support/scripted-camera";

/**
 * Autonomous inspection on the mobile scanner, with the DETERMINISTIC scripted camera (the test decides exactly
 * when the product is turned). Dev AI stand-in colour hooks (src/lib/server/ai-dev-standin.ts):
 *   magenta = the Demo Dairy pouch's front · orange = its back with NO barcode printed ·
 *   olive = its back with a barcode too small to read · teal = that back closer (barcode legible).
 */
const POUCH_FRONT = { rgb: [200, 60, 200] as [number, number, number], seed: 0 };
const BACK_NO_BARCODE = { rgb: [230, 130, 30] as [number, number, number], seed: 1 };
const BACK_SMALL_BARCODE = { rgb: [130, 130, 30] as [number, number, number], seed: 2 };
const BACK_CLOSER = { rgb: [30, 130, 130] as [number, number, number], seed: 3 };

const guidance = (page: Page) => page.getByTestId("camera-guidance");
const mirror = (page: Page, item: string) => page.getByTestId("camera-capture").getByTestId("ai-checks").locator(`[data-evidence="${item}"]`);

function track(page: Page) {
  const t = { uploads: 0, held: 0, analyze: 0, creates: 0, said: [] as string[], afterClose: 0, closed: false };
  page.on("request", (r) => {
    if (r.method() !== "POST") return;
    const u = r.url();
    if (/\/api\/scans$/.test(u)) t.creates++;
    if (/\/api\/scans\/[^/]+\/images$/.test(u)) { t.uploads++; if (t.closed) t.afterClose++; }
    if (/\/held$/.test(u)) { t.held++; if (t.closed) t.afterClose++; }
    if (/\/analyze$/.test(u)) t.analyze++;
  });
  return t;
}

async function recordGuidance(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __said: string[] };
    w.__said = [];
    const el = document.querySelector('[data-testid="camera-guidance"]');
    const push = () => { const s = el?.textContent?.trim() ?? ""; if (s && w.__said.at(-1) !== s) w.__said.push(s); };
    if (el) new MutationObserver(push).observe(el, { subtree: true, childList: true, characterData: true });
  });
}
const said = (page: Page) => page.evaluate(() => (window as unknown as { __said: string[] }).__said);

async function openScanner(page: Page) {
  await installScriptedCamera(page);
  await page.goto("/scan");
  await expect(page.getByTestId("camera-capture")).toBeVisible();
  await page.waitForFunction(() => (document.querySelector("video")?.videoWidth ?? 0) > 0);
  await recordGuidance(page);
}

async function verifyByEmail(page: Page) {
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 45_000 });
  const email = `insp-${uniq()}@example.test`;
  await page.getByTestId("channel-email").click();
  await page.getByTestId("contact-input").fill(email);
  await page.getByTestId("username-input").fill(`insp_${uniq()}`);
  await page.getByTestId("continue").click();
  await enterOtp(page, await devOtp(page, "email", email));
  await page.waitForURL(/\/result\//, { timeout: 30_000 });
}

test("inspection: a product WITHOUT a barcode — one tap, bounded barcode attempts, moves on by itself, verifies, neutral summary", async ({ page }) => {
  const t = track(page);
  await openScanner(page);
  await showView(page, POUCH_FRONT);
  // No Front/Back checkmarks or evidence checklist on the scanner — progress is internal.
  await expect(page.locator("[data-surface]").filter({ visible: true })).toHaveCount(0);
  await expect(page.locator("[data-evidence]").filter({ visible: true })).toHaveCount(0);
  await expect(page.getByText(/^(Front|Back)$/).filter({ visible: true })).toHaveCount(0);

  await page.getByTestId("scanner-start").click(); // the ONLY tap
  await expect(mirror(page, "product_identity")).toHaveAttribute("data-captured", "true", { timeout: 10_000 });
  await expect(guidance(page)).toHaveText("Show the back of the product", { timeout: 6000 });
  await showView(page, BACK_NO_BARCODE);
  await expect(mirror(page, "manufacturer")).toHaveAttribute("data-captured", "true", { timeout: 10_000 });
  // The barcode is pursued with a reasonable, bounded effort — instructions adapt, never one repeated line…
  // (Not found on the front or back: look at an area not shown yet — never "closer" before it's located.)
  await expect(guidance(page)).toHaveText("Show the barcode (check the back or side)", { timeout: 6000 });
  // …and with nothing new to see, the inspection moves on by itself: no Skip, no "continue without barcode".
  await expect(page.getByTestId("analysis-modal")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByTestId("continue-without-barcode")).toHaveCount(0);
  const lines = await said(page);
  const barcodeLines = lines.filter((l) => /barcode|edges/i.test(l));
  expect(new Set(barcodeLines).size, lines.join(" | ")).toBeGreaterThanOrEqual(2); // adapted, not repeated
  expect(t.uploads, "two photos; the held views cost no AI request").toBe(2);
  expect(t.held).toBeGreaterThanOrEqual(1);
  expect(t.held).toBeLessThanOrEqual(3); // bounded
  expect(t.analyze).toBe(1);
  expect(t.creates).toBe(1);

  await verifyByEmail(page);
  const summary = page.getByTestId("inspection-summary");
  await expect(summary).toBeVisible();
  await expect(summary.locator('[data-detail="product_identity"]')).toHaveAttribute("data-state", "captured");
  await expect(summary.locator('[data-detail="manufacturer"]')).toHaveAttribute("data-state", "captured");
  await expect(summary.locator('[data-detail="barcode"]')).toHaveAttribute("data-state", "not_detected");
  await expect(summary.locator('[data-detail="barcode"]')).toContainText("Barcode — Not found");
  // Neutral: no red cross for an unavailable detail.
  await expect(summary.locator('[data-detail="barcode"] svg')).toHaveCount(0);
  await expect(page.getByTestId("inspection-limitations")).toContainText("No barcode was detected during inspection.");
  // A missing barcode is a limitation, never a counterfeit finding.
  await expect(page.getByTestId("result-page")).not.toHaveAttribute("data-verdict", "major_mismatch");
  await page.screenshot({ path: "test-results/screens/mobile-inspection-no-barcode-result.png", fullPage: true });
});

test("inspection: a barcode that is visible but too small → targeted recovery → read after moving closer → verifies", async ({ page }) => {
  const t = track(page);
  await openScanner(page);
  await showView(page, POUCH_FRONT);
  await page.getByTestId("scanner-start").click();
  await expect(mirror(page, "product_identity")).toHaveAttribute("data-captured", "true", { timeout: 10_000 });
  await showView(page, BACK_SMALL_BARCODE);
  await expect(mirror(page, "manufacturer")).toHaveAttribute("data-captured", "true", { timeout: 10_000 });
  await expect(guidance(page)).toHaveText("Bring the barcode slightly closer", { timeout: 6000 }); // from what the photo showed
  await expect(mirror(page, "barcode")).toHaveAttribute("data-captured", "false");
  await showView(page, BACK_CLOSER);
  await expect(mirror(page, "barcode")).toHaveAttribute("data-captured", "true", { timeout: 10_000 });
  await expect(page.getByTestId("analysis-modal")).toBeVisible({ timeout: 15_000 });
  expect(t.uploads).toBe(3);
  expect(t.analyze).toBe(1);
  await verifyByEmail(page);
  await expect(page.getByTestId("inspection-summary").locator('[data-detail="barcode"]')).toHaveAttribute("data-state", "captured");
  await expect(page.getByTestId("inspection-limitations")).toHaveCount(0);
});

test("inspection: back shown FIRST, then the front — any starting orientation works", async ({ page }) => {
  await openScanner(page);
  await showView(page, "real/genuine-back.jpg");
  await page.getByTestId("scanner-start").click();
  await expect(mirror(page, "barcode")).toHaveAttribute("data-captured", "true", { timeout: 10_000 });
  await expect(guidance(page)).toHaveText(/front/i, { timeout: 6000 });
  await showView(page, "product.jpg");
  await expect(mirror(page, "product_identity")).toHaveAttribute("data-captured", "true", { timeout: 10_000 });
  await expect(page.getByTestId("analysis-modal")).toBeVisible({ timeout: 15_000 });
});

test("inspection: leaving the scanner during analysis — camera released, no further requests, no late update", async ({ page }) => {
  const t = track(page);
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => { release = r; });
  await page.route("**/api/scans/*/images", async (route) => { await gate; await route.continue().catch(() => undefined); });
  await openScanner(page);
  await showView(page, POUCH_FRONT);
  await page.getByTestId("scanner-start").click();
  await expect.poll(() => t.uploads, { timeout: 10_000 }).toBe(1);
  await expect(guidance(page)).toHaveText("Checking product details…");
  const live = await page.evaluate(() => ((document.querySelector("video") as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()[0]?.readyState);
  expect(live).toBe("live");
  await page.evaluate(() => { (window as unknown as { __track: MediaStreamTrack }).__track = ((document.querySelector("video") as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()[0] as MediaStreamTrack; });
  t.closed = true;
  await page.getByTestId("close-scanner").click();
  await page.waitForURL((u) => !u.pathname.startsWith("/scan"));
  release(); // the server answers after the person has left
  await page.waitForTimeout(4000);
  expect(t.afterClose, "nothing new is sent after leaving").toBe(0);
  expect(await page.evaluate(() => (window as unknown as { __track: MediaStreamTrack }).__track.readyState)).toBe("ended");
  await expect(page.getByTestId("camera-capture")).toHaveCount(0);
});

test("inspection: opening the scanner creates NO scan; one session key never yields a second scan", async ({ page }) => {
  const t = track(page);
  await openScanner(page);
  await page.waitForTimeout(1000);
  expect(t.creates, "opening the scanner creates nothing").toBe(0);
  // Server side: the same session key twice, concurrently → one scan. The duplicate gets the same scan back only
  // if it already holds the scan's cookie; otherwise 409 with no scan id (the key alone is not a credential).
  const key = "4a8f2c1e-9b7d-4e3a-8c6f-1d2e3f4a5b6c";
  const origin = new URL(page.url()).origin;
  const [a, b] = await Promise.all([
    page.request.post("/api/scans", { headers: { "idempotency-key": key, origin } }),
    page.request.post("/api/scans", { headers: { "idempotency-key": key, origin } })
  ]);
  const statuses = [a.status(), b.status()].sort();
  expect(statuses[0] === 201 || statuses[1] === 201).toBe(true);
  const ids = new Set<string>();
  for (const r of [a, b]) {
    const j = (await r.json()) as { scanId?: string; error?: string };
    if (r.status() === 409) { expect(j.error).toBe("session_pending"); expect(j.scanId).toBeUndefined(); }
    else if (j.scanId) ids.add(j.scanId);
  }
  expect(ids.size, "never two scans for one key").toBe(1);
  // Afterwards (the cookie is held): the same key returns the same scan, without creating anything.
  const again = await page.request.post("/api/scans", { headers: { "idempotency-key": key, origin } });
  expect(again.status()).toBe(200);
  expect(((await again.json()) as { scanId: string }).scanId).toBe([...ids][0]);
  const c = await page.request.post("/api/scans", { headers: { "idempotency-key": "5b9f3d2e-ac8e-4f4b-9d7a-2e3f4a5b6c7d", origin } });
  expect(((await c.json()) as { scanId: string }).scanId).not.toBe([...ids][0]);
});
