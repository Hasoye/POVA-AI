import type { Page } from "@playwright/test";
import { expect, test } from "./pw";

/**
 * Hands-free mobile scanning, end to end (project "mobile-auto": the fake camera shows the FRONT of a pack for a few
 * seconds, then its BACK, on a loop — like a person turning the product). After the one Start scan tap there is no
 * other tap: views are captured automatically, guidance moves on by itself and verification starts by itself.
 */
async function guidanceLog(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __said: string[] };
    w.__said = [];
    const el = document.querySelector('[data-testid="camera-guidance"]');
    if (!el) return;
    const push = () => { const t = el.textContent?.trim() ?? ""; if (t && w.__said.at(-1) !== t) w.__said.push(t); };
    push();
    new MutationObserver(push).observe(el, { subtree: true, childList: true, characterData: true });
  });
  return () => page.evaluate(() => (window as unknown as { __said: string[] }).__said);
}

test("hands-free: one tap → front and back captured automatically → verification starts by itself", async ({ page }) => {
  const uploads: string[] = [];
  let inFlight = 0, maxInFlight = 0;
  const analyze: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/api\/scans\/[^/]+\/images$/.test(r.url())) {
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    }
    if (r.method() === "POST" && /\/api\/scans\/[^/]+\/analyze$/.test(r.url())) analyze.push(r.url());
  });
  // What the camera asked for with each photo, as stored by the server (progress.images[].request).
  page.on("response", async (r) => {
    if (r.request().method() !== "POST" || !/\/api\/scans\/[^/]+\/images$/.test(r.url()) || !r.ok()) return;
    const p = (await r.json().catch(() => null)) as { lastImage?: { id: string }; images?: { id: string; request: string | null }[] } | null;
    uploads.push(p?.images?.find((i) => i.id === p.lastImage?.id)?.request ?? "");
  });
  const finished = (r: { method(): string; url(): string }) => { if (r.method() === "POST" && /\/images$/.test(r.url())) inFlight--; };
  page.on("requestfinished", finished);
  page.on("requestfailed", finished);

  await page.goto("/scan");
  await expect(page.getByTestId("camera-capture")).toBeVisible();
  await page.waitForFunction(() => (document.querySelector("video")?.videoWidth ?? 0) > 0);
  const said = await guidanceLog(page);
  const track = await page.evaluate(() => ((document.querySelector("video") as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()[0]?.id);

  await page.getByTestId("scanner-start").click(); // the only tap
  // The same camera stream across captures (it stays open while capturing)…
  await expect(page.getByTestId("camera-guidance")).toHaveText("Show the back of the product", { timeout: 30_000 });
  expect(await page.evaluate(() => ((document.querySelector("video") as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()[0]?.id)).toBe(track);
  await expect(page.getByTestId("analysis-modal")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1000);

  expect(uploads, "exactly the two useful views, as the server asked for them").toEqual(["show_front", "show_back_label"]);
  expect(maxInFlight, "never two uploads at once").toBe(1);
  expect(analyze, "verification started exactly once").toHaveLength(1);
  const log = await said();
  expect(log).toContain("Photo captured");
  expect(log).toContain("Show the back of the product"); // the server's next instruction, shown without a tap
  expect(log).toContain("Reviewing collected details…");
  expect(log.indexOf("Photo captured")).toBeLessThan(log.indexOf("Reviewing collected details…"));
  expect(log.some((t) => /\bof \d+\b|sides/.test(t)), "no fixed side count").toBe(false);
  // …and released once capture is over (Phase 32: no camera — or flashlight — left on during verification).
  expect(await page.evaluate(() => (document.querySelector("video") as HTMLVideoElement).srcObject)).toBeNull();
  await expect(page.getByTestId("manual-capture")).toHaveCount(0); // capture stopped once enough evidence existed
});
