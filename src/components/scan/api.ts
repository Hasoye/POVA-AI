"use client";
import type { CaptureRequest, EvidenceItem, InspectionState, NextView, StructureConfidence, Surface, SurfaceProgress, ViewKind } from "@/lib/scan/evidence";
import type { StageState } from "@/lib/scan/stages";

export interface ScanView {
  id: string;
  view: ViewKind;
  label: string;
  usable: boolean;
  issues: string[];
  found: EvidenceItem[];
  request: CaptureRequest | null;
  /** Surfaces this photo was confirmed to show (observed, never inferred from the request). */
  surfaces: Surface[];
  /** What this photo showed, with values read from it (Phase 33). Absent in older answers / demo mode. */
  details?: { key: string; label: string; value: string | null; state: "read" | "unclear" | "partial" }[];
  /** Phase 35 (uploads): readable / partial (kept, some details unclear) / unusable — and this photo's own instruction. */
  state?: "readable" | "partial" | "unusable";
  guidance?: string | null;
}

export interface Progress {
  items: { item: EvidenceItem; label: string; captured: boolean; required: boolean }[];
  /** Physical surface coverage (server-computed): required surfaces and which are confirmed. */
  surfaces: SurfaceProgress[];
  surfacesComplete: boolean;
  structure: StructureConfidence;
  sufficient: boolean;
  nextRequest: CaptureRequest | null;
  next: NextView | null;
  canContinueWithoutBarcode: boolean;
  barcodeNeededFor: "identification" | "conflict" | null;
  images: ScanView[];
  guidance: string | null;
  offerFallbacks: boolean;
  productName: string | null;
  /** Packaging structure as observed (which optional views make sense). */
  packagingType?: string | null;
  imageCount: number;
  /**
   * The photo just sent. Received ≠ useful: usable = passed quality checks; newEvidence = the server found something
   * new in it. duplicate: the same photo as one already analysed in this scan — its analysis was reused, no AI request.
   */
  lastImage: { id: string; usable: boolean; issues: string[]; duplicate?: boolean; newEvidence?: boolean } | null;
  /** The server's autonomous inspection: the one instruction, evidence states and whether it is complete. */
  inspection: InspectionState;
  positiveAllowed: boolean;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    /** Safe diagnostic code for AI service failures (e.g. "AI-404"); never internals. */
    public diag: string | null = null,
    public retryAfterSeconds: number | null = null
  ) {
    super(code);
  }
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, credentials: "same-origin" });
  const body = (await res.json().catch(() => ({}))) as { error?: string; diag?: string; retryAfterSeconds?: number | null };
  if (!res.ok) throw new ApiError(res.status, body.error ?? "request_failed", body.diag ?? null, body.retryAfterSeconds ?? null);
  return body as T;
}

/** AI service problems (not the photo): the scanner pauses and makes no further requests until allowed. */
export const AI_SERVICE_ERRORS = new Set(["ai_unavailable", "ai_rate_limited", "ai_temporarily_unavailable", "ai_budget_exhausted"]);
export type AiServiceState = "available" | "unavailable" | "limited" | "paused";
const post = <T,>(url: string, body?: unknown) =>
  call<T>(url, { method: "POST", headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });

