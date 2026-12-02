"use client";
import { useEffect, useRef, useState } from "react";
import { TrashIcon } from "@/components/Icons";
import styles from "./admin.module.css";

/**
 * One labelled photo slot. The chosen photo is uploaded on its own, straight away (never inside the form submission):
 * start → PUT to private storage → server validates and re-encodes → the slot holds the signed grant the form submits.
 * Uploading / uploaded / failed are shown per slot, and a failed photo can be retried without touching the others.
 * Phase 33: a photo can also be dropped onto the slot (same checks, same single upload — a drop never reads the photo
 * with AI and never submits the form). The file input stays the keyboard and screen-reader path.
 * Phase 34: every added photo has a visible Remove (trash) button — no hover needed. Removing restores the empty slot
 * (or the saved photo it was replacing), leaves every other slot and field as it is, and tells the form (photo reading
 * suggestions for the old photo are dropped). An upload still in progress is abandoned: its late answer is ignored.
 * A SAVED photo (Edit product) can be removed only from an optional view, after an explicit confirmation; nothing
 * changes until the form is saved, and the server applies it without deleting anything stored (see updateProduct).
 */
type State = { s: "empty" } | { s: "uploading" } | { s: "done"; token: string; name: string } | { s: "failed"; message: string };

const MAX_BYTES = 10 * 1024 * 1024;
const TYPES = ["image/jpeg", "image/png", "image/webp"];
/** Same bound the server keeps (2000 px); resizing first only saves upload time. High quality keeps small print legible. */
const MAX_EDGE = 2000;
const SHRINK_OVER_BYTES = 1.5 * 1024 * 1024;

async function shrink(file: File): Promise<File> {
  if (!TYPES.includes(file.type) || file.size <= SHRINK_OVER_BYTES) return file;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg", lastModified: file.lastModified });
  } catch {
    return file; // the server still validates and processes the original
  }
}

async function readError(r: Response, fallback: string): Promise<string> {
  const body = (await r.json().catch(() => null)) as { message?: string } | null;
  return body?.message ?? fallback;
}

/** Runs the three steps for one file; resolves to the ready grant or throws a readable message. */
async function uploadOne(file: File, use: "reference" | "provenance" | "counterfeit", view: string | undefined, label: string): Promise<string> {
  if (!TYPES.includes(file.type)) throw new Error(`${label}: use a JPEG, PNG or WebP image.`);
  const body = await shrink(file);
  if (body.size > MAX_BYTES) throw new Error(`${label}: the image must be 10 MB or smaller.`);
  const start = await fetch("/api/admin/uploads", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ use, view, type: body.type, size: body.size })
  });
  if (!start.ok) throw new Error(await readError(start, `${label}: couldn't start the upload.`));
  const { token, upload } = (await start.json()) as { token: string; upload: { url: string; method: "PUT"; headers: Record<string, string> } };
  const put = await fetch(upload.url, { method: upload.method, headers: upload.headers, body });
  if (!put.ok) throw new Error(await readError(put, `${label}: the upload failed.`));
  const done = await fetch("/api/admin/uploads/complete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
  if (!done.ok) throw new Error(await readError(done, `${label}: the upload couldn't be checked.`));
  return ((await done.json()) as { token: string }).token;
}

const storeKey = (field: string) => `pova-upload:${location.pathname}:${field}`;

