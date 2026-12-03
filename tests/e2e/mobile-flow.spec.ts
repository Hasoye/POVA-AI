import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./pw";
import { devOtp, enterOtp, expectNoManualBarcodeEntry, noHorizontalOverflow, solidPng, uniq } from "./helpers";

/**
 * Dedicated mobile scanner (mobile project: Pixel-class UA, touch, fake camera streaming tests/e2e/fixtures/product.jpg).
 * Dev stand-in hooks (fictional): camera frame = Demo Dairy carton (front, then back with barcode);
 * gallery: magenta front = same product in a pouch · red front = unlisted jar · blue back = unreadable barcode.
 */
const PHOTO = path.join(import.meta.dirname, "fixtures", "product.jpg");
const BACK = path.join(import.meta.dirname, "fixtures", "real", "genuine-back.jpg");
/** Adds the actual back from the gallery and returns to the camera (the static test camera only shows the front). */
async function addBackFromGallery(page: Page) {
  await page.getByTestId("open-gallery").click();
  await expect(page.getByTestId("upload-capture")).toBeVisible();
  await page.getByTestId("file-input").setInputFiles(BACK);
  await expect(page.locator('[data-surface="back"][data-captured="true"]')).toBeAttached(); // internal state (never shown)
  await page.getByTestId("back-to-camera").click();
  await cameraReady(page);
}

async function cameraReady(page: Page) {
  await expect(page.getByTestId("camera-capture")).toBeVisible();
  await page.waitForFunction(() => {
    const v = document.querySelector("video");
    return !!v && v.videoWidth > 0;
  });
}
const guidance = (page: Page) => page.getByTestId("camera-guidance");
/** The one centre control: Start scan before scanning, then the subtle manual shutter (or "Product scanned"). */
const centre = (page: Page) => page.locator('[data-testid="scanner-start"], [data-testid="manual-capture"], [data-testid="scan-complete"]');
/** The one tap that starts hands-free scanning. */
async function startScan(page: Page) {
  await cameraReady(page);
  await page.getByTestId("scanner-start").click();
  await expect(page.getByTestId("scanner-start")).toHaveCount(0); // the Start button goes away once scanning runs
}
/** Image uploads: how many, and the most that were ever in flight at once. */
function trackUploads(page: Page) {
  const t = { count: 0, inFlight: 0, maxInFlight: 0, hints: [] as string[] };
  const isUpload = (m: string, u: string) => m === "POST" && /\/api\/scans\/[^/]+\/images$/.test(u);
  page.on("request", (r) => {
    if (!isUpload(r.method(), r.url())) return;
    t.count++; t.inFlight++; t.maxInFlight = Math.max(t.maxInFlight, t.inFlight);
  });
  // What the camera asked for with each photo, as stored by the server (progress.images[].request).
  page.on("response", async (r) => {
    if (!isUpload(r.request().method(), r.url()) || !r.ok()) return;
    const p = (await r.json().catch(() => null)) as { lastImage?: { id: string }; images?: { id: string; request: string | null }[] } | null;
    t.hints.push(p?.images?.find((i) => i.id === p.lastImage?.id)?.request ?? "");
  });
  const done = (r: { method(): string; url(): string }) => { if (isUpload(r.method(), r.url())) t.inFlight--; };
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  return t;
}
const trackId = (page: Page) => page.evaluate(() => ((document.querySelector("video") as HTMLVideoElement | null)?.srcObject as MediaStream | null)?.getVideoTracks()[0]?.id ?? null);
/** The shared desktop evidence checkpoints (AiChecks), shown in the camera's bottom region. */
const checks = (page: Page) => page.getByTestId("camera-capture").getByTestId("ai-checks");
const check = (page: Page, item: string) => checks(page).locator(`[data-evidence="${item}"]`);
const captured = (page: Page) => checks(page).locator('[data-captured="true"]');

async function noOldViewChips(page: Page) {
  await expect(page.getByTestId("view-chip")).toHaveCount(0);
  await expect(page.getByTestId("view-chip-current")).toHaveCount(0);
  await expect(page.getByText(/^(Front|Back|Left|Right) view$/)).toHaveCount(0);
}

async function noPageScroll(page: Page) {
  const d = await page.evaluate(() => ({ x: document.documentElement.scrollWidth - innerWidth, y: document.documentElement.scrollHeight - innerHeight }));
  expect(d.x, "no horizontal scroll").toBeLessThanOrEqual(1);
  expect(d.y, "scanner fits the viewport").toBeLessThanOrEqual(1);
  // A mobile browser zooms out instead of scrolling when content is too wide; catch that too.
  expect(await page.evaluate(() => innerWidth), "layout viewport not widened").toBe(page.viewportSize()?.width);
}

/**
 * The one primary instruction is a compact glass pill INSIDE the camera, directly above the centre control (Start
 * scan, then the manual shutter), using the same glass as the gallery control, and shown nowhere else.
 */
