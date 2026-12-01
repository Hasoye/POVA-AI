import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./pw";
import { devOtp, enterOtp, expectNoManualBarcodeEntry, solidPng, uniq } from "./helpers";

/**
 * Server-side evidence gate on the PUBLIC verify endpoint. Photos are added through the real UI; verification
 * is then requested directly against the API (as an attacker or a stale tab would), bypassing the buttons.
 * Dev stand-in hooks (fictional): red front = product not in the catalogue · cyan front = fictional medicine ·
 * blue back = unreadable barcode · yellow back = unreadable barcode + net content contradicting the front.
 */
const PHOTO = path.join(import.meta.dirname, "fixtures", "product.jpg");
const BACK = path.join(import.meta.dirname, "fixtures", "real", "genuine-back.jpg");

async function scanId(page: Page): Promise<string> {
  const id = await page.evaluate(() => {
    const m = performance.getEntriesByType("resource").map((e) => e.name.match(/\/api\/scans\/([0-9a-f-]{36})\//)).find(Boolean);
    return m ? m[1] : null;
  });
  expect(id).toBeTruthy();
  return id as string;
}

async function add(page: Page, file: Parameters<Page["setInputFiles"]>[1], count: number) {
  await page.getByTestId("file-input").setInputFiles(file);
  await expect(page.getByTestId("view-card")).toHaveCount(count);
}

async function directVerify(page: Page, id: string, origin: string, extra: { data?: unknown; query?: string; headers?: Record<string, string> } = {}) {
  const res = await page.request.post(`/api/scans/${id}/analyze${extra.query ?? ""}`, { headers: { origin, ...(extra.headers ?? {}) }, data: extra.data });
  return { status: res.status(), body: (await res.json()) as { error?: string; required?: { missing: string[]; missingSurfaces: string[]; barcodeNeededFor: string | null; next: { title: string } | null }; status?: string; verdict?: unknown } };
}

test("rejected: exact product can't be identified without the barcode", async ({ page, baseURL }) => {
  await page.goto("/scan");
  await add(page, await solidPng(page, "#d01e1e", "front.png", true), 1);
  const blue = await solidPng(page, "#1e3fd0", "back.png", true);
  await add(page, blue, 2);
  await add(page, blue, 3);
  await expect(page.getByText(/confirm exactly which product/)).toBeVisible();
  await expect(page.getByTestId("continue-without-barcode")).toHaveCount(0);
  await expect(page.getByTestId("verify-now")).toHaveCount(0);
  await expectNoManualBarcodeEntry(page);
  const r = await directVerify(page, await scanId(page), baseURL ?? "");
  expect(r.status).toBe(409);
  expect(r.body.error).toBe("evidence_required");
  expect(r.body.required).toMatchObject({ missing: ["barcode"], barcodeNeededFor: "identification" });
  expect(r.body.required?.next?.title).toBe("One more detail needed: Barcode");
  expect(r.body.verdict).toBeUndefined();
});

test("rejected: product details conflict between photos", async ({ page, baseURL }) => {
  await page.goto("/scan");
  await add(page, PHOTO, 1);
  const yellow = await solidPng(page, "#d8d020", "back.png", true);
  await add(page, yellow, 2);
  await add(page, yellow, 3);
  await expect(page.getByText(/show different product details/)).toBeVisible();
  await expect(page.getByTestId("continue-without-barcode")).toHaveCount(0);
  const r = await directVerify(page, await scanId(page), baseURL ?? "");
  expect(r.status).toBe(409);
  expect(r.body.required).toMatchObject({ missing: ["barcode"], barcodeNeededFor: "conflict" });
});

test("rejected: mandatory category evidence missing (medicine batch/expiry)", async ({ page, baseURL }) => {
  await page.goto("/scan");
  await add(page, await solidPng(page, "#10c8c8", "front.png", true), 1);
  const blue = await solidPng(page, "#1e3fd0", "back.png", true);
  await add(page, blue, 2);
  await add(page, blue, 3);
  await expect(page.locator('[data-evidence="batch_expiry"][data-captured="false"]')).toBeAttached();
  await expect(page.getByTestId("continue-without-barcode")).toHaveCount(0);
  const r = await directVerify(page, await scanId(page), baseURL ?? "");
  expect(r.status).toBe(409);
  expect(r.body.required?.missing).toEqual(expect.arrayContaining(["barcode", "batch_expiry"]));
});

test("rejected: incomplete evidence (front only), and request data can't bypass the gate", async ({ page, baseURL }) => {
  const origin = baseURL ?? "";
  await page.goto("/scan");
  await add(page, PHOTO, 1);
  const id = await scanId(page);
  const attempts = [
    {},
    { data: { skipValidation: true, force: true, internal: true, sufficient: true, canContinueWithoutBarcode: true, mode: "without_barcode" } },
    { query: "?skipValidation=true&force=1&internal=true" },
    { headers: { "x-pova-eval-token": "f".repeat(64), "x-internal": "1", "x-force": "true" } }
  ];
  for (const a of attempts) {
    const r = await directVerify(page, id, origin, a);
    expect(r.status, JSON.stringify(a)).toBe(409);
    expect(r.body.required?.missing).toEqual(["barcode", "manufacturer"]);
    expect(r.body.required?.missingSurfaces).toEqual(["back"]);
  }
  // The internal evaluation route doesn't exist on a normal server (no server-held secret configured).
  const internal = await page.request.post(`/api/internal/eval/scans/${id}/analyze`, { headers: { origin, "x-pova-eval-token": "f".repeat(64) } });
  expect(internal.status()).toBe(404);
  // A rejected request leaves the scan capturing and produces no result.
  expect(((await (await page.request.get(`/api/scans/${id}/status`)).json()) as { status: string }).status).toBe("capturing");
  expect((await page.request.get(`/api/scans/${id}/result`)).status()).toBe(401);
  // The person can carry on adding the evidence that was asked for.
  await add(page, BACK, 2);
  await expect(page.getByTestId("verify-now")).toBeVisible();
});

test("rejected: the back was asked for but only the front was shown again (real-device regression)", async ({ page, baseURL }) => {
  const origin = baseURL ?? "";
  await page.goto("/scan");
  await add(page, PHOTO, 1);
  await expect(page.getByTestId("next-title")).toHaveText(/^Next: Back of the/);
  // The same front again, as a "back" (the old stand-in credited whatever was requested).
  await add(page, PHOTO, 2);
  const id = await scanId(page);
  let r = await directVerify(page, id, origin);
  expect(r.status).toBe(409);
  expect(r.body.required?.missingSurfaces).toEqual(["back"]);
  expect(r.body.verdict).toBeUndefined();
  await expect(page.locator('[data-surface="back"][data-captured="false"]')).toBeAttached(); // internal state (never shown)
  await expect(page.getByTestId("verify-now")).toHaveCount(0);
  // The actual back → accepted; the gate opens.
  await add(page, BACK, 3);
  await expect(page.locator('[data-surface="back"][data-captured="true"]')).toBeAttached(); // internal state (never shown)
  await expect(page.getByTestId("verify-now")).toBeVisible();
  // Removing the back photo invalidates eligibility again (server-side), with no verdict.
  await page.locator('[data-testid="view-card"][data-view="back"]').getByTestId("remove-view").click();
  await expect(page.getByTestId("view-card")).toHaveCount(2);
  r = await directVerify(page, id, origin);
  expect(r.status).toBe(409);
  expect(r.body.required?.missingSurfaces).toEqual(["back"]);
  expect(((await (await page.request.get(`/api/scans/${id}/status`)).json()) as { status: string }).status).toBe("capturing");
});

test("allowed: no-barcode scan proceeds once the barcode has had its bounded attempts (direct API and UI agree)", async ({ page, baseURL }) => {
  await page.goto("/scan");
  await add(page, PHOTO, 1);
  const blue = await solidPng(page, "#1e3fd0", "back.png", true);
  await add(page, blue, 2);
  const id = await scanId(page);
  expect((await directVerify(page, id, baseURL ?? "")).status).toBe(409); // the barcode hasn't been looked for yet
  await add(page, blue, 3);
  await add(page, blue, 4);
  expect((await directVerify(page, id, baseURL ?? "")).status).toBe(409); // still within its attempts
  await expect(page.getByTestId("verify-now")).toHaveCount(0);
  await add(page, blue, 5);
  await expect(page.getByTestId("verify-now")).toBeVisible(); // the inspection moved on by itself
  await expect(page.getByTestId("continue-without-barcode")).toHaveCount(0);
  const r = await directVerify(page, id, baseURL ?? "");
  expect(r.status).toBe(200);
  expect(r.body.status).toBe("awaiting_auth"); // verdict stays hidden until verification
  expect(r.body.verdict).toBeUndefined();
});

/** Verifies the current scan through the UI and returns the verdict shown. */
async function verdictAfterVerify(page: Page) {
  await page.getByTestId("verify-now").click();
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 30_000 });
  const email = `gate.${uniq()}@example.com`;
  await page.getByTestId("channel-email").click();
  await page.getByTestId("contact-input").fill(email);
  await page.getByTestId("username-input").fill(`gate_${uniq()}`);
  await page.getByTestId("continue").click();
  await enterOtp(page, await devOtp(page, "email", email));
  await page.waitForURL(/\/result\//, { timeout: 30_000 });
  return page.getByTestId("result-page").getAttribute("data-verdict");
}

test("insufficient evidence after a finished inspection: the product can't be identified without its barcode → never a verdict on it", async ({ page }) => {
  await page.goto("/scan");
  await add(page, await solidPng(page, "#d01e1e", "front.png", true), 1); // an unlisted product's front
  const blue = await solidPng(page, "#1e3fd0", "back.png", true);
  for (let i = 2; i <= 5; i++) await add(page, blue, i);
  await expect(page.getByTestId("verify-now")).toBeVisible();
  const verdict = await verdictAfterVerify(page);
  expect(verdict).toBe("unable_to_verify"); // inconclusive (Product not found), never genuine and never counterfeit
});

test("missing mandatory evidence after a finished inspection (medicine batch/expiry) → at most 'review', never positive, never counterfeit", async ({ page }) => {
  await page.goto("/scan");
  await add(page, await solidPng(page, "#10c8c8", "front.png", true), 1);
  const blue = await solidPng(page, "#1e3fd0", "back.png", true);
  for (let i = 2; i <= 8; i++) {
    await add(page, blue, i);
    if (await page.getByTestId("verify-now").count()) break;
  }
  await expect(page.getByTestId("verify-now")).toBeVisible();
  const verdict = await verdictAfterVerify(page);
  expect(["review_recommended", "unable_to_verify"]).toContain(verdict);
  if ((await page.getByTestId("result-page").getAttribute("data-view")) === "product-not-found") {
    await expect(page.getByTestId("not-fake-note")).toBeVisible(); // inconclusive — never a counterfeit claim
  } else {
    await expect(page.getByTestId("inspection-summary").locator('[data-detail="batch_expiry"]')).not.toHaveAttribute("data-state", "captured");
    await expect(page.getByTestId("inspection-limitations")).toBeVisible();
  }
});