export function PhotoSlot({ field, use, view, label, required = false, markOptional = false, hint, testId, existing, removable = false }: {
  /** Form field that carries the grant: upload_<view>, upload_provenance or evidence_<n>. */
  field: string; use: "reference" | "provenance" | "counterfeit"; view?: string; label: string; required?: boolean;
  /** Show "· optional" next to the label (for optional slots shown alongside required ones). */
  markOptional?: boolean; hint?: string; testId?: string;
  /** Edit product: the photo already attached for this view. It's kept unless a new photo is chosen here. */
  existing?: { src: string };
  /** Edit product: the saved photo may be removed (optional views only — Front and Back can only be replaced). */
  removable?: boolean;
}) {
  const [state, setState] = useState<State>({ s: "empty" });
  const [preview, setPreview] = useState<string | null>(null);
  const file = useRef<File | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const token = state.s === "done" ? state.token : "";
  // Saved photo removal: "confirm" asks first; "removed" is applied when the form is saved (Undo until then).
  const [saved, setSaved] = useState<"kept" | "confirm" | "removed">("kept");
  // Bumped when the slot is cleared: an upload started before that can no longer fill the slot.
  const generation = useRef(0);
  // Tell the form the photos changed (e.g. a photo reading made before is no longer about these photos; counts).
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    box.current?.dispatchEvent(new CustomEvent("pova-photo-change", { bubbles: true }));
  }, [token, saved, state.s]);

  // After a failed save the page reloads with ?error=: keep photos already uploaded so only the problem needs fixing.
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(storeKey(field));
      sessionStorage.removeItem(storeKey(field));
      if (saved && new URLSearchParams(location.search).has("error")) {
        const { token, name } = JSON.parse(saved) as { token: string; name: string };
        if (token) setState({ s: "done", token, name });
      }
    } catch { /* storage unavailable: nothing to restore */ }
  }, [field]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  async function run(f: File) {
    file.current = f;
    const gen = ++generation.current;
    setSaved((x) => (x === "confirm" ? "kept" : x));
    setState({ s: "uploading" });
    try {
      const token = await uploadOne(f, use, view, label);
      if (gen !== generation.current) return; // removed (or replaced) meanwhile: never restore it
      setState({ s: "done", token, name: f.name });
      try { sessionStorage.setItem(storeKey(field), JSON.stringify({ token, name: f.name })); } catch { /* optional */ }
    } catch (e) {
      if (gen !== generation.current) return;
      setState({ s: "failed", message: e instanceof Error && e.message ? e.message : `${label}: the upload failed. Try again.` });
    }
  }

  /** Remove the photo added here: the slot is empty again (or shows the saved photo it was replacing). */
  function clear() {
    generation.current += 1;
    file.current = null;
    setState({ s: "empty" });
    setPreview((old) => { if (old) URL.revokeObjectURL(old); return null; });
    if (input.current) input.current.value = "";
    try { sessionStorage.removeItem(storeKey(field)); } catch { /* optional */ }
    input.current?.focus();
  }

  function choose(f: File) {
    setPreview((old) => { if (old) URL.revokeObjectURL(old); return URL.createObjectURL(f); });
    void run(f);
  }
  function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    choose(f);
  }
  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
  const busy = state.s === "uploading";
  const drop = {
    onDragEnter: (e: React.DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); depth.current += 1; if (!busy) setOver(true); },
    onDragOver: (e: React.DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = busy ? "none" : "copy"; },
    onDragLeave: (e: React.DragEvent) => { if (!hasFiles(e)) return; depth.current = Math.max(0, depth.current - 1); if (!depth.current) setOver(false); },
    onDrop: (e: React.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); // never let the browser open the file instead
      e.stopPropagation();
      depth.current = 0;
      setOver(false);
      if (busy) return;
      const f = e.dataTransfer.files?.[0];
      if (f) choose(f); // one photo per slot: the first file; type and size are checked exactly as for a picked file
    }
  };

  return (
    <div ref={box} className={styles.slot} {...drop} data-dropzone="" data-drag-over={over || undefined} data-upload-slot={field} data-state={state.s}
      data-required={(required && !existing) || undefined} data-existing={existing && saved !== "removed" ? "true" : undefined} data-removed={saved === "removed" || undefined}
      data-label={label} data-testid={testId ? `${testId}-slot` : undefined}>
      <span className={styles.slotLabel}>{label}{required ? <span className={styles.req}> · required</span> : markOptional && <span className={styles.req}> · optional</span>}</span>
      {hint && <span className={styles.hint}>{hint}</span>}
      {existing && state.s === "empty" && saved === "kept" && (
        <span className={styles.slotRow}>
          <span className={styles.slotOk} data-testid={testId ? `${testId}-current` : undefined}><img src={existing.src} alt="" className={styles.slotThumb} />Current photo · kept</span>
          {removable && (
            <button type="button" className={styles.slotRemove} onClick={() => setSaved("confirm")} aria-label={`Remove the saved ${label} photo`} title="Remove" data-testid={testId ? `${testId}-remove-saved` : undefined}>
              <TrashIcon size={14} />
            </button>
          )}
        </span>
      )}
      {existing && state.s === "empty" && saved === "confirm" && (
        <span className={styles.slotConfirm} role="group" aria-label={`Remove the saved ${label} photo?`} data-testid={testId ? `${testId}-confirm` : undefined}>
          Remove the saved photo?
          <button type="button" className={styles.linkDanger} onClick={() => setSaved("removed")} data-testid={testId ? `${testId}-confirm-remove` : undefined}>Remove</button>
          <button type="button" className={styles.linkButton} onClick={() => setSaved("kept")} autoFocus>Keep</button>
        </span>
      )}
      {existing && saved === "removed" && (
        <span className={styles.slotRemoved} data-testid={testId ? `${testId}-removed` : undefined}>
          Removed when you save
          <button type="button" className={styles.linkButton} onClick={() => setSaved("kept")} data-testid={testId ? `${testId}-undo` : undefined}>Undo</button>
          <input type="hidden" name="removePhoto" value={view ?? ""} />
        </span>
      )}
      {/* No name: the file itself is never part of the form submission — only the grant below is. */}
      <input ref={input} type="file" accept={TYPES.join(",")} className={styles.fileInput} title={hint} onChange={onPick} data-testid={testId} aria-label={existing ? `Replace ${label} photo` : `${label} photo`} />
      <span className={styles.dropHint} aria-hidden data-testid={testId ? `${testId}-drop-hint` : undefined}>{over ? "Drop to upload" : "Drag and drop or click to upload"}</span>
      <input type="hidden" name={field} value={state.s === "done" ? state.token : ""} />
      <span className={styles.slotStatus} role="status" aria-live="polite">
        {state.s === "uploading" && <span className={styles.muted}>Uploading…</span>}
        {state.s === "done" && <span className={styles.slotOk}>{preview && <img src={preview} alt="" className={styles.slotThumb} />}{existing ? "Replacement uploaded" : "Uploaded"}</span>}
        {state.s === "failed" && (
          <span className={styles.slotFail}>
            {state.message}
            {file.current && <button type="button" className={styles.linkButton} onClick={() => file.current && void run(file.current)} data-testid={testId ? `${testId}-retry` : undefined}>Retry</button>}
          </span>
        )}
        {state.s !== "empty" && (
          // Always visible (no hover): removes the photo added here, or abandons the upload in progress.
          <button type="button" className={styles.slotRemove} onClick={clear}
            aria-label={state.s === "uploading" ? `Cancel the ${label} upload` : existing ? `Remove the replacement ${label} photo` : `Remove the ${label} photo`}
            title="Remove" data-testid={testId ? `${testId}-remove` : undefined}>
            <TrashIcon size={14} />
          </button>
        )}
      </span>
    </div>
  );
}