async function instructionAboveTap(page: Page) {
  await expect(page.getByTestId("camera-view").getByTestId("camera-guidance")).toHaveCount(1);
  const tap = await centre(page).boundingBox();
  const g = await guidance(page).boundingBox();
  const cam = await page.getByTestId("camera-view").boundingBox();
  expect(tap && g && cam, "boxes").toBeTruthy();
  if (!tap || !g || !cam) return;
  expect(g.y + g.height <= tap.y && tap.y - (g.y + g.height) <= 16, "pill sits directly above the centre control").toBe(true);
  expect(Math.abs(g.x + g.width / 2 - (tap.x + tap.width / 2)) <= 2, "centred over the centre control").toBe(true);
  expect(g.y >= cam.y && g.y + g.height <= cam.y + cam.height, "inside the camera").toBe(true);
  expect(g.width <= Math.min(300, cam.width - 32) + 1, "compact, not full width").toBe(true);
  const text = (await guidance(page).innerText()).trim();
  await expect(page.getByText(text, { exact: true }).and(page.locator(":not(.sr-only)"))).toHaveCount(1); // no visible duplicate
  const [pill, gallery] = await Promise.all([
    guidance(page).evaluate((e) => ({ bg: getComputedStyle(e).backgroundColor, blur: getComputedStyle(e).backdropFilter })),
    page.getByTestId("open-gallery").evaluate((e) => ({ bg: getComputedStyle(e).backgroundColor, blur: getComputedStyle(e).backdropFilter }))
  ]);
  expect(pill).toEqual(gallery); // same glass treatment as the image/gallery control
  const span = guidance(page).locator("span").last();
  expect(await span.evaluate((e) => e.scrollHeight <= e.clientHeight + 1), "never truncated").toBe(true);
}

/** Count verification requests (public analyze endpoint). */
function countAnalyze(page: Page) {
  const calls: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST" && /\/api\/scans\/[^/]+\/analyze$/.test(r.url())) calls.push(r.url()); });
  return calls;
}

