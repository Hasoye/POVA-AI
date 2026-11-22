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

async function cameraReady(page: Page) {
  await expect(page.getByTestId("camera-capture")).toBeVisible();
  await page.waitForFunction(() => {
    const v = document.querySelector("video");
    return !!v && v.videoWidth > 0;
  });
}
const guidance = (page: Page) => page.getByTestId("camera-guidance");
/** The shared desktop evidence checkpoints (AiChecks), shown in the camera's bottom region. */
const checks = (page: Page) => page.getByTestId("camera-capture").getByTestId("ai-checks");
const check = (page: Page, item: string) => checks(page).locator(`[data-evidence="${item}"]`);
const captured = (page: Page) => checks(page).locator('[data-captured="true"]');
const currentCheck = (page: Page) => checks(page).locator('[data-current="true"]');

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
 * The one primary instruction is a compact glass pill INSIDE the camera, directly above Tap to scan, using the
 * same glass as the gallery control, and shown nowhere else.
 */
async function instructionAboveTap(page: Page) {
  await expect(page.getByTestId("camera-view").getByTestId("camera-guidance")).toHaveCount(1);
  const tap = await page.getByTestId("tap-to-scan").boundingBox();
  const g = await guidance(page).boundingBox();
  const cam = await page.getByTestId("camera-view").boundingBox();
  expect(tap && g && cam, "boxes").toBeTruthy();
  if (!tap || !g || !cam) return;
  expect(g.y + g.height <= tap.y && tap.y - (g.y + g.height) <= 16, "pill sits directly above Tap to scan").toBe(true);
  expect(Math.abs(g.x + g.width / 2 - (tap.x + tap.width / 2)) <= 2, "centred over Tap to scan").toBe(true);
  expect(g.y >= cam.y && g.y + g.height <= cam.y + cam.height, "inside the camera").toBe(true);
  expect(g.width <= Math.min(300, cam.width - 32) + 1, "compact, not full width").toBe(true);
  const text = (await guidance(page).innerText()).trim();
  await expect(page.getByText(text, { exact: true })).toHaveCount(1); // no duplicate anywhere (e.g. below the camera)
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

test("mobile: guided camera session → shared checkpoints → automatic verification (once) → result", async ({ page }) => {
  const analyze = countAnalyze(page);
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
  await expect(guidance(page)).toHaveText("Show the front of the product");
  await instructionAboveTap(page);
  await expect(page.getByTestId("verify-now")).toHaveCount(0); // no Verify now on the mobile scanner, ever
  // Same checkpoint model and look as desktop: light check/ring + text, no pill containers.
  await expect(checks(page).locator("[data-evidence]")).toHaveCount(4);
  await expect(captured(page)).toHaveCount(0);
  await expect(check(page, "product_identity")).toHaveAttribute("data-current", "true");
  const look = await check(page, "barcode").evaluate((li) => {
    const cs = getComputedStyle(li);
    return { border: cs.borderTopWidth, bg: cs.backgroundColor, radius: cs.borderTopLeftRadius, size: cs.fontSize, color: cs.color, ring: !!li.querySelector("span[aria-hidden]") };
  });
  expect(look).toEqual({ border: "0px", bg: "rgba(0, 0, 0, 0)", radius: "0px", size: "13px", color: "rgb(140, 140, 140)", ring: true }); // desktop: 13px, --muted-2
  await noOldViewChips(page);
  await expectNoManualBarcodeEntry(page);
  await noPageScroll(page);
  await page.screenshot({ path: "test-results/screens/mobile-camera.png" });

  // Capture 1 → evidence confirmation (no modal), guidance moves on; checkpoints complete from server progress.
  await page.getByTestId("tap-to-scan").click();
  await expect(guidance(page)).toHaveText("Product identified");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(check(page, "product_identity")).toHaveAttribute("data-captured", "true");
  await expect(check(page, "product_identity").locator("svg")).toHaveCount(1); // completed = check icon
  await expect(check(page, "packaging")).toHaveAttribute("data-captured", "true");
  await expect(check(page, "barcode")).toHaveAttribute("data-current", "true");
  await expect(guidance(page)).toHaveText("Now show the back of the box", { timeout: 4000 });
  await instructionAboveTap(page);
  await page.waitForTimeout(1500);
  expect(analyze, "no verification while evidence is insufficient").toHaveLength(0);
  await expect(page.getByTestId("analysis-modal")).toHaveCount(0);
  await page.screenshot({ path: "test-results/screens/mobile-camera-next.png" });

  // Retake the front from "Your photos": replaced in place, checkpoints recalculated.
  await page.getByTestId("manage-photos").click();
  await page.locator('[data-testid="photo-item"][data-view="front"]').getByTestId("retake-view").click();
  await expect(guidance(page)).toHaveText("Retake: Front");
  await page.getByTestId("tap-to-scan").click();
  await expect(guidance(page)).toHaveText("Product identified"); // the retake is confirmed by what it shows
  await expect(check(page, "product_identity")).toHaveAttribute("data-captured", "true");
  await page.getByTestId("manage-photos").click();
  await expect(page.getByTestId("photo-item")).toHaveCount(1);
  // Remove it → the checkpoints it carried reverse and the front is asked for again.
  await page.getByTestId("remove-view").click();
  await expect(check(page, "product_identity")).toHaveAttribute("data-captured", "false");
  await expect(guidance(page)).toHaveText("Show the front of the product");

  // Front, then back → all required evidence → shared eligibility "complete" → verification starts by itself, once.
  await page.getByTestId("tap-to-scan").click();
  await expect(check(page, "product_identity")).toHaveAttribute("data-captured", "true");
  await expect(guidance(page)).toHaveText("Now show the back of the box", { timeout: 4000 });
  await page.getByTestId("tap-to-scan").click();
  await expect(guidance(page)).toHaveText("All required details captured"); // in the pill, before auto-verification
  await expect(page.getByTestId("camera-view").getByTestId("camera-guidance").locator("svg")).toHaveCount(1); // ✓
  await expect(checks(page).locator('[data-captured="false"]')).toHaveCount(0);
  await expect(page.getByTestId("verify-now")).toHaveCount(0);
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
  await expect(links).toHaveText(["Play game", "Contact", "My scans"]);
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
  await cameraReady(page);
  await page.getByTestId("tap-to-scan").click();
  await expect(check(page, "product_identity")).toHaveAttribute("data-captured", "true");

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
  await expect(guidance(page)).toHaveText("Almost done — keep the barcode flat and in frame");
  await instructionAboveTap(page);
  const span = guidance(page).locator("span").last();
  expect(await span.evaluate((e) => e.scrollWidth <= e.clientWidth + 1 && e.scrollHeight <= e.clientHeight + 1), "instruction not truncated").toBe(true);
  await expect(check(page, "barcode")).toHaveAttribute("data-captured", "false");
  await expect(check(page, "barcode")).toHaveAttribute("data-current", "true");
  await expect(check(page, "manufacturer")).toHaveAttribute("data-captured", "true");
  await page.getByTestId("manage-photos").click();
  await expect(page.locator('[data-testid="photo-item"]').filter({ hasText: "Barcode not readable" })).toHaveCount(1);
  await page.getByTestId("close-photos").click();
  await expect.poll(async () => {
    const b = await check(page, "barcode").boundingBox();
    return !!b && b.x >= 0 && b.x + b.width <= (page.viewportSize()?.width ?? 0) + 1;
  }, { message: "current checkpoint in sight" }).toBe(true);
  await page.waitForTimeout(1500);
  await expect(page.getByTestId("analysis-modal")).toHaveCount(0); // barcode never bypassed automatically
  await expect(page.getByTestId("continue-without-barcode")).toBeVisible(); // shared rule: explicit choice after repeated attempts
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
  await page.getByTestId("back-to-camera").click();
  await cameraReady(page);
  await expect(guidance(page)).toHaveText("Now show the back of the package");
  await expect(check(page, "barcode")).toHaveAttribute("data-current", "true");
  await page.getByTestId("tap-to-scan").click();
  await expect(page.getByTestId("analysis-modal")).toBeVisible(); // front + back is enough for a pouch
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 30_000 });
  expect(analyze).toHaveLength(1);

  await page.goto("/scan");
  await cameraReady(page);
  await page.getByTestId("open-gallery").click();
  await page.getByTestId("file-input").setInputFiles(await solidPng(page, "#d01e1e", "jar.png", true));
  await expect(page.getByTestId("view-card")).toHaveCount(1);
  await page.getByTestId("back-to-camera").click();
  await cameraReady(page);
  await expect(guidance(page)).toHaveText("Now show the back label");
  await noOldViewChips(page);
});

