import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { desktopScan, devOtp, enterOtp, uniq, uploadFrontAndBack } from "./helpers";
import { expect, test } from "./pw";

/**
 * Phase 40A final remediation — Product Not Found reliability (production showed "Thank you" while
 * public.product_verification_requests stayed empty). Every check reads the DATABASE and the private photo store
 * directly (test database / LOCAL_STORAGE_DIR only), so "Thank you" is proven to mean "saved", and a failure is proven
 * to save nothing and leave no orphaned photo. Faults are injected and always removed in `finally` (workers: 1).
 */
const UNKNOWN = path.join(import.meta.dirname, "fixtures", "unknown-product.jpg");
const PHOTO = path.join(import.meta.dirname, "fixtures", "product.jpg");
const STORE = path.join(process.cwd(), ".data", "e2e", "request-images");
const sql = (q: string) => execFileSync("psql", [process.env.DATABASE_URL ?? "", "-Atc", q], { encoding: "utf8" }).trim();
const files = () => { try { return readdirSync(STORE, { recursive: true }).filter((f) => String(f).endsWith(".jpg")).map(String); } catch { return []; } };
const scanOf = (url: string) => /\/result\/([0-9a-f-]{36})/.exec(url)?.[1] ?? "";
const rows = (scan: string) => Number(sql(`select count(*) from public.product_verification_requests where scan_id = '${scan}'`));
const photoRows = (scan: string) => Number(sql(`select count(*) from public.product_verification_request_images i join public.product_verification_requests r on r.id = i.request_id where r.scan_id = '${scan}'`));
const isPost = (r: { request(): { method(): string }; url(): string }) => r.request().method() === "POST" && /\/request$/.test(r.url());
const returnOtpSend = (email: string) => sql(`update public.rate_limits set hits = greatest(0, hits - 1) where bucket = 'admin_otp_send:${email}'`);

/** A Product Not Found result for a new account — or, with signedIn, another scan by the account already signed in. */
async function notFound(page: Page, signedIn = false, who = `pr${uniq()}`) {
  const email = `${who}@example.com`;
  const url = await desktopScan(page, UNKNOWN, signedIn ? undefined : { email, username: who });
  await expect(page.getByTestId("result-page")).toHaveAttribute("data-view", "product-not-found");
  await expect(page.getByTestId("request-form")).toBeVisible();
  return { url, scan: scanOf(url), email };
}

async function expectKeptAndFailed(page: Page, name: string, message: RegExp) {
  await expect(page.getByTestId("request-error")).toHaveText(message);
  await expect(page.getByTestId("request-done")).toHaveCount(0);
  await expect(page.getByTestId("request-product")).toHaveValue(name);
  await expect(page.getByTestId("request-submit")).toBeEnabled();
}

