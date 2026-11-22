/**
 * Upload validation (PRD §50). Treat every upload as untrusted.
 * - actual type detected from magic bytes, never from the client's name/MIME
 * - image types restricted, size enforced
 * - server generates the storage path; client filenames are never used
 */
export const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type AllowedImageType = (typeof ALLOWED_IMAGE_TYPES)[number];
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export type UploadCheck =
  | { ok: true; type: AllowedImageType; ext: "jpg" | "png" | "webp" }
  | { ok: false; reason: "empty" | "too_large" | "unsupported_type" };

export function detectImageType(bytes: Uint8Array): AllowedImageType | null {
  const b = bytes;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return "image/png";
  if (b.length >= 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP") return "image/webp";
  return null;
}

function ascii(b: Uint8Array, s: number, e: number): string {
  return String.fromCharCode(...b.subarray(s, e));
}

export function validateImageUpload(bytes: Uint8Array): UploadCheck {
  if (bytes.length === 0) return { ok: false, reason: "empty" };
  if (bytes.length > MAX_UPLOAD_BYTES) return { ok: false, reason: "too_large" };
  const type = detectImageType(bytes);
  if (!type) return { ok: false, reason: "unsupported_type" };
  const ext = type === "image/jpeg" ? "jpg" : type === "image/png" ? "png" : "webp";
  return { ok: true, type, ext };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Builds a private storage path from server-trusted ids only: <scan_id>/<image_id>.<ext>
 * (matches the storage RLS policy). Rejects anything that is not a UUID, so traversal is impossible.
 */
export function scanImagePath(scanId: string, imageId: string, ext: string): string {
  for (const id of [scanId, imageId]) {
    if (!UUID.test(id)) throw new Error("invalid path segment");
  }
  if (!["jpg", "png", "webp"].includes(ext)) throw new Error("invalid extension");
  return `${scanId}/${imageId}.${ext}`;
}
