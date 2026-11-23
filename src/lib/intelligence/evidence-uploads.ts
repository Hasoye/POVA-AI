/**
 * Counterfeit-evidence photos for "+ Add counterfeit evidence". Like reference photos they are uploaded one by one
 * (never inside the form), and the form submits only signed grants in fields evidence_1…evidence_4. Only grants issued
 * for counterfeit evidence are accepted, so a genuine-reference or proof-of-purchase upload can never be recorded as
 * counterfeit evidence (and counterfeit grants are refused by the reference intake in the same way).
 */
import type { VerifiedUpload } from "@/lib/references/intake";

export const MAX_EVIDENCE_PHOTOS = 4;
export const EVIDENCE_FIELDS = Array.from({ length: MAX_EVIDENCE_PHOTOS }, (_, i) => `evidence_${i + 1}`);

export type EvidenceUploadsResult = { ok: true; paths: string[] } | { ok: false; error: string };

export function buildEvidenceUploads(fd: FormData, verify: (token: string) => VerifiedUpload | null): EvidenceUploadsResult {
  const known = new Set(EVIDENCE_FIELDS);
  for (const [name] of fd.entries()) {
    if (name.startsWith("evidence_") && !known.has(name)) return { ok: false, error: `Add up to ${MAX_EVIDENCE_PHOTOS} photos.` };
    if (name === "evidencePhotos") return { ok: false, error: "Photos must be uploaded before saving." }; // never accept files here
  }
  const paths: string[] = [];
  for (const field of EVIDENCE_FIELDS) {
    const token = fd.get(field);
    if (typeof token !== "string" || token.trim() === "") continue;
    const g = verify(token.trim());
    if (!g || g.use !== "counterfeit" || g.view !== undefined || paths.includes(g.path)) {
      return { ok: false, error: `Photo ${field.slice("evidence_".length)}: upload it again (the upload expired or isn't valid).` };
    }
    paths.push(g.path);
  }
  return { ok: true, paths };
}
