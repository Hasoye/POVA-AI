import path from "node:path";
import type { Page } from "@playwright/test";
import { desktopScan, devOtp, uniq } from "./helpers";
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

  // Catalogue write → audited with the admin as actor.
  await page.goto("/admin/catalogue");
  const mfr = `Test Maker ${uniq()}`;
  await page.getByTestId("mfr-name").fill(mfr);
  await page.getByTestId("mfr-add").click();
  await expect(page.getByTestId("flash-ok")).toContainText("Manufacturer added");
  await expect(page.getByRole("cell", { name: mfr })).toBeVisible();

  // References: social-media source can't be verified directly; internal_verified can (with a method).
  await page.getByTestId("variant-link").first().click();
  await page.waitForURL(/\/admin\/variants\/[0-9a-f-]{36}$/);
  const variantUrl = page.url();
  await page.locator('select[name="sourceType"]').selectOption("social_media");
  await page.getByTestId("ref-source-name").fill("Viral 'original' post");
  await page.getByTestId("ref-images").setInputFiles(PHOTO);
  await page.getByTestId("ref-add").click();
  await expect(page.getByTestId("flash-ok")).toContainText("Pending");
  const pendingRow = page.getByTestId("reference-row").filter({ hasText: "Viral" }).first();
  await expect(pendingRow).toContainText("pending");
  expect(await pendingRow.locator("img").first().evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  await pendingRow.getByTestId("ref-method").fill("Looked at it");
  await pendingRow.getByTestId("ref-verify").click();
  await expect(page.getByTestId("flash-error")).toContainText("cannot be verified directly");

  await page.goto(variantUrl);
  await page.locator('select[name="sourceType"]').selectOption("internal_verified");
  const src = `P.O.V.A purchase ${uniq()}`;
  await page.getByTestId("ref-source-name").fill(src);
  await page.getByTestId("ref-add").click();
  const row = page.getByTestId("reference-row").filter({ hasText: src });
  await row.getByTestId("ref-method").fill("Bought sealed from authorised distributor and inspected");
  await row.getByTestId("ref-verify").click();
  await expect(page.getByTestId("flash-ok")).toContainText("verified");
  await expect(page.getByTestId("reference-row").filter({ hasText: src })).toContainText("verified");
  await page.screenshot({ path: "test-results/screens/admin-variant.png", fullPage: true });

  // Counterfeit Intelligence: starts Reported, a person moves it to Confirmed.
  await page.goto("/admin/intelligence");
  const title = `Misspelled brand ${uniq()}`;
  await page.getByTestId("pattern-title").fill(title);
  await page.getByTestId("pattern-description").fill("Brand printed as 'Demo Dairi'");
  await page.getByTestId("pattern-add").click();
  const prow = page.getByTestId("pattern-row").filter({ hasText: title });
  await expect(prow).toContainText("reported");
  await prow.locator('select[name="to"]').selectOption("confirmed");
  await prow.getByTestId("pattern-status").click();
  await expect(page.getByTestId("pattern-row").filter({ hasText: title })).toContainText("confirmed");

  // Rules: invalid JSON rejected; a new version can be created and activated; old version kept.
  await page.goto("/admin/rules");
  await page.getByTestId("rules-json").fill("{ not json");
  await page.getByTestId("rules-save").click();
  await expect(page.getByTestId("flash-error")).toContainText("valid JSON");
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
  await expect(page.getByTestId("audit-row").filter({ hasText: "manufacturers" }).first()).toContainText(ADMIN);
  await expect(page.getByTestId("audit-row").filter({ hasText: "verification_rule_versions" }).first()).toBeVisible();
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
  await expect(page.getByRole("link", { name: "Verification rules" })).toHaveCount(0);
  await page.goto("/admin/rules");
  await expect(page.getByTestId("flash-error")).toContainText("admins only");
  await page.goto("/admin/catalogue");
  await expect(page.getByTestId("mfr-add")).toHaveCount(0);

  await page.goto("/admin/reviews");
  await page.getByTestId("review-row").filter({ hasText: "User report" }).first().getByRole("link").click();
  await expect(page.getByTestId("review-report")).toContainText("unverified");
  await page.screenshot({ path: "test-results/screens/admin-review.png", fullPage: true });
  await page.getByTestId("decision").selectOption("actioned");
  await page.getByTestId("decide").click();
  await expect(page.getByTestId("flash-ok")).toContainText("closed");
  await expect(page.getByTestId("review-report")).toContainText("actioned");
});
