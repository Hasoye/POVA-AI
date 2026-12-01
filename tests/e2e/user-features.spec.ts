import { readdirSync } from "node:fs";
import path from "node:path";
import { expect, newClient, test } from "./pw";
import { desktopScan, devOtp, enterOtp, uniq, uploadFrontAndBack } from "./helpers";

const PHOTO = path.join(import.meta.dirname, "fixtures", "product.jpg");
const UNKNOWN = path.join(import.meta.dirname, "fixtures", "unknown-product.jpg");
/** Files in the e2e server's private request-image store (LOCAL_STORAGE_DIR=.data/e2e). */
const requestFiles = () => {
  const dir = path.resolve(process.env.LOCAL_STORAGE_DIR ?? ".data/e2e", "request-images");
  try { return readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith(".jpg")).length; } catch { return 0; }
};

test("history, report, sign out and returning-user login keep the same account (PRD §6, §37, §38)", async ({ page }) => {
  const email = `hist.${uniq()}@example.com`;
  const username = `Hist_${uniq()}`;
  const first = await desktopScan(page, PHOTO, { email, username });
  await desktopScan(page, PHOTO); // session reuse: no verification needed

  // Scan history lists both, newest first, with verdict + confidence + thumbnail + link.
  await page.getByTestId("nav-history").click();
  await expect(page.getByTestId("history-page")).toBeVisible();
  await expect(page.getByText(`Signed in as ${username}`)).toBeVisible();
  const items = page.getByTestId("history-item");
  await expect(items).toHaveCount(2);
  await expect(items.first()).toContainText("Demo Dairy Yoghurt Drink");
  await expect(items.first()).toContainText("Strong Match");
  await expect(items.first()).toContainText("High confidence");
  await expect(page.getByText(/\d+\s?%/)).toHaveCount(0);
  expect(await items.first().locator("img").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  // Desktop: two cards per row, equal size. Sign out is not on this page (it lives in the navigation).
  const [a, b] = [await items.nth(0).boundingBox(), await items.nth(1).boundingBox()];
  expect(a && b && Math.abs(a.y - b.y) < 2 && b.x > a.x + a.width && Math.abs(a.width - b.width) < 2 && Math.abs(a.height - b.height) < 2).toBe(true);
  await expect(page.locator("main").getByTestId("sign-out")).toHaveCount(0);
  await expect(page.locator("main").getByText("Sign out")).toHaveCount(0);
  await expect(page.getByTestId("history-verify-another")).toBeVisible();
  await page.screenshot({ path: "test-results/screens/history-1440.png", fullPage: true });
  for (const [w, h] of [[1280, 800], [768, 1024], [375, 812]] as const) {
    await page.setViewportSize({ width: w, height: h });
    const [p, q] = [await items.nth(0).boundingBox(), await items.nth(1).boundingBox()];
    if (w >= 768) expect(p && q && Math.abs(p.y - q.y) < 2, `two columns at ${w}`).toBe(true);
    else expect(p && q && q.y > p.y + p.height - 1 && Math.abs(p.x - q.x) < 2, "one column at 375").toBe(true);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await page.screenshot({ path: `test-results/screens/history-${w}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  // Whole card opens the result.
  await items.nth(1).click();
  await expect(page.getByTestId("result-page")).toBeVisible();
  await page.goto("/history");

  // Report the first scan; it enters as unverified and can only be filed once.
  await page.goto(first);
  await page.getByTestId("report-link").click();
  await page.getByTestId("report-where").fill("Market stall");
  await page.getByTestId("report-files").setInputFiles(PHOTO);
  await page.getByTestId("report-submit").click();
  await expect(page.getByTestId("report-done")).toContainText("never publicly name a seller");
  await page.goto(first);
  await expect(page.getByTestId("report-link")).toHaveText("You reported this product");

  // Sign out → history is gated; sign back in with the same email and a different username → same account kept.
  await page.goto("/history");
  await expect(page.locator("header").getByTestId("sign-out")).toHaveCount(0); // not in the persistent navigation
  await expect(page.locator("header").getByText("Sign out")).toHaveCount(0);
  expect((await page.request.post("/api/auth/signout", { headers: { origin: new URL(page.url()).origin } })).ok()).toBe(true);
  await page.goto("/");
  await page.goto("/history");
  await expect(page.getByText("Verify with a product scan")).toBeVisible();
  await page.goto("/scan");
  await uploadFrontAndBack(page, PHOTO);
  await page.getByTestId("verify-now").click();
  await page.getByTestId("channel-email").click();
  await page.getByTestId("contact-input").fill(email);
  await page.getByTestId("username-input").fill(`other_${uniq()}`);
  await page.getByTestId("continue").click();
  await enterOtp(page, await devOtp(page, "email", email));
  await page.waitForURL(/\/result\//);
  await page.goto("/history");
  await expect(page.getByText(`Signed in as ${username}`)).toBeVisible();
  await expect(page.getByTestId("history-item")).toHaveCount(3);
});

test("unsupported product → Product not found → notify us (validation, prefill, extra photo, thank you, promo)", async ({ page }) => {
  const email = `req.${uniq()}@example.com`;
  await desktopScan(page, UNKNOWN, { email, username: `req_${uniq()}` });
  await expect(page.getByTestId("result-page")).toHaveAttribute("data-verdict", "unable_to_verify");
  await expect(page.getByTestId("result-page")).toHaveAttribute("data-view", "product-not-found");
  await expect(page.getByRole("heading", { name: "Product not found" })).toBeVisible();
  // Phase 32: one neutral status — icon, heading, one line (unregistered is not counterfeit).
  await expect(page.getByTestId("not-fake-note")).toHaveText("Not in our verified database yet. This doesn’t mean it’s fake.");
  await expect(page.getByTestId("not-found-icon")).toBeVisible();
  await expect(page.getByText("We don't have this product in our verified database yet but you can notify us by filling the form below.")).toHaveCount(0);
  await expect(page.getByTestId("result-hero")).toHaveCount(0); // a dedicated page, not a verdict screen
  // The inspection summary still helps: what was read, what wasn't (neutral), and that authenticity isn't established.
  const summary = page.getByTestId("inspection-summary");
  await expect(summary).toBeVisible();
  // The repeated heading/paragraph is gone; the checklist itself stays (a labelled region for assistive tech).
  await expect(page.getByTestId("inspection-note")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "What we could read from your photos" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "What we could read from your photos" })).toBeVisible();
  await expect(summary.locator('[data-detail="product_identity"]')).toHaveAttribute("data-state", "captured");
  await expect(summary.locator('[data-detail="manufacturer"]')).toHaveAttribute("data-state", "captured");
  await expect(summary.locator('[data-state]:not([data-state="captured"]) svg')).toHaveCount(0); // no red icons for unavailable details
  await expect(summary).not.toContainText(/fake|counterfeit|suspicious/i);
  // Focused on the supplied design: no Report link or verification ID added under the form.
  await expect(page.getByTestId("report-link")).toHaveCount(0);
  await expect(page.getByText(/Verification Id/i)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Notify us about this product" })).toBeVisible();
  await expect(page.getByTestId("request-intro")).toHaveText("Request a product review. We’ll let you know when it’s available.");
  await expect(page.getByTestId("request-email-hint")).toHaveText("We’ll email you when it’s available.");
  await expect(page.getByText("Upload product image (optional)")).toBeVisible();
  await expect(page.getByText(/Photo from your scan|Attached automatically/)).toHaveCount(0);
  await expect(page.getByTestId("request-upload-hint")).toHaveText("2 more images · JPG, PNG, WebP · 10 MB each");

  // Email-verified user: their email is prefilled (and editable).
  await expect(page.getByTestId("request-email")).toHaveValue(email);

  // Prefilled from the scan (no new upload, no new AI call): the name and the legal manufacturer as read from the
  // packaging, and the clearest product photo (the confirmed front), shown as a preview.
  await expect(page.getByTestId("request-product")).toHaveValue("Unlisted Brand Mystery Cream 50 ml");
  await expect(page.getByTestId("request-manufacturer")).toHaveValue("Mystery Labs Ltd");
  const scanPhoto = page.getByTestId("request-scan-photo");
  await expect(scanPhoto).toBeVisible();
  await expect.poll(() => page.getByTestId("request-scan-photo-img").evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBeGreaterThan(0);
  const photoSrc = await page.getByTestId("request-scan-photo-img").getAttribute("src");
  expect(photoSrc).toMatch(/^\/api\/scans\/[0-9a-f-]{36}\/images\/[0-9a-f-]{36}$/); // owner-only route, never a public URL
  // Removing it is the person's choice; it survives a refresh until then (stored on the scan, not in the browser).
  await page.getByTestId("request-scan-photo-remove").click();
  await expect(scanPhoto).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("request-scan-photo")).toBeVisible();
  await expect(page.getByTestId("request-product")).toHaveValue("Unlisted Brand Mystery Cream 50 ml");
  // Replace: the person's own photo takes the scan photo's place.
  const pick = page.waitForEvent("filechooser");
  await page.getByTestId("request-scan-photo-replace").click();
  await (await pick).setFiles(UNKNOWN);
  await expect(page.getByTestId("request-scan-photo")).toHaveCount(0);
  await expect(page.getByTestId("request-files").locator("li")).toHaveCount(1);
  await page.reload(); // back to the prefilled state for the rest of the flow
  await expect(page.getByTestId("request-scan-photo")).toBeVisible();

  // Validation: nothing is sent until the form is valid (prefilled fields stay editable).
  let posts = 0;
  page.on("request", (r) => { if (r.method() === "POST" && /\/request$/.test(r.url())) posts++; });
  await page.getByTestId("request-product").fill("");
  await page.getByTestId("request-submit").click();
  await expect(page.getByTestId("request-product-error")).toBeVisible();
  await expect(page.getByTestId("request-product")).toBeFocused();
  await page.getByTestId("request-product").fill("Mystery Cream 50 ml");
  await page.getByTestId("request-email").fill("not-an-email");
  await page.getByTestId("request-submit").click();
  await expect(page.getByTestId("request-email-error")).toHaveText("Enter a valid email address.");
  await page.getByTestId("request-email").fill("");
  await page.getByTestId("request-submit").click();
  await expect(page.getByTestId("request-email-error")).toContainText("so we can notify you");
  expect(posts).toBe(0);
  await page.getByTestId("request-email").fill(email);
  await page.getByTestId("request-manufacturer").fill("Mystery Labs");
  await expect(page.getByTestId("request-product")).toHaveValue("Mystery Cream 50 ml"); // the person's corrections stay

  // Optional extra photos: file rows with a remove button; wrong types are refused on the device.
  await page.getByTestId("request-file-input").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
  await expect(page.getByTestId("request-images-error")).toContainText("JPG, PNG or WebP");
  await page.getByTestId("request-file-input").setInputFiles(UNKNOWN);
  await expect(page.getByTestId("request-files")).toContainText("unknown-product.jpg");
  await page.getByTestId("request-file-remove").click();
  await expect(page.getByTestId("request-files")).toHaveCount(0);
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId("request-upload").click();
  await (await chooser).setFiles(UNKNOWN);
  await expect(page.getByTestId("request-files").locator("li")).toHaveCount(1);
  await expect(page.getByTestId("request-scan-photo")).toBeVisible(); // extras are added alongside the scan photo
  await expect(page.getByTestId("request-upload-hint")).toHaveText("1 more image · JPG, PNG, WebP · 10 MB each"); // dynamic count
  await page.screenshot({ path: "test-results/screens/desktop-product-not-found-form.png", fullPage: true });

  const before = requestFiles();
  const sent = page.waitForResponse((r) => r.request().method() === "POST" && /\/request$/.test(r.url()));
  await page.getByTestId("request-submit").click();
  const res = await sent;
  expect(res.status()).toBe(201);
  expect(res.request().headers()["content-type"]).toMatch(/multipart\/form-data/);
  expect(requestFiles() - before, "the kept scan photo (copied server-side) + the one extra photo").toBe(2);

  // Thank-you state replaces the form (and the page heading) + Spot the original promo.
  await expect(page.getByTestId("request-done")).toContainText("Thank you for your submission.");
  await expect(page.getByText(/notified via email once it's added to our database/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Product not found" })).toHaveCount(0);
  await expect(page.getByTestId("game-promo")).toContainText("Spot the original");
  await expect(page.getByTestId("game-promo")).toContainText("Think you can tell the real from the fake? Prove it and earn points.");
  await expect(page.getByTestId("game-promo-cta")).toHaveAttribute("href", "/game");
  await expect(page.getByTestId("request-verify-another")).toHaveAttribute("href", "/scan");
  await page.screenshot({ path: "test-results/screens/desktop-product-not-found-done.png", fullPage: true });
  await page.reload();
  await expect(page.getByTestId("request-done")).toBeVisible(); // remembered

  // Mobile layout of the same page: single column, no sideways scroll.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByTestId("game-promo")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: "test-results/screens/mobile-product-not-found-done.png", fullPage: true });
});

test("product not found: mobile form layout, and the server rejects bad input", async ({ page, baseURL }) => {
  const url = await desktopScan(page, UNKNOWN, { email: `reqm.${uniq()}@example.com`, username: `reqm_${uniq()}` });
  const scanId = url.split("/result/")[1];
  const origin = baseURL ?? "";
  expect((await page.request.post(`/api/scans/${scanId}/request`, { headers: { origin }, multipart: { productName: "Milo", notifyEmail: "nope" } })).status()).toBe(400);
  expect((await page.request.post(`/api/scans/${scanId}/request`, { headers: { origin }, multipart: { productName: "x" } })).status()).toBe(400);
  const gif = { name: "a.gif", mimeType: "image/gif", buffer: Buffer.from("GIF89a") };
  expect((await page.request.post(`/api/scans/${scanId}/request`, { headers: { origin }, multipart: { productName: "Milo tin", images: gif } })).status()).toBe(400);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByTestId("request-form")).toBeVisible();
  const box = await page.getByTestId("request-form").boundingBox();
  expect(box?.width ?? 0).toBeGreaterThan(330); // full-width card on a phone
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: "test-results/screens/mobile-product-not-found-form.png", fullPage: true });
});

test("another user can't report or request on a scan they don't own", async ({ page, browser, baseURL }) => {
  const url = await desktopScan(page, PHOTO, { email: `own.${uniq()}@example.com`, username: `own_${uniq()}` });
  const scanId = url.split("/result/")[1];
  const ctx = await newClient(browser, { baseURL });
  const other = await ctx.newPage();
  await desktopScan(other, PHOTO, { email: `oth.${uniq()}@example.com`, username: `oth_${uniq()}` });
  const origin = baseURL ?? "";
  const rep = await other.request.post(`/api/scans/${scanId}/report`, { headers: { origin }, multipart: { notes: "x" } });
  expect(rep.status()).toBe(404);
  const req = await other.request.post(`/api/scans/${scanId}/request`, { headers: { origin }, data: { productName: "abc" } });
  expect(req.status()).toBe(404);
  await other.goto(`/report/${scanId}`);
  await expect(other.getByTestId("report-form")).toHaveCount(0);
  // The owner's scan photos (used to prefill the request form) are owner-only.
  await page.goto(url);
  const ids = await page.evaluate(() => [...document.querySelectorAll("img")].map((i) => i.getAttribute("src") ?? "").filter((s) => /\/api\/scans\/.+\/images\//.test(s)));
  expect(ids.length).toBeGreaterThan(0);
  for (const src of ids) expect((await other.request.get(src)).status(), src).toBe(404);
  await ctx.close();
});
