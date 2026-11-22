import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./pw";
import { expectNoManualBarcodeEntry, solidPng } from "./helpers";

/**
 * Server-side evidence gate on the PUBLIC verify endpoint. Photos are added through the real UI; verification
 * is then requested directly against the API (as an attacker or a stale tab would), bypassing the buttons.
 * Dev stand-in hooks (fictional): red front = product not in the catalogue · cyan front = fictional medicine ·
 * blue back = unreadable barcode · yellow back = unreadable barcode + net content contradicting the front.
 */
const PHOTO = path.join(import.meta.dirname, "fixtures", "product.jpg");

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
  return { status: res.status(), body: (await res.json()) as { error?: string; required?: { missing: string[]; barcodeNeededFor: string | null; next: { title: string } | null }; status?: string; verdict?: unknown } };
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
  await expect(page.locator('[data-evidence="batch_expiry"][data-captured="false"]')).toBeVisible();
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
  }
  // The internal evaluation route doesn't exist on a normal server (no server-held secret configured).
  const internal = await page.request.post(`/api/internal/eval/scans/${id}/analyze`, { headers: { origin, "x-pova-eval-token": "f".repeat(64) } });
  expect(internal.status()).toBe(404);
  // A rejected request leaves the scan capturing and produces no result.
  expect(((await (await page.request.get(`/api/scans/${id}/status`)).json()) as { status: string }).status).toBe("capturing");
  expect((await page.request.get(`/api/scans/${id}/result`)).status()).toBe(401);
  // The person can carry on adding the evidence that was asked for.
  await add(page, PHOTO, 2);
  await expect(page.getByTestId("verify-now")).toBeVisible();
});

test("allowed: eligible no-barcode scan may proceed (direct API and UI agree)", async ({ page, baseURL }) => {
  await page.goto("/scan");
  await add(page, PHOTO, 1);
  const blue = await solidPng(page, "#1e3fd0", "back.png", true);
  await add(page, blue, 2);
  const id = await scanId(page);
  expect((await directVerify(page, id, baseURL ?? "")).status).toBe(409); // one failed barcode photo: not yet
  await add(page, blue, 3);
  await expect(page.getByTestId("continue-without-barcode")).toBeVisible();
  const r = await directVerify(page, id, baseURL ?? "");
  expect(r.status).toBe(200);
  expect(r.body.status).toBe("awaiting_auth"); // verdict stays hidden until verification
  expect(r.body.verdict).toBeUndefined();
});
