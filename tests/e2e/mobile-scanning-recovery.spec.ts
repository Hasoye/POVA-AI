import type { Page } from "@playwright/test";
import { expect, test } from "./pw";
import { devOtp, enterOtp, uniq } from "./helpers";
import { installScriptedCamera, showView } from "./support/scripted-camera";

/**
 * Phase 31.2 — real-device findings turned into deterministic tests (Chromium, scripted camera, dev AI stand-in):
 *   • usable photos that the AI can't read anything from (an unfamiliar product) must not loop forever;
 *   • a barcode that can't be found must not loop ("Can't find the barcode?");
 *   • a scan that reached "awaiting verification" continues to verification → result (reload, lost answer, claim);
 *   • nothing here makes the dev stand-in "recognise" anything new: grey stripes are what it can't read.
 */
const POUCH_FRONT = { rgb: [200, 60, 200] as [number, number, number], seed: 0 };
const BACK_NO_BARCODE = { rgb: [230, 130, 30] as [number, number, number], seed: 1 };
/** Neutral grey packaging: usable photos, but the stand-in reads nothing from them (like an unfamiliar real pack). */
const UNREADABLE = (seed: number) => ({ rgb: [128, 128, 128] as [number, number, number], seed });

function track(page: Page) {
  const t = { creates: 0, uploads: 0, analyze: 0, skip: 0, lastImage: [] as { usable: boolean; newEvidence?: boolean }[] };
  page.on("request", (r) => {
    if (r.method() !== "POST") return;
    const u = r.url();
    if (/\/api\/scans$/.test(u)) t.creates++;
    if (/\/images$/.test(u)) t.uploads++;
    if (/\/analyze$/.test(u)) t.analyze++;
    if (/\/skip$/.test(u)) t.skip++;
  });
  page.on("response", async (r) => {
    if (r.request().method() === "POST" && /\/images$/.test(r.url()) && r.ok()) {
      const j = (await r.json().catch(() => null)) as { lastImage?: { usable: boolean; newEvidence?: boolean } } | null;
      if (j?.lastImage) t.lastImage.push(j.lastImage);
    }
  });
  return t;
}
async function open(page: Page) {
  await installScriptedCamera(page);
  await page.goto("/scan");
  await expect(page.getByTestId("camera-capture")).toBeVisible();
  await expect.poll(() => page.getByTestId("camera-capture").getAttribute("data-camera"), { timeout: 10_000 }).toBe("ready");
}
async function verifyByEmail(page: Page, opts: { beforeCode?: () => Promise<void> } = {}) {
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 45_000 });
  const email = `rec-${uniq()}@example.test`;
  await page.getByTestId("channel-email").click();
  await page.getByTestId("contact-input").fill(email);
  await page.getByTestId("username-input").fill(`rec_${uniq()}`);
  await page.getByTestId("continue").click();
  const code = await devOtp(page, "email", email);
  await opts.beforeCode?.();
  await enterOtp(page, code);
}
const guidance = (page: Page) => page.getByTestId("camera-guidance");

