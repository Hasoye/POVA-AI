import path from "node:path";
import type { Page } from "@playwright/test";
import { desktopScan, devOtp, solidPng, uniq } from "./helpers";
import { expect, newClient, test } from "./pw";

const PHOTO = path.join(import.meta.dirname, "fixtures", "product.jpg");
const ADMIN = "dev-admin@pova.test";
const REVIEWER = "dev-reviewer@pova.test";

async function staffLogin(page: Page, email: string) {
  await page.goto("/admin/login");
  await page.getByTestId("admin-email").fill(email);
  await page.getByTestId("admin-send").click();
  await expect(page.getByText(`If ${email} is a staff account, a code has been sent.`)).toBeVisible();
  await page.getByTestId("admin-code").fill(await devOtp(page, "email", email));
  await page.getByTestId("admin-verify").click();
  await page.waitForURL(/\/admin$/);
}

test("admin area: no public access, no enumeration, non-staff can't get in (PRD §40, §48)", async ({ page, request, baseURL }) => {
  await page.goto("/admin");
  await page.waitForURL(/\/admin\/login/);
  // Non-staff email gets the same response, but no code is ever issued.
  const outsider = `outsider.${uniq()}@example.com`;
  await page.getByTestId("admin-email").fill(outsider);
  await page.getByTestId("admin-send").click();
  await expect(page.getByText(`If ${outsider} is a staff account, a code has been sent.`)).toBeVisible();
  expect((await page.request.get(`/api/dev/otp?channel=email&value=${outsider}`)).status()).toBe(404);
  const v = await request.post("/api/admin/login/verify", { headers: { origin: baseURL ?? "" }, data: { email: outsider, code: "123456" } });
  expect(v.status()).toBe(400);
  // A verified regular user is still not staff.
  await desktopScan(page, PHOTO, { email: `user.${uniq()}@example.com`, username: `u_${uniq()}` });
  await page.goto("/admin");
  await page.waitForURL(/\/admin\/login/);
  expect((await page.request.get("/api/admin/images?bucket=scan-images&path=x")).status()).toBe(401);
});

