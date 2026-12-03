import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

// Runs ONLY against scripts/e2e-demo.sh: a production build started with DEMO_MODE=true and no backend variables.
const PHOTO = path.join(import.meta.dirname, "fixtures", "product.jpg");

const noClaims = async (page: Page) => {
  const text = (await page.locator("main").innerText()).toLowerCase();
  for (const word of ["genuine", "counterfeit", "fake", "original"]) expect(text, `no "${word}" claim`).not.toContain(word);
  expect(text).not.toMatch(/\bauthentic\b/); // only the barcode rule's "authenticity" disclaimer may appear
  expect(text).not.toMatch(/\d+\s*%/); // no authenticity percentage
};

test("landing CTA reads Verify product → (arrow, no upload icon) and opens /scan", async ({ page }) => {
  await page.goto("/");
  const cta = page.getByTestId("start-scan");
  await expect(cta).toHaveText("Verify product");
  await expect(cta).toHaveAttribute("href", "/scan");
  await expect(cta.getByTestId("start-scan-arrow")).toHaveAttribute("src", /arrow-right-white\.svg/);
  await expect(cta.locator('img[src*="upload"]')).toHaveCount(0);
  await expect(cta.locator("img, svg")).toHaveCount(1); // the arrow is the only icon
  const [box, arrow] = [await cta.boundingBox(), await cta.getByTestId("start-scan-arrow").boundingBox()];
  expect((arrow?.x ?? 0)).toBeGreaterThan((box?.x ?? 0) + (box?.width ?? 0) / 2); // arrow sits after the text, at the end
  await page.screenshot({ path: "test-results/screens/demo-landing.png" });
  await cta.click();
  await page.waitForURL(/\/scan$/);
});

