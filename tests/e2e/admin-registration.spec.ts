import path from "node:path";
import type { Page } from "@playwright/test";
import { devOtp, solidPng, uniq } from "./helpers";
import { expect, test } from "./pw";

/**
 * AI-assisted registration and the reference ⇄ product consistency check (dev AI stand-in: it "reads" the fictional
 * Demo Dairy fixtures — brand, name, 500 ml, Demo Dairy Ltd, MFG 08/2026, EXP 08/2027 — and nothing on other images).
 */
const FRONT = path.join(import.meta.dirname, "fixtures", "product.jpg");
const BACK = path.join(import.meta.dirname, "fixtures", "real", "genuine-back.jpg");

async function adminLogin(page: Page) {
  await page.goto("/admin/login");
  await page.getByTestId("admin-email").fill("dev-admin@pova.test");
  await page.getByTestId("admin-send").click();
  await page.getByTestId("admin-code").fill(await devOtp(page, "email", "dev-admin@pova.test"));
  await page.getByTestId("admin-verify").click();
  await page.waitForURL(/\/admin$/);
}

test("AI-assisted Add product: suggestions fill empty fields only, typed values are never overwritten, dates keep month precision", async ({ page }) => {
  let extracts = 0;
  page.on("request", (r) => { if (r.method() === "POST" && /\/api\/admin\/extract$/.test(r.url())) extracts++; });
  await adminLogin(page);
  await page.goto("/admin/catalogue?add=1#add-product");
  const form = page.getByTestId("add-product-form");
  const typed = `Testbrand Lotion ${uniq()} 400 ml`;
  await page.getByTestId("new-product").fill(typed); // the admin's own entry
  await form.getByTestId("ref-photo-front").setInputFiles(FRONT);
  await form.getByTestId("ref-photo-back").setInputFiles(BACK);
  await expect(form.getByTestId("ref-photo-back-slot")).toHaveAttribute("data-state", "done");
  await form.getByTestId("ai-read").click();
  const results = form.getByTestId("ai-results");
  await expect(results).toBeVisible();
  expect(extracts).toBe(1); // one request for both photos
  // Kept: what the admin typed, with the discrepancy shown (never silently replaced).
  await expect(page.getByTestId("new-product")).toHaveValue(typed);
  await expect(results.locator('[data-field="productName"]')).toHaveAttribute("data-result", "kept");
  await expect(results.locator('[data-field="productName"]')).toContainText("Photo shows “Demo Dairy Yoghurt Drink 500 ml”");
  // Filled: empty fields, marked as suggestions.
  await expect(page.getByTestId("new-manufacturer")).toHaveValue("Demo Dairy Ltd");
  await expect(page.getByTestId("new-category")).toHaveValue("packaged_food");
  await expect(form.getByTestId("ref-made")).toHaveValue("08/2026"); // month and year as printed — no invented day
  await expect(form.getByTestId("ref-expiry")).toHaveValue("08/2027");
  await expect(form.getByTestId("ref-batch")).toHaveValue("DD2611");
  await expect(results.locator('[data-field="manufacturer"]')).toContainText("Suggested — check it");
  // Not filled: a barcode whose check digit doesn't verify is offered as unclear, never entered.
  await expect(results.locator('[data-field="barcode"]')).toHaveAttribute("data-result", "offered");
  await expect(page.getByTestId("new-barcode")).toHaveValue("");
  // Everything stays editable; "Use this" applies a suggestion only when asked.
  await form.getByTestId("ref-made").fill("15/08/2026"); // a full date is accepted too
  await form.getByTestId("ref-source-name").fill("Shop");
  await form.getByTestId("ref-source-type").selectOption("internal_verified");
  await page.getByTestId("add-product-submit").click();
  await page.waitForURL(/\/admin\/variants\/[0-9a-f-]{36}/);
  expect(extracts).toBe(1); // the reading made while filling in the form is reused — no second request on save
  const ref = page.getByTestId("current-reference").getByTestId("reference-row").first();
  await expect(ref.getByTestId("reference-status")).toHaveText("Awaiting approval"); // never trusted automatically
  await expect(ref.getByTestId("reference-dates")).toHaveText("08/2027 · made 15/08/2026"); // each at its own precision

  // The photos are of another product (Demo Dairy 500 ml, not this Testbrand 400 ml): flagged, verification refused.
  const check = ref.getByTestId("consistency");
  await expect(check).toHaveAttribute("data-state", "conflicts");
  await expect(check.locator('[data-key="size"]')).toHaveAttribute("data-state", "conflict");
  await expect(check.locator('[data-key="brand"]')).toHaveAttribute("data-state", "conflict");
  await expect(check.getByTestId("consistency-fix")).toContainText("Correct the product details");
  await expect(ref.getByTestId("verify-blocked-consistency")).toBeVisible();
  await expect(ref.getByTestId("ref-verify")).toHaveCount(0);
  // Replacing the wrong photos reopens the check (stale) — and the new photos must be checked before verifying.
  await page.getByTestId("edit-product").click();
  const edit = page.getByTestId("edit-form");
  const neutral = await solidPng(page, "#7a7a7a", "pack.png", true);
  await edit.getByTestId("edit-ref-photo-front").setInputFiles(neutral);
  await edit.getByTestId("edit-ref-photo-back").setInputFiles(neutral);
  await expect(edit.getByTestId("edit-ref-photo-back-slot")).toHaveAttribute("data-state", "done");
  await edit.getByTestId("edit-save").click();
  await expect(page.getByTestId("flash-ok")).toContainText("Product updated");
  const ref2 = page.getByTestId("current-reference").getByTestId("reference-row").first();
  await expect(ref2.getByTestId("consistency")).toHaveAttribute("data-state", "stale");
  // Phase 33: no current reading → verifying is still possible, but only with the explicit manual confirmation.
  await expect(ref2.getByTestId("verify-needs-check")).toBeVisible();
  await expect(ref2.getByTestId("ref-manual-check")).toHaveAttribute("required", "");
  await ref2.getByTestId("consistency-run").click();
  await expect(page.getByTestId("current-reference").getByTestId("reference-row").first().getByTestId("consistency")).toHaveAttribute("data-state", "nothing_readable");
  await expect(page.getByTestId("current-reference").getByTestId("reference-row").first().getByTestId("ref-verify")).toBeVisible();
  await expect(page.getByTestId("current-reference").getByTestId("reference-row").first().getByTestId("reference-status")).toHaveText("Awaiting approval");
});

