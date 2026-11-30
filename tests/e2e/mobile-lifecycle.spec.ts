import type { Page } from "@playwright/test";
import { expect, test } from "./pw";
import { installScriptedCamera, showView, type CameraBehaviour } from "./support/scripted-camera";

/**
 * Phase 31.1 — camera stability, scanner initialisation and session resilience (Chromium, scripted camera).
 *
 *   • opening or reloading an unused scanner creates NO scan (the incident: every reload used to create one, until
 *     the 20/hour scan-creation allowance answered "Too many attempts");
 *   • the scan is created by the Start tap — exactly one, however often it is tapped;
 *   • one camera request per page; a slow permission answer, a denial, a refused play() and leaving mid-request are
 *     all handled without loops or leaked streams;
 *   • a reload during an active scan resumes it; a closed or finished session is never reused;
 *   • the key is not a credential (ownership is checked by the server);
 *   • the rate limit is explained with its real reset time and never retried automatically.
 */
const FRONT = { rgb: [200, 60, 200] as [number, number, number], seed: 0 };

function track(page: Page) {
  const t = { creates: 0, uploads: 0, uploadScanIds: [] as string[], progress: 0 };
  page.on("request", (r) => {
    const u = r.url();
    if (r.method() === "POST" && /\/api\/scans$/.test(u)) t.creates++;
    const m = /\/api\/scans\/([^/]+)\/images$/.exec(u);
    if (r.method() === "POST" && m) { t.uploads++; t.uploadScanIds.push(m[1] ?? ""); }
    if (r.method() === "GET" && /\/progress$/.test(u)) t.progress++;
  });
  return t;
}
const gum = (page: Page) => page.evaluate(() => (window as unknown as { __gum: number }).__gum);
const liveTracks = (page: Page) => page.evaluate(() => (window as unknown as { __liveTracks: () => number }).__liveTracks());
const cameraState = (page: Page) => page.getByTestId("camera-capture").getAttribute("data-camera");
const stored = (page: Page) => page.evaluate(() => sessionStorage.getItem("pova:scan-session"));

async function open(page: Page, behaviour: CameraBehaviour = {}, path = "/scan") {
  await installScriptedCamera(page, behaviour);
  await page.goto(path);
  await expect(page.getByTestId("camera-capture")).toBeVisible();
}
async function ready(page: Page) {
  await expect.poll(() => cameraState(page), { timeout: 10_000 }).toBe("ready");
}

test("opening and reloading an unused scanner creates no scan, uploads nothing, and asks for the camera once per page", async ({ page }) => {
  const t = track(page);
  await open(page);
  await ready(page);
  for (let i = 0; i < 3; i++) {
    expect(await gum(page), "one camera request per document").toBe(1);
    await page.reload();
    await expect(page.getByTestId("camera-capture")).toBeVisible();
    await ready(page);
  }
  await page.waitForTimeout(800);
  expect(t.creates, "no scan from opening or reloading").toBe(0);
  expect(t.uploads).toBe(0);
  expect(await stored(page), "nothing remembered before Start").toBeNull();
  await expect(page.getByTestId("scanner-start")).toHaveText("Start scan");
});

