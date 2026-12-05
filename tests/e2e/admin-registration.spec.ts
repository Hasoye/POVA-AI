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
/**
 * A unique LETTERS-ONLY tag for product names. uniq() is base-36 and about 2.4 % of its values contain a digit followed
 * by a unit-like letter run ("c1l30j" reads as "1 l"), which the size parser (src/lib/catalogue/matching.ts quantity())
 * then treats as the product's size — the cause of the intermittent "Correct the product details" failure (expected
 * "… 500 ml", got "Demo Dairy Drink c1l30j"). The assertions are unchanged; only the random test data is made neutral.
 */
const tag = () => uniq().replace(/\d/g, (d) => "abcdefghij"[Number(d)] ?? "x");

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
  const typed = `Testbrand Lotion ${tag()} 400 ml`;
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
  await page.getByTestId("new-product").fill(`Datebrand Cream ${tag()} 50 ml`);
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
  const typed = `Fixbrand Drink ${tag()} 400 ml`;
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

// One staff sign-in for these (staff code requests are rate-limited per email: 5 per 15 minutes).
test("Phase 33–34: buttons react at once; drag and drop; remove added and saved photos; AI suggestions follow the photos", async ({ page }) => {
  await adminLogin(page);
  {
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
  await page.getByTestId("new-product").fill(`Dropbrand Gel ${tag()} 75 ml`);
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
  }
  {
  await page.goto("/admin"); // a fresh form (same-URL hash navigation would keep the old one)
  await page.goto("/admin/catalogue?add=1#add-product");
  const form = page.getByTestId("add-product-form");
  const typed = `Removebrand Gel ${tag()} 75 ml`;
  await page.getByTestId("new-product").fill(typed);
  const count = form.getByTestId("photo-count");
  await expect(count).toHaveText("0 photos added");
  await form.getByTestId("ref-photo-front").setInputFiles(FRONT);
  await form.getByTestId("ref-photo-back").setInputFiles(BACK);
  await expect(form.getByTestId("ref-photo-back-slot")).toHaveAttribute("data-state", "done");
  await expect(count).toHaveText("2 photos added");
  // Visible without hovering.
  await expect(form.getByTestId("ref-photo-front-remove")).toBeVisible();
  await page.screenshot({ path: "test-results/screens/phase34-admin-remove-icons.png" });
  await form.getByTestId("ref-photo-front-remove").click();
  await expect(form.getByTestId("ref-photo-front-slot")).toHaveAttribute("data-state", "empty"); // slot restored
  await expect(form.getByTestId("ref-photo-front-slot")).toHaveAttribute("data-required", "true");
  await expect(form.getByTestId("ref-photo-back-slot")).toHaveAttribute("data-state", "done"); // others kept
  await expect(page.getByTestId("new-product")).toHaveValue(typed); // entered details kept
  await expect(count).toHaveText("1 photo added");
  // Replace works again in the same slot (drag-and-drop styling untouched).
  await form.getByTestId("ref-photo-front").setInputFiles(FRONT);
  await expect(form.getByTestId("ref-photo-front-slot")).toHaveAttribute("data-state", "done");

  // A photo reading becomes stale when a photo it read is removed.
  await form.getByTestId("ai-read").click();
  await expect(form.getByTestId("ai-results")).toBeVisible();
  await form.getByTestId("ref-photo-back-remove").click();
  await expect(form.getByTestId("ai-read-stale")).toBeVisible();
  await expect(form.locator('input[name="aiReading"]')).toHaveCount(0);

  // A slow reading whose photos were removed meanwhile never fills anything in.
  await form.getByTestId("ref-photo-back").setInputFiles(BACK);
  await expect(form.getByTestId("ref-photo-back-slot")).toHaveAttribute("data-state", "done");
  await page.getByTestId("new-manufacturer").fill("");
  await page.route("**/api/admin/extract", async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
  await form.getByTestId("ai-read").click();
  await form.getByTestId("ref-photo-back-remove").click();
  await expect(form.getByTestId("ai-read-problem")).toHaveText("The photos changed while they were being read. Read them again.");
  await expect(page.getByTestId("new-manufacturer")).toHaveValue("");
  await expect(form.getByTestId("ai-results")).toHaveCount(0);
  }
  {
  await page.goto("/admin"); // a fresh form (same-URL hash navigation would keep the old one)
  await page.goto("/admin/catalogue?add=1#add-product");
  const form = page.getByTestId("add-product-form");
  await page.getByTestId("new-product").fill(`Savedbrand Cream ${tag()} 50 ml`);
  await page.getByTestId("new-category").selectOption("cosmetics");
  await page.getByTestId("new-manufacturer").fill("Saved Maker");
  const neutral = await solidPng(page, "#7a7a7a", "pack.png", true);
  await form.getByTestId("ref-photo-front").setInputFiles(neutral);
  await form.getByTestId("ref-photo-back").setInputFiles(neutral);
  await form.locator("summary", { hasText: "Optional photos" }).click();
  await form.getByTestId("ref-photo-seal_cap").setInputFiles(neutral);
  await expect(form.getByTestId("ref-photo-seal_cap-slot")).toHaveAttribute("data-state", "done");
  await page.getByTestId("add-product-submit").click();
  await page.waitForURL(/\/admin\/variants\/[0-9a-f-]{36}/);
  const row = page.getByTestId("current-reference").getByTestId("reference-row").first();
  await expect(row.getByTestId("reference-photos").locator("figcaption")).toHaveText(["Front", "Back", "Seal / cap"]);

  await page.getByTestId("edit-product").click();
  const edit = page.getByTestId("edit-form");
  // Front and Back can only be replaced; an optional saved photo can be removed, after confirming.
  await expect(edit.getByTestId("edit-ref-photo-front-remove-saved")).toHaveCount(0);
  await expect(edit.getByTestId("photo-count")).toHaveText("3 photos added");
  await edit.getByTestId("edit-ref-photo-seal_cap-remove-saved").click();
  await expect(edit.getByTestId("edit-ref-photo-seal_cap-confirm")).toContainText("Remove the saved photo?");
  await edit.getByTestId("edit-ref-photo-seal_cap-confirm-remove").click();
  await expect(edit.getByTestId("edit-ref-photo-seal_cap-removed")).toContainText("Removed when you save");
  await expect(edit.getByTestId("photo-count")).toHaveText("2 photos added");
  await page.screenshot({ path: "test-results/screens/phase34-admin-remove-saved.png" });
  await edit.getByTestId("edit-save").click();
  await expect(page.getByTestId("flash-ok")).toContainText("Photos removed: the reference was revised");
  const revised = page.getByTestId("current-reference").getByTestId("reference-row").first();
  await expect(revised.getByTestId("reference-photos").locator("figcaption")).toHaveText(["Front", "Back"]);
  await expect(revised.getByTestId("reference-status")).toHaveText("Awaiting approval");
  }
});