test("dates: an impossible or unparseable date is refused with a clear message (nothing invented)", async ({ page }) => {
  await adminLogin(page);
  await page.goto("/admin/catalogue?add=1#add-product");
  const form = page.getByTestId("add-product-form");
  await page.getByTestId("new-product").fill(`Datebrand Cream ${uniq()} 50 ml`);
  await page.getByTestId("new-category").selectOption("cosmetics");
  await page.getByTestId("new-manufacturer").fill("Date Maker");
  const neutral = await solidPng(page, "#7a7a7a", "pack.png", true);
  await form.getByTestId("ref-photo-front").setInputFiles(neutral);
  await form.getByTestId("ref-photo-back").setInputFiles(neutral);
  await form.getByTestId("ref-expiry").fill("31/02/2028");
  await page.getByTestId("add-product-submit").click();
  await expect(page.getByTestId("flash-error")).toContainText("Enter the expiry date as printed, e.g. 08/2028");
});

test("Phase 33: 'Correct the product details' pre-fills the edit form from the stored reading (no AI request, nothing saved); manual approval", async ({ page }) => {
  let extracts = 0;
  page.on("request", (r) => { if (r.method() === "POST" && /\/api\/admin\/extract$/.test(r.url())) extracts++; });
  await adminLogin(page);
  await page.goto("/admin/catalogue?add=1#add-product");
  const form = page.getByTestId("add-product-form");
  const typed = `Fixbrand Drink ${uniq()} 400 ml`;
  await page.getByTestId("new-product").fill(typed);
  await form.getByTestId("ref-photo-front").setInputFiles(FRONT);
  await form.getByTestId("ref-photo-back").setInputFiles(BACK);
  await expect(form.getByTestId("ref-photo-back-slot")).toHaveAttribute("data-state", "done");
  await form.getByTestId("ai-read").click();
  await expect(form.getByTestId("ai-results")).toBeVisible();
  await form.getByTestId("ref-source-name").fill("Shop");
  await form.getByTestId("ref-source-type").selectOption("internal_verified");
  await page.getByTestId("add-product-submit").click();
  await page.waitForURL(/\/admin\/variants\/[0-9a-f-]{36}/);
  const ref = page.getByTestId("current-reference").getByTestId("reference-row").first();
  await expect(ref.getByTestId("consistency")).toHaveAttribute("data-state", "conflicts");
  expect(extracts).toBe(1);

  await ref.getByTestId("consistency-fix").getByRole("link", { name: "Correct the product details" }).click();
  await page.waitForURL(/edit=1&fix=/);
  const edit = page.getByTestId("edit-form");
  await expect(page.getByTestId("correction-note")).toContainText("nothing is saved yet");
  // Wrong values replaced by what the photos clearly show, each marked; the full name follows; nothing else touched.
  await expect(edit.getByTestId("new-brand")).toHaveValue("Demo Dairy");
  await expect(edit.getByTestId("new-size")).toHaveValue("500 ml");
  await expect(edit.getByTestId("corrected-brand")).toContainText("was Fixbrand");
  await expect(edit.getByTestId("corrected-size")).toContainText("was 400 ml");
  await expect(edit.getByTestId("new-product")).toHaveValue(/Demo Dairy .*500 ml/);
  await expect(edit.getByTestId("edit-market")).toHaveValue("");
  await page.screenshot({ path: "test-results/screens/admin-correct-details.png", fullPage: true });
  expect(extracts).toBe(1); // the stored reading was reused — no new AI request
  // Not saved until the administrator saves.
  await page.goto(page.url().replace(/\?.*$/, ""));
  await expect(page.locator("h1")).toContainText("Fixbrand");
  await expect(page.getByTestId("current-reference").getByTestId("reference-row").first().getByTestId("consistency")).toHaveAttribute("data-state", "conflicts");
});