test("mobile: one tap starts hands-free scanning → auto-captured front → manual fallback → automatic verification (once) → result", async ({ page }) => {
  const analyze = countAnalyze(page);
  const uploads = trackUploads(page);
  await page.goto("/");
  await noHorizontalOverflow(page);
  await page.getByTestId("start-scan").click();

  await cameraReady(page);
  await expect(page.getByTestId("upload-capture")).toHaveCount(0); // camera first, not upload
  await expect(page.getByText(/how many sides/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Upload photos from gallery" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Close scanner" })).toBeVisible();
  // The test camera has no torch: the flashlight control is clearly unavailable, never a do-nothing button.
  await expect(page.getByTestId("flash")).toHaveAttribute("aria-label", "Flashlight not available");
  await expect(page.getByTestId("flash")).toBeDisabled();
  // Before the one tap: the live preview, one instruction and Start scan. Nothing is captured yet.
  await expect(guidance(page)).toHaveText("Show the front of the product");
  await expect(page.getByTestId("scanner-start")).toHaveText("Start scan");
  await expect(page.getByTestId("tap-to-scan")).toHaveCount(0); // no per-photo "Tap to scan"
  await instructionAboveTap(page);
  await page.waitForTimeout(1500);
  expect(uploads.count, "nothing captured before Start scan").toBe(0);
  await expect(page.getByTestId("verify-now")).toHaveCount(0); // no Verify now on the mobile scanner, ever
  // Inspection progress is internal: no Front/Back checkmarks and no evidence checklist on the scanner. (The server's
  // progress is mirrored in a hidden list that these tests read; it is never displayed.)
  await expect(checks(page)).toBeHidden();
  await expect(page.locator("[data-surface], [data-evidence]").filter({ visible: true })).toHaveCount(0);
  await expect(checks(page).locator("[data-evidence]")).toHaveCount(4);
  await expect(captured(page)).toHaveCount(0);
  await expect(check(page, "product_identity")).toHaveAttribute("data-current", "true");
  await noOldViewChips(page);
  await expectNoManualBarcodeEntry(page);
  await noPageScroll(page);
  await page.screenshot({ path: "test-results/screens/mobile-camera.png" });
  const track = await trackId(page);

  // ONE tap. The steady product is captured by itself; the success shows briefly, then the next instruction.
  await startScan(page);
  await expect(guidance(page)).toHaveText("Photo captured");
  await expect(guidance(page)).toHaveAttribute("data-tone", "ok"); // ✓ + text, not colour alone
  await expect(guidance(page).locator("svg")).toHaveCount(1);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(check(page, "product_identity")).toHaveAttribute("data-captured", "true");
  await expect(check(page, "packaging")).toHaveAttribute("data-captured", "true");
  await expect(check(page, "barcode")).toHaveAttribute("data-current", "true");
  await expect(guidance(page)).toHaveText("Show the back of the product", { timeout: 4000 });
  await instructionAboveTap(page);
  await expect(page.getByTestId("manual-capture")).toBeVisible(); // subtle manual fallback
  await expect(page.locator("[data-surface], [data-evidence]").filter({ visible: true })).toHaveCount(0); // still no checkmarks
  // Still holding the same side: no duplicate capture; the one contextual instruction stays.
  await page.waitForTimeout(3000);
  await expect(guidance(page)).toHaveText("Show the back of the product");
  expect(uploads.count, "the same view is not captured twice").toBe(1);
  expect(analyze, "no verification while evidence is insufficient").toHaveLength(0);
  await expect(page.getByTestId("analysis-modal")).toHaveCount(0);
  expect(await trackId(page), "camera stays open between captures").toBe(track);
  await page.screenshot({ path: "test-results/screens/mobile-camera-next.png" });

  // Retake the front from "Your photos": captured again automatically (retake ignores "same view"), replaced in place.
  await page.getByTestId("manage-photos").click();
  await page.locator('[data-testid="photo-item"][data-view="front"]').getByTestId("retake-view").click();
  await expect(guidance(page)).toHaveText("Photo captured", { timeout: 6000 }); // the retake is confirmed by what it shows
  await expect(check(page, "product_identity")).toHaveAttribute("data-captured", "true");
  await page.getByTestId("manage-photos").click();
  await expect(page.getByTestId("photo-item")).toHaveCount(1);
  // Remove it → the checkpoints it carried reverse; the front may be captured again, by itself.
  await page.getByTestId("remove-view").click();
  await expect(check(page, "product_identity")).toHaveAttribute("data-captured", "false");
  await expect(check(page, "product_identity")).toHaveAttribute("data-captured", "true", { timeout: 6000 });
  await expect(guidance(page)).toHaveText(/^Show the back of the product$/, { timeout: 4000 });

  // Manual shutter while the camera still shows the FRONT (real-device regression): the photo is recognised as the
  // front again — the back is NOT marked, nothing is verified, and the person is told what to do.
  await page.getByTestId("manual-capture").click();
  // Never just "already captured": the next physical movement — and since that repeated front was an attempt at
  // the back, the instruction adapts instead of repeating itself.
  await expect(guidance(page)).toHaveText(/^Show the back of the product$/, { timeout: 6000 });
  await expect(page.locator('[data-surface="back"][data-captured="false"]').first()).toBeAttached();
  await page.waitForTimeout(2500);
  expect(analyze, "no verification without the back").toHaveLength(0);
  await expect(page.getByTestId("analysis-modal")).toHaveCount(0);
  await page.getByTestId("manage-photos").click();
  await expect(page.getByTestId("photo-item")).toHaveCount(2); // the repeated front is kept once, not piled up
  await page.getByTestId("close-photos").click();

  // The actual back (from the gallery — the static test camera can't turn the pack): all required surfaces and
  // evidence → shared eligibility "complete" → back on the camera, verification starts by itself, once.
  await addBackFromGallery(page);
  await expect(guidance(page)).toHaveText(/Reviewing collected details…|Verifying your product…/); // in the pill, before the loader
  await expect(page.getByTestId("camera-view").getByTestId("camera-guidance").locator("svg")).toHaveCount(1); // ✓
  await expect(checks(page).locator('[data-captured="false"]')).toHaveCount(0);
  await expect(page.getByTestId("verify-now")).toHaveCount(0);
  await expect(page.getByTestId("manual-capture")).toHaveCount(0); // capture stops
  await noPageScroll(page);
  await page.screenshot({ path: "test-results/screens/mobile-scanned.png" });
  const modal = page.getByTestId("analysis-modal");
  await expect(modal).toBeVisible(); // no tap needed
  await expect(modal.locator("[data-stage]")).toHaveCount(8);
  await expect(modal.getByText(/\d+\s?%/)).toHaveCount(0);
  await page.screenshot({ path: "test-results/screens/mobile-verifying.png" });
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  expect(analyze, "verification started exactly once").toHaveLength(1);
  expect(uploads.maxInFlight, "never two uploads at once").toBe(1);

  const phone = `+23481${Math.floor(10000000 + Math.random() * 89999999)}`;
  await page.getByTestId("contact-input").fill(phone);
  await page.getByTestId("username-input").fill(`amara_${uniq()}`);
  await page.getByTestId("continue").click();
  await expect(page.getByRole("heading", { name: "Verify your phone" })).toBeVisible();
  await enterOtp(page, await devOtp(page, "phone", phone));
  await page.waitForURL(/\/result\//, { timeout: 15_000 });
  await expect(page.getByTestId("result-page")).toHaveAttribute("data-verdict", "strong_match");
  expect(analyze).toHaveLength(1);
  const hero = await page.getByTestId("result-hero").boundingBox();
  const photo = await page.locator('img[alt^="Your photo 1"]').boundingBox();
  expect(hero && photo && hero.y + hero.height <= photo.y).toBe(true);
  await noHorizontalOverflow(page);
  await page.screenshot({ path: "test-results/screens/mobile-result.png", fullPage: true });

  // ---- Mobile menu (signed in): one link group (no Sign out), desktop CTA tokens.
  await page.getByRole("button", { name: "Open menu" }).click();
  const menu = page.getByTestId("mobile-menu");
  await expect(menu).toBeVisible();
  const links = menu.getByTestId("menu-link");
  await expect(links).toHaveText([/^Play game/, /^Find vendor/, "Contact", "My scans"]); // Phase 39: two coming-soon items
  const linkStyles = await links.evaluateAll((els) => els.map((e) => {
    const cs = getComputedStyle(e);
    return { size: cs.fontSize, weight: cs.fontWeight, color: cs.color, family: cs.fontFamily, h: e.getBoundingClientRect().height, x: e.getBoundingClientRect().x };
  }));
  for (const l of linkStyles) expect(l).toEqual({ ...linkStyles[0], h: l.h, x: linkStyles[0]?.x });
  expect(linkStyles.every((l) => l.h >= 44)).toBe(true);
  await expect(menu.locator('[aria-current="page"]')).toHaveCount(0); // not on My scans → no active state
  await expect(menu.getByTestId("sign-out")).toHaveCount(0); // Sign out is not part of the persistent navigation
  await expect(menu.getByText("Sign out")).toHaveCount(0);
  const cta = menu.getByTestId("menu-cta");
  const tokens = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.color = "var(--purple)";
    probe.style.backgroundColor = "var(--purple-50)";
    document.body.appendChild(probe);
    const cs = getComputedStyle(probe);
    const out = { color: cs.color, bg: cs.backgroundColor };
    probe.remove();
    return out;
  });
  const ctaStyle = await cta.evaluate((e) => ({ color: getComputedStyle(e).color, bg: getComputedStyle(e).backgroundColor, weight: getComputedStyle(e).fontWeight, radius: getComputedStyle(e).borderTopLeftRadius }));
  expect(ctaStyle).toEqual({ color: tokens.color, bg: tokens.bg, weight: "500", radius: "100px" }); // desktop .cta: --purple on --purple-50
  await expect(cta.locator('img[src*="arrow-right-purple"]')).toHaveCount(1);
  const [ct, ar] = [await cta.getByText("Try it for free").boundingBox(), await cta.locator("img").boundingBox()];
  expect(ct && ar && Math.abs(ct.y + ct.height / 2 - (ar.y + ar.height / 2)) <= 2, "text and arrow vertically centred").toBe(true);
  await noHorizontalOverflow(page);
  await page.screenshot({ path: "test-results/screens/mobile-menu.png" });

  await page.goto("/history");
  await page.getByRole("button", { name: "Open menu" }).click();
  await expect(page.getByTestId("mobile-menu").locator('[aria-current="page"]')).toHaveText("My scans"); // active only on its route
  await page.setViewportSize({ width: 375, height: 640 });
  for (const id of ["menu-link", "menu-cta"]) {
    const el = page.getByTestId("mobile-menu").getByTestId(id).last();
    await el.scrollIntoViewIfNeeded();
    const b = await el.boundingBox();
    expect(b && b.y >= 0 && b.y + b.height <= 640 && b.x >= 0 && b.x + b.width <= 375, `${id} usable at 375x640`).toBe(true);
  }
  await noHorizontalOverflow(page);
  await page.screenshot({ path: "test-results/screens/mobile-menu-375x640.png" });
});

