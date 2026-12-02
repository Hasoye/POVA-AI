import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./pw";
import { solidPng } from "./helpers";
import { installScriptedCamera } from "./support/scripted-camera";
import { expectGridRows, glossyPng } from "./support/guided-grid";

/**
 * Phase 36 — the four optional side boxes appear as soon as a Front and a Back photo are in, whatever the packaging,
 * the evidence or the inspection's suggestion. Dev AI stand-in (fictional): magenta = pouch FRONT · teal = pouch
 * BACK with barcode + manufacturer legible · red = jar FRONT · unknown-product-back.jpg = jar BACK · product.jpg +
 * genuine-back.jpg = carton front/back.
 */
const FIX = (f: string) => path.join(import.meta.dirname, "fixtures", f);
type Photo = string | Awaited<ReturnType<typeof solidPng>> | Awaited<ReturnType<typeof glossyPng>>;

async function addTo(page: Page, slot: "front" | "back", file: Photo) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId(`slot-${slot}`).getByRole("button").click();
  await (await chooser).setFiles(file as never);
  await expect(page.locator(`[data-testid="view-card"][data-slot="${slot}"]`)).toBeVisible();
}
async function expectAllSix(page: Page) {
  const order = await page.getByTestId("view-grid").locator("> li").evaluateAll((els) => els.slice(0, 6).map((e) => e.getAttribute("data-slot") ?? e.getAttribute("data-testid")));
  expect(order).toEqual(["front", "back", "slot-left", "slot-right", "slot-top", "slot-bottom"]);
  for (const [k, l] of [["left", "Left (optional)"], ["right", "Right (optional)"], ["top", "Top (optional)"], ["bottom", "Bottom (optional)"]]) {
    await expect(page.getByTestId(`slot-${k}`)).toHaveText(l as string); // no "Needed next" in optional boxes
  }
  const boxes = [];
  for (const sel of ['[data-testid="view-card"][data-slot="front"]', '[data-testid="view-card"][data-slot="back"]', '[data-testid="slot-left"]', '[data-testid="slot-right"]', '[data-testid="slot-top"]', '[data-testid="slot-bottom"]']) {
    boxes.push((await page.locator(sel).boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 });
  }
  await expectGridRows(page, boxes);
  await expect(page.getByText("Add another view · optional")).toHaveCount(0);
  await expect(page.getByTestId("optional-views")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Close-up detail/ })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
}

test("Img2 reproduction: a SACHET with identity, manufacturer and barcode read from Front and Back → all four optional boxes", async ({ page }) => {
  let uploads = 0;
  page.on("request", (r) => { if (r.method() === "POST" && /\/images$/.test(r.url())) uploads++; });
  await page.goto("/scan");
  await addTo(page, "front", await solidPng(page, "#c832c8", "pouch-front.png", true));
  for (const k of ["left", "right", "top", "bottom"]) await expect(page.getByTestId(`slot-${k}`)).toHaveCount(0);
  await addTo(page, "back", await glossyPng(page, "rgb(30,130,130)", "pouch-back.png", 0));
  const back = page.locator('[data-testid="view-card"][data-slot="back"]');
  await expect(back.locator('[data-detail="manufacturer"][data-state="read"]')).toContainText("Demo Dairy Ltd");
  await expect(back.locator('[data-detail="barcode"][data-state="read"]')).toContainText("6151100000017");
  await expect(page.locator('[data-testid="view-card"][data-slot="front"] [data-detail="product_name"]')).toContainText("Yoghurt Drink");
  await expectAllSix(page);
  expect(uploads).toBe(2); // the boxes cost nothing
  await page.screenshot({ path: "test-results/screens/phase36-sachet-six-views-1440.png", fullPage: true });
});

