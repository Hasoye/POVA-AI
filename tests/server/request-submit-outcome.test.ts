import { describe, expect, it } from "vitest";
import { interpretSubmit } from "@/components/RequestVerificationForm";

/**
 * Phase 40A final remediation — the Product Not Found form shows "Thank you" ONLY for a confirmed save. Before this
 * correction ANY 2xx counted as success (and redirects were followed), so a page served by a proxy, a sign-in page or
 * any other 200 reply showed "Thank you" although no request had been saved.
 */
const res = (status: number, body: unknown, type = "application/json") =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": type } });

describe("interpretSubmit", () => {
  it("201 with ok and the new request id: saved", async () => {
    expect(await interpretSubmit(res(201, { ok: true, requestId: "8b6c0e64-0000-4000-8000-000000000001" }))).toBe("saved");
  });
  it("any other 2xx is NOT a success: HTML page, empty body, ok without id, 200 JSON", async () => {
    expect(await interpretSubmit(res(200, "<!doctype html><title>P.O.V.A</title>", "text/html"))).toBe("unconfirmed");
    expect(await interpretSubmit(res(201, "<html></html>", "text/html"))).toBe("unconfirmed");
    expect(await interpretSubmit(new Response(null, { status: 204 }))).toBe("unconfirmed");
    expect(await interpretSubmit(res(201, { ok: true }))).toBe("unconfirmed");
    expect(await interpretSubmit(res(200, { ok: true, requestId: "x" }))).toBe("unconfirmed");
  });
  it("409 is 'already saved' only when the server says already_requested", async () => {
    expect(await interpretSubmit(res(409, { error: "already_requested" }))).toBe("already");
    expect(await interpretSubmit(res(409, { error: "conflict" }))).toBe("unconfirmed");
  });
  it("redirects are not followed and never count as success", async () => {
    const r = new Response(null, { status: 302, headers: { location: "/" } });
    expect(await interpretSubmit(r)).toBe("unconfirmed");
  });
  it("failures are specific", async () => {
    expect(await interpretSubmit(null)).toBe("offline");
    expect(await interpretSubmit(res(401, { error: "verification_required" }))).toBe("expired");
    expect(await interpretSubmit(res(400, { error: "invalid_email" }))).toBe("invalid_email");
    expect(await interpretSubmit(res(400, { error: "invalid_image" }))).toBe("invalid_image");
    expect(await interpretSubmit(res(413, { error: "too_large" }))).toBe("invalid_image");
    expect(await interpretSubmit(res(429, { error: "rate_limited" }))).toBe("rate_limited");
    expect(await interpretSubmit(res(404, { error: "not_found" }))).toBe("not_found");
    expect(await interpretSubmit(res(503, { error: "storage_unavailable" }))).toBe("unavailable");
    expect(await interpretSubmit(res(500, "Internal Server Error", "text/plain"))).toBe("unconfirmed");
  });
});
