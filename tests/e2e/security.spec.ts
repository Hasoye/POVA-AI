import path from "node:path";
import { expect, newClient, test } from "./pw";
import { desktopScan, devOtp, enterOtp, uniq, uploadFrontAndBack } from "./helpers";

const PHOTO = path.join(import.meta.dirname, "fixtures", "product.jpg");

test("verdict is never revealed before verification, nor to another user", async ({ page, browser, baseURL }) => {
  const origin = baseURL ?? "";
  await page.goto("/scan");
  await uploadFrontAndBack(page, PHOTO);
  const scanId = await page.evaluate(async () => {
    // read the scan id through the status endpoint path used by the page
    const entries = performance.getEntriesByType("resource").map((e) => e.name);
    const m = entries.map((n) => n.match(/\/api\/scans\/([0-9a-f-]{36})\//)).find(Boolean);
    return m ? m[1] : null;
  });
  expect(scanId).toBeTruthy();
  await page.getByTestId("verify-now").click();
  await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 30_000 });

  // The analyze response and the result API reveal nothing before verification.
  const pre = await page.request.get(`/api/scans/${scanId}/result`);
  expect(pre.status()).toBe(401);
  // Locked MVP rule: there is no manual barcode-entry endpoint.
  const manual = await page.request.post(`/api/scans/${scanId}/barcode`, { headers: { origin }, data: { value: "6151100000017" } });
  expect(manual.status()).toBe(404);
  // Live verification stages are neutral: no verdict, confidence or findings before verification.
  const status = (await (await page.request.get(`/api/scans/${scanId}/status`)).json()) as Record<string, unknown>;
  expect(Object.keys(status).sort()).toEqual(["stages", "status"]);
  expect(JSON.stringify(status)).not.toMatch(/match|mismatch|verdict|confidence|review_recommended|unable/i);
  await page.goto(`/result/${scanId}`);
  await expect(page.getByRole("heading", { name: "Verify to see your result" })).toBeVisible();
  await expect(page.getByTestId("verdict")).toHaveCount(0);

  // Another browser (no pre-auth cookie) can't touch the scan.
  const other = await newClient(browser, { baseURL });
  const op = await other.newPage();
  const upload = await op.request.post(`/api/scans/${scanId}/images`, { headers: { origin }, multipart: { file: { name: "a.jpg", mimeType: "image/jpeg", buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0]) } } });
  expect(upload.status()).toBe(404);
  const del = await op.request.delete(`/api/scans/${scanId}/images/00000000-0000-4000-8000-000000000000`, { headers: { origin } });
  expect(del.status()).toBe(404);

  // Another *verified* user can't read it either (RLS).
  await op.goto("/scan");
  await uploadFrontAndBack(op, PHOTO);
  await op.getByTestId("verify-now").click();
  const email = `other.${uniq()}@example.com`;
  await op.getByTestId("channel-email").click();
  await op.getByTestId("contact-input").fill(email);
  await op.getByTestId("username-input").fill(`other_${uniq()}`);
  await op.getByTestId("continue").click();
  await enterOtp(op, await devOtp(op, "email", email));
  await op.waitForURL(/\/result\//);
  expect((await op.request.get(`/api/scans/${scanId}/result`)).status()).toBe(404);
  const img = await op.request.get(`/api/scans/${scanId}/images/00000000-0000-4000-8000-000000000000`);
  expect(img.status()).toBe(404);
  await other.close();
});

test("cross-origin POSTs are rejected (CSRF)", async ({ request }) => {
  const r = await request.post("/api/scans", { headers: { origin: "https://evil.example" } });
  expect(r.status()).toBe(403);
  const o = await request.post("/api/auth/otp/send", { headers: { origin: "https://evil.example" }, data: { channel: "phone", value: "08031234567", username: "x_y_z" } });
  expect(o.status()).toBe(403);
});

test("OTP sending is rate limited per destination", async ({ request, baseURL }) => {
  const origin = baseURL ?? "";
  const value = `0809${Math.floor(1000000 + Math.random() * 8999999)}`;
  const send = () => request.post("/api/auth/otp/send", { headers: { origin }, data: { channel: "phone", value, username: "rate_test" } });
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await send()).status());
  expect(codes.slice(0, 3)).toEqual([200, 200, 200]);
  expect(codes[3]).toBe(429);
});

test("security headers are set", async ({ request }) => {
  const r = await request.get("/");
  expect(r.headers()["x-frame-options"]).toBe("DENY");
  expect(r.headers()["x-content-type-options"]).toBe("nosniff");
  expect(r.headers()["permissions-policy"]).toContain("camera=(self)");
});


test("stale session (user no longer exists) recovers as signed out: no FK error, no broken scan", async ({ page, context }) => {
  const { default: postgres } = await import("postgres");
  const sql = postgres(process.env.DATABASE_URL ?? "", { onnotice: () => undefined });
  try {
    const email = `stale.${uniq()}@example.com`;
    await desktopScan(page, PHOTO, { email, username: `stale_${uniq()}` });
    const cookie = (await context.cookies()).find((c) => c.name === "pova_dev_session");
    expect(cookie).toBeTruthy();
    const userId = cookie?.value.split(".")[0] ?? "";
    // Simulate a rebuilt local database: the signed cookie survives, the user doesn't.
    await sql`delete from auth.users where id = ${userId}`;

    await page.goto("/scan");
    await expect(page.getByTestId("upload-capture")).toBeVisible(); // not "Something went wrong"
    await expect(page.getByText(/Something went wrong|scans_user_id_fkey|foreign key/i)).toHaveCount(0);
    expect((await context.cookies()).some((c) => c.name === "pova_dev_session")).toBe(false); // stale cookie cleared
    await expect(page.getByTestId("nav-history")).toHaveCount(0); // treated as signed out
    // The normal pre-auth flow continues and gates the result behind verification again.
    await uploadFrontAndBack(page, PHOTO);
    await page.getByTestId("verify-now").click();
    await expect(page.getByTestId("verify-modal")).toBeVisible({ timeout: 30_000 });
    const [row] = await sql<{ n: number }[]>`select count(*)::int as n from public.scans where user_id = ${userId}`;
    expect(row?.n).toBe(0); // no scan was attached to the missing user
  } finally {
    await sql.end();
  }
});