/** UUID v4 for idempotency keys; crypto.randomUUID only exists in secure contexts (a phone on http://LAN-IP has none). */
export function newKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const api = {
  session: () => call<{ authenticated: boolean; username?: string | null; demo?: boolean }>("/api/auth/session"),
  /**
   * Called on Start scan (or the first gallery photo) — never on page load. One key per scanning session: a repeated
   * request returns the same scan to its owner and never creates a second one.
   */
  createScan: (sessionKey: string) =>
    call<{ scanId: string; authenticated: boolean; demo?: boolean; reused?: boolean }>("/api/scans", { method: "POST", headers: { "idempotency-key": sessionKey } }),
  /** Reload restore: status, and progress while the scan is still capturing. Read-only, no AI request. */
  scanProgress: (scanId: string) => call<{ status: string; progress: Progress | null }>(`/api/scans/${scanId}/progress`),
  aiStatus: () => call<{ state: AiServiceState; diag: string | null; retryAfterSeconds: number | null }>("/api/ai/status"),
  /** One idempotency key per capture: a re-sent request can never cause a second analysis. */
  uploadImage: (scanId: string, file: Blob, source: "camera" | "gallery" | "guided", hint: string | null, replaces?: string, signal?: AbortSignal) => {
    const fd = new FormData();
    fd.set("file", file, "capture.jpg");
    fd.set("source", source);
    if (hint) fd.set("hint", hint);
    if (replaces) fd.set("replaces", replaces);
    return call<Progress>(`/api/scans/${scanId}/images`, { method: "POST", body: fd, headers: { "idempotency-key": newKey() }, signal });
  },
  /** The scanner held already-captured views for a while (nothing sent): lets the inspection move on. No AI call. */
  held: (scanId: string, signal?: AbortSignal) => call<Progress>(`/api/scans/${scanId}/held`, { method: "POST", signal }),
  /** "Can't find it?" for the barcode: the inspection moves on (never recorded as "not printed"). No AI request. */
  skip: (scanId: string, objective: "barcode") => post<Progress>(`/api/scans/${scanId}/skip`, { objective }),
  removeImage: (scanId: string, imageId: string) => call<Progress>(`/api/scans/${scanId}/images/${imageId}`, { method: "DELETE" }),
  status: (scanId: string) => call<{ status: string; stages: StageState[] | null }>(`/api/scans/${scanId}/status`),
  analyze: (scanId: string) => post<{ status: "completed" | "awaiting_auth"; stages: StageState[] }>(`/api/scans/${scanId}/analyze`),
  sendOtp: (channel: "phone" | "email", value: string, username: string) => post<{ ok: true; destination: string }>("/api/auth/otp/send", { channel, value, username }),
  verifyOtp: (channel: "phone" | "email", value: string, username: string, code: string) =>
    post<{ ok: true; scanId: string | null; needsUsername: boolean; usernameError: string | null }>("/api/auth/otp/verify", { channel, value, username, code }),
  setUsername: (username: string) => post<{ ok: true; username: string }>("/api/auth/username", { username })
};

/** Downscale + re-encode on the device before upload (smaller uploads; server re-validates everything). */
export async function toJpeg(source: CanvasImageSource, w: number, h: number, maxEdge = 1600): Promise<Blob> {
  const scale = Math.min(1, maxEdge / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode failed"))), "image/jpeg", 0.85));
}

export async function fileToJpeg(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  try {
    return await toJpeg(bitmap, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}

export const ERROR_TEXT: Record<string, string> = {
  rate_limited: "Too many attempts. Please wait a few minutes and try again.",
  invalid_phone: "Enter a valid phone number.",
  invalid_email: "Enter a valid email address.",
  invalid_username: "Usernames are 3–30 letters, numbers, dots or underscores.",
  invalid_code: "Incorrect code. Please try again",
  expired: "That code has expired. Request a new one.",
  otp_send_failed: "We couldn't send the code. Please try again.",
  invalid_upload: "That file isn't a supported image. Use a JPEG, PNG or WebP photo.",
  too_large: "That photo is too large. Use one under 10 MB.",
  too_many_images: "You've added the maximum number of photos for this scan.",
  username_taken: "That username is taken. Choose another.",
  not_found: "This scan has expired. Please start again.",
  evidence_required: "We still need more evidence before we can verify this product. Follow the next step shown.",
  // An unusable AI answer for this one photo — not a judgement on the photo's quality or on the product.
  frame_unreadable: "We couldn't analyse that photo. Please try another view.",
  ai_unavailable: "Verification service is unavailable.",
  ai_rate_limited: "Verification limit reached. Try again later.",
  ai_temporarily_unavailable: "Verification is temporarily unavailable.",
  ai_budget_exhausted: "Verification limit reached. Try again later.",
  analysis_in_progress: "Still checking the last photo.",
  // Phase 31.2: contextual, recoverable messages instead of a generic error.
  invalid_input: "Please check what you entered and try again.",
  bad_origin: "This page is out of date. Reload it and try again.",
  provider_error: "We couldn't check the code right now. Please try again in a moment.",
  bad_state: "This scan has already moved on. Continuing where it is…",
  internal_error: "Something went wrong on our side. Your photos are kept — please try again.",
  session_pending: "That scan is already starting. Please try again.",
  session_closed: "That scan has finished. Start a new scan.",
  session_changed: "You signed in or out. Start a new scan.",
  claim_failed: "You're verified, but this scan couldn't be linked to your account — it may have been started in another browser or has expired. Please scan the product again.",
  analysis_failed: "We couldn't finish checking this product. Please scan it again.",
  analysis_slow: "Checking is taking longer than usual. Please try again in a moment.",
  network: "We couldn't reach P.O.V.A. Check your connection and try again."
};
/** Never a bare "something went wrong": a network failure says so; an unknown code still offers a way forward. */
export const errorText = (e: unknown) =>
  (e instanceof ApiError ? ERROR_TEXT[e.code] : ERROR_TEXT.network) ?? "Something went wrong. Please try again.";
