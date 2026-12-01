import type { Page } from "@playwright/test";
import { expect, test } from "./pw";
import { devOtp, enterOtp, uniq } from "./helpers";
import { installScriptedCamera, showView } from "./support/scripted-camera";

/**
 * Phase 32 — from verification to the result without extra taps, and the flashlight never left on:
 *   • new users: code verified → the result opens by itself (no "Reveal result" step);
 *   • signed-in users: no code step at all — straight to the result;
 *   • signed in in another tab while scanning: that sign-in attaches the scan, no code step here;
 *   • once: one analysis, one navigation;
 *   • the flashlight goes off and the camera is released before verification; no camera reopening during it.
 */
const POUCH_FRONT = { rgb: [200, 60, 200] as [number, number, number], seed: 0 };
const POUCH_BACK = { rgb: [30, 130, 130] as [number, number, number], seed: 3 };

function watch(page: Page) {
  const t = { analyze: 0, resultNavs: 0 };
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/analyze$/.test(r.url())) t.analyze++;
  });
  page.on("framenavigated", (f) => { if (f === page.mainFrame() && /\/result\//.test(f.url())) t.resultNavs++; });
  return t;
}
/** Records whether the verification sheet or its old confirmation step ever appeared. */
async function recordSheets(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __seen: { verifyModal: boolean; reveal: boolean } };
    w.__seen = { verifyModal: false, reveal: false };
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="verify-modal"]')) w.__seen.verifyModal = true;
      if (document.querySelector('[data-testid="reveal-result"]') || /Reveal result|verified!/.test(document.body?.innerText ?? "")) w.__seen.reveal = true;
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
}
const seen = (page: Page) => page.evaluate(() => (window as unknown as { __seen: { verifyModal: boolean; reveal: boolean } }).__seen);
/** A torch capability that records what was asked of it (like a phone's flashlight). */
async function withTorch(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __torch: boolean[]; __tracks: MediaStreamTrack[] };
    w.__torch = []; w.__tracks = [];
    const proto = MediaStreamTrack.prototype;
    const caps = proto.getCapabilities, settings = proto.getSettings, stop = proto.stop;
    const on = new WeakMap<MediaStreamTrack, boolean>();
    proto.getCapabilities = function () { return { ...(caps ? caps.call(this) : {}), torch: true } as MediaTrackCapabilities; };
    proto.getSettings = function () { if (!w.__tracks.includes(this)) w.__tracks.push(this); return { ...settings.call(this), torch: on.get(this) ?? false } as MediaTrackSettings; };
    proto.applyConstraints = function (c?: MediaTrackConstraints) {
      const t = (c?.advanced?.[0] as { torch?: boolean } | undefined)?.torch;
      if (typeof t === "boolean") { on.set(this, t); w.__torch.push(t); }
      return Promise.resolve();
    };
    proto.stop = function () { stop.call(this); };
  });
}
async function scanPouch(page: Page) {
  await expect.poll(() => page.getByTestId("camera-capture").getAttribute("data-camera"), { timeout: 10_000 }).toBe("ready");
  await showView(page, POUCH_FRONT);
  await page.getByTestId("scanner-start").click();
  await expect(page.getByTestId("camera-guidance")).toHaveText("Show the back of the product", { timeout: 10_000 });
  await showView(page, POUCH_BACK);
}
async function signInByApi(page: Page, email: string, username: string) {
  const origin = new URL(page.url()).origin;
  const h = { origin, "content-type": "application/json" };
  expect((await page.request.post("/api/auth/otp/send", { headers: h, data: { channel: "email", value: email, username } })).ok()).toBe(true);
  const code = await devOtp(page, "email", email);
  expect((await page.request.post("/api/auth/otp/verify", { headers: h, data: { channel: "email", value: email, username, code } })).ok()).toBe(true);
}