test("mobile: gallery opens the existing upload flow, photos carry over, unreadable barcode → precise guidance (no manual entry)", async ({ page }) => {
  await page.goto("/scan");
  await startScan(page);
  await expect(check(page, "product_identity")).toHaveAttribute("data-captured", "true"); // captured by itself

  await page.getByTestId("open-gallery").click();
  await expect(page.getByTestId("upload-capture")).toBeVisible(); // the approved upload flow, not a separate system
  await expect(page.getByTestId("view-card")).toHaveCount(1); // camera capture is there, with its preview
  expect(await page.getByTestId("view-card").locator("img").first().evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  const blue = await solidPng(page, "#1e3fd0", "back.png", true);
  await page.getByTestId("file-input").setInputFiles(blue);
  await expect(page.getByTestId("view-card")).toHaveCount(2);
  await page.getByTestId("file-input").setInputFiles(blue);
  await expect(page.getByTestId("view-card")).toHaveCount(3);
  await expectNoManualBarcodeEntry(page);

  await page.getByTestId("back-to-camera").click();
  await cameraReady(page);
  await expect(page.getByTestId("scanner-start")).toHaveCount(0); // back from the gallery: scanning resumes, no second Start tap
  // The same unreadable back twice was one more attempt at the barcode: the next instruction tries elsewhere.
  // Phase 31.2: first the plain request ("Show the barcode (check the back or side)"), then — not on the front or back — an area
  // not shown yet.
  await expect(guidance(page)).toHaveText("Show another side");
  await instructionAboveTap(page);
  const span = guidance(page).locator("span").last();
  expect(await span.evaluate((e) => e.scrollWidth <= e.clientWidth + 1 && e.scrollHeight <= e.clientHeight + 1), "instruction not truncated").toBe(true);
  await expect(check(page, "barcode")).toHaveAttribute("data-captured", "false");
  await expect(check(page, "barcode")).toHaveAttribute("data-current", "true");
  await expect(check(page, "manufacturer")).toHaveAttribute("data-captured", "true");
  await page.getByTestId("manage-photos").click();
  await expect(page.locator('[data-testid="photo-item"]').filter({ hasText: "Barcode not readable" })).toHaveCount(2); // both back photos
  await page.getByTestId("close-photos").click();
  await page.waitForTimeout(1500);
  await expect(page.getByTestId("analysis-modal")).toHaveCount(0); // still within the barcode's bounded attempts
  await expect(page.getByTestId("continue-without-barcode")).toHaveCount(0); // never a "continue without" button
  await expectNoManualBarcodeEntry(page);
  await noPageScroll(page);
  await page.screenshot({ path: "test-results/screens/mobile-camera-barcode.png" });
});

test("mobile: pouch needs front and back only (then verifies by itself); jar asks for the back label", async ({ page }) => {
  const analyze = countAnalyze(page);
  await page.goto("/scan");
  await cameraReady(page);
  await page.getByTestId("open-gallery").click();
  await page.getByTestId("file-input").setInputFiles(await solidPng(page, "#c81ec8", "pouch.png", true));
  await expect(page.getByTestId("view-card")).toHaveCount(1);
  const uploads = trackUploads(page);
  await page.getByTestId("back-to-camera").click();
  await cameraReady(page);
  await expect(check(page, "barcode")).toHaveAttribute("data-current", "true");
  await expect(page.locator('[data-surface="back"][data-current="true"]')).toBeAttached(); // the pouch's back is next
  // The test camera shows a FRONT: it's captured for the requested back, recognised as a front, and NOT accepted.
  await expect.poll(() => uploads.hints[0], { timeout: 10_000 }).toBe("show_back_label");
  await expect(guidance(page)).toHaveText("Show the back of the product"); // a movement, not "already captured"
  await page.waitForTimeout(2000);
  expect(analyze, "a front shown for the back never starts verification").toHaveLength(0);
  await expect(page.locator('[data-surface="back"][data-captured="false"]')).toBeAttached();

  // A new product: close this scan first (re-opening /scan in the same tab would resume it — Phase 31.1).
  await page.getByTestId("close-scanner").click();
  await page.waitForURL((u) => !u.pathname.startsWith("/scan"));
  await page.goto("/scan");
  await cameraReady(page);
  await page.getByTestId("open-gallery").click();
  await page.getByTestId("file-input").setInputFiles(await solidPng(page, "#d01e1e", "jar.png", true));
  await expect(page.getByTestId("view-card")).toHaveCount(1);
  const jarUploads = trackUploads(page);
  await page.getByTestId("back-to-camera").click();
  await cameraReady(page);
  // The jar's next view comes from the server (back label), and the camera captures exactly that request.
  await expect.poll(() => jarUploads.hints[0], { timeout: 10_000 }).toBe("show_back_label");
  await noOldViewChips(page);
});

test("mobile: verification never starts while the authoritative eligibility says no — even if every checkpoint looks done", async ({ page }) => {
  const analyze = countAnalyze(page);
  await page.goto("/scan");
  // Server progress with every checkpoint captured but sufficient=false (e.g. the server needs the barcode to identify).
  await page.route("**/api/scans/*/images", async (route) => {
    const res = await route.fetch();
    const json = (await res.json()) as { items: { captured: boolean }[]; surfaces: { confirmed: boolean }[]; sufficient: boolean; canContinueWithoutBarcode: boolean };
    json.items = json.items.map((i) => ({ ...i, captured: true }));
    json.surfaces = json.surfaces.map((x) => ({ ...x, confirmed: true }));
    json.sufficient = false;
    json.canContinueWithoutBarcode = false;
    await route.fulfill({ response: res, json });
  }, { times: 1 });
  await startScan(page);
  await expect(checks(page).locator('[data-captured="false"]')).toHaveCount(0);
  await page.waitForTimeout(2000);
  expect(analyze).toHaveLength(0);
  await expect(page.getByTestId("analysis-modal")).toHaveCount(0);
  await expect(page.getByTestId("camera-capture")).toBeVisible();
});

test("mobile: a poor capture gives a corrective instruction and the retake replaces it", async ({ page }) => {
  await page.goto("/scan");
  const imageCounts: number[] = [];
  page.on("response", async (r) => {
    if (r.request().method() === "POST" && /\/api\/scans\/[^/]+\/images$/.test(r.url())) imageCounts.push(((await r.json()) as { imageCount: number }).imageCount);
  });
  // Simulate the server judging the first frame blurry (the fake camera can't produce a blurred frame).
  // The retake is held back a little so the in-between state can be asserted (frame analysis is fast once warm).
  await page.route("**/api/scans/*/images", async (route) => { // reached only once the one-off mock below is used up
    await new Promise((r) => setTimeout(r, 4000));
    return route.continue();
  });
  await page.route("**/api/scans/*/images", async (route) => {
    const res = await route.fetch();
    const json = (await res.json()) as {
      lastImage: { id: string; usable: boolean; issues: string[] };
      images: { id: string; usable: boolean; issues: string[]; found: string[]; surfaces?: string[] }[];
      items: { captured: boolean }[];
      surfaces?: { confirmed: boolean }[];
      sufficient: boolean;
    };
    json.lastImage = { ...json.lastImage, usable: false, issues: ["motion_blur"] };
    json.images = json.images.map((i) => (i.id === json.lastImage.id ? { ...i, usable: false, issues: ["motion_blur"], found: [], surfaces: [] } : i));
    json.items = json.items.map((i) => ({ ...i, captured: false }));
    json.surfaces = json.surfaces?.map((x) => ({ ...x, confirmed: false })); // a poor photo confirms no surface either
    json.sufficient = false;
    await route.fulfill({ response: res, json });
  }, { times: 1 });
  await startScan(page);
  await expect(guidance(page)).toHaveText("We need a clearer photo — keep still for a moment"); // the fix, in the same pill; never a judgement on the product
  await expect(captured(page)).toHaveCount(0); // a poor photo is never evidence
  await instructionAboveTap(page);
  // Auto-capture tries again by itself after a short pause, in the same camera session.
  await expect(guidance(page)).toHaveText("Photo captured", { timeout: 8000 });
  await expect(check(page, "product_identity")).toHaveAttribute("data-captured", "true");
  // Server truth: after the retake the scan still holds exactly one photo (the poor one was replaced, not added to).
  await expect.poll(() => imageCounts).toEqual([1, 1]);
});

test("mobile: repeated poor captures pause auto-capture and open the retry sheet with guidance for what failed", async ({ page }) => {
  await page.goto("/scan");
  await page.route("**/api/scans/*/images", async (route) => {
    const res = await route.fetch();
    const json = (await res.json()) as {
      lastImage: { id: string; usable: boolean; issues: string[] };
      images: { id: string; usable: boolean; issues: string[]; found: string[] }[];
      items: { captured: boolean }[];
      sufficient: boolean;
    };
    json.lastImage = { ...json.lastImage, usable: false, issues: ["glare"] };
    json.images = json.images.map((i) => (i.id === json.lastImage.id ? { ...i, usable: false, issues: ["glare"], found: [] } : i));
    json.items = json.items.map((i) => ({ ...i, captured: false }));
    json.sufficient = false;
    await route.fulfill({ response: res, json });
  }, { times: 3 });
  await startScan(page);
  await expect(guidance(page)).toHaveText("Tilt the product slightly");
  await expect(page.getByTestId("retry-sheet")).toHaveCount(0); // one poor photo: the pill is enough
  // Phase 33: each fix stays on screen long enough to act on (no modal); only the third poor photo in a row
  // (AUTO.maxPoor, taken automatically) pauses auto-capture and opens the sheet.
  await page.waitForTimeout(2500);
  await expect(page.getByTestId("retry-sheet")).toHaveCount(0);
  const sheet = page.getByTestId("retry-sheet");
  await expect(sheet).toBeVisible({ timeout: 20_000 });
  await expect(sheet).toContainText("Please check the following before trying again");
  await expect(sheet.getByTestId("retry-items")).toContainText("Tilt the product away from lights to avoid glare");
  await expect(sheet.getByTestId("retry-items")).toContainText("Make sure all text and labels are visible");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: "test-results/screens/mobile-retry-sheet.png" });
  await page.getByTestId("retry-sheet-action").click();
  await expect(sheet).toHaveCount(0);
  // Camera still live: scanning resumes by itself and the next capture works.
  await expect(check(page, "product_identity")).toHaveAttribute("data-captured", "true", { timeout: 8000 });
});