test("demo desktop: guided upload → retake/remove → verification progress → demo result, no backend", async ({ page }) => {
  const session = await page.request.get("/api/auth/session");
  expect(await session.json()).toEqual({ authenticated: false, demo: true });

  const sentToServer: string[] = [];
  page.on("request", (r) => { if (/supabase|vercel-storage|blob\.vercel|anthropic|googleapis/.test(r.url())) sentToServer.push(r.url()); });
  await page.goto("/scan");
  await expect(page.getByTestId("upload-capture")).toBeVisible();
  await expect(page.getByTestId("demo-notice")).toHaveText("Demo scan — images are not uploaded or saved.");
  await expect(page.getByTestId("demo-notice")).toHaveCount(1);

  // 1: front → asks for the back.
  await page.getByTestId("file-input").setInputFiles(PHOTO);
  await expect(page.locator('[data-evidence="product_identity"][data-captured="true"]')).toBeAttached();
  await expect(page.getByTestId("next-title")).toHaveText("Next: Back of the box");
  // 2: back label → asks for the barcode.
  await page.getByTestId("file-input").setInputFiles(PHOTO);
  await expect(page.locator('[data-evidence="manufacturer"][data-captured="true"]')).toBeAttached();
  await expect(page.getByTestId("next-title")).toContainText("Barcode");
  // Remove the back photo → guidance moves back to the manufacturer details.
  await expect(page.getByTestId("view-card")).toHaveCount(2);
  await page.getByTestId("view-card").nth(1).getByTestId("remove-view").click();
  await expect(page.getByTestId("view-card")).toHaveCount(1);
  await expect(page.locator('[data-evidence="manufacturer"][data-captured="true"]')).toHaveCount(0);
  await page.getByTestId("file-input").setInputFiles(PHOTO);
  await expect(page.locator('[data-evidence="manufacturer"][data-captured="true"]')).toBeAttached();
  // 3: barcode → sufficient.
  await page.getByTestId("file-input").setInputFiles(PHOTO);
  await expect(page.locator('[data-evidence="barcode"][data-captured="true"]')).toBeAttached();
  await expect(page.getByTestId("verify-now")).toBeVisible();
  await page.screenshot({ path: "test-results/screens/demo-desktop-ready.png", fullPage: true });

  await page.getByTestId("verify-now").click();
  await expect(page.getByTestId("analysis-modal")).toBeVisible(); // the normal verification-progress screen still runs
  await page.waitForURL(/\/result\//, { timeout: 30_000 });
  await expect(page.getByTestId("verify-modal")).toHaveCount(0); // no OTP / "Verify to see your result"
  await expect(page.getByText("Verify to see your result")).toHaveCount(0);

  await expect(page.getByRole("heading", { level: 1, name: "Demo verification result" })).toBeVisible();
  await expect(page.getByTestId("verdict")).toHaveText("Unable to Verify");
  await expect(page.getByTestId("confidence")).toContainText("Low confidence");
  await expect(page.getByTestId("verdict-reason")).toHaveText(
    "This is a demo scan. Your photos were used only to demonstrate the P.O.V.A experience and were not compared against trusted product references."
  );
  await expect(page.getByTestId("demo-checks")).toContainText("Packaging views captured");
  await expect(page.getByTestId("demo-checks")).toContainText("Product details capture demonstrated");
  await expect(page.getByTestId("demo-checks")).toContainText("Barcode capture demonstrated");
  await expect(page.getByText("Connect the production verification backend to receive evidence-based product results.")).toBeVisible();
  await expect(page.getByTestId("demo-barcode-rule")).toHaveText("A barcode identifies the claimed product; a barcode alone does not prove authenticity.");
  // No stored photos, no persistent actions.
  await expect(page.locator('img[src*="/api/scans/"]')).toHaveCount(0);
  await expect(page.getByTestId("report-link")).toHaveCount(0);
  await expect(page.getByTestId("request-form")).toHaveCount(0);
  await noClaims(page);
  await page.screenshot({ path: "test-results/screens/demo-result.png", fullPage: true });
  expect(sentToServer).toEqual([]);

  // Persistent endpoints refuse demo scans; history stays empty.
  const scanId = page.url().split("/result/")[1] ?? "";
  const origin = new URL(page.url()).origin;
  expect((await page.request.post(`/api/scans/${scanId}/report`, { headers: { origin }, multipart: { notes: "x" } })).status()).toBe(403);
  expect((await page.request.post(`/api/scans/${scanId}/request`, { headers: { origin }, data: { productName: "abc" } })).status()).toBe(403);
  await page.goto("/history");
  await expect(page.getByText("Verify with a product scan to start saving your results.")).toBeVisible();
  await expect(page.getByTestId("history-item")).toHaveCount(0);
});

test("demo mobile: camera capture walks the guided steps to the demo result", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/scan");
  await expect(page.getByTestId("camera-capture")).toBeVisible();
  await expect(page.getByTestId("scanner-start")).toBeEnabled({ timeout: 15_000 });
  await expect(page.getByTestId("demo-notice")).toHaveText("Demo scan — images are not uploaded or saved.");
  await page.getByTestId("scanner-start").click(); // one tap: the first view is captured by itself
  await expect(page.locator('[data-evidence="product_identity"][data-captured="true"]').first()).toBeAttached({ timeout: 10_000 });
  // The fake camera never turns the pack, so the remaining views use the manual shutter fallback.
  for (const item of ["manufacturer", "barcode"]) {
    await page.getByTestId("manual-capture").click();
    await expect(page.locator(`[data-evidence="${item}"][data-captured="true"]`).first()).toBeAttached();
  }
  await expect(page.getByTestId("demo-notice")).toBeVisible();
  // Auto-verify (existing mobile behaviour) → progress → demo result.
  await page.waitForURL(/\/result\//, { timeout: 30_000 });
  await expect(page.getByRole("heading", { level: 1, name: "Demo verification result" })).toBeVisible();
  await expect(page.getByTestId("verdict")).toHaveText("Unable to Verify");
  await noClaims(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: "test-results/screens/demo-mobile-result.png", fullPage: true });
});

test("demo: the game is switched off (no GAME_ENABLED) — /game goes home, game endpoints are unavailable", async ({ page }) => {
  const game: string[] = [];
  page.on("request", (q) => { if (new URL(q.url()).pathname.startsWith("/api/game")) game.push(q.url()); });
  await page.goto("/game");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("game-page")).toHaveCount(0);
  await expect(page.locator("audio")).toHaveCount(0);
  await expect(page.getByTestId("nav-game")).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByTestId("nav-vendor")).toHaveAttribute("aria-disabled", "true");
  expect(game).toEqual([]);
  const origin = new URL(page.url()).origin;
  for (const [method, url] of [["POST", "/api/game/round"], ["POST", "/api/game/answer"], ["GET", "/api/game/state"]] as const) {
    const res = await page.request.fetch(url, { method, headers: { origin, "content-type": "application/json" }, data: method === "POST" ? { choice: 0, round: "x" } : undefined });
    expect([url, res.status(), await res.json()]).toEqual([url, 404, { error: "game_unavailable" }]);
  }
  await expect(page.locator("header").getByText("Sign out")).toHaveCount(0);
});