test("mobile: verification never starts while the authoritative eligibility says no — even if every checkpoint looks done", async ({ page }) => {
  const analyze = countAnalyze(page);
  await page.goto("/scan");
  await cameraReady(page);
  // Server progress with every checkpoint captured but sufficient=false (e.g. the server needs the barcode to identify).
  await page.route("**/api/scans/*/images", async (route) => {
    const res = await route.fetch();
    const json = (await res.json()) as { items: { captured: boolean }[]; sufficient: boolean; canContinueWithoutBarcode: boolean };
    json.items = json.items.map((i) => ({ ...i, captured: true }));
    json.sufficient = false;
    json.canContinueWithoutBarcode = false;
    await route.fulfill({ response: res, json });
  }, { times: 1 });
  await page.getByTestId("tap-to-scan").click();
  await expect(checks(page).locator('[data-captured="false"]')).toHaveCount(0);
  await page.waitForTimeout(2000);
  expect(analyze).toHaveLength(0);
  await expect(page.getByTestId("analysis-modal")).toHaveCount(0);
  await expect(page.getByTestId("camera-capture")).toBeVisible();
});

test("mobile: a poor capture gives a corrective instruction and the retake replaces it", async ({ page }) => {
  await page.goto("/scan");
  await cameraReady(page);
  const imageCounts: number[] = [];
  page.on("response", async (r) => {
    if (r.request().method() === "POST" && /\/api\/scans\/[^/]+\/images$/.test(r.url())) imageCounts.push(((await r.json()) as { imageCount: number }).imageCount);
  });
  // Simulate the server judging the first frame blurry (the fake camera can't produce a blurred frame).
  await page.route("**/api/scans/*/images", async (route) => {
    const res = await route.fetch();
    const json = (await res.json()) as {
      lastImage: { id: string; usable: boolean; issues: string[] };
      images: { id: string; usable: boolean; issues: string[]; found: string[] }[];
      items: { captured: boolean }[];
      sufficient: boolean;
    };
    json.lastImage = { ...json.lastImage, usable: false, issues: ["motion_blur"] };
    json.images = json.images.map((i) => (i.id === json.lastImage.id ? { ...i, usable: false, issues: ["motion_blur"], found: [] } : i));
    json.items = json.items.map((i) => ({ ...i, captured: false }));
    json.sufficient = false;
    await route.fulfill({ response: res, json });
  }, { times: 1 });
  await page.getByTestId("tap-to-scan").click();
  await expect(guidance(page)).toHaveText("Too blurry — hold your phone steady and try again"); // same pill location
  await instructionAboveTap(page);
  await expect(captured(page)).toHaveCount(0); // a poor photo is never evidence
  await page.getByTestId("tap-to-scan").click(); // immediate retake, same camera session
  await expect(guidance(page)).toHaveText("Product identified");
  await expect(check(page, "product_identity")).toHaveAttribute("data-captured", "true");
  // Server truth: after the retake the scan still holds exactly one photo (the poor one was replaced, not added to).
  await expect.poll(() => imageCounts).toEqual([1, 1]);
});