test("mobile: a temporary AI failure is recoverable — no mismatch, nothing stored, scanning carries on", async ({ page }) => {
  await page.goto("/scan");
  await page.route("**/api/scans/*/images", (route) => route.fulfill({ status: 503, json: { error: "frame_unreadable" } }), { times: 1 });
  await startScan(page);
  await expect(guidance(page)).toHaveText("We couldn't check that photo. Try another view.");
  await expect(page.getByText(/suspicious|mismatch|counterfeit|fake/i)).toHaveCount(0);
  await expect(captured(page)).toHaveCount(0);
  // The live scan continues by itself after a short backoff.
  await expect(guidance(page)).toHaveText("Photo captured", { timeout: 10_000 });
  await page.getByTestId("manage-photos").click();
  await expect(page.getByTestId("photo-item")).toHaveCount(1); // the failed view was never kept

  // Upload path: the same failure is a plain retry message, and the next photo works.
  await page.getByTestId("close-photos").click();
  await page.getByTestId("open-gallery").click();
  await page.route("**/api/scans/*/images", (route) => route.fulfill({ status: 503, json: { error: "frame_unreadable" } }), { times: 1 });
  await page.getByTestId("file-input").setInputFiles(PHOTO);
  await expect(page.getByText("We couldn't analyse that photo. Please try another view.")).toBeVisible();
  await expect(page.getByTestId("view-card")).toHaveCount(1);
  await page.getByTestId("file-input").setInputFiles(PHOTO);
  await expect(page.getByTestId("view-card")).toHaveCount(2); // uploads keep working: analysed straight away, next view shown
});

