/**
 * Structured genuine-reference intake (staff/admin only).
 *
 * Each photo is uploaded on its own (one request per image, straight to private storage) from a slot for one view.
 * The server then hands back a signed "ready" grant naming that view, and the form submits only those grants in
 * fields named `upload_<view>` — so the stored `view` is exactly the slot it was uploaded in, never inferred from
 * order. Proof of purchase has its own slot (`upload_provenance`), its own bucket and table, and is returned
 * separately: it is evidence about where the product came from, never packaging imagery.
 */
import { MAX_UPLOAD_BYTES, validateImageUpload } from "@/lib/security/upload";

export interface ReferenceViewDef {
  view: ReferenceView;
  label: string;
  hint: string;
  required: boolean;
}

export const REFERENCE_VIEWS = [
  // Required to save AND to verify: front and back only. Barcode and batch / expiry are optional extra evidence, shown
  // up front (primary) because they're the most useful optional views when available.
  { view: "front", label: "Front", hint: "Full front of the packaging, straight-on.", required: true, primary: true },
  { view: "back", label: "Back", hint: "Full rear of the packaging, straight-on.", required: true, primary: true },
  { view: "barcode", label: "Barcode", hint: "Sharp close-up containing the complete barcode / GTIN area.", required: false, primary: true },
  { view: "batch_expiry", label: "Batch / expiry", hint: "Sharp close-up of batch or lot number, manufacturing date and/or expiry.", required: false, primary: true },
  { view: "left_side", label: "Left side", hint: "Full left side panel, where relevant.", required: false, primary: false },
  { view: "right_side", label: "Right side", hint: "Full right side panel, where relevant.", required: false, primary: false },
  { view: "top", label: "Top", hint: "Top of the pack.", required: false, primary: false },
  { view: "bottom", label: "Bottom", hint: "Bottom of the pack.", required: false, primary: false },
  { view: "seal_cap", label: "Seal / cap", hint: "Cap, tamper seal, closure or security feature.", required: false, primary: false },
  { view: "logo_detail", label: "Logo detail", hint: "Close-up of the logo, typography and important print details.", required: false, primary: false },
  { view: "overall", label: "Overall", hint: "Clear photograph of the complete product.", required: false, primary: false },
  { view: "other_detail", label: "Other detail", hint: "Any other distinctive detail worth comparing.", required: false, primary: false }
] as const satisfies readonly { view: string; label: string; hint: string; required: boolean; primary?: boolean }[];

export type ReferenceView = (typeof REFERENCE_VIEWS)[number]["view"];
export const REQUIRED_VIEWS: readonly ReferenceView[] = REFERENCE_VIEWS.filter((v) => v.required).map((v) => v.view);

/** Labels for display, including legacy values written before structured intake. */
export const VIEW_LABEL: Record<string, string> = {
  ...Object.fromEntries(REFERENCE_VIEWS.map((v) => [v.view, v.label])),
  detail: "Detail (legacy)"
};
export const viewLabel = (v: string | null | undefined) => (v ? (VIEW_LABEL[v] ?? v) : "Unlabelled");

export const PROVENANCE_KINDS = [
  { kind: "receipt", label: "Receipt" },
  { kind: "invoice", label: "Invoice" },
  { kind: "manufacturer_delivery", label: "Manufacturer delivery evidence" },
  { kind: "distributor_evidence", label: "Authorised distributor evidence" },
  { kind: "other", label: "Other source evidence" }
] as const;
export type ProvenanceKind = (typeof PROVENANCE_KINDS)[number]["kind"];
export const provenanceLabel = (k: string) => PROVENANCE_KINDS.find((p) => p.kind === k)?.label ?? k;

/**
 * Required comparison views not yet present among a reference's photos. Optional views never count against
 * completeness, and proof-of-purchase evidence is stored separately so it can't count towards it either.
 */
export function missingRequiredViews(views: readonly (string | null)[]): ReferenceView[] {
  const have = new Set(views);
  return REQUIRED_VIEWS.filter((v) => !have.has(v));
}

