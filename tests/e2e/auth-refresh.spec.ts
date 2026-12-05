import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { enterOtp, uniq, uploadFrontAndBack } from "./helpers";

/**
 * BUG-02 — Supabase session refresh (scripts/e2e-auth-refresh.sh: the production build with AUTH_PROVIDER=supabase
 * against the LOCAL fake Supabase Auth in tests/support/fake-gotrue.ts). Login tokens are issued with a 95-second
 * lifetime: @supabase/supabase-js treats a token within 90 s of expiry as expired, so after a few seconds every
 * request must refresh. Refresh tokens rotate and are single-use (10-second reuse interval, as Supabase).
 */
const AUTH = process.env.FAKE_GOTRUE ?? "http://127.0.0.1:54329";
const LOG = process.env.AUTH_SERVER_LOG ?? "/tmp/pova-e2e-auth-server.log";
const UNKNOWN = path.join(import.meta.dirname, "fixtures", "unknown-product.jpg");
type Stats = { refreshCalls: number; refreshOk: number; refreshReuseWithinInterval: number; refreshRejected: number };
const stats = async (): Promise<Stats> => (await (await fetch(`${AUTH}/__stats`)).json()) as Stats;
const configure = (c: Record<string, number>) => fetch(`${AUTH}/__config`, { method: "POST", body: JSON.stringify(c) });
const otp = async (email: string) => {
  for (let i = 0; i < 20; i++) {
    const r = await fetch(`${AUTH}/__otp?email=${encodeURIComponent(email)}`);
    if (r.ok) return ((await r.json()) as { code: string }).code;
    await new Promise((x) => setTimeout(x, 250));
  }
  throw new Error("no OTP");
};
const sbCookies = async (ctx: BrowserContext) => (await ctx.cookies()).filter((c) => /^sb-[^.]+-auth-token(\.\d+)?$/.test(c.name));
const sessionOf = async (ctx: BrowserContext) => {
  const raw = (await sbCookies(ctx)).sort((a, b) => a.name.localeCompare(b.name)).map((c) => c.value).join("");
  return raw ? (JSON.parse(Buffer.from(raw.replace(/^base64-/, ""), "base64url").toString()) as { access_token: string; refresh_token: string; expires_at: number }) : null;
};
const serverLog = () => { try { return readFileSync(LOG, "utf8"); } catch { return ""; } };
/** Waits until the 95-second login token is inside supabase-js's 90-second expiry margin. */
const untilExpiring = (page: Page) => page.waitForTimeout(6_500);

async function staffLogin(page: Page, email: string, ttl = { loginTtl: 95, refreshTtl: 3600 }) {
  await configure(ttl);
  await page.goto("/admin/login");
  await page.getByTestId("admin-email").fill(email);
  await page.getByTestId("admin-send").click();
  await page.getByTestId("admin-code").fill(await otp(email));
  await page.getByTestId("admin-verify").click();
  await page.waitForURL((u) => u.pathname === "/admin");
  await expect(page.getByRole("heading").first()).toBeVisible();
}

test.beforeEach(async () => { await configure({ loginTtl: 3600, refreshTtl: 3600, reuseIntervalMs: 10_000 }); });

test("admin: an expired access token is refreshed before the page renders, persisted once, and the page loads", async ({ page, context }) => {
  await staffLogin(page, "dev-admin@pova.test");
  const before = await sessionOf(context);
  expect(before?.refresh_token).toBeTruthy();
  const logStart = serverLog().length;
  await untilExpiring(page);
  const s0 = await stats();
  const res = await page.goto("/admin/requests");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: /Product requests/i })).toBeVisible();
  expect(res?.headers()["cache-control"]).toMatch(/private/);
  expect(res?.headers()["cache-control"]).toMatch(/no-store/);
  const s1 = await stats();
  expect(s1.refreshOk - s0.refreshOk, "exactly one refresh").toBe(1);
  expect(s1.refreshRejected - s0.refreshRejected).toBe(0);
  const after = await sessionOf(context);
  expect(after?.refresh_token, "the browser stored the NEW refresh token").not.toBe(before?.refresh_token);
  expect(after?.expires_at).toBeGreaterThan((before?.expires_at ?? 0) + 1000);
  // Later requests use the stored token: no further refresh, nothing rejected.
  for (const p of ["/admin/requests", "/admin", "/admin/costs"]) expect((await page.goto(p))?.status()).toBe(200);
  const s2 = await stats();
  expect(s2.refreshCalls - s1.refreshCalls).toBe(0);
  const log = serverLog().slice(logStart);
  expect(log).not.toMatch(/Cookies can only be modified/);
  expect(log).not.toMatch(/session cookies not written during render/);
  expect(log).not.toMatch(/unhandledRejection|Unhandled/i);
  // No token appears in the page or the server log.
  const html = await page.content();
  for (const t of [before?.refresh_token, before?.access_token, after?.refresh_token, after?.access_token]) {
    expect(html.includes(String(t))).toBe(false);
    expect(serverLog().includes(String(t))).toBe(false);
  }
  // Secure cookie attributes preserved (httpOnly is not used by @supabase/ssr by design; SameSite=Lax, path /).
  for (const c of await sbCookies(context)) { expect(c.sameSite).toBe("Lax"); expect(c.path).toBe("/"); }
});