test("mobile: provider not available (the 404 incident) pauses the scanner after ONE request — no loop, shutter disabled, code shown", async ({ page }) => {
  await page.goto("/scan");
  let uploads = 0;
  await page.route("**/api/scans/*/images", (route) => {
    uploads++;
    return route.fulfill({ status: 503, json: { error: "ai_unavailable", diag: "AI-404" } });
  });
  await startScan(page);
  const sheet = page.getByTestId("service-sheet");
  await expect(sheet).toBeVisible({ timeout: 10_000 });
  await expect(sheet).toContainText("Verification service is unavailable.");
  await expect(sheet).toContainText("AI-404");
  await expect(sheet).not.toContainText(/blur|glare|steady|another view|clearer/i); // never blamed on the photo
  await expect(page.getByTestId("service-close")).toBeVisible(); // configuration problem: no retry from the scanner
  await expect(page.getByTestId("service-retry")).toHaveCount(0);
  await expect(page.getByText(/suspicious|mismatch|counterfeit|fake/i)).toHaveCount(0);
  // A stationary product must never keep generating requests.
  await page.waitForTimeout(10_000);
  expect(uploads).toBe(1);
  const shutter = page.getByTestId("manual-capture");
  if (await shutter.count()) await expect(shutter).toBeDisabled();
});