export const uploadField = (view: ReferenceView) => `upload_${view}`;
export const PROVENANCE_UPLOAD_FIELD = "upload_provenance";
export const PROVENANCE_KIND_FIELD = "provenanceKind";

/** Per-image checks applied by the server to every uploaded file before it is processed and stored. */
export function imageProblem(label: string, size: number, bytes: Uint8Array): string | null {
  if (size > MAX_UPLOAD_BYTES || bytes.length > MAX_UPLOAD_BYTES) return `${label}: the image must be 10 MB or smaller.`;
  if (!validateImageUpload(bytes).ok) return `${label}: use a JPEG, PNG or WebP image.`;
  return null;
}

/** What a verified "ready" grant says about one processed upload (see upload-token.ts). */
export interface VerifiedUpload { use: "reference" | "provenance" | "counterfeit"; view?: string; path: string; bytes: number }
export interface ReferenceUploads {
  photos: { view: ReferenceView; path: string; bytes: number }[];
  provenance: { kind: ProvenanceKind; path: string; bytes: number } | null;
}
export type UploadsResult = { ok: true; uploads: ReferenceUploads } | { ok: false; errors: string[] };

const KNOWN_VIEWS = new Set<string>(REFERENCE_VIEWS.map((v) => v.view));
const isKind = (k: string): k is ProvenanceKind => PROVENANCE_KINDS.some((p) => p.kind === k);
const AGAIN = "upload it again (the upload expired or isn't valid).";

/**
 * Builds the intake from the submitted upload grants. `verify` checks a grant server-side (signature, owner, expiry)
 * and returns what it names, or null. A grant only counts for the slot it was issued for: a Front grant can't fill
 * Back, and a proof-of-purchase grant can never become a comparison photo (or the reverse).
 * requireViews=false when completing an existing reference.
 */
export function buildReferenceUploads(
  fields: ReadonlyMap<string, string>, provenanceKind: string | undefined, verify: (token: string) => VerifiedUpload | null,
  opts: { requireViews?: boolean } = {}
): UploadsResult {
  const requireViews = opts.requireViews ?? true;
  const errors: string[] = [];
  const photos: ReferenceUploads["photos"] = [];
  const seen = new Set<string>();
  for (const def of REFERENCE_VIEWS) {
    const token = fields.get(uploadField(def.view));
    if (!token) {
      if (def.required && requireViews) errors.push(`${def.label} photo is required.`);
      continue;
    }
    const g = verify(token);
    if (!g || g.use !== "reference" || g.view !== def.view || seen.has(g.path)) { errors.push(`${def.label} photo: ${AGAIN}`); continue; }
    seen.add(g.path);
    photos.push({ view: def.view, path: g.path, bytes: g.bytes });
  }
  // Anything that looks like a photo slot but isn't a known view is refused rather than guessed.
  for (const name of fields.keys()) {
    if (name.startsWith("upload_") && name !== PROVENANCE_UPLOAD_FIELD && !KNOWN_VIEWS.has(name.slice("upload_".length))) errors.push(`Unknown photo field: ${name}.`);
  }
  let provenance: ReferenceUploads["provenance"] = null;
  const pt = fields.get(PROVENANCE_UPLOAD_FIELD);
  if (pt) {
    const kind = provenanceKind ?? "";
    if (!isKind(kind)) errors.push("Choose what the proof of purchase / source evidence is.");
    const g = verify(pt);
    if (!g || g.use !== "provenance" || g.view !== undefined || seen.has(g.path)) errors.push(`Proof of purchase: ${AGAIN}`);
    else if (isKind(kind)) provenance = { kind, path: g.path, bytes: g.bytes };
  }
  return errors.length ? { ok: false, errors } : { ok: true, uploads: { photos, provenance } };
}

/** The submitted upload grants (`upload_*` text fields only — files are never accepted here). */
export function uploadFieldsFromForm(fd: FormData): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, value] of fd.entries()) {
    if (name.startsWith("upload_") && typeof value === "string" && value.trim() !== "") out.set(name, value.trim());
  }
  return out;
}
