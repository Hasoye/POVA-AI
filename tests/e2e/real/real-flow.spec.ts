import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { noHorizontalOverflow, uniq } from "../helpers";
import { realOtp, scansForUsername } from "./otp";

/**
 * Real-services journey (Supabase Auth/Storage/Postgres + real vision model).
 * The AI is non-deterministic, so assertions check the PRD's hard rules rather than one exact verdict:
 * the deterministic engine decides; the AI can never produce Verified by Manufacturer; no percentages.
 */
const FIX = (f: string) => path.join(import.meta.dirname, "..", "fixtures", "real", f);
const VERDICTS = ["verified_by_manufacturer", "strong_match", "review_recommended", "major_mismatch", "unable_to_verify"];
test.setTimeout(6 * 60_000);

async function uploadUntilReady(page: Page, files: string[]) {
  for (const f of files) {
    if (await page.getByTestId("verify-now").isVisible()) break;
    await page.getByTestId("file-input").setInputFiles(FIX(f));
    await expect(page.getByText("Checking photo…")).toHaveCount(0, { timeout: 90_000 });
  }
  await expect(page.getByTestId("verify-now")).toBeVisible({ timeout: 90_000 });
}

async function verifyAndReveal(page: Page, channel: "phone" | "email") {
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 180_000 });
  if (channel === "email") await page.getByTestId("channel-email").click();
  const value = channel === "phone" ? process.env.E2E_TEST_PHONE ?? "" : `pova.e2e+${uniq()}@${process.env.E2E_EMAIL_DOMAIN ?? "example.com"}`;
  const username = `e2e_${uniq()}`;
  await page.getByTestId("contact-input").fill(value);
  await page.getByTestId("username-input").fill(username);
  await page.getByTestId("continue").click();
  await expect(page.getByRole("heading", { name: /Verify your (phone|email)/ })).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("otp-0").click();
  await page.keyboard.type(await realOtp(page, channel, channel === "phone" ? value.replace(/^0/, "+234") : value));
  await page.waitForURL(/\/result\//, { timeout: 30_000 });
  return { username };
}

async function readVerdict(page: Page) {
  const v = await page.getByTestId("result-page").getAttribute("data-verdict");
  expect(VERDICTS).toContain(v);
  expect(v).not.toBe("verified_by_manufacturer"); // no manufacturer adapter: only a manufacturer mechanism may produce it
  await expect(page.getByTestId("confidence")).toContainText(/Evidence confidence: (High|Moderate|Low)/);
  await expect(page.getByText(/\d+\s?%/)).toHaveCount(0);
  const img = page.locator('img[alt="Your photo 1"]');
  await expect(img).toBeVisible();
  expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0); // private image served to owner
  return v;
}

test("real: genuine pack → email OTP → result, then session reuse adds a second scan to the same account", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("start-scan").click();
  await uploadUntilReady(page, ["genuine-front.jpg", "genuine-back.jpg", "genuine-front.jpg", "genuine-back.jpg"]);
  await page.getByTestId("verify-now").click();
  const { username } = await verifyAndReveal(page, "email");
  const verdict = await readVerdict(page);
  expect(verdict, "a genuine pack matching the trusted reference must not be condemned").not.toBe("major_mismatch");
  const resultUrl = page.url();
  await page.screenshot({ path: "test-results/screens/real-genuine-result.png", fullPage: true });

  // Pre-auth isolation: a fresh browser can't see this result.
  const browser = page.context().browser();
  if (browser) {
    const other = await browser.newContext({ baseURL: new URL(resultUrl).origin });
    const op = await other.newPage();
    await op.goto(resultUrl);
    await expect(op.getByTestId("verdict")).toHaveCount(0);
    await other.close();
  }

  // Session persistence: second scan goes straight to its result.
  await page.goto("/scan");
  await uploadUntilReady(page, ["genuine-front.jpg", "genuine-back.jpg", "genuine-front.jpg"]);
  await page.getByTestId("verify-now").click();
  await page.waitForURL(/\/result\//, { timeout: 180_000 });
  await expect(page.getByTestId("verify-modal")).toHaveCount(0);
  await readVerdict(page);
  const owned = await scansForUsername(username);
  if (owned !== null) expect(owned).toBe(2);
});

test("real: counterfeit-looking pack is not given a Strong Match", async ({ page }) => {
  await page.goto("/scan");
  await uploadUntilReady(page, ["counterfeit-front.jpg", "counterfeit-back.jpg", "counterfeit-front.jpg", "counterfeit-back.jpg"]);
  await page.getByTestId("verify-now").click();
  await verifyAndReveal(page, process.env.E2E_TEST_PHONE ? "phone" : "email");
  const verdict = await readVerdict(page);
  expect(["review_recommended", "major_mismatch", "unable_to_verify"]).toContain(verdict);
  await noHorizontalOverflow(page);
  await page.screenshot({ path: "test-results/screens/real-counterfeit-result.png", fullPage: true });
});