test("mobile: rate limited (429) pauses with a cool-down; only an explicit retry sends again", async ({ page }) => {
  await page.goto("/scan");
  let uploads = 0;
  await page.route("**/api/scans/*/images", (route) => {
    uploads++;
    return uploads === 1
      ? route.fulfill({ status: 429, json: { error: "ai_rate_limited", diag: "AI-429", retryAfterSeconds: 2 } })
      : route.continue();
  });
  await startScan(page);
  const sheet = page.getByTestId("service-sheet");
  await expect(sheet).toBeVisible({ timeout: 10_000 });
  await expect(sheet).toContainText("Verification limit reached. Try again later.");
  await page.waitForTimeout(3_000);
  expect(uploads).toBe(1); // no automatic resume, even after Retry-After
  const retry = page.getByTestId("service-retry");
  await expect(retry).toBeEnabled({ timeout: 35_000 });
  await retry.click();
  await expect(check(page, "product_identity")).toHaveAttribute("data-captured", "true", { timeout: 10_000 });
});

test("mobile: camera permission denied → gallery fallback, no technical error", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: () => Promise.reject(new DOMException("Permission denied", "NotAllowedError"))
    });
  });
  await page.goto("/scan");
  // A denial is explained as such (how to allow it), never as a technical error.
  await expect(page.getByTestId("camera-unavailable")).toContainText("Camera access is off");
  await expect(page.getByTestId("camera-unavailable")).toHaveAttribute("data-reason", "denied");
  await expect(page.getByText(/NotAllowedError|Permission denied|DOMException/)).toHaveCount(0);
  await expect(page.getByTestId("scanner-start")).toHaveCount(0);
  await expect(page.getByTestId("manual-capture")).toHaveCount(0);
  await page.screenshot({ path: "test-results/screens/mobile-camera-unavailable.png" });
  await page.getByTestId("fallback-photos").click();
  await expect(page.getByTestId("upload-capture")).toBeVisible();
  await page.getByTestId("file-input").setInputFiles(PHOTO);
  await expect(page.getByTestId("view-card")).toHaveCount(1);
});