test("only a confirmed save shows Thank you: a proxy page, a redirect or a server error never does", async ({ page }) => {
  const { scan } = await notFound(page);
  const name = `Proxy Cream ${uniq()}`;
  await page.getByTestId("request-product").fill(name);
  const before = files().length;

  // A 200 HTML page (e.g. a CDN/firewall challenge or a different deployment answering the POST).
  await page.route(/\/api\/scans\/[^/]+\/request$/, (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>P.O.V.A</title>" }));
  await page.getByTestId("request-submit").click();
  await expectKeptAndFailed(page, name, /couldn.t confirm that your request was saved/);
  // A redirect (e.g. to a sign-in or home page): not followed, not a success.
  await page.unroute(/\/api\/scans\/[^/]+\/request$/);
  await page.route(/\/api\/scans\/[^/]+\/request$/, (r) => r.fulfill({ status: 302, headers: { location: "/" } }));
  await page.getByTestId("request-submit").click();
  await expectKeptAndFailed(page, name, /couldn.t confirm that your request was saved/);
  // A 201 without the server's confirmation body.
  await page.unroute(/\/api\/scans\/[^/]+\/request$/);
  await page.route(/\/api\/scans\/[^/]+\/request$/, (r) => r.fulfill({ status: 201, contentType: "application/json", body: "{}" }));
  await page.getByTestId("request-submit").click();
  await expectKeptAndFailed(page, name, /couldn.t confirm/);
  await page.unroute(/\/api\/scans\/[^/]+\/request$/);
  // Network interruption.
  await page.route(/\/api\/scans\/[^/]+\/request$/, (r) => r.abort("internetdisconnected"));
  await page.getByTestId("request-submit").click();
  await expectKeptAndFailed(page, name, /offline/);
  await page.unroute(/\/api\/scans\/[^/]+\/request$/);
  expect(rows(scan), "nothing reached the database").toBe(0);
  expect(files().length).toBe(before);

  // Retry with the real server: saved, with the kept scan photo.
  const sent = page.waitForResponse(isPost);
  await page.getByTestId("request-submit").click();
  const res = await sent;
  expect(res.status()).toBe(201);
  expect(await res.json()).toEqual({ ok: true, requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  await expect(page.getByTestId("request-done")).toHaveAttribute("data-state", "saved");
  expect(rows(scan)).toBe(1);
  expect(sql(`select product_name from public.product_verification_requests where scan_id = '${scan}'`)).toBe(name);
  expect(photoRows(scan)).toBe(1);
  expect(files().length).toBe(before + 1);
  await page.screenshot({ path: "test-results/screens/request-reliability-saved.png", fullPage: true });
});

test("photo storage failure: explicit error, nothing saved, no orphaned photo; the retry saves request and photos", async ({ page }) => {
  const { scan } = await notFound(page);
  const name = `Storage Cream ${uniq()}`;
  await page.getByTestId("request-product").fill(name);
  await page.getByTestId("request-file-input").setInputFiles(PHOTO); // scan photo + 1 extra
  const before = files();
  const aside = `${STORE}.aside`;
  mkdirSync(STORE, { recursive: true });
  renameSync(STORE, aside);
  writeFileSync(STORE, "not a directory"); // every write into the photo store now fails (even as root)
  try {
    const sent = page.waitForResponse(isPost);
    await page.getByTestId("request-submit").click();
    expect((await sent).status()).toBe(503);
    await expectKeptAndFailed(page, name, /couldn.t save your request just now, so nothing was sent/);
    await expect(page.getByTestId("request-files").locator("li")).toHaveCount(1); // the chosen photo is still attached
    await page.screenshot({ path: "test-results/screens/request-reliability-storage-error.png", fullPage: true });
  } finally {
    rmSync(STORE, { force: true });
    renameSync(aside, STORE);
  }
  expect(rows(scan)).toBe(0);
  expect(files()).toEqual(before);
  const sent = page.waitForResponse(isPost);
  await page.getByTestId("request-submit").click();
  expect((await sent).status()).toBe(201);
  await expect(page.getByTestId("request-done")).toBeVisible();
  expect(rows(scan)).toBe(1);
  expect(photoRows(scan)).toBe(2);
  expect(files().length).toBe(before.length + 2);
});

test("database failure after the photos are stored: rolled back, photos removed; the retry is saved once", async ({ page }) => {
  const { scan } = await notFound(page);
  const name = `Database Cream ${uniq()}`;
  await page.getByTestId("request-product").fill(name);
  const before = files();
  sql("revoke insert on public.product_verification_request_images from service_role");
  try {
    const sent = page.waitForResponse(isPost);
    await page.getByTestId("request-submit").click();
    expect((await sent).status()).toBe(503);
    await expectKeptAndFailed(page, name, /nothing was sent/);
  } finally {
    sql("grant insert on public.product_verification_request_images to service_role");
  }
  expect(rows(scan), "the request row was rolled back with its photo rows").toBe(0);
  expect(files(), "the photo stored before the failure was removed").toEqual(before);
  sql("revoke insert on public.product_verification_requests from authenticated");
  try {
    await page.getByTestId("request-submit").click();
    await expectKeptAndFailed(page, name, /nothing was sent/);
  } finally {
    sql("grant insert on public.product_verification_requests to authenticated");
  }
  expect(rows(scan)).toBe(0);
  expect(files()).toEqual(before);
  await page.getByTestId("request-submit").click();
  await expect(page.getByTestId("request-done")).toBeVisible();
  expect(rows(scan)).toBe(1);
});

test("duplicates: double click sends once; concurrent and repeated submissions save exactly one request", async ({ page }) => {
  const { scan, url } = await notFound(page);
  let posts = 0;
  page.on("request", (r) => { if (r.method() === "POST" && /\/request$/.test(r.url())) posts++; });
  // Hold the first reply so a second click lands while it is in flight.
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  await page.route(/\/api\/scans\/[^/]+\/request$/, async (r) => { await held; await r.continue(); });
  await page.getByTestId("request-submit").click();
  await page.getByTestId("request-submit").click({ force: true }).catch(() => undefined);
  await page.getByTestId("request-submit").dispatchEvent("click").catch(() => undefined);
  release();
  await expect(page.getByTestId("request-done")).toBeVisible();
  await page.unroute(/\/api\/scans\/[^/]+\/request$/);
  expect(posts).toBe(1);
  expect(rows(scan)).toBe(1);

  // Repeated (a retry after a lost reply) and concurrent submissions through the API: one row, one set of photos.
  const origin = new URL(url).origin;
  const post = () => page.request.post(`/api/scans/${scan}/request`, { headers: { origin }, multipart: { productName: "Again" } });
  const again = await post();
  expect(again.status()).toBe(409);
  expect(await again.json()).toEqual({ error: "already_requested" });
  const { scan: scan2 } = await notFound(page, true);
  const before = files().length;
  const img = { name: "p.jpg", mimeType: "image/jpeg", buffer: readFileSync(PHOTO) };
  const many = await Promise.all(Array.from({ length: 4 }, () => page.request.post(`/api/scans/${scan2}/request`, {
    headers: { origin }, multipart: { productName: "Concurrent", images: img } })));
  const statuses = many.map((r) => r.status()).sort();
  expect(statuses.filter((s) => s === 201)).toHaveLength(1);
  expect(statuses.filter((s) => s === 409)).toHaveLength(3);
  expect(rows(scan2)).toBe(1);
  expect(photoRows(scan2)).toBe(1);
  expect(files().length, "losing submissions left no photos behind").toBe(before + 1);
  await page.goto(`/result/${scan2}`);
  await expect(page.getByTestId("request-done")).toHaveAttribute("data-state", "already");
});

test("authorisation: signed out, someone else's scan and an expired sign-in never save — and the typed details survive", async ({ page, browser }) => {
  const { scan, url, email } = await notFound(page);
  const origin = new URL(url).origin;
  // Someone else (signed in) posting to this scan: not found, nothing saved.
  const other = await browser.newContext({ baseURL: origin });
  const op = await other.newPage();
  await notFound(op);
  const foreign = await op.request.post(`/api/scans/${scan}/request`, { headers: { origin }, multipart: { productName: "Not mine" } });
  expect(foreign.status()).toBe(404);
  // Signed out entirely.
  const anon = await browser.newContext({ baseURL: origin });
  const anonPost = await anon.request.post(`/api/scans/${scan}/request`, { headers: { origin }, multipart: { productName: "Anon" } });
  expect(anonPost.status()).toBe(401);
  // Cross-site: refused.
  const cross = await page.request.post(`/api/scans/${scan}/request`, { headers: { origin: "https://evil.example" }, multipart: { productName: "x" } });
  expect(cross.status()).toBe(403);
  await other.close(); await anon.close();
  expect(rows(scan)).toBe(0);

  // Sign-in expires while the form is open.
  const name = `Expired Cream ${uniq()}`;
  await page.getByTestId("request-product").fill(name);
  await page.getByTestId("request-manufacturer").fill("Expiry Labs");
  expect((await page.request.post("/api/auth/signout", { headers: { origin } })).ok()).toBe(true);
  await page.getByTestId("request-submit").click();
  await expectKeptAndFailed(page, name, /sign-in has expired/);
  expect(rows(scan)).toBe(0);
  // Sign in again (same account) and come back: the typed details are restored, then saved.
  await page.goto("/scan");
  await uploadFrontAndBack(page, PHOTO);
  await page.getByTestId("verify-now").click();
  await page.getByTestId("channel-email").click();
  await page.getByTestId("contact-input").fill(email);
  await page.getByTestId("username-input").fill(`back_${uniq()}`);
  await page.getByTestId("continue").click();
  await enterOtp(page, await devOtp(page, "email", email));
  await page.waitForURL(/\/result\//);
  await page.goto(url);
  await expect(page.getByTestId("request-product")).toHaveValue(name);
  await expect(page.getByTestId("request-manufacturer")).toHaveValue("Expiry Labs");
  await page.getByTestId("request-submit").click();
  await expect(page.getByTestId("request-done")).toBeVisible();
  expect(sql(`select product_name || '|' || manufacturer_name from public.product_verification_requests where scan_id = '${scan}'`)).toBe(`${name}|Expiry Labs`);
});

test("field combinations and photos: name only, name + manufacturer, no email, extra photos, invalid photo", async ({ page }) => {
  const { scan, url } = await notFound(page);
  const origin = new URL(url).origin;
  // Invalid photo (not an image, image extension): refused, nothing saved.
  const bad = await page.request.post(`/api/scans/${scan}/request`, { headers: { origin }, multipart: { productName: "Bad photo", images: { name: "x.jpg", mimeType: "image/jpeg", buffer: Buffer.from("not an image at all, just text") } } });
  expect(bad.status()).toBe(400);
  expect(await bad.json()).toEqual({ error: "invalid_image" });
  expect(rows(scan)).toBe(0);

  // Name only through the form (scan photo removed, manufacturer cleared).
  await page.getByTestId("request-scan-photo-remove").click();
  await page.getByTestId("request-product").fill("Name Only Cream");
  await page.getByTestId("request-manufacturer").fill("");
  await page.getByTestId("request-submit").click();
  await expect(page.getByTestId("request-done")).toBeVisible();
  expect(sql(`select product_name || '|' || coalesce(manufacturer_name, chr(8709)) || '|' || coalesce(notify_email, chr(8709)) from public.product_verification_requests where scan_id = '${scan}'`))
    .toMatch(/^Name Only Cream\|∅\|.+@example\.com$/);
  expect(photoRows(scan)).toBe(0);

  // Name + manufacturer + two extra photos + the scan photo; and the API without an email (email is optional there).
  const second = await notFound(page, true);
  await page.getByTestId("request-product").fill("Full Cream");
  await page.getByTestId("request-manufacturer").fill("Full Labs");
  await page.getByTestId("request-file-input").setInputFiles([PHOTO, UNKNOWN]);
  await page.getByTestId("request-submit").click();
  await expect(page.getByTestId("request-done")).toBeVisible();
  expect(photoRows(second.scan)).toBe(3);
  const third = await notFound(page, true);
  const noEmail = await page.request.post(`/api/scans/${third.scan}/request`, { headers: { origin }, multipart: { productName: "No Email Cream" } });
  expect(noEmail.status()).toBe(201);
  expect(sql(`select coalesce(notify_email, 'none') from public.product_verification_requests where scan_id = '${third.scan}'`)).toBe("none");
});

test("staff see submitted requests in Product Requests with demand counts; requests persist across reload and sign-in", async ({ page, browser }) => {
  const product = `E2E Demand Balm ${uniq()}`;
  const first = await notFound(page);
  await page.getByTestId("request-product").fill(product);
  await page.getByTestId("request-submit").click();
  await expect(page.getByTestId("request-done")).toBeVisible();
  const other = await browser.newContext({ baseURL: new URL(first.url).origin });
  const op = await other.newPage();
  await notFound(op);
  await op.getByTestId("request-product").fill(`  ${product.toUpperCase()} `); // same product, different spelling
  await op.getByTestId("request-submit").click();
  await expect(op.getByTestId("request-done")).toBeVisible();
  await other.close();

  // Persistence: reload, sign out, sign back in — still recorded (state comes from the database).
  await page.reload();
  await expect(page.getByTestId("request-done")).toHaveAttribute("data-state", "already");
  await expect(page.getByTestId("request-already")).toBeVisible();
  expect((await page.request.post("/api/auth/signout", { headers: { origin: new URL(first.url).origin } })).ok()).toBe(true);
  await page.goto(first.url);
  await expect(page.getByTestId("request-form")).toHaveCount(0);

  // Staff (reviewer) view: one group, two requests.
  const staff = "dev-reviewer@pova.test";
  await page.goto("/admin/login");
  await page.getByTestId("admin-email").fill(staff);
  await page.getByTestId("admin-send").click();
  await expect(page.getByText(`If ${staff} is a staff account, a code has been sent.`)).toBeVisible();
  await page.getByTestId("admin-code").fill(await devOtp(page, "email", staff));
  await page.getByTestId("admin-verify").click();
  await page.waitForURL(/\/admin(\/|$)/);
  returnOtpSend(staff);
  await page.goto("/admin/requests");
  const group = page.getByTestId("request-group").filter({ hasText: new RegExp(product, "i") });
  await expect(group).toHaveCount(1);
  await expect(group).toContainText("2 requests");
  await page.screenshot({ path: "test-results/screens/request-reliability-admin-group.png", fullPage: true });
  // Notification emails are not shown on the list (protected); they stay in the database for staff follow-up.
  await expect(page.getByText(/@example\.com/)).toHaveCount(0);
});

// ---------------------------------------------------------------- release candidate: ambiguous commit, orphan cleanup
const cleanup = (...args: string[]) => JSON.parse(execFileSync("node", ["scripts/cleanup-request-photos.ts", ...args], {
  encoding: "utf8", env: { ...process.env, STORAGE_PROVIDER: "local", LOCAL_STORAGE_DIR: path.join(process.cwd(), ".data", "e2e"), APP_ENV: "test" }
})) as { orphaned: number; deleted: number; keptCommitted: number; tooRecent: number; sample: string[]; apply: boolean };

test("connection lost mid-save: 'couldn't confirm' (never success or failure), photos kept; the retry saves; cleanup identifies true orphans and blocks deletion", async ({ page }) => {
  const { scan } = await notFound(page);
  await page.getByTestId("request-product").fill("Ambiguous Cream");
  await page.getByTestId("request-file-input").setInputFiles(PHOTO);
  const before = new Set(files());
  // The database connection dies inside the transaction (after the photos were stored): the server can't know at once.
  sql(`create or replace function public.e2e_drop_connection() returns trigger language plpgsql security definer as $$
       begin perform pg_terminate_backend(pg_backend_pid()); return new; end $$;
       create trigger e2e_drop_connection before insert on public.product_verification_request_images for each row execute function public.e2e_drop_connection();`);
  try {
    const sent = page.waitForResponse(isPost);
    await page.getByTestId("request-submit").click();
    const res = await sent;
    expect(res.status()).toBe(503);
    expect(await res.json()).toEqual({ error: "outcome_unknown" });
    await expectKeptAndFailed(page, "Ambiguous Cream", /couldn.t confirm whether your request was saved/);
  } finally {
    sql("drop trigger if exists e2e_drop_connection on public.product_verification_request_images; drop function if exists public.e2e_drop_connection();");
  }
  expect(rows(scan), "the transaction did not commit").toBe(0);
  const kept = files().filter((f) => !before.has(f));
  expect(kept.length, "photos are NOT deleted while the outcome is unknown").toBe(2);
  // Retry: saved (a new request), with its own photos.
  const again = page.waitForResponse(isPost);
  await page.getByTestId("request-submit").click();
  expect((await again).status()).toBe(201);
  await expect(page.getByTestId("request-done")).toHaveAttribute("data-state", "saved");
  expect(rows(scan)).toBe(1);
  expect(photoRows(scan)).toBe(2);
  const requestId = sql(`select id from public.product_verification_requests where scan_id = '${scan}'`);
  // Cleanup: within the grace period nothing is touched; once older than 24 h only the unsaved attempt's photos go.
  expect(cleanup().sample.filter((p) => kept.includes(p.split("/").join(path.sep)))).toHaveLength(0);
  const old = new Date(Date.now() - 30 * 3_600_000);
  for (const f of files().filter((x) => x.startsWith(requestId) || kept.includes(x))) utimesSync(path.join(STORE, f), old, old);
  const dry = cleanup();
  expect(dry.apply).toBe(false);
  expect(dry.sample.map((x) => x.split("/").join(path.sep)).sort()).toEqual(expect.arrayContaining(kept.sort()));
  expect(dry.sample.some((x) => x.startsWith(requestId)), "the saved request's photos are never candidates").toBe(false);
  expect(files().filter((f) => kept.includes(f)), "dry run deleted nothing").toHaveLength(2);
  expect(dry.deleted).toBe(0);

  const auditCount = () => Number(sql("select count(*) from public.security_events where kind in ('request_photo_cleanup', 'request_photo_cleanup_dry_run')"));
  const beforeBlocked = auditCount();

  expect(() => cleanup("--apply")).toThrow(/Destructive cleanup temporarily disabled/);

  expect(files().filter((f) => kept.includes(f)), "blocked cleanup preserves orphans").toHaveLength(2);
  expect(files().filter((f) => f.startsWith(requestId)), "saved request photos remain").toHaveLength(2);
  expect(photoRows(scan)).toBe(2);
  expect(auditCount()).toBe(beforeBlocked);

  const audit = sql("select details::text from public.security_events where kind = 'request_photo_cleanup_dry_run' order by id desc limit 1");
  expect(JSON.parse(audit)).toMatchObject({ apply: false, deleted: 0 });
  expect(audit).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
});

test("a kept scan photo that is no longer available is never implied as sent: explicit message, photo removed, then saved without it", async ({ page }) => {
  const { scan } = await notFound(page);
  await page.getByTestId("request-product").fill("Purged Photo Cream");
  await expect(page.getByTestId("request-scan-photo")).toBeVisible();
  sql(`update public.scan_images set purged_at = now() where scan_id = '${scan}'`); // e.g. removed by the retention job
  const before = files().length;
  const sent = page.waitForResponse(isPost);
  await page.getByTestId("request-submit").click();
  expect((await sent).status()).toBe(422);
  await expect(page.getByTestId("request-images-error")).toHaveText(/photo from your scan is no longer available, so your request wasn.t sent/);
  await expect(page.getByTestId("request-scan-photo")).toHaveCount(0);
  await expect(page.getByTestId("request-done")).toHaveCount(0);
  expect(rows(scan)).toBe(0);
  expect(files().length).toBe(before);
  await page.getByTestId("request-submit").click(); // the person explicitly continues without it
  await expect(page.getByTestId("request-done")).toHaveAttribute("data-state", "saved");
  expect(rows(scan)).toBe(1);
  expect(photoRows(scan)).toBe(0);
});

test("browser drafts: no email, opaque per-account key, never shown to another account in the same tab", async ({ page }) => {
  const a = await notFound(page);
  await page.getByTestId("request-product").fill("Draft Cream A");
  await page.getByTestId("request-manufacturer").fill("Draft Labs");
  await page.getByTestId("request-email").fill("changed.address@example.com");
  const stored = await page.evaluate(() => Object.fromEntries(Object.keys(sessionStorage).map((k) => [k, sessionStorage.getItem(k)])));
  const keys = Object.keys(stored).filter((k) => k.startsWith("pova:request-draft"));
  expect(keys).toHaveLength(1);
  expect(JSON.stringify(stored)).not.toMatch(/@/);
  const userA = sql(`select user_id from public.scans where id = '${a.scan}'`);
  expect(keys[0]).not.toContain(userA);
  // Another account signs in in the SAME tab and opens its own Product Not Found result.
  expect((await page.request.post("/api/auth/signout", { headers: { origin: new URL(a.url).origin } })).ok()).toBe(true);
  await notFound(page);
  const after = await page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith("pova:request-draft")));
  expect(after, "the previous account's draft was deleted, not shown").toHaveLength(0);
  await expect(page.getByTestId("request-product")).not.toHaveValue("Draft Cream A");
});
