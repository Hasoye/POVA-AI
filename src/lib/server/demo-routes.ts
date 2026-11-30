import "server-only";
import { randomUUID } from "node:crypto";
import { MAX_UPLOAD_BYTES, validateImageUpload } from "@/lib/security/upload";
import { addDemoImage, demoProgress, demoStages, emptyDemo, removeDemoImage } from "@/lib/scan/demo";
import { verificationEligibility } from "@/lib/scan/evidence";
import { demoFail, demoJson, demoSameOrigin, readDemo, writeDemo } from "./demo";

/**
 * DEMO MODE route handlers (only reached when isDemoMode() is true; see src/lib/server/demo.ts).
 * No database, auth, storage, AI or strict env parsing. Image bytes are validated and discarded in the request.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const demoSession = () => demoJson({ authenticated: false, demo: true });

export async function demoCreateScan() {
  if (!(await demoSameOrigin())) return demoFail(403, "bad_origin");
  const scanId = randomUUID();
  await writeDemo(emptyDemo(scanId));
  return demoJson({ scanId, authenticated: false, demo: true }, 201);
}

export async function demoAddImage(req: Request, id: string) {
  if (!UUID_RE.test(id)) return demoFail(404, "not_found");
  if (!(await demoSameOrigin())) return demoFail(403, "bad_origin");
  const state = await readDemo(id);
  if (!state) return demoFail(404, "not_found");
  if (Number(req.headers.get("content-length") ?? "0") > MAX_UPLOAD_BYTES + 64 * 1024) return demoFail(413, "too_large");
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!form || !(file instanceof Blob)) return demoFail(400, "missing_file");
  if (file.size > MAX_UPLOAD_BYTES) return demoFail(413, "too_large");
  // Validate the real bytes (magic-byte type, size), then let them go: nothing is stored, sent or analysed.
  const check = validateImageUpload(new Uint8Array(await file.arrayBuffer()));
  if (!check.ok) return demoFail(400, "invalid_upload");
  const replaces = form.get("replaces") ? String(form.get("replaces")) : null;
  if (replaces !== null && !UUID_RE.test(replaces)) return demoFail(400, "invalid_replaces");
  const added = addDemoImage(state, randomUUID(), String(form.get("hint") ?? "") || null, replaces);
  if (!added.ok) return demoFail(added.reason === "too_many_images" ? 429 : 404, added.reason);
  await writeDemo(added.state);
  return demoJson(demoProgress(added.state, added.imageId));
}

export async function demoRemoveImage(id: string, imageId: string) {
  if (!UUID_RE.test(id) || !UUID_RE.test(imageId)) return demoFail(404, "not_found");
  if (!(await demoSameOrigin())) return demoFail(403, "bad_origin");
  const state = await readDemo(id);
  const next = state && removeDemoImage(state, imageId);
  if (!next) return demoFail(404, "not_found");
  await writeDemo(next);
  return demoJson(demoProgress(next));
}

export async function demoAnalyze(id: string) {
  if (!UUID_RE.test(id)) return demoFail(404, "not_found");
  if (!(await demoSameOrigin())) return demoFail(403, "bad_origin");
  const state = await readDemo(id);
  if (!state) return demoFail(404, "not_found");
  // Same evidence gate as the real endpoint, so the demo can't skip required views either.
  const eligibility = verificationEligibility(demoProgress(state));
  if (!eligibility.allowed) return demoJson({ error: "evidence_required", required: eligibility.missing }, 409);
  await writeDemo({ ...state, done: true });
  return demoJson({ status: "completed", stages: demoStages(state.imgs.length) });
}

export async function demoStatus(id: string) {
  if (!UUID_RE.test(id)) return demoFail(404, "not_found");
  const state = await readDemo(id);
  if (!state) return demoFail(404, "not_found");
  return demoJson(state.done ? { status: "completed", stages: demoStages(state.imgs.length) } : { status: "capturing", stages: null });
}

/** Persistent actions (reports, product requests, result/image reads) don't exist for demo scans. */
export const demoUnavailable = () => demoFail(403, "demo_mode");

/** Demo equivalent of GET /api/scans/[id]/progress (reload restore). */
export async function demoScanProgress(id: string) {
  if (!UUID_RE.test(id)) return demoFail(404, "not_found");
  const state = await readDemo(id);
  if (!state) return demoFail(404, "not_found");
  return demoJson(state.done ? { status: "completed", progress: null } : { status: "capturing", progress: demoProgress(state) });
}