for (const [kind, front, back] of [
  ["jar / bottle", null, FIX("unknown-product-back.jpg")],
  ["box", FIX("product.jpg"), FIX("real/genuine-back.jpg")]
] as const) {
  test(`all four optional boxes appear for a ${kind}`, async ({ page }) => {
    await page.goto("/scan");
    await addTo(page, "front", front ?? await solidPng(page, "#e02020", "jar-front.png", true));
    await addTo(page, "back", back);
    await expectAllSix(page);
  });
}

for (const [w, h] of [[320, 640], [375, 812], [390, 844], [430, 932], [768, 1024], [1024, 768], [1280, 800], [1440, 900], [1920, 1080]] as const) {
  test(`guidance above the grid and six-box order at ${w}px`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    if (w < 768) await installScriptedCamera(page); // phones: the gallery upload is opened from the camera screen
    await page.goto("/scan");
    if (w < 768) {
      await expect.poll(() => page.getByTestId("camera-capture").getAttribute("data-camera"), { timeout: 10_000 }).toBe("ready");
      await page.getByTestId("open-gallery").click();
    }
    await expect(page.getByTestId("upload-capture")).toBeVisible();
    await addTo(page, "front", FIX("product.jpg"));
    const g = await page.getByTestId("upload-guidance").boundingBox();
    const grid = await page.getByTestId("view-grid").boundingBox();
    expect(g && grid && g.y + g.height <= grid.y + 1).toBe(true);
    const size = await page.getByTestId("next-title").evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
    expect(size).toBe(w <= 767 ? 14 : 16);
    await expect(page.getByTestId("next-action")).toHaveCount(0);
    await addTo(page, "back", FIX("real/genuine-back.jpg"));
    await expectAllSix(page);
    await expect(page.getByTestId("verify-now")).toBeInViewport({ ratio: 0.5 }).catch(async () => {
      await page.getByTestId("verify-now").scrollIntoViewIfNeeded();
      await expect(page.getByTestId("verify-now")).toBeVisible();
    });
    if (w === 375 || w === 1440) await page.screenshot({ path: `test-results/screens/phase37-upload-six-views-${w}.png`, fullPage: true });
  });
}

test("Verify now failing with AI-400: loading ends, message with its code, photos and readings kept, no duplicate request; an explicit retry completes", async ({ page }) => {
  await page.goto("/scan");
  await addTo(page, "front", FIX("product.jpg"));
  await addTo(page, "back", FIX("real/genuine-back.jpg"));
  let analyses = 0, failNext = true;
  // The provider's HTTP 400 as the server reports it (server side: scripts/test-ai-protection.ts scenario 12 — real
  // Gemini adapter, mocked provider). Here: what the person sees and can do.
  await page.route("**/api/scans/*/analyze", async (route) => {
    analyses++;
    if (failNext) { failNext = false; await new Promise((r) => setTimeout(r, 1200)); return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "ai_unavailable", diag: "AI-400" }) }); }
    return route.continue();
  });
  await page.getByTestId("verify-now").click();
  await page.waitForTimeout(200);
  await page.getByTestId("verify-now").click({ timeout: 300, force: true }).catch(() => undefined); // a second tap while busy sends nothing
  await expect(page.getByText("Verification service is unavailable. Code AI-400.")).toBeVisible();
  await expect(page.getByTestId("analysis-modal")).toHaveCount(0); // loading state ended
  expect(analyses).toBe(1);
  await expect(page.getByTestId("view-card")).toHaveCount(2); // photos kept
  await expect(page.locator('[data-testid="view-card"][data-slot="back"] [data-detail="barcode"][data-state="read"]')).toBeVisible(); // readings kept
  await expect(page.getByTestId("verify-now")).toBeEnabled();
  await page.screenshot({ path: "test-results/screens/phase36-verify-error-recovery-1440.png", fullPage: true });
  // Explicit retry, same scan, same photos.
  await page.getByTestId("verify-now").click();
  await expect(page.getByTestId("analysis-modal")).toBeVisible();
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 30_000 });
  expect(analyses).toBe(2);
  await page.screenshot({ path: "test-results/screens/phase36-verify-retry-success-1440.png" });
});
