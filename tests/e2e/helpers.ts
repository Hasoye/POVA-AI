import { expect, type Page } from "@playwright/test";

export const uniq = () => Math.random().toString(36).slice(2, 8);

/** Reads the dev stand-in OTP (only available with AUTH_PROVIDER=dev outside production). */
export async function devOtp(page: Page, channel: "phone" | "email", value: string): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const res = await page.request.get(`/api/dev/otp?channel=${channel}&value=${encodeURIComponent(value)}`);
    if (res.ok()) return ((await res.json()) as { code: string }).code;
    await page.waitForTimeout(250);
  }
  throw new Error("no OTP issued");
}

export async function enterOtp(page: Page, code: string) {
  await page.getByTestId("otp-0").click();
  await page.keyboard.type(code);
}

export async function noHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, "page must not scroll horizontally").toBeLessThanOrEqual(1);
}

/** Desktop upload scan with the given photo; verifies with email if a verify modal appears. Returns the result URL. */
export async function desktopScan(page: Page, photo: string, verify?: { email: string; username: string }) {
  await page.goto("/scan");
  await uploadFrontAndBack(page, photo);
  await page.getByTestId("verify-now").click();
  if (verify) {
    await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("channel-email").click();
    await page.getByTestId("contact-input").fill(verify.email);
    await page.getByTestId("username-input").fill(verify.username);
    await page.getByTestId("continue").click();
    await enterOtp(page, await devOtp(page, "email", verify.email));
  }
  await page.waitForURL(/\/result\//, { timeout: 30_000 });
  return page.url();
}

/** Uploads a photo for the front, waits for the guidance to ask for the back, then uploads the back. */
export async function uploadFrontAndBack(page: Page, photo: string) {
  await page.getByTestId("file-input").setInputFiles(photo);
  await expect(page.locator('[data-evidence="product_identity"][data-captured="true"]')).toBeVisible();
  await page.getByTestId("file-input").setInputFiles(photo);
  await expect(page.getByTestId("verify-now")).toBeVisible();
}

/** A solid-colour PNG made in the browser (drives dev stand-in hooks: dark = poor lighting, blue back = unreadable barcode). */
export async function solidPng(page: Page, color: string, name: string, textured = false) {
  const bytes = await page.evaluate(async ([fill, tex]) => {
    const c = document.createElement("canvas"); c.width = 800; c.height = 1000;
    const x = c.getContext("2d"); if (!x) throw new Error("no canvas"); x.fillStyle = fill as string; x.fillRect(0, 0, 800, 1000);
    if (tex) { // sharp label-like detail so the photo passes the quality checks
      x.fillStyle = "#c9d4ff"; x.font = "28px sans-serif";
      for (let y = 60; y < 1000; y += 48) x.fillText("MANUFACTURED BY DEMO DAIRY LTD IKEJA", 40, y);
    }
    const b = await new Promise<Blob>((r) => c.toBlob((bb) => bb && r(bb), "image/png"));
    return Array.from(new Uint8Array(await b.arrayBuffer()));
  }, [color, textured] as const);
  return { name, mimeType: "image/png", buffer: Buffer.from(bytes) };
}

/** Locked MVP rule: nowhere may a user type a barcode number. */
export async function expectNoManualBarcodeEntry(page: Page) {
  await expect(page.locator('input[inputmode="numeric"], input[aria-label*="barcode" i], input[placeholder*="barcode" i], [data-testid="barcode-input"], [data-testid="barcode-fallback"]')).toHaveCount(0);
  await expect(page.getByText(/barcode number|type the barcode|enter (the )?barcode|digits under the barcode/i)).toHaveCount(0);
}