test("unreadable product: usable photos with nothing readable → explained, bounded, alternatives, honest 'unable to verify'", async ({ page }) => {
  const t = track(page);
  await open(page);
  await showView(page, UNREADABLE(0));
  await page.getByTestId("scanner-start").click();
  await expect.poll(() => t.uploads, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  await showView(page, UNREADABLE(1));
  // Received ≠ useful: the server says these photos were usable but added nothing.
  const sheet = page.getByTestId("stall-sheet");
  await expect(sheet).toBeVisible({ timeout: 15_000 });
  expect(t.lastImage.every((l) => l.usable && l.newEvidence === false)).toBe(true);
  await expect(sheet).toContainText("We can't read this product's details yet");
  // While the sheet is open, nothing more is sent.
  const sent = t.uploads;
  await page.waitForTimeout(2500);
  expect(t.uploads).toBe(sent);
  // Alternative: a deliberate photo with the shutter (same protected upload, same checks).
  await page.getByTestId("stall-photo").click();
  await expect(guidance(page)).toHaveText("Tap the shutter when the label is clear");
  for (let seed = 2; t.uploads < 4 && seed < 9; seed++) {
    await showView(page, UNREADABLE(seed));
    await expect(page.getByTestId("manual-capture")).toBeEnabled({ timeout: 8000 });
    const before = t.uploads;
    await page.getByTestId("manual-capture").click();
    await expect.poll(() => t.uploads, { timeout: 8000 }).toBeGreaterThan(before);
    await expect(page.getByTestId("manual-capture")).toBeEnabled({ timeout: 10_000 }).catch(() => undefined);
    if (await page.getByTestId("stall-sheet").isVisible()) break;
  }
  // Bounded: the inspection has stopped — the person chooses (no automatic verification of nothing).
  await expect(sheet).toContainText("We couldn't read this product's details", { timeout: 15_000 });
  await page.waitForTimeout(1500);
  expect(t.analyze, "never verified automatically when nothing was read").toBe(0);
  const settled = t.uploads;
  await page.waitForTimeout(2000);
  expect(t.uploads, "no automatic captures once stopped").toBe(settled);
  expect(t.uploads).toBeLessThanOrEqual(5);
  await page.getByTestId("stall-finish").click();
  await verifyByEmail(page);
  await page.waitForURL(/\/result\//, { timeout: 30_000 });
  // Only "unable to verify" is possible — never genuine/counterfeit — and never a technical error page.
  await expect(page.getByTestId("result-page")).toHaveAttribute("data-verdict", "unable_to_verify");
  expect(t.analyze).toBe(1);
  expect(t.creates).toBe(1);
});

test("a barcode that can't be found: 'Can't find the barcode?' moves on — recorded as not found, never as not printed", async ({ page }) => {
  const t = track(page);
  await open(page);
  await showView(page, POUCH_FRONT);
  await page.getByTestId("scanner-start").click();
  await expect(guidance(page)).toHaveText("Show the back of the product", { timeout: 10_000 });
  await showView(page, BACK_NO_BARCODE);
  await expect(guidance(page)).toHaveText("Show the barcode (check the back or side)", { timeout: 10_000 });
  const skip = page.getByTestId("skip-barcode");
  await expect(skip).toBeVisible();
  const box = await skip.boundingBox();
  expect((box?.height ?? 0) >= 24).toBe(true);
  const uploadsBefore = t.uploads;
  await skip.click();
  await expect.poll(() => t.skip).toBe(1);
  await expect(skip).toHaveCount(0);
  await expect(guidance(page)).not.toHaveText(/barcode/i, { timeout: 5000 });
  await expect(page.getByTestId("analysis-modal")).toBeVisible({ timeout: 45_000 });
  expect(t.uploads - uploadsBefore, "skipping sends no photo").toBeLessThanOrEqual(3);
  await verifyByEmail(page);
  await page.waitForURL(/\/result\//, { timeout: 30_000 });
  const barcode = page.getByTestId("inspection-summary").locator('[data-detail="barcode"]');
  await expect(barcode).toHaveAttribute("data-state", "not_detected");
  await expect(page.getByTestId("result-page")).not.toContainText(/No barcode is printed/i);
  expect(t.analyze).toBe(1);
});

test("a reload while waiting for verification continues that step — same scan, no new analysis — then the result", async ({ page }) => {
  const t = track(page);
  await open(page);
  await showView(page, POUCH_FRONT);
  await page.getByTestId("scanner-start").click();
  await expect(guidance(page)).toHaveText("Show the back of the product", { timeout: 10_000 });
  await showView(page, { rgb: [30, 130, 130], seed: 3 }); // back with a readable barcode
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 45_000 });
  await page.reload();
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 15_000 });
  expect(t.creates).toBe(1);
  expect(t.analyze, "not analysed again").toBe(1);
  await verifyByEmail(page);
  await page.waitForURL(/\/result\//, { timeout: 30_000 });
  await expect(page.getByTestId("result-page")).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("pova:scan-session"))).toBeNull();
});

test("the analyze answer is lost on the way: the scanner follows the scan's real status instead of an error", async ({ page }) => {
  const t = track(page);
  await page.route("**/api/scans/*/analyze", async (route) => {
    await route.fetch().catch(() => undefined); // the server completes the analysis…
    await route.abort("connectionreset"); // …but the phone never receives the answer
  });
  await open(page);
  await showView(page, POUCH_FRONT);
  await page.getByTestId("scanner-start").click();
  await expect(guidance(page)).toHaveText("Show the back of the product", { timeout: 10_000 });
  await showView(page, { rgb: [30, 130, 130], seed: 3 });
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByTestId("scan-error")).toHaveCount(0);
  expect(t.analyze, "no second analysis").toBe(1);
});

test("verified, but the scan can't be attached (cookie gone): a specific explanation, not a broken result page", async ({ page }) => {
  await open(page);
  await showView(page, POUCH_FRONT);
  await page.getByTestId("scanner-start").click();
  await expect(guidance(page)).toHaveText("Show the back of the product", { timeout: 10_000 });
  await showView(page, { rgb: [30, 130, 130], seed: 3 });
  await verifyByEmail(page, { beforeCode: async () => { await page.context().clearCookies({ name: "pova_pre" }); } });
  const err = page.getByTestId("scan-error");
  await expect(err).toBeVisible({ timeout: 15_000 });
  await expect(err).toContainText("couldn't be linked to your account");
  await expect(page.getByText(/404|could not be found/i)).toHaveCount(0);
  await page.getByTestId("scan-retry-action").click();
  await expect(page.getByTestId("scanner-start")).toHaveText("Start scan");
});

test("scanner frame keeps the wide curved corners (≈88% width, no closed box) during the new states", async ({ page }) => {
  await open(page);
  const frame = await page.getByTestId("scan-frame").boundingBox();
  const vw = page.viewportSize()?.width ?? 0;
  expect((frame?.width ?? 0) / vw).toBeGreaterThanOrEqual(0.84);
  await expect(page.getByTestId("scan-frame").locator("span")).toHaveCount(4);
});