test("admin: catalogue, reference trust workflow, intelligence, rules, audit", async ({ page }) => {
  await staffLogin(page, ADMIN);
  await expect(page.getByTestId("admin-who")).toContainText("Admin");

  // Overview: operational dashboard with restrained metrics and priority actions; one active nav item.
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/Good (morning|afternoon|evening), Admin/);
  await expect(page.getByTestId("metric-scans")).toContainText("Scans needing review");
  await expect(page.getByTestId("priority-actions")).toBeVisible();
  // Time range: Weekly by default; it drives the summary cards, including completed scans.
  await expect(page.getByTestId("metric-completed")).toContainText("Completed scans");
  await expect(page.getByTestId("range-weekly")).toHaveAttribute("aria-current", "page");
  await page.getByTestId("range-daily").click();
  await expect(page.getByTestId("range-daily")).toHaveAttribute("aria-current", "page");
  await page.getByTestId("range-custom").click();
  await page.getByTestId("range-from").fill("2026-11-10");
  await page.getByTestId("range-to").fill("2026-11-01");
  await page.getByTestId("range-apply").click();
  await expect(page.getByTestId("range-error")).toContainText("start date must be on or before");
  for (const help of await page.locator('[data-testid^="metric-"] span:last-child').all()) {
    expect(await help.evaluate((e) => e.getBoundingClientRect().height)).toBeLessThan(24); // one line
  }
  await expect(page.locator('[data-testid="admin-nav-link"][aria-current="page"]')).toHaveText(["Overview"]);
  await expect(page.getByTestId("admin-nav-link")).toHaveText(["Overview", "Products", "Trusted References", "Scan Reviews", "Product Requests", "Intelligence", "Cost & profitability", "Settings", "Activity Log"]);

  // Products: one simple form creates manufacturer → product → variant → packaging version → Pending reference together.
  await page.goto("/admin/catalogue");
  await expect(page.locator('[data-testid="admin-nav-link"][aria-current="page"]')).toHaveText(["Products"]);
  await expect(page.getByTestId("product-list")).not.toContainText("packaged_food"); // no raw enum values
  // Header: title left, "+ Add product" at the far right on the same row (desktop).
  const titleBox = await page.getByRole("heading", { level: 1 }).boundingBox();
  const addBox = await page.getByTestId("add-product-open").boundingBox();
  const mainBox = await page.locator("main").boundingBox();
  expect(addBox && titleBox && addBox.y < titleBox.y + titleBox.height && addBox.x > titleBox.x + titleBox.width).toBe(true);
  expect(addBox && mainBox && mainBox.x + mainBox.width - (addBox.x + addBox.width) < 48).toBe(true); // far right
  await expect(page.getByTestId("product-list").locator("th")).toHaveText(["Product", "Manufacturer", "Market", "Trusted reference", "Scanning", "Status", "Actions"]);
  const mfr = `Test Maker ${uniq()}`;
  const productName = `Testbrand Body Lotion ${uniq()} 400 ml`;
  const form = page.getByTestId("add-product-form");
  await page.getByTestId("add-product-open").click(); // primary action, far right of the page header
  await page.getByTestId("new-product").fill(productName);
  await expect(page.getByTestId("new-brand")).toHaveValue("Testbrand"); // filled from the name
  await expect(page.getByTestId("new-size")).toHaveValue("400 ml");
  await page.getByTestId("new-category").selectOption("personal_care");
  await page.getByTestId("new-manufacturer").fill(mfr);
  await page.getByTestId("new-market").fill("Nigeria");
  // Structured photos, filled in a scrambled order — each is stored under the view of the slot it was put in.
  // (Plain textured test images: nothing on them is readable, so the photo check can't contradict this test product.)
  const NEUTRAL = await solidPng(page, "#7a7a7a", "pack.png", true);
  for (const v of ["batch_expiry", "front", "barcode", "back"]) await form.getByTestId(`ref-photo-${v}`).setInputFiles(NEUTRAL);
  await form.getByTestId("ref-batch").fill("TB2611A");
  await form.getByTestId("ref-source-name").fill("Viral 'original' post");
  await form.getByTestId("ref-source-type").selectOption("social_media");
  await page.getByTestId("add-product-submit").click();
  await page.waitForURL(/\/admin\/variants\/[0-9a-f-]{36}/);
  const variantUrl = page.url().split("?")[0] ?? "";
  await expect(page.getByTestId("flash-ok")).toContainText("Product saved");
  await expect(page.locator('[data-testid="admin-nav-link"][aria-current="page"]')).toHaveText(["Products"]); // detail page belongs to Products
  const first = page.getByTestId("current-reference").getByTestId("reference-row").first();
  await expect(first.getByTestId("reference-status")).toHaveText("Awaiting approval"); // never trusted automatically
  await expect(first.getByTestId("reference-photos").locator("figcaption")).toHaveText(["Front", "Back", "Barcode", "Batch / expiry"]);
  await expect(first.getByTestId("reference-batch")).toHaveText("TB2611A");
  expect(await first.locator("img").first().evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  // Source trust still applies: a social-media source can't be verified as it stands. Verifying asks for a trusted
  // source instead (social media isn't offered), and the database still checks the tier.
  // Verifying needs the photo check first (AI reading compared with the product details); it never approves anything.
  await expect(first.getByTestId("verify-needs-check")).toBeVisible();
  await expect(first.getByTestId("ref-manual-check")).toHaveAttribute("required", ""); // Phase 33: or confirm a manual comparison
  await first.getByTestId("consistency-run").click();
  await expect(page.getByTestId("flash-ok")).toContainText("Photos checked");
  await expect(first.getByTestId("consistency")).toHaveAttribute("data-state", "nothing_readable");
  await expect(first.getByTestId("reference-status")).toHaveText("Awaiting approval"); // the check changed nothing
  const pick = first.getByTestId("ref-verify-source");
  await expect(pick).toBeVisible();
  await expect(pick.locator("option")).not.toContainText(["Social media"]);
  await expect(pick.locator("option")).toContainText(["Internally verified"]);

  await page.goto("/admin/catalogue");
  const newRow = page.getByTestId("product-row").filter({ hasText: productName.replace(" 400 ml", "") });
  await expect(newRow).toContainText("400 ml");
  await expect(newRow).toContainText(mfr);
  await expect(newRow).toContainText("Nigeria");
  await expect(newRow.getByTestId("product-status")).toHaveText("Awaiting approval");
  // The same brand + name + size can't be added twice (it would make scan identification ambiguous).
  await page.getByTestId("add-product-open").click(); // primary action, far right of the page header
  await page.getByTestId("new-product").fill(productName);
  await page.getByTestId("new-category").selectOption("personal_care");
  await page.getByTestId("new-manufacturer").fill(mfr);
  for (const v of ["front", "back", "barcode", "batch_expiry"]) await form.getByTestId(`ref-photo-${v}`).setInputFiles(PHOTO);
  await form.getByTestId("ref-source-name").fill("Shop");
  await form.getByTestId("ref-source-type").selectOption("internal_verified");
  await page.getByTestId("add-product-submit").click();
  await expect(page.getByTestId("flash-error")).toContainText("already in Products");

  // Add updated version: new packaging with its own Pending reference; the earlier version stays recognised.
  await page.goto(variantUrl);
  const upd = page.getByTestId("add-version-form");
  await page.getByTestId("add-version").locator(":scope > summary").click();
  await page.getByTestId("upd-version-label").fill("2027 redesign");
  // Each photo uploads on its own as soon as it's chosen; saving waits for them and names a missing required view
  // (the server refuses it too — covered by the unit tests).
  await upd.getByTestId("upd-ref-photo-front").setInputFiles(PHOTO);
  await expect(upd.getByTestId("upd-ref-photo-front-slot")).toHaveAttribute("data-state", "done");
  await upd.getByTestId("upd-ref-source-name").fill("Shop");
  await upd.getByTestId("upd-ref-source-type").selectOption("internal_verified");
  await page.getByTestId("upd-save").click();
  await expect(upd.getByTestId("upload-problem")).toHaveText("Upload the Back photo.");
  await page.goto(variantUrl);
  await page.getByTestId("add-version").locator(":scope > summary").click();
  await page.getByTestId("upd-version-label").fill("2027 redesign");
  for (const v of ["front", "back", "barcode", "batch_expiry"]) await upd.getByTestId(`upd-ref-photo-${v}`).setInputFiles(NEUTRAL);
  await upd.locator("summary", { hasText: "Optional photos" }).click();
  await upd.getByTestId("upd-ref-photo-seal_cap").setInputFiles(NEUTRAL);
  const src = `P.O.V.A purchase ${uniq()}`;
  await upd.getByTestId("upd-ref-source-name").fill(src);
  await upd.getByTestId("upd-ref-source-type").selectOption("internal_verified");
  await upd.getByTestId("upd-ref-provenance").setInputFiles(PHOTO);
  await page.getByTestId("upd-save").click();
  await expect(page.getByTestId("flash-ok")).toContainText("Updated version added");
  await expect(page.getByTestId("version-row").filter({ hasText: "2027 redesign" })).toContainText("Current");
  await expect(page.getByTestId("version-row").filter({ hasText: "Current design" })).toContainText("Previous, still in circulation");
  const row = page.getByTestId("current-reference").getByTestId("reference-row").filter({ hasText: src });
  await expect(row.getByTestId("reference-status")).toHaveText("Awaiting approval");
  await expect(row.getByTestId("reference-photos").locator("figcaption")).toHaveText(["Front", "Back", "Barcode", "Batch / expiry", "Seal / cap"]);
  await expect(row.getByTestId("reference-provenance")).toContainText("not used for comparison");
  await expect(row.getByTestId("reference-provenance").locator("figcaption")).toHaveText(["Receipt"]);
  await expect(row.getByTestId("reference-photos")).not.toContainText("Receipt"); // evidence never mixed into product photos
  // One-staff MVP: the uploader verifies their own reference.
  // Phase 33: approved WITHOUT an AI check — only with the explicit manual comparison (recorded as manual).
  await expect(row.getByTestId("consistency")).toHaveAttribute("data-state", "unchecked");
  await row.getByTestId("ref-method").fill("Bought sealed from authorised distributor and inspected");
  await row.getByTestId("ref-verify").click(); // the browser requires the confirmation first: nothing is sent
  await expect(row.getByTestId("reference-status")).toHaveText("Awaiting approval");
  await row.getByTestId("ref-manual-check").check();
  await row.getByTestId("ref-verify").click();
  await expect(page.getByTestId("flash-ok")).toContainText("verified");
  await expect(page.getByTestId("current-reference").getByTestId("reference-row").filter({ hasText: src }).getByTestId("reference-status")).toHaveText("Trusted reference");
  await page.screenshot({ path: "test-results/screens/admin-variant.png", fullPage: true });
  // A trusted reference has no Archive / Apply control.
  await expect(page.getByTestId("current-reference").locator('select[name="to"]')).toHaveCount(0);

  // Edit product: prefilled form; a detail change keeps the trusted reference and its photos.
  await page.getByTestId("edit-product").click();
  const edit = page.getByTestId("edit-form");
  await expect(edit.getByTestId("new-brand")).toHaveValue("Testbrand");
  await expect(edit.getByTestId("edit-manufacturer")).toHaveValue(mfr);
  await expect(edit.getByTestId("edit-market")).toHaveValue("Nigeria");
  await expect(edit.getByTestId("edit-ref-photo-front-current")).toBeVisible(); // current photo kept, no re-upload
  await edit.getByTestId("edit-market").fill("Ghana");
  await edit.getByTestId("edit-save").click();
  await expect(page.getByTestId("flash-ok")).toContainText("Product updated");
  await expect(page.getByTestId("current-reference").getByTestId("reference-status").first()).toHaveText("Trusted reference");

  // Products table: disable / re-enable scanning; Delete asks first, Cancel keeps the product, confirm removes it.
  await page.goto("/admin/catalogue");
  const prodRow = page.getByTestId("product-row").filter({ hasText: mfr });
  await expect(prodRow).toContainText("Ghana");
  await expect(prodRow.getByTestId("product-scanning")).toHaveText("Disabled"); // a new product starts out of scanning
  await prodRow.getByTestId("product-toggle-scanning").click();
  await expect(page.getByTestId("flash-ok")).toContainText("Scanning enabled");
  await expect(prodRow.getByTestId("product-scanning")).toHaveText("Enabled");
  await prodRow.getByTestId("product-toggle-scanning").click();
  await expect(page.getByTestId("flash-ok")).toContainText("Scanning disabled");
  await expect(prodRow.getByTestId("product-scanning")).toHaveText("Disabled");
  await prodRow.getByTestId("product-toggle-scanning").click();
  await expect(prodRow.getByTestId("product-scanning")).toHaveText("Enabled");
  await prodRow.getByTestId("product-delete").click();
  const dialog = prodRow.getByTestId("delete-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Delete product?");
  await dialog.getByTestId("delete-cancel").click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(prodRow).toHaveCount(1);
  await prodRow.getByTestId("product-delete").click();
  await prodRow.getByTestId("delete-confirm").click();
  await expect(page.getByTestId("flash-ok")).toContainText("Product deleted");
  await expect(page.getByTestId("product-row").filter({ hasText: mfr })).toHaveCount(0);

  // Product Requests: grouped demand only — the per-request list is gone; empty state is one line.
  await page.goto("/admin/requests");
  await expect(page.getByRole("heading", { name: "Open requests by product" })).toBeVisible();
  await expect(page.getByText("Individual requests")).toHaveCount(0);
  await expect(page.getByTestId("request-row")).toHaveCount(0);

  // Intelligence: "Detected from scans" comes first; manual evidence is a secondary form; new evidence starts Reported.
  await page.goto("/admin/intelligence");
  await expect(page.getByRole("heading", { level: 2 }).first()).toHaveText("Detected from scans");
  await expect(page.getByTestId("anomalies")).toBeVisible();
  await expect(page.getByTestId("add-evidence-form")).toBeHidden(); // manual entry is not the dominant experience
  const title = `Misspelled brand ${uniq()}`;
  await page.getByTestId("add-evidence").locator(":scope > summary").click();
  await page.getByTestId("pattern-product").selectOption({ index: 1 });
  await page.getByTestId("pattern-title").fill(title);
  await page.getByTestId("pattern-description").fill("Brand printed as 'Demo Dairi'");
  await page.getByTestId("pattern-source").selectOption("physical_sample");
  await expect(page.getByTestId("pattern-url")).toHaveCount(0); // no link / repost question for a physical sample
  await page.getByTestId("pattern-photo-1").setInputFiles(PHOTO); // uploads on its own straight away
  await expect(page.getByTestId("pattern-photo-1-slot")).toHaveAttribute("data-state", "done");
  await page.getByTestId("pattern-add").click();
  await expect(page.getByTestId("flash-ok")).toContainText("Reported");
  const prow = page.getByTestId("pattern-row").filter({ hasText: title });
  await expect(prow.getByTestId("pattern-status-label")).toHaveText("Reported");
  await expect(prow).toContainText("Physical sample + 1 photo");
  await prow.getByTestId("pattern-open").click();
  await expect(page.getByTestId("pattern-detail")).toContainText("not used against products"); // trust level explained where relevant
  await page.getByTestId("pattern-detail").locator('select[name="to"]').selectOption("confirmed");
  await page.getByTestId("pattern-status").click();
  await expect(page.getByTestId("pattern-row").filter({ hasText: title }).getByTestId("pattern-status-label")).toHaveText("Confirmed");

  // Rules: invalid JSON rejected; a new version can be created and activated; old version kept.
  await page.goto("/admin/rules");
  await expect(page.getByTestId("active-version")).toContainText("2026.11.1"); // human-readable summary first
  await expect(page.getByTestId("rules-json")).toBeHidden(); // raw JSON only under Advanced configuration
  await page.getByTestId("advanced-config").locator("summary").click();
  await page.getByTestId("rules-json").fill("{ not json");
  await page.getByTestId("rules-save").click();
  await expect(page.getByTestId("flash-error")).toContainText("valid JSON");
  await page.getByTestId("advanced-config").locator("summary").click();
  const json = JSON.parse(await page.getByTestId("rules-json").inputValue());
  const version = `test-${uniq()}`;
  await page.getByTestId("rules-json").fill(JSON.stringify({ ...json, version, moderateCountForReview: 3 }));
  await page.getByTestId("rules-save").click();
  await expect(page.getByTestId("flash-ok")).toContainText(`${version} created`);
  await page.getByTestId("rule-row").filter({ hasText: version }).getByRole("button", { name: "Activate" }).click();
  await expect(page.getByTestId("rule-row").filter({ hasText: version })).toContainText("active");
  await expect(page.getByTestId("rule-row").filter({ hasText: "2026.11.1" })).not.toContainText("active");
  // restore the seed rules so other tests keep their expectations
  await page.getByTestId("rule-row").filter({ hasText: "2026.11.1" }).getByRole("button", { name: "Activate" }).click();

  // Audit log records the admin's privileged actions.
  await page.goto("/admin/audit");
  const mfrEvent = page.getByTestId("audit-row").filter({ hasText: mfr }).filter({ hasText: "Manufacturer added" }).first(); // created by Add product, still audited
  await expect(page.getByTestId("audit-row").filter({ hasText: mfr }).filter({ hasText: "Manufacturer removed" })).toHaveCount(1); // deletion is audited too
  await expect(mfrEvent).toContainText("Manufacturer added");
  await expect(mfrEvent).toContainText(`by ${ADMIN}`);
  await expect(page.getByTestId("audit-row").filter({ hasText: "Verification rule version created" }).first()).toBeVisible();
  // Technical details stay available, secondary.
  await mfrEvent.getByText("View technical details").click();
  await expect(mfrEvent).toContainText("manufacturers");
});