for (const [w, h] of [[375, 812], [390, 844], [430, 932], [375, 640]] as const) {
  test(`mobile scanner layout ${w}x${h}: controls reachable, instruction above the centre control, no scrolling`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/scan");
    await cameraReady(page);
    for (const id of ["scanner-start", "camera-guidance", "open-gallery", "flash"]) {
      const b = await page.getByTestId(id).boundingBox();
      expect(b && b.y >= 0 && b.y + b.height <= h && b.x >= 0 && b.x + b.width <= w, `${id} visible at ${w}x${h} before start`).toBe(true);
    }
    await instructionAboveTap(page);
    await startScan(page);
    await expect(check(page, "product_identity")).toHaveAttribute("data-captured", "true");
    await expect(guidance(page)).toHaveText("Show the back of the product", { timeout: 4000 });
    for (const id of ["manual-capture", "camera-guidance", "open-gallery", "manage-photos", "flash"]) {
      const b = await page.getByTestId(id).boundingBox();
      expect(b && b.y >= 0 && b.y + b.height <= h && b.x >= 0 && b.x + b.width <= w, `${id} visible at ${w}x${h}`).toBe(true);
    }
    await instructionAboveTap(page);
    // No checkpoint row any more: nothing besides the instruction competes for attention.
    await expect(page.locator("[data-surface], [data-evidence]").filter({ visible: true })).toHaveCount(0);
    const close = await page.getByRole("button", { name: "Close scanner" }).boundingBox();
    expect(close && close.x + close.width <= w).toBe(true);
    await noPageScroll(page);
    const shutter = await page.getByTestId("manual-capture").boundingBox();
    expect(shutter && shutter.width >= 44 && shutter.height >= 44, "manual shutter is a real touch target").toBe(true);
    await page.screenshot({ path: `test-results/screens/mobile-scanner-${w}x${h}.png` });
    await addBackFromGallery(page);
    await expect(page.getByTestId("analysis-modal")).toBeVisible(); // auto-verification; loader fits too
    await noPageScroll(page);
  });
}

/** Mock torch capability on the real (fake-device) camera track; records applied constraints. No physical light. */
async function mockTorch(page: Page, mode: "works" | "fails") {
  await page.addInitScript((m) => {
    const w = window as unknown as { __torch: boolean[]; __stream?: MediaStream };
    w.__torch = [];
    const proto = MediaStreamTrack.prototype;
    const caps = proto.getCapabilities;
    const settings = proto.getSettings;
    let on = false;
    proto.getCapabilities = function () { return { ...(caps ? caps.call(this) : {}), torch: true } as MediaTrackCapabilities; };
    proto.getSettings = function () { return { ...settings.call(this), torch: on } as MediaTrackSettings; };
    proto.applyConstraints = function (c?: MediaTrackConstraints) {
      const t = (c?.advanced?.[0] as { torch?: boolean } | undefined)?.torch;
      if (m === "fails") return Promise.reject(new DOMException("Torch not allowed", "OverconstrainedError"));
      if (typeof t === "boolean") { on = t; w.__torch.push(t); }
      return Promise.resolve();
    };
    const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => (w.__stream = await gum(c));
  }, mode);
}

test("mobile flashlight: toggles the real track torch on/off, resets when the stream ends", async ({ page }) => {
  await mockTorch(page, "works");
  await page.goto("/scan");
  await cameraReady(page);
  const flash = page.getByTestId("flash");
  await expect(flash).toBeEnabled();
  await expect(flash).toHaveAttribute("aria-label", "Turn flashlight on");
  await expect(flash).toHaveAttribute("aria-pressed", "false");
  const box = await flash.boundingBox();
  expect(box && box.width >= 44 && box.height >= 44).toBe(true);
  await flash.click();
  await expect(flash).toHaveAttribute("aria-pressed", "true");
  await expect(flash).toHaveAttribute("aria-label", "Turn flashlight off");
  await page.screenshot({ path: "test-results/screens/mobile-flash-on.png" });
  await flash.click();
  await expect(flash).toHaveAttribute("aria-pressed", "false");
  expect(await page.evaluate(() => (window as unknown as { __torch: boolean[] }).__torch)).toEqual([true, false]);
  // Turn it on, then the stream ends (camera taken away): no stale "flash on"; the scanner says the camera was
  // interrupted (Phase 31.1) and one explicit tap brings it back.
  await flash.click();
  await expect(flash).toHaveAttribute("aria-pressed", "true");
  await page.evaluate(() => (window as unknown as { __stream: MediaStream }).__stream.getVideoTracks()[0]?.dispatchEvent(new Event("ended")));
  await expect(flash).toBeDisabled();
  await expect(flash).not.toHaveAttribute("aria-pressed", "true");
  await expect(flash).toHaveAttribute("aria-label", "Flashlight not available");
  await expect(page.getByTestId("camera-unavailable")).toHaveAttribute("data-reason", "interrupted");
  await page.getByTestId("camera-retry").click();
  await expect(page.getByTestId("scanner-start")).toBeEnabled({ timeout: 10_000 });
});

test("mobile flashlight: a rejected torch constraint never crashes; control becomes unavailable with feedback", async ({ page }) => {
  await mockTorch(page, "fails");
  await page.goto("/scan");
  await cameraReady(page);
  const flash = page.getByTestId("flash");
  await expect(flash).toBeEnabled();
  await flash.click();
  await expect(guidance(page)).toHaveText("Flashlight not available");
  await expect(flash).toBeDisabled();
  await expect(flash).toHaveAttribute("aria-label", "Flashlight not available");
  await startScan(page); // scanner unaffected
  await expect(check(page, "product_identity")).toHaveAttribute("data-captured", "true");
});
