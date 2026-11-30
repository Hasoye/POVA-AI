import { describe, expect, it } from "vitest";
import { aiFailure, classifyErrorString, classifyHttp, publicAiError, retryAfter } from "@/lib/server/ai-errors";

describe("AI provider failure classification", () => {
  it("HTTP statuses map to accurate categories", () => {
    expect(classifyHttp(400)).toMatchObject({ code: "invalid_request", kind: "config", diag: "AI-400" });
    expect(classifyHttp(400, { error: { message: "responseJsonSchema is not supported for this model" } })).toMatchObject({ code: "unsupported_output", kind: "config" });
    expect(classifyHttp(401)).toMatchObject({ code: "auth_failed", kind: "config", diag: "AI-401" });
    expect(classifyHttp(403)).toMatchObject({ code: "forbidden", kind: "config", diag: "AI-403" });
    expect(classifyHttp(404)).toMatchObject({ code: "model_unavailable", kind: "config", diag: "AI-404" });
    expect(classifyHttp(429)).toMatchObject({ code: "rate_limited", kind: "rate_limit", diag: "AI-429", retryAfterMs: 60_000 });
    for (const s of [500, 502, 503, 504]) expect(classifyHttp(s)).toMatchObject({ code: "provider_unavailable", kind: "transient", diag: `AI-${s}` });
  });
  it("Retry-After: header seconds, HTTP date, or google.rpc.RetryInfo in the body", () => {
    expect(classifyHttp(429, null, "17").retryAfterMs).toBe(17_000);
    expect(retryAfter({ error: { details: [{ retryDelay: "3.5s" }] } })).toBe(3500);
    const at = new Date(Date.now() + 10_000).toUTCString();
    expect(retryAfter(null, at)).toBeGreaterThan(5000);
    expect(retryAfter(null, null)).toBeUndefined();
  });
  it("network, timeout and malformed output are distinct from configuration and from photo quality", () => {
    expect(classifyErrorString("provider_unreachable")).toMatchObject({ code: "network", kind: "transient", diag: "AI-NET" });
    expect(classifyErrorString("provider_timeout")).toMatchObject({ code: "timeout", kind: "transient" });
    expect(classifyErrorString("not_json")).toMatchObject({ code: "malformed_output", kind: "malformed" });
    expect(classifyErrorString("provider_http_404")).toMatchObject({ code: "model_unavailable" });
  });
  it("public scan errors: service problems are never reported as a photo problem", () => {
    expect(publicAiError(classifyHttp(404))).toEqual({ error: "ai_unavailable", http: 503 });
    expect(publicAiError(classifyHttp(401))).toEqual({ error: "ai_unavailable", http: 503 });
    expect(publicAiError(classifyHttp(429))).toEqual({ error: "ai_rate_limited", http: 429 });
    expect(publicAiError(classifyHttp(503))).toEqual({ error: "ai_temporarily_unavailable", http: 503 });
    expect(publicAiError(aiFailure("budget_exhausted"))).toEqual({ error: "ai_budget_exhausted", http: 429 });
    expect(publicAiError(aiFailure("busy"))).toEqual({ error: "analysis_in_progress", http: 409 });
    expect(publicAiError(aiFailure("malformed_output")).error).toBe("frame_unreadable");
    for (const s of [400, 401, 403, 404, 429, 500, 503]) expect(publicAiError(classifyHttp(s)).error).not.toBe("frame_unreadable");
  });
});
