import { execFileSync } from "node:child_process";
import path from "node:path";
import type { Page } from "@playwright/test";
import { desktopScan, devOtp, uniq } from "./helpers";
import { expect, test } from "./pw";

/**
 * Phase 40A: the private Cost & profitability page. Runs on the dev AI stand-in (no provider, nothing billable), so
 * costs here are ₦0 / not billable by design; cost arithmetic is covered by unit tests and the mocked-Gemini protection
 * suite. One admin sign-in only (the admin OTP send limit is 5 per 15 minutes per address across the suite). This proves access control, rendering of every section, audited assumption changes, and that a verification
 * still completes and is counted.
 */
const PHOTO = path.join(import.meta.dirname, "fixtures", "product.jpg");

/**
 * The admin sign-in OTP limit is 5 sends per address per 15 minutes, and the existing admin suites already use all five
 * for dev-admin. This spec gives back the one send it used (test database only), so the rest of the suite is unaffected.
 */
const sql = (q: string) => execFileSync("psql", [process.env.DATABASE_URL ?? "", "-Atc", q], { encoding: "utf8" }).trim();
const returnOtpSend = (email: string) => sql(`update public.rate_limits set hits = greatest(0, hits - 1) where bucket = 'admin_otp_send:${email}'`);

async function staffLogin(page: Page, email: string) {
  await page.goto("/admin/login");
  await page.getByTestId("admin-email").fill(email);
  await page.getByTestId("admin-send").click();
  await expect(page.getByText(`If ${email} is a staff account, a code has been sent.`)).toBeVisible();
  await page.getByTestId("admin-code").fill(await devOtp(page, "email", email));
  await page.getByTestId("admin-verify").click();
  await page.waitForURL(/\/admin$/);
  returnOtpSend(email);
}

test("cost analytics are private: signed-out visitors, consumers and reviewers can't reach them", async ({ page, browser }) => {
  await page.goto("/admin/costs");
  await page.waitForURL(/\/admin\/login/);
  await expect(page.getByText("Total estimated AI expenditure")).toHaveCount(0);

  const reviewer = await browser.newPage();
  await staffLogin(reviewer, "dev-reviewer@pova.test");
  await expect(reviewer.getByRole("link", { name: "Cost & profitability" })).toHaveCount(0);
  await reviewer.goto("/admin/costs");
  await reviewer.waitForURL(/\/admin\?error=admin_only/);
  await expect(reviewer.getByTestId("cost-overview")).toHaveCount(0);
  await reviewer.close();

  const consumer = await browser.newPage();
  await desktopScan(consumer, PHOTO, { email: `cost.${uniq()}@example.com`, username: `c_${uniq()}` });
  await consumer.goto("/admin/costs");
  await consumer.waitForURL(/\/admin\/login/);
  await consumer.close();
});

test("admin: Cost & profitability shows every section, counts a real verification, records assumption changes and refuses invalid ones", async ({ page, browser }) => {
  // A consumer verification completes exactly as before (and becomes an attempt on the page).
  const consumer = await browser.newPage();
  await desktopScan(consumer, PHOTO, { email: `cost2.${uniq()}@example.com`, username: `c2_${uniq()}` });
  await consumer.close();

  await staffLogin(page, "dev-admin@pova.test");
  await page.getByRole("link", { name: "Cost & profitability" }).click();
  await page.waitForURL(/\/admin\/costs$/);
  await expect(page.getByRole("heading", { level: 1, name: "Cost & profitability" })).toBeVisible();
  await expect(page.getByTestId("estimate-notice")).toContainText("not invoices");
  for (const id of ["cost-overview", "usage-breakdown", "cost-trends", "verification-outcomes", "recording-health", "pricing-fx", "sustainability", "tax-planning", "readiness"]) {
    await expect(page.getByTestId(id)).toBeVisible();
  }
  expect(Number((await page.getByTestId("kpi-attempts").locator("span").first().innerText()).replace(/,/g, ""))).toBeGreaterThan(0);
  expect(Number((await page.getByTestId("usage-consumer_frame").locator("td").nth(1).innerText()).replace(/,/g, ""))).toBeGreaterThan(0);
  // Durable reconciliation across instances: every request the guard counted has a usage record.
  await expect(page.getByTestId("recon-sessions")).toContainText("No missing records found");
  await expect(page.getByTestId("measurement-table")).toBeVisible();
  await expect(page.getByTestId("recording-warning")).toHaveCount(0);
  // The monthly plan shows the free welcome checks as an acquisition cost, separate from paid-package contribution.
  await expect(page.getByTestId("tax-table")).toContainText("Free welcome checks");
  await expect(page.getByTestId("tax-table")).toContainText("Outstanding service obligation");
  await expect(page.getByTestId("expense-basis")).toContainText("₦120,000");
  // The stand-in is never billed and never priced as Gemini.
  await expect(page.getByTestId("usage-consumer_frame").locator("td").last()).toHaveText("₦0.00");
  await expect(page.getByTestId("pricing-table")).toContainText("gemini-3.5-flash-lite");
  await expect(page.getByTestId("billed-empty")).toBeVisible();
  // Too little measured data: illustrative inputs, clearly labelled; readiness says so instead of inventing results.
  await expect(page.getByTestId("basis-illustrative")).toBeVisible();
  await expect(page.getByTestId("illustrative-volume")).toContainText("not measured data");
  await expect(page.getByTestId("readiness-avg_cost")).toHaveAttribute("data-state", "insufficient_data");
  await expect(page.getByTestId("readiness-payments")).toHaveAttribute("data-state", "needs_payments");
  await expect(page.getByTestId("break-even")).toContainText("₦68.7"); // Starter, small-company scenario, ₦25 / 75% illustrative
  await page.getByTestId("tax-standard").click();
  await page.waitForURL(/tax=standard/);
  await expect(page.getByTestId("tax-table")).toContainText("Company income tax");
  // Periods and granularity
  await page.getByTestId("cost-range-weekly").click();
  await page.waitForURL(/range=weekly/);
  await expect(page.getByTestId("cost-range-label")).toContainText("Showing");
  await page.getByTestId("granularity-week").click();
  await page.waitForURL(/g=week/);
  await expect(page.getByTestId("trend-chart")).toBeVisible();

  // An audited assumption change: new version, new rate shown, old cost records untouched (DB-tested), Activity Log entry.
  await page.getByText("Update the exchange rate and financial assumptions").click();
  const form = page.getByTestId("form-assumptions");
  await form.locator('input[name="usd_ngn"]').fill("1425");
  await form.locator('input[name="fx_source"]').fill("E2E test rate");
  await form.locator('input[name="notes"]').fill("e2e");
  await page.getByTestId("save-assumptions").click();
  await expect(page.getByTestId("flash-ok")).toContainText("1,425");
  await expect(page.getByTestId("active-rates")).toContainText("₦1,425.00 per US dollar");

  // Invalid assumptions are refused with a message and nothing changes.
  const before = await page.getByTestId("active-rates").innerText();
  await page.getByText("Update the exchange rate and financial assumptions").click();
  await page.getByTestId("form-assumptions").locator('input[name="output_vat"]').fill("90");
  await page.getByTestId("save-assumptions").click();
  await expect(page.getByTestId("flash-error")).toContainText("Invalid input");
  expect(await page.getByTestId("active-rates").innerText()).toBe(before);

  await page.goto("/admin/audit");
  await expect(page.locator("body")).toContainText("Financial assumptions version added");
});