test("reviewer: refresh works and authorisation is unchanged (staff pages yes, admin-only pages no)", async ({ page }) => {
  await staffLogin(page, "dev-reviewer@pova.test");
  await untilExpiring(page);
  const s0 = await stats();
  expect((await page.goto("/admin/requests"))?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: /Product requests/i })).toBeVisible();
  expect((await stats()).refreshOk - s0.refreshOk).toBe(1);
  await page.goto("/admin/costs");
  await expect(page).toHaveURL(/\/admin\?error=admin_only/);
});

test("consumer: refresh keeps the signed-in result page (scan ownership) and API calls work after expiry", async ({ page }) => {
  await configure({ loginTtl: 95, refreshTtl: 3600 });
  const email = `refresh.${uniq()}@example.com`;
  await page.goto("/scan");
  await uploadFrontAndBack(page, UNKNOWN);
  await page.getByTestId("verify-now").click();
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("channel-email").click();
  await page.getByTestId("contact-input").fill(email);
  await page.getByTestId("username-input").fill(`rf_${uniq()}`);
  await page.getByTestId("continue").click();
  await enterOtp(page, await otp(email));
  await page.waitForURL(/\/result\//, { timeout: 30_000 });
  const url = page.url();
  await untilExpiring(page);
  const s0 = await stats();
  expect((await page.goto(url))?.status()).toBe(200);
  await expect(page.getByTestId("result-page")).toHaveAttribute("data-view", "product-not-found");
  expect((await stats()).refreshOk - s0.refreshOk).toBe(1);
  // An API route (refreshes itself; cookies may be written there) still sees the session.
  const session = await page.request.get("/api/auth/session");
  expect(await session.json()).toMatchObject({ authenticated: true });
  // A request through the API (the Product Not Found form) after refresh.
  await page.getByTestId("request-product").fill("Refresh Cream");
  await page.getByTestId("request-submit").click();
  await expect(page.getByTestId("request-done")).toHaveAttribute("data-state", "saved");
});

test("an expired token whose refresh token is invalid signs out cleanly: one redirect to login, no loop, cookies cleared", async ({ page, context }) => {
  // 3-second tokens: after 4 s the access token is really expired (not just inside the refresh margin).
  await staffLogin(page, "dev-admin@pova.test", { loginTtl: 3, refreshTtl: 3 });
  await fetch(`${AUTH}/__revoke-all`, { method: "POST" });
  await page.waitForTimeout(4_000);
  const hops: string[] = [];
  page.on("response", (r) => { if (r.request().isNavigationRequest()) hops.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  await page.goto("/admin/requests");
  await expect(page).toHaveURL(/\/admin\/login$/);
  await expect(page.getByTestId("admin-email")).toBeVisible();
  expect(hops.filter((h) => h.includes("/admin/login")).length, hops.join(", ")).toBeLessThanOrEqual(2);
  // Cleared: no session cookie with a value remains (the browser may keep an emptied cookie until the tab closes).
  expect((await sbCookies(context)).filter((c) => c.value !== ""), "session cookies cleared").toHaveLength(0);
  expect(serverLog()).not.toMatch(/Cookies can only be modified/);
});

test("concurrent requests with the same expiring token: both succeed (reuse interval), one rotation", async ({ page, context }) => {
  await staffLogin(page, "dev-admin@pova.test");
  await untilExpiring(page);
  const s0 = await stats();
  const second = await context.newPage();
  const [a, b] = await Promise.all([page.goto("/admin/requests"), second.goto("/admin")]);
  expect(a?.status()).toBe(200);
  expect(b?.status()).toBe(200);
  const s1 = await stats();
  expect(s1.refreshOk - s0.refreshOk).toBe(1);
  expect(s1.refreshRejected - s0.refreshRejected).toBe(0);
  expect((await page.goto("/admin/requests"))?.status()).toBe(200);
});

test("no cross-account leakage: separate browsers keep separate sessions; responses are private", async ({ browser }) => {
  const adminCtx = await browser.newContext();
  const reviewerCtx = await browser.newContext();
  const a = await adminCtx.newPage();
  const r = await reviewerCtx.newPage();
  await staffLogin(a, "dev-admin@pova.test");
  await staffLogin(r, "dev-reviewer@pova.test");
  await untilExpiring(a);
  const [ra, rr] = await Promise.all([a.goto("/admin/costs"), r.goto("/admin/costs")]);
  expect(ra?.status()).toBe(200);
  await expect(a.getByRole("heading", { name: /Cost & profitability/i })).toBeVisible();
  await expect(r).toHaveURL(/admin_only/); // the reviewer never sees the admin page, even when both refresh at once
  expect(ra?.headers()["cache-control"]).toMatch(/private/);
  expect(rr?.headers()["cache-control"] ?? "private").toMatch(/private|no-store/);
  const sa = await sessionOf(adminCtx), sr = await sessionOf(reviewerCtx);
  expect(sa?.refresh_token).not.toBe(sr?.refresh_token);
  await adminCtx.close(); await reviewerCtx.close();
});

test("sign-out still works and the anonymous pages are untouched by the proxy", async ({ page, context }) => {
  await staffLogin(page, "dev-admin@pova.test");
  const res = await page.request.post("/api/auth/signout", { headers: { origin: new URL(page.url()).origin } });
  expect(res.ok()).toBe(true);
  expect(await sbCookies(context)).toHaveLength(0);
  const home = await page.goto("/");
  expect(home?.status()).toBe(200);
  await page.goto("/admin/requests");
  await expect(page).toHaveURL(/\/admin\/login$/);
});
