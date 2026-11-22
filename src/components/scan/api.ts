"use client";
import type { CaptureRequest, EvidenceItem, NextView, ViewKind } from "@/lib/scan/evidence";
import type { StageState } from "@/lib/scan/stages";

export interface ScanView {
  id: string;
  view: ViewKind;
  label: string;
  usable: boolean;
  issues: string[];
  found: EvidenceItem[];
  request: CaptureRequest | null;
}

export interface Progress {
  items: { item: EvidenceItem; label: string; captured: boolean; required: boolean }[];
  sufficient: boolean;
  nextRequest: CaptureRequest | null;
  next: NextView | null;
  canContinueWithoutBarcode: boolean;
  barcodeNeededFor: "identification" | "conflict" | null;
  images: ScanView[];
  guidance: string | null;
  offerFallbacks: boolean;
  productName: string | null;
  imageCount: number;
  lastImage: { id: string; usable: boolean; issues: string[] } | null;
}

export class ApiError extends Error {
  constructor(public status: number, public code: string) {
    super(code);
  }
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, credentials: "same-origin" });
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(res.status, body.error ?? "request_failed");
  return body as T;
}
const post = <T,>(url: string, body?: unknown) =>
  call<T>(url, { method: "POST", headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });

export const api = {
  session: () => call<{ authenticated: boolean; username?: string | null }>("/api/auth/session"),
  createScan: () => post<{ scanId: string; authenticated: boolean; demo?: boolean }>("/api/scans"),
  uploadImage: (scanId: string, file: Blob, source: "camera" | "gallery" | "guided", hint: string | null, replaces?: string) => {
    const fd = new FormData();
    fd.set("file", file, "capture.jpg");
    fd.set("source", source);
    if (hint) fd.set("hint", hint);
    if (replaces) fd.set("replaces", replaces);
    return call<Progress>(`/api/scans/${scanId}/images`, { method: "POST", body: fd });
  },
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
  evidence_required: "We still need more evidence before we can verify this product. Follow the next step shown."
};
export const errorText = (e: unknown) => (e instanceof ApiError ? ERROR_TEXT[e.code] : undefined) ?? "Something went wrong. Please try again.";