test("new user: the code is verified → the result opens by itself (no Reveal result step), once", async ({ page }) => {
  const t = watch(page);
  await recordSheets(page);
  await installScriptedCamera(page);
  await page.goto("/scan");
  await scanPouch(page);
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 45_000 });
  const email = `rt.${uniq()}@example.test`;
  await page.getByTestId("channel-email").click();
  await page.getByTestId("contact-input").fill(email);
  await page.getByTestId("username-input").fill(`rt_${uniq()}`);
  await page.getByTestId("continue").click();
  const code = await devOtp(page, "email", email);
  const typedAt = Date.now();
  await enterOtp(page, code);
  await page.waitForURL(/\/result\//, { timeout: 30_000 });
  const ms = Date.now() - typedAt;
  await expect(page.getByTestId("result-page")).toBeVisible();
  console.log(`[perf] codeToResultPage=${ms}ms`);
  expect((await seen(page)).reveal, "no Reveal result / verified confirmation").toBe(false);
  expect(t.analyze).toBe(1);
  expect(t.resultNavs).toBe(1);
});

test("signed-in user: no code step — straight from verification to the result, once", async ({ page }) => {
  const t = watch(page);
  await recordSheets(page);
  await installScriptedCamera(page);
  await page.goto("/");
  await signInByApi(page, `in.${uniq()}@example.test`, `in_${uniq()}`);
  await page.goto("/scan");
  await scanPouch(page);
  await page.waitForURL(/\/result\//, { timeout: 45_000 });
  await expect(page.getByTestId("result-page")).toBeVisible();
  const s = await seen(page);
  expect(s.verifyModal, "no email/code step for a signed-in session").toBe(false);
  expect(s.reveal).toBe(false);
  expect(t.analyze).toBe(1);
  expect(t.resultNavs).toBe(1);
});

test("signed in in another tab while scanning: the scan is attached to that account — no code step", async ({ page }) => {
  const t = watch(page);
  await recordSheets(page);
  await installScriptedCamera(page);
  await page.goto("/scan");
  await expect.poll(() => page.getByTestId("camera-capture").getAttribute("data-camera"), { timeout: 10_000 }).toBe("ready");
  await showView(page, POUCH_FRONT);
  await page.getByTestId("scanner-start").click();
  await expect(page.getByTestId("camera-guidance")).toHaveText("Show the back of the product", { timeout: 10_000 });
  await signInByApi(page, `tab.${uniq()}@example.test`, `tab_${uniq()}`); // the "other tab"
  await showView(page, POUCH_BACK);
  await page.waitForURL(/\/result\//, { timeout: 45_000 });
  await expect(page.getByTestId("result-page")).toBeVisible();
  expect((await seen(page)).verifyModal).toBe(false);
  expect(t.analyze).toBe(1);
});

test("flashlight: switched off and the camera released when capture ends — before verification and the code step", async ({ page }) => {
  await withTorch(page);
  await installScriptedCamera(page);
  await page.goto("/scan");
  await expect.poll(() => page.getByTestId("camera-capture").getAttribute("data-camera"), { timeout: 10_000 }).toBe("ready");
  const flash = page.getByTestId("flash");
  await expect(flash).toBeEnabled();
  await flash.click();
  await expect(flash).toHaveAttribute("aria-pressed", "true");
  await showView(page, POUCH_FRONT);
  await page.getByTestId("scanner-start").click();
  await expect(page.getByTestId("camera-guidance")).toHaveText("Show the back of the product", { timeout: 10_000 });
  const gumBefore = await page.evaluate(() => (window as unknown as { __gum: number }).__gum);
  await showView(page, POUCH_BACK);
  await expect(page.getByTestId("analysis-modal")).toBeVisible({ timeout: 45_000 });
  // As verification starts: the light is switched off and no camera track is left running.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __torch: boolean[] }).__torch.at(-1)), { timeout: 5000 }).toBe(false);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __liveTracks: () => number }).__liveTracks()), { timeout: 5000 }).toBe(0);
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 45_000 });
  expect(await page.evaluate(() => (window as unknown as { __liveTracks: () => number }).__liveTracks())).toBe(0);
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => (window as unknown as { __gum: number }).__gum), "no camera reopening during the code step").toBe(gumBefore);
});