test("review queue: a user report is reviewed and closed; reviewer has no admin-only powers", async ({ page, browser, baseURL }) => {
  // A user files a report.
  const userCtx = await newClient(browser, { baseURL });
  const user = await userCtx.newPage();
  const url = await desktopScan(user, PHOTO, { email: `rep.${uniq()}@example.com`, username: `rep_${uniq()}` });
  await user.goto(`/report/${url.split("/result/")[1]}`);
  await user.getByTestId("report-where").fill(`Stall ${uniq()}`);
  await user.getByTestId("report-submit").click();
  await expect(user.getByTestId("report-done")).toBeVisible();
  await userCtx.close();

  await staffLogin(page, REVIEWER);
  await expect(page.getByTestId("admin-who")).toContainText("Reviewer");
  await expect(page.getByRole("link", { name: "Settings" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Activity Log" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Cost & profitability" })).toHaveCount(0);
  await page.goto("/admin/rules");
  await expect(page.getByTestId("flash-error")).toContainText("admins only");
  await page.goto("/admin/catalogue");
  await expect(page.getByTestId("add-product")).toHaveCount(0); // adding products is admin-only
  await expect(page.getByTestId("add-product-open")).toHaveCount(0);

  await page.goto("/admin/reviews");
  await page.getByTestId("review-row").filter({ hasText: "Customer report" }).first().getByRole("link", { name: "Review report" }).click();
  await expect(page.getByTestId("review-report")).toContainText("unverified");
  await page.screenshot({ path: "test-results/screens/admin-review.png", fullPage: true });
  await page.getByTestId("decision").selectOption("actioned");
  await page.getByTestId("decide").click();
  await expect(page.getByTestId("flash-ok")).toContainText("closed");
  await expect(page.getByTestId("review-report")).toContainText("actioned");
});