test("mobile: repeated poor captures open the retry sheet with guidance for what failed", async ({ page }) => {
  await page.goto("/scan");
  await cameraReady(page);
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
  }, { times: 2 });
  await page.getByTestId("tap-to-scan").click();
  await expect(guidance(page)).toContainText(/glare/i);
  await expect(page.getByTestId("retry-sheet")).toHaveCount(0); // one poor photo: the pill is enough
  await page.getByTestId("tap-to-scan").click();
  const sheet = page.getByTestId("retry-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText("Please check the following before trying again");
  await expect(sheet.getByTestId("retry-items")).toContainText("Tilt the product away from lights to avoid glare");
  await expect(sheet.getByTestId("retry-items")).toContainText("Make sure all text and labels are visible");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: "test-results/screens/mobile-retry-sheet.png" });
  await page.getByTestId("retry-sheet-action").click();
  await expect(sheet).toHaveCount(0);
  await page.getByTestId("tap-to-scan").click(); // camera still live: the retry works
  await expect(check(page, "product_identity")).toHaveAttribute("data-captured", "true");
});

test("mobile: camera permission denied → gallery fallback, no technical error", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: () => Promise.reject(new DOMException("Permission denied", "NotAllowedError"))
    });
  });
  await page.goto("/scan");
  await expect(page.getByTestId("camera-unavailable")).toContainText("Camera not available");
  await expect(page.getByText(/NotAllowedError|Permission denied|DOMException/)).toHaveCount(0);
  await expect(page.getByTestId("tap-to-scan")).toHaveCount(0);
  await page.screenshot({ path: "test-results/screens/mobile-camera-unavailable.png" });
  await page.getByTestId("fallback-photos").click();
  await expect(page.getByTestId("upload-capture")).toBeVisible();
  await page.getByTestId("file-input").setInputFiles(PHOTO);
  await expect(page.getByTestId("view-card")).toHaveCount(1);
});

