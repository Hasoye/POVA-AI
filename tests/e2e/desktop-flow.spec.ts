import path from "node:path";
import { expect, test } from "./pw";
import { devOtp, enterOtp, expectNoManualBarcodeEntry, noHorizontalOverflow, solidPng, uniq, uploadFrontAndBack } from "./helpers";

const PHOTO = path.join(import.meta.dirname, "fixtures", "product.jpg");
const BACK = path.join(import.meta.dirname, "fixtures", "real", "genuine-back.jpg");

test("desktop: landing → upload → analysis → verify by phone → Strong Match result", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Now check if it’s");
  await expect(page.getByText("NAFDAC data")).toHaveCount(0); // PRD §24: no automated-NAFDAC claim
  // Primary CTA: "Verify product →" — arrow only, no upload icon, same /scan destination.
  const landingCta = page.getByTestId("start-scan");
  await expect(landingCta).toHaveText("Verify product");
  await expect(landingCta).toHaveAttribute("href", "/scan");
  await expect(landingCta.locator('img[src*="arrow-right-white"]')).toHaveCount(1);
  await expect(landingCta.locator('img[src*="upload"]')).toHaveCount(0);
  await landingCta.click();

  await expect(page.getByTestId("upload-capture")).toBeVisible();
  await expect(page.getByText(/Side \d of \d/)).toHaveCount(0); // PRD §8: no fixed side count
  // Empty state (Phase 33 guided upload): the global mini-check row is gone (kept only as a hidden mirror for
  // assistive tech / tests); Front and Back are the required first slots; one contextual action.
  await expect(page.getByTestId("ai-checks")).toBeHidden();
  await expect(page.getByTestId("next-title")).toHaveText("Start with the front");
  await expect(page.getByText("The side with the brand and product name helps us identify it.")).toHaveCount(0);
  const [h1Size, subSize] = await Promise.all([
    page.getByRole("heading", { level: 1 }).evaluate((e) => parseFloat(getComputedStyle(e).fontSize)),
    page.getByTestId("next-title").evaluate((e) => parseFloat(getComputedStyle(e).fontSize))
  ]);
  expect(subSize).toBeLessThan(h1Size * 0.6); // a subheading, not a second hero heading
  // Phase 37: no separate "Upload front view" button — the Front box is the upload control.
  await expect(page.getByTestId("upload-button")).toHaveCount(0);
  await expect(page.getByTestId("slot-front").locator('img[src*="upload-purple"]')).toHaveCount(1);
  // The "AI checks" label is gone; the evidence checkpoints remain.
  await expect(page.getByText(/^AI checks$/i)).toHaveCount(0);
  await expect(page.locator("[data-evidence]")).toHaveCount(4);
  await expectNoManualBarcodeEntry(page);
  await expect(page.getByText("Show the front of the product.")).toHaveCount(0);
  await page.screenshot({ path: "test-results/screens/desktop-upload-empty.png", fullPage: true });

  await page.getByTestId("file-input").setInputFiles(PHOTO);
  await expect(page.locator('[data-evidence="product_identity"][data-captured="true"]')).toBeAttached();
  await expect(page.getByTestId("verify-now")).toHaveCount(0); // not enough evidence yet
  await expect(page.getByTestId("next-title")).toHaveText(/^Next: Back of the/); // asks for the exact next view
  await expect(page.getByText("We need the barcode and manufacturer details.")).toBeVisible();
  // Phase 36: the guidance is text above the grid; the Back box itself is the upload control (no second button).
  await expect(page.getByTestId("next-action")).toHaveCount(0);
  await expect(page.getByTestId("slot-back")).toContainText("Needed next");
  // Needed-next slot uses the same upload icon as every other upload action (no dotted circle).
  await expect(page.locator('[data-testid="slot-upload-icon"] img[src*="upload-purple"]')).toHaveCount(1);
  await expect(page.getByTestId("replace-view").first().locator('img[src*="upload-purple"]')).toHaveCount(1);
  // Phase 33: each photo has its own card with what was actually read from it; Back is the required slot shown next.
  await expect(page.locator('[data-testid="view-card"][data-view="front"] [data-testid="view-details"] [data-state="read"]').first()).toBeVisible();
  await expect(page.getByTestId("slot-back")).toBeVisible();
  await page.screenshot({ path: "test-results/screens/desktop-upload-front.png", fullPage: true });

  // Gallery regression: the SAME front uploaded again is recognised as the front — never as the back.
  await page.getByTestId("file-input").setInputFiles(PHOTO);
  await expect(page.getByTestId("view-card")).toHaveCount(2);
  await expect(page.locator('[data-testid="view-card"][data-view="front"]')).toHaveCount(2);
  await expect(page.locator('[data-testid="view-card"][data-view="back"]')).toHaveCount(0);
  await expect(page.locator('[data-surface="back"][data-captured="false"]')).toBeAttached(); // internal state (never shown)
  await expect(page.getByTestId("verify-now")).toHaveCount(0);
  await expect(page.getByTestId("next-title")).toHaveText(/^Next: Back of the/);
  await page.locator('[data-testid="view-card"][data-view="front"]').last().getByTestId("remove-view").click();
  await expect(page.getByTestId("view-card")).toHaveCount(1);

  await page.getByTestId("file-input").setInputFiles(BACK);
  await expect(page.getByTestId("view-card")).toHaveCount(2); // every view stays visible
  await expect(page.locator('[data-testid="view-card"][data-view="back"] [data-detail="barcode"][data-state="read"]')).toBeVisible();
  await expect(page.locator('[data-surface="back"][data-captured="true"]')).toBeAttached(); // internal state (never shown)
  await expect(page.getByText(/Identified: Demo Dairy Yoghurt Drink/)).toBeVisible();
  // Ready state: only a full-width Verify now — no success banner or extra copy.
  await expect(page.getByTestId("verify-now")).toBeVisible();
  await expect(page.getByText(/We have enough to verify|You can still replace or remove/)).toHaveCount(0);
  // Evidence suffices: Verify now; the optional sides are suggested as optional, never required (Phase 36).
  await expect(page.getByTestId("next-title")).toHaveText("Next: Left of the package (optional)");
  await expect(page.getByTestId("next-reason")).toHaveText("We need more details, if available.");
  // Phase 37: Verify now is below the whole grid on every screen size.
  const [cta, viewsRow] = [await page.getByTestId("verify-now").boundingBox(), await page.getByRole("list", { name: "Your product views" }).boundingBox()];
  // Phase 37: below the whole grid, the full width of the card (never beside the grid).
  expect(cta && viewsRow && cta.y >= viewsRow.y + viewsRow.height - 1 && Math.abs(cta.width - viewsRow.width) < 2).toBe(true);
  // Primary action is on screen without scrolling at laptop and desktop heights.
  for (const [w, h] of [[1440, 900], [1280, 800]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.evaluate(() => window.scrollTo(0, 0));
    // Phase 37: Verify now is below the whole grid by design; at laptop heights it may need a short scroll.
    await page.getByTestId("verify-now").scrollIntoViewIfNeeded();
    await expect(page.getByTestId("verify-now"), `Verify now reachable at ${w}x${h}`).toBeInViewport();
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await noHorizontalOverflow(page);
  await page.screenshot({ path: "test-results/screens/desktop-upload-ready.png", fullPage: true });

  // Replace the front: still two views, still sufficient.
  const chooser = page.waitForEvent("filechooser");
  await page.locator('[data-testid="view-card"][data-view="front"]').getByTestId("replace-view").click();
  await (await chooser).setFiles(PHOTO);
  await expect(page.getByText("Front added.", { exact: false })).toBeAttached();
  await expect(page.getByTestId("view-card")).toHaveCount(2);
  await expect(page.getByTestId("verify-now")).toBeVisible();

  // Remove the back: evidence and guidance are recalculated.
  await page.locator('[data-testid="view-card"][data-view="back"]').getByTestId("remove-view").click();
  await expect(page.getByTestId("view-card")).toHaveCount(1);
  await expect(page.locator('[data-evidence="barcode"][data-captured="false"]')).toBeAttached();
  await expect(page.getByTestId("verify-now")).toHaveCount(0);
  await expect(page.getByTestId("next-title")).toHaveText(/^Next: Back of the/);

  await page.getByTestId("file-input").setInputFiles(BACK);
  await expect(page.getByTestId("verify-now")).toBeVisible();

  await page.getByTestId("verify-now").click();
  const modal = page.getByTestId("analysis-modal");
  await expect(modal).toBeVisible();
  await expect(modal.getByRole("heading", { name: "Verifying your product" })).toBeVisible();
  await expect(modal.locator("[data-stage]")).toHaveCount(8);
  await expect(modal.locator('[data-stage="identify"][data-state="done"]')).toBeVisible();
  await page.screenshot({ path: "test-results/screens/desktop-verifying.png" });
  await expect(modal.locator('[data-stage="views"]')).toContainText("2 views reviewed");
  await expect(modal.getByRole("heading", { name: "Checks complete" })).toBeVisible({ timeout: 30_000 });
  await expect(modal.locator('[data-state="done"]')).toHaveCount(8);
  await expect(modal.getByText(/\d+\s?%/)).toHaveCount(0);
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Verify to see your result" })).toBeVisible();
  await expect(page.getByText(/password/i)).toHaveCount(1); // only "no password needed"
  await expect(page.getByText(/Google/)).toHaveCount(0);

  const phone = `080${Math.floor(10000000 + Math.random() * 89999999)}`;
  await page.getByTestId("contact-input").fill(phone);
  await page.getByTestId("username-input").fill(`ada_${uniq()}`);
  await page.getByTestId("continue").click();
  await expect(page.getByRole("heading", { name: "Verify your phone" })).toBeVisible();

  // wrong code first
  await enterOtp(page, "000000");
  await expect(page.getByText("Incorrect code. Please try again")).toBeVisible();
  const code = await devOtp(page, "phone", phone);
  for (let i = 0; i < 6; i++) await page.getByTestId(`otp-${i}`).fill("");
  await enterOtp(page, code);

  await page.waitForURL(/\/result\//, { timeout: 15_000 });
  const result = page.getByTestId("result-page");
  await expect(result).toHaveAttribute("data-verdict", "strong_match");
  // Result at a glance: verdict + separate confidence chip + one concise reason, in one hero.
  const hero = page.getByTestId("result-hero");
  await expect(hero.getByTestId("verdict")).toHaveText("Strong Match");
  await expect(hero.getByTestId("confidence")).toHaveText("High confidence");
  await expect(hero.getByTestId("verdict-reason")).toHaveText("No major concerns found against our trusted references.");
  await expect(page.getByRole("heading", { name: "Verification summary" })).toHaveCount(0); // Phase 37: heading removed…
  await expect(page.getByRole("heading", { name: "What was verified" })).toBeVisible(); // …its card kept
  await expect(hero).not.toContainText("probability"); // long explanation moved out of the hero…
  await expect(page.getByTestId("confidence-explainer")).toContainText("not a probability that the product is genuine"); // …not lost
  await expect(page.getByText(/\d+\s?%/)).toHaveCount(0); // PRD §33: no percentages
  await expect(page.getByText("What was verified")).toBeVisible();
  await expect(page.getByText(/Share|Download result|Leave comment|Originality|score/i)).toHaveCount(0);
  const img = page.locator(`img[alt^="Your photo 1"]`);
  await expect(img).toBeVisible();
  expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  await noHorizontalOverflow(page);
  await page.screenshot({ path: "test-results/screens/desktop-1440-result.png", fullPage: true });
  for (const [w, h] of [[1280, 800], [768, 1024], [375, 812]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await noHorizontalOverflow(page);
    await page.screenshot({ path: `test-results/screens/result-${w}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  // Session persists: a second scan goes straight to the result without re-verifying (PRD §6).
  await page.goto("/scan");
  await uploadFrontAndBack(page, PHOTO);
  await page.getByTestId("verify-now").click();
  await page.waitForURL(/\/result\//, { timeout: 30_000 });
  await expect(page.getByTestId("verify-modal")).toHaveCount(0);
});

test("desktop: unreadable barcode → closer barcode photo requested, never manual entry; after bounded attempts the inspection moves on by itself", async ({ page }) => {
  await page.goto("/scan");
  await expectNoManualBarcodeEntry(page);
  await page.getByTestId("file-input").setInputFiles(PHOTO);
  await expect(page.getByTestId("next-title")).toHaveText(/^Next: Back of the/);
  // Dev stand-in: a blue back photo has readable manufacturer details but an unreadable barcode.
  const blue = await solidPng(page, "#1e3fd0", "back.png", true);
  await page.getByTestId("file-input").setInputFiles(blue);
  await expect(page.getByTestId("view-card")).toHaveCount(2);
  await expect(page.getByTestId("next-title")).toHaveText("One more detail needed: Barcode");
  await expect(page.getByText("We couldn't read the barcode clearly. Upload a closer photo of the barcode.")).toBeVisible();
  await expect(page.getByTestId("next-closeup")).toHaveAttribute("aria-label", "Upload barcode photo");
  await expect(page.getByTestId("verify-now")).toHaveCount(0);
  await expect(page.getByTestId("continue-without-barcode")).toHaveCount(0);
  await expectNoManualBarcodeEntry(page);
  await page.screenshot({ path: "test-results/screens/desktop-upload-barcode-needed.png", fullPage: true });

  // A second unreadable barcode photo: still asks for a photo; still no manual entry.
  let chooser = page.waitForEvent("filechooser");
  await page.getByTestId("next-closeup").click();
  await (await chooser).setFiles(blue);
  await expect(page.getByTestId("view-card")).toHaveCount(3);
  await expect(page.getByTestId("next-title")).toHaveText("One more detail needed: Barcode");
  await expect(page.getByText(/still couldn't read the barcode clearly/)).toBeVisible();
  // No "continue without barcode" choice: the inspection itself decides when the barcode isn't reasonably obtainable.
  await expect(page.getByTestId("continue-without-barcode")).toHaveCount(0);
  await expect(page.getByTestId("verify-now")).toHaveCount(0);
  await expectNoManualBarcodeEntry(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByTestId("next-closeup").scrollIntoViewIfNeeded();
  await expect(page.getByTestId("next-closeup"), "the close-up box is reachable with 3 views at 1280x800").toBeInViewport();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: "test-results/screens/desktop-upload-barcode-repeated.png", fullPage: true });

  // Replacing the unreadable barcode photo with a readable one recalculates evidence…
  // (The second blue photo is labelled by what it shows — the back — not by the barcode it was taken for.)
  const barcodeCard = page.locator('[data-testid="view-card"][data-view="back"]').last();
  chooser = page.waitForEvent("filechooser");
  await barcodeCard.getByTestId("replace-view").click();
  await (await chooser).setFiles(BACK);
  await expect(page.locator('[data-evidence="barcode"][data-captured="true"]')).toBeAttached();
  await expect(page.getByTestId("verify-now")).toBeVisible();
  await expect(page.getByTestId("view-card")).toHaveCount(3);
  // …and removing it re-opens the request.
  await page.locator('[data-testid="view-card"]').filter({ has: page.locator('[data-detail="barcode"][data-state="read"]') }).last().getByTestId("remove-view").click();
  await expect(page.locator('[data-evidence="barcode"][data-captured="false"]')).toBeAttached();
  await expect(page.getByTestId("verify-now")).toHaveCount(0);
  await expect(page.getByTestId("next-title")).toHaveText("One more detail needed: Barcode");
  await expectNoManualBarcodeEntry(page);

  // More unreadable attempts (attempts are durable: replacing/removing photos never resets them). Once the barcode has
  // had its bounded attempts, the inspection is complete and verification is offered — the rules decide the outcome.
  chooser = page.waitForEvent("filechooser");
  await page.getByTestId("next-closeup").click();
  await (await chooser).setFiles(blue);
  await expect(page.getByTestId("verify-now")).toHaveCount(0);
  chooser = page.waitForEvent("filechooser");
  await page.getByTestId("next-closeup").click();
  await (await chooser).setFiles(blue);
  await expect(page.getByTestId("verify-now")).toBeVisible();
  await expect(page.getByTestId("continue-without-barcode")).toHaveCount(0);
  await page.getByTestId("verify-now").click();
  await expect(page.getByTestId("analysis-modal").locator('[data-stage="barcode"]')).toContainText("Barcode not available", { timeout: 30_000 });
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("channel-email").click();
  const email = `nobarcode.${uniq()}@example.com`;
  await page.getByTestId("contact-input").fill(email);
  await page.getByTestId("username-input").fill(`nb_${uniq()}`);
  await page.getByTestId("continue").click();
  await enterOtp(page, await devOtp(page, "email", email));
  await page.waitForURL(/\/result\//, { timeout: 15_000 });
  const verdict = await page.getByTestId("result-page").getAttribute("data-verdict");
  expect(["strong_match", "review_recommended", "unable_to_verify"]).toContain(verdict); // never Verified by Manufacturer; engine decides
  const na = page.getByTestId("not-available");
  await expect(na).toContainText("Not available");
  await expect(na).toContainText("Barcode — Not available");
  await expect(na).toContainText("We couldn't read a barcode from the provided photos.");
  await expect(page.getByText("Barcode — not captured")).toHaveCount(0);
  await expectNoManualBarcodeEntry(page);
  await page.screenshot({ path: "test-results/screens/desktop-result-no-barcode.png", fullPage: true });
});

test("desktop: barcode read from a photo belongs to another product → Major Mismatch (email verification)", async ({ page }) => {
  await page.goto("/scan");
  await page.getByTestId("file-input").setInputFiles(PHOTO);
  await expect(page.getByTestId("next-title")).toHaveText(/^Next: Back of the/);
  // Dev stand-in: a green back photo carries a barcode registered to a different (fictional) product.
  await page.getByTestId("file-input").setInputFiles(await solidPng(page, "#119a3a", "back.png", true));
  await expect(page.getByText(/Identified: Demo Dairy Strawberry/)).toBeVisible();
  await page.getByTestId("verify-now").click();
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("channel-email").click();
  const email = `tester.${uniq()}@example.com`;
  await page.getByTestId("contact-input").fill(email);
  await page.getByTestId("username-input").fill(`tunde_${uniq()}`);
  await page.getByTestId("continue").click();
  await expect(page.getByRole("heading", { name: "Verify your email" })).toBeVisible();
  await enterOtp(page, await devOtp(page, "email", email));
  await page.waitForURL(/\/result\//, { timeout: 15_000 });
  await expect(page.getByTestId("result-page")).toHaveAttribute("data-verdict", "major_mismatch");
  await expect(page.getByText(/Barcode — belongs to a different product/)).toBeVisible();
  await expect(page.getByText(/not a legal finding/)).toBeVisible();
  await page.screenshot({ path: "test-results/screens/desktop-major-mismatch.png", fullPage: true });
});

test("desktop: poor-quality photo gives guidance, never a mismatch", async ({ page }) => {
  await page.goto("/scan");
  await page.getByTestId("file-input").setInputFiles(await solidPng(page, "#050505", "dark.png"));
  // Phase 33: one status, one explanation, one action — in the photo's own card (no separate retry checklist).
  await expect(page.getByTestId("retry-card")).toHaveCount(0);
  await expect(page.getByTestId("next-action")).toHaveText(/Retry image/);
  await expect(page.locator('[data-testid="view-card"][data-usable="false"]')).toContainText("Use more light"); // Phase 35: this photo's own problem, not a generic line
  await page.screenshot({ path: "test-results/screens/desktop-retry-card.png", fullPage: true });
  await expect(page.getByTestId("verify-now")).toHaveCount(0);
  // Retaking replaces the poor photo instead of piling up another one.
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId("next-action").click();
  await (await chooser).setFiles(PHOTO);
  await expect(page.locator('[data-testid="view-card"][data-view="front"][data-usable="true"]')).toBeVisible();
  await expect(page.getByTestId("view-card")).toHaveCount(1);
});

test("desktop: a scan that can't start shows a retry state, and Try again recovers", async ({ page }) => {
  let creates = 0;
  page.on("request", (r) => { if (r.method() === "POST" && /\/api\/scans$/.test(r.url())) creates++; });
  await page.route("**/api/scans", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 503, json: { error: "unavailable" } }) : route.continue()), { times: 1 });
  await page.goto("/scan");
  await expect(page.getByTestId("upload-capture")).toBeVisible();
  await page.waitForTimeout(500);
  expect(creates, "opening the page creates no scan; the first photo does").toBe(0);
  const first = page.waitForEvent("filechooser");
  await page.getByTestId("slot-front").getByRole("button").click();
  await (await first).setFiles(PHOTO);
  await expect(page.getByTestId("scan-error")).toBeVisible();
  await expect(page.getByRole("heading", { name: "We couldn't start your scan" })).toBeVisible();
  await expect(page.getByTestId("scan-retry")).toContainText("Please check the following before trying again");
  await expect(page.getByTestId("scan-retry")).toContainText("connected to the internet");
  await page.screenshot({ path: "test-results/screens/desktop-scan-error-retry.png", fullPage: true });
  await page.getByTestId("scan-retry-action").click();
  await expect(page.getByTestId("upload-capture")).toBeVisible();
  const again = page.waitForEvent("filechooser");
  await page.getByTestId("slot-front").getByRole("button").click();
  await (await again).setFiles(PHOTO);
  await expect(page.getByTestId("view-card")).toHaveCount(1);
  expect(creates).toBe(2);
});