test("Phase 33: admin buttons react at once; drag and drop onto photo slots; a photo reading is dropped when the photos change", async ({ page }) => {
  await adminLogin(page);
  await page.goto("/admin/catalogue?add=1#add-product");
  const form = page.getByTestId("add-product-form");
  const slot = form.getByTestId("ref-photo-front-slot");
  await expect(slot).toContainText("Drag and drop or click to upload");
  // Drop a file on the slot: purple drag-over state, then the same single upload as a picked file (no AI, no submit).
  let extracts = 0, posts = 0;
  page.on("request", (r) => { if (r.method() === "POST" && /\/api\/admin\/extract$/.test(r.url())) extracts++; if (r.method() === "POST" && r.headers()["next-action"]) posts++; });
  const bytes = (await import("node:fs")).readFileSync(FRONT).toString("base64");
  const dt = await page.evaluateHandle((b64) => {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const d = new DataTransfer();
    d.items.add(new File([bin], "front.jpg", { type: "image/jpeg" }));
    return d;
  }, bytes);
  await slot.dispatchEvent("dragenter", { dataTransfer: dt });
  await expect(slot).toHaveAttribute("data-drag-over", "true");
  await expect(slot).toContainText("Drop to upload");
  await page.screenshot({ path: "test-results/screens/admin-drag-over.png" });
  await slot.dispatchEvent("drop", { dataTransfer: dt });
  await expect(slot).toHaveAttribute("data-state", "done");
  await expect(slot).not.toHaveAttribute("data-drag-over", "true");
  expect(extracts).toBe(0);
  expect(posts).toBe(0);
  // A file dropped outside any slot doesn't navigate away.
  const before = page.url();
  await page.locator("main").dispatchEvent("drop", { dataTransfer: dt });
  expect(page.url()).toBe(before);

  // Read, then replace a photo: the reading (and the record submitted with it) is dropped.
  await form.getByTestId("ref-photo-back").setInputFiles(BACK);
  await expect(form.getByTestId("ref-photo-back-slot")).toHaveAttribute("data-state", "done");
  await page.getByTestId("new-product").fill(`Dropbrand Gel ${uniq()} 75 ml`);
  await form.getByTestId("ai-read").click();
  await expect(form.getByTestId("ai-results")).toBeVisible();
  // "Use all photo readings": replaces the clearly read values that differ, marks each, saves nothing.
  await form.getByTestId("ai-use-all").click();
  await expect(page.getByTestId("new-product")).toHaveValue("Demo Dairy Yoghurt Drink 500 ml");
  await expect(form.getByTestId("ai-updated-productName")).toContainText("Updated from photo (was");
  await form.getByTestId("ref-photo-back").setInputFiles(await solidPng(page, "#7a7a7a", "pack.png", true));
  await expect(form.getByTestId("ai-read-stale")).toBeVisible();
  await expect(form.locator('input[name="aiReading"]')).toHaveCount(0);
  expect(extracts).toBe(1);
});
