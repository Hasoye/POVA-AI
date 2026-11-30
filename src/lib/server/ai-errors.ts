/**
 * One vocabulary for AI provider failures, shared by the adapters, the usage guard, the API routes and (through the
 * public `error` / `diag` codes) the scanner. Pure: no I/O, safe to unit test.
 *
 * kind decides what happens next:
 *  - config      the provider/model/key/request is wrong (400/401/403/404, unsupported output). Retrying can't help:
 *                no automatic retries, no further requests until the configuration changes.
 *  - rate_limit  the provider's quota/rate limit (429). Never retried immediately; wait for Retry-After.
 *  - transient   5xx, network, timeout. At most one controlled retry (budgeted), then a cool-down.
 *  - malformed   the model answered, but not in the required structure. Fails safe (never evidence, never a verdict).
 *  - budget      P.O.V.A's own request budget is used up (no request was sent).
 *  - busy        another analysis for the same scan is already running (no request was sent).
 */
export type AiErrorCode =
  | "invalid_request" | "auth_failed" | "forbidden" | "model_unavailable" | "unsupported_output"
  | "rate_limited" | "provider_unavailable" | "network" | "timeout"
  | "malformed_output" | "blocked"
  | "budget_exhausted" | "circuit_open" | "busy";
export type AiErrorKind = "config" | "rate_limit" | "transient" | "malformed" | "budget" | "busy";

export interface AiFailure {
  ok: false;
  code: AiErrorCode;
  kind: AiErrorKind;
  /** Safe diagnostic code for troubleshooting (shown to people as e.g. "Code AI-404"); never internals or secrets. */
  diag: string;
  /** Provider's HTTP status, when there was one. */
  status?: number;
  /** When the provider (or our cool-down) says to try again. */
  retryAfterMs?: number;
}

const KIND: Record<AiErrorCode, AiErrorKind> = {
  invalid_request: "config", auth_failed: "config", forbidden: "config", model_unavailable: "config", unsupported_output: "config",
  rate_limited: "rate_limit",
  provider_unavailable: "transient", network: "transient", timeout: "transient", circuit_open: "transient",
  malformed_output: "malformed", blocked: "malformed",
  budget_exhausted: "budget", busy: "busy"
};

export function aiFailure(code: AiErrorCode, extra: { status?: number; retryAfterMs?: number; diag?: string } = {}): AiFailure {
  const diag = extra.diag ?? (extra.status ? `AI-${extra.status}` : DEFAULT_DIAG[code]);
  return { ok: false, code, kind: KIND[code], diag, ...(extra.status ? { status: extra.status } : {}), ...(extra.retryAfterMs ? { retryAfterMs: extra.retryAfterMs } : {}) };
}
const DEFAULT_DIAG: Record<AiErrorCode, string> = {
  invalid_request: "AI-400", auth_failed: "AI-401", forbidden: "AI-403", model_unavailable: "AI-404", unsupported_output: "AI-SCHEMA",
  rate_limited: "AI-429", provider_unavailable: "AI-5XX", network: "AI-NET", timeout: "AI-TIMEOUT",
  malformed_output: "AI-OUTPUT", blocked: "AI-BLOCKED", budget_exhausted: "AI-BUDGET", circuit_open: "AI-PAUSED", busy: "AI-BUSY"
};

/**
 * Classifies a provider HTTP error. A 400 that complains about the response schema / structured output is
 * "unsupported_output" (the model can't do what we need), otherwise "invalid_request". Never reads secrets.
 */
export function classifyHttp(status: number, body?: unknown, retryAfterHeader?: string | null): AiFailure {
  const message = String((body as { error?: { message?: unknown } } | null)?.error?.message ?? "").toLowerCase();
  const retryAfterMs = retryAfter(body, retryAfterHeader);
  if (status === 400) return aiFailure(/response_?json_?schema|response_?schema|response_?mime|structured/.test(message) ? "unsupported_output" : "invalid_request", { status });
  if (status === 401) return aiFailure("auth_failed", { status });
  if (status === 403) return aiFailure("forbidden", { status });
  if (status === 404) return aiFailure("model_unavailable", { status });
  if (status === 429) return aiFailure("rate_limited", { status, retryAfterMs: retryAfterMs ?? 60_000 });
  if (status >= 500) return aiFailure("provider_unavailable", { status, retryAfterMs });
  return aiFailure("invalid_request", { status });
}

/** Retry-After header (seconds or HTTP date) or google.rpc.RetryInfo ("retryDelay": "17s") in the body. */
export function retryAfter(body: unknown, header?: string | null): number | undefined {
  if (header) {
    const s = Number(header);
    if (Number.isFinite(s) && s >= 0) return Math.min(s * 1000, 24 * 3600_000);
    const at = Date.parse(header);
    if (Number.isFinite(at)) return Math.max(0, Math.min(at - Date.now(), 24 * 3600_000));
  }
  const details = (body as { error?: { details?: { retryDelay?: string }[] } } | null)?.error?.details ?? [];
  const d = details.find((x) => typeof x?.retryDelay === "string")?.retryDelay;
  const s = d ? Number.parseFloat(d) : NaN;
  return Number.isFinite(s) ? Math.min(Math.ceil(s * 1000), 24 * 3600_000) : undefined;
}

/** Legacy adapter error strings (stored in ai_analysis_runs, used by older adapters) → a classified failure. */
export function classifyErrorString(error: string): AiFailure {
  const http = /^provider_http_(\d{3})$/.exec(error);
  if (http) return classifyHttp(Number(http[1]));
  if (error === "provider_timeout") return aiFailure("timeout");
  if (error === "provider_unreachable") return aiFailure("network");
  if (error === "provider_blocked") return aiFailure("blocked");
  return aiFailure("malformed_output"); // not_json, no_output*, no_tool_call, schema failures
}

/** Public scan API error for an AI failure (what the scanner shows is decided by these codes, not by HTTP status). */
export type PublicAiError = "ai_unavailable" | "ai_rate_limited" | "ai_temporarily_unavailable" | "ai_budget_exhausted" | "analysis_in_progress" | "frame_unreadable";
export function publicAiError(f: AiFailure): { error: PublicAiError; http: number } {
  switch (f.kind) {
    case "config": return { error: "ai_unavailable", http: 503 };
    case "rate_limit": return { error: "ai_rate_limited", http: 429 };
    case "budget": return { error: "ai_budget_exhausted", http: 429 };
    case "busy": return { error: "analysis_in_progress", http: 409 };
    case "malformed": return { error: "frame_unreadable", http: 503 };
    default: return { error: "ai_temporarily_unavailable", http: 503 };
  }
}