test("Start creates exactly one scan, even when tapped repeatedly", async ({ page }) => {
  const t = track(page);
  await open(page);
  await showView(page, FRONT);
  await ready(page);
  // Three taps in the same task (a nervous double/triple tap).
  await page.evaluate(() => { const b = document.querySelector<HTMLButtonElement>('[data-testid="scanner-start"]'); b?.click(); b?.click(); b?.click(); });
  await expect.poll(() => t.uploads, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(t.creates).toBe(1);
  expect(JSON.parse((await stored(page)) ?? "{}")).toEqual({ scanId: expect.any(String), key: expect.any(String), createdAt: expect.any(Number) });
});

test("a slow scan creation: Start shows it is starting, nothing is captured before the scan exists", async ({ page }) => {
  const t = track(page);
  let createdAt = 0;
  await page.route("**/api/scans", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
    createdAt = Date.now();
  });
  let firstUploadAt = 0;
  page.on("request", (r) => { if (/\/images$/.test(r.url()) && !firstUploadAt) firstUploadAt = Date.now(); });
  await open(page);
  await showView(page, FRONT);
  await ready(page);
  await page.getByTestId("scanner-start").click();
  await expect(page.getByTestId("scanner-start")).toHaveText(/Starting/);
  await expect(page.getByTestId("scanner-start")).toBeDisabled();
  await page.getByTestId("scanner-start").click({ force: true }).catch(() => undefined); // disabled: ignored
  await expect.poll(() => t.uploads, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(t.creates).toBe(1);
  expect(firstUploadAt).toBeGreaterThanOrEqual(createdAt - 50);
});

test("a slow permission answer is waited for (no timeout, no error), then the scanner becomes ready", async ({ page }) => {
  await open(page, { delayMs: 3500 });
  await expect(page.getByTestId("camera-guidance")).toHaveText("Allow camera access to scan");
  await expect(page.getByTestId("scanner-start")).toBeDisabled();
  await page.waitForTimeout(2500);
  await expect(page.getByTestId("camera-unavailable")).toHaveCount(0);
  await ready(page);
  await expect(page.getByTestId("scanner-start")).toBeEnabled();
  expect(await gum(page)).toBe(1);
});

test("camera denied: explained, never re-requested by itself, gallery still works, retry is an explicit tap", async ({ page }) => {
  const t = track(page);
  await open(page, { deny: true });
  const card = page.getByTestId("camera-unavailable");
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("data-reason", "denied");
  await expect(card).toContainText("Camera access is off");
  await page.waitForTimeout(3000);
  expect(await gum(page), "no permission loop").toBe(1);
  expect(t.creates).toBe(0);
  await page.getByTestId("camera-retry").click();
  await expect.poll(() => gum(page)).toBe(2);
  await page.getByTestId("fallback-photos").click();
  await expect(page.getByTestId("upload-capture")).toBeVisible();
  expect(t.creates, "switching to the gallery creates nothing either").toBe(0);
});

test("a refused play() (no gesture yet) is not an error: the Start tap plays the preview and scanning begins", async ({ page }) => {
  const t = track(page);
  await open(page, { rejectFirstPlay: true });
  await showView(page, FRONT);
  await expect.poll(() => cameraState(page), { timeout: 10_000 }).toBe("needs_gesture");
  await expect(page.getByTestId("camera-unavailable")).toHaveCount(0);
  await expect(page.getByTestId("scanner-start")).toBeEnabled();
  await page.getByTestId("scanner-start").click();
  await expect.poll(() => t.uploads, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(t.creates).toBe(1);
});

test("leaving while the permission prompt is open: the late stream is released", async ({ page }) => {
  await open(page, { delayMs: 2000 });
  await page.getByTestId("close-scanner").click();
  await page.waitForURL((u) => !u.pathname.startsWith("/scan"));
  await page.waitForTimeout(3000);
  expect(await gum(page)).toBe(1);
  expect(await liveTracks(page), "no camera left running").toBe(0);
});

test("a reload during an active scan resumes the SAME scan (no new scan); Continue picks up where it left off", async ({ page }) => {
  const t = track(page);
  await open(page);
  await showView(page, FRONT);
  await ready(page);
  await page.getByTestId("scanner-start").click();
  await expect(page.locator('[data-surface="front"][data-captured="true"]').first()).toBeAttached({ timeout: 10_000 });
  const first = t.uploadScanIds[0];
  await page.reload();
  await expect(page.getByTestId("scanner-start")).toHaveText("Continue scan", { timeout: 10_000 });
  await expect(page.locator('[data-surface="front"][data-captured="true"]').first()).toBeAttached();
  expect(t.progress).toBeGreaterThanOrEqual(1);
  await showView(page, "real/genuine-back.jpg");
  await ready(page);
  const before = t.uploads;
  await page.getByTestId("scanner-start").click();
  await expect.poll(() => t.uploads, { timeout: 10_000 }).toBeGreaterThan(before);
  expect(t.creates, "resumed, not re-created").toBe(1);
  expect(new Set(t.uploadScanIds)).toEqual(new Set([first]));
});

test("a resumed scan can be set aside on purpose: 'Start a new scan instead' starts a fresh session", async ({ page }) => {
  const t = track(page);
  await open(page);
  await showView(page, FRONT);
  await ready(page);
  await page.getByTestId("scanner-start").click();
  await expect.poll(() => t.uploads, { timeout: 10_000 }).toBeGreaterThan(0);
  await page.reload();
  await expect(page.getByTestId("scanner-start")).toHaveText("Continue scan", { timeout: 10_000 });
  await page.getByTestId("start-over").click();
  await expect(page.getByTestId("scanner-start")).toHaveText("Start scan");
  expect(await stored(page)).toBeNull();
  expect(await gum(page), "the camera stays open across the in-place reset").toBe(1);
  await showView(page, FRONT, { rotate: 4 });
  await ready(page);
  await page.getByTestId("scanner-start").click();
  await expect.poll(() => t.creates).toBe(2);
  await expect.poll(() => new Set(t.uploadScanIds).size, { timeout: 10_000 }).toBe(2);
});

test("closing the scanner ends the session: the next visit starts a NEW scan", async ({ page }) => {
  const t = track(page);
  await open(page);
  await showView(page, FRONT);
  await ready(page);
  await page.getByTestId("scanner-start").click();
  await expect.poll(() => t.uploads, { timeout: 10_000 }).toBeGreaterThan(0);
  await page.getByTestId("close-scanner").click();
  await page.waitForURL((u) => !u.pathname.startsWith("/scan"));
  expect(await stored(page)).toBeNull();
  await page.goto("/scan");
  await showView(page, FRONT);
  await expect(page.getByTestId("scanner-start")).toHaveText("Start scan");
  expect(t.creates).toBe(1);
  await ready(page);
  await page.getByTestId("scanner-start").click();
  await expect.poll(() => t.creates).toBe(2);
  await expect.poll(() => new Set(t.uploadScanIds).size, { timeout: 10_000 }).toBe(2);
});

test("ownership: another browser holding the scan id and session key gets nothing", async ({ page, browser }) => {
  const t = track(page);
  await open(page);
  await showView(page, FRONT);
  await ready(page);
  await page.getByTestId("scanner-start").click();
  await expect.poll(() => t.uploads, { timeout: 10_000 }).toBeGreaterThan(0);
  const s = JSON.parse((await stored(page)) ?? "{}") as { scanId: string; key: string };
  const origin = new URL(page.url()).origin;
  const other = await browser.newContext({ baseURL: origin });
  try {
    const reuse = await other.request.post("/api/scans", { headers: { "idempotency-key": s.key, origin } });
    expect(reuse.status()).toBe(409);
    const body = (await reuse.json()) as { scanId?: string };
    expect(body.scanId).toBeUndefined();
    expect((await reuse.headersArray()).some((h) => h.name.toLowerCase() === "set-cookie")).toBe(false);
    expect((await other.request.get(`/api/scans/${s.scanId}/progress`)).status()).toBe(404);
  } finally {
    await other.close();
  }
  // The owner still resumes fine.
  expect((await page.request.get(`/api/scans/${s.scanId}/progress`)).status()).toBe(200);
});

test("scan-creation limit reached: explained with its reset time, camera released, nothing retried automatically", async ({ page }) => {
  // A network of its own (the e2e server trusts x-forwarded-for), so other tests keep their allowance.
  const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  await page.setExtraHTTPHeaders({ "x-forwarded-for": ip });
  const t = track(page);
  await open(page);
  const origin = new URL(page.url()).origin;
  for (let i = 0; i < 20; i++) {
    const r = await page.request.post("/api/scans", { headers: { "idempotency-key": crypto.randomUUID(), origin, "x-forwarded-for": ip } });
    expect(r.status()).toBe(201);
  }
  await showView(page, FRONT);
  await ready(page);
  await page.getByTestId("scanner-start").click();
  const paused = page.getByTestId("scan-paused");
  await expect(paused).toBeVisible();
  await expect(paused).toContainText("New scans are paused");
  await expect(paused).toContainText("isn't the verification limit");
  const retry = page.getByTestId("scan-paused-retry");
  await expect(retry).toBeDisabled();
  await expect(retry).toHaveText(/Try again at \d{1,2}:\d{2}/);
  const seconds = Number(await paused.getAttribute("data-retry-seconds"));
  expect(seconds).toBeGreaterThan(0);
  expect(seconds).toBeLessThanOrEqual(3600);
  await page.waitForTimeout(4000);
  expect(t.creates, "no automatic retry").toBe(1);
  expect(t.uploads).toBe(0);
  expect(await liveTracks(page), "camera released while paused").toBe(0);
  await page.getByTestId("scan-paused-home").click();
  await page.waitForURL((u) => !u.pathname.startsWith("/scan"));
});

test("diagnostics overlay (?scan-debug=1) counts document loads, reloads and scan creations — with no identifiers", async ({ page }) => {
  await open(page, {}, "/scan?scan-debug=1");
  await ready(page);
  await page.reload();
  await ready(page);
  const overlay = page.getByTestId("scan-debug");
  await expect(overlay).toContainText("loads 2");
  await expect(overlay).toContainText("reloads 1");
  await expect(overlay).toContainText("scans 0");
  await expect(overlay).toContainText("cam req 2");
  const raw = await page.evaluate(() => sessionStorage.getItem("pova:scan-debug") ?? "");
  expect(raw).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i);
});