for (const [w, h] of [[375, 812], [390, 844], [430, 932], [375, 640]] as const) {
  test(`mobile scanner layout ${w}x${h}: controls reachable, instruction under Tap to scan, no scrolling`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/scan");
    await cameraReady(page);
    await page.getByTestId("tap-to-scan").click();
    await expect(check(page, "product_identity")).toHaveAttribute("data-captured", "true");
    await expect(guidance(page)).toHaveText("Now show the back of the box", { timeout: 4000 });
    for (const id of ["tap-to-scan", "camera-guidance", "open-gallery", "manage-photos", "flash"]) {
      const b = await page.getByTestId(id).boundingBox();
      expect(b && b.y >= 0 && b.y + b.height <= h && b.x >= 0 && b.x + b.width <= w, `${id} visible at ${w}x${h}`).toBe(true);
    }
    await instructionAboveTap(page);
    const cur = await currentCheck(page).first().boundingBox();
    expect(cur && cur.x >= 0 && cur.x + cur.width <= w + 1 && cur.y + cur.height <= h, "current checkpoint visible").toBe(true);
    const close = await page.getByRole("button", { name: "Close scanner" }).boundingBox();
    expect(close && close.x + close.width <= w).toBe(true);
    await noPageScroll(page);
    await page.screenshot({ path: `test-results/screens/mobile-scanner-${w}x${h}.png` });
    await page.getByTestId("tap-to-scan").click();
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
  // Turn it on, then the stream ends (camera taken away): no stale "flash on", scanner keeps working.
  await flash.click();
  await expect(flash).toHaveAttribute("aria-pressed", "true");
  await page.evaluate(() => (window as unknown as { __stream: MediaStream }).__stream.getVideoTracks()[0]?.dispatchEvent(new Event("ended")));
  await expect(flash).toBeDisabled();
  await expect(flash).not.toHaveAttribute("aria-pressed", "true");
  await expect(flash).toHaveAttribute("aria-label", "Flashlight not available");
  await expect(page.getByTestId("tap-to-scan")).toBeVisible();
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
  await page.getByTestId("tap-to-scan").click(); // scanner unaffected
  await expect(check(page, "product_identity")).toHaveAttribute("data-captured", "true");
});
