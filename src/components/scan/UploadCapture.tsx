"use client";
import { useRef, useState } from "react";
import { nextView, QUALITY_GUIDANCE, verificationEligibility, type CaptureRequest, type QualityIssue } from "@/lib/scan/evidence";
import { AiChecks } from "./AiChecks";
import { api, ApiError, errorText, fileToJpeg, type Progress, type ScanView } from "./api";
import { CheckIcon, CrossIcon, TrashIcon } from "../Icons";
import styles from "./Capture.module.css";

/** Display order: views keep a stable place, so a replaced photo doesn't jump to the end. */
const VIEW_ORDER = ["front", "back", "side", "top", "bottom", "cap", "seal", "barcode", "manufacturer", "expiry", "extra"];

/**
 * Guided views (Phase 33). Front and back come first and are required for the standard flow — but they never make the
 * evidence sufficient by themselves (the server's eligibility decides). Other views are optional and offered only where
 * the packaging has them: a sachet has two faces; a box has six; a bottle or jar has a cap and a base.
 */
type SlotKey = "front" | "back" | "left" | "right" | "top" | "bottom" | "detail";
const SLOT_KEYS: SlotKey[] = ["front", "back", "left", "right", "top", "bottom", "detail"];
const SLOTS: Record<SlotKey, { label: string; hint: CaptureRequest }> = {
  front: { label: "Front", hint: "show_front" },
  back: { label: "Back", hint: "show_back_label" },
  left: { label: "Left", hint: "rotate_slowly" },
  right: { label: "Right", hint: "rotate_slowly" },
  top: { label: "Top", hint: "rotate_slowly" },
  bottom: { label: "Bottom", hint: "show_bottom" },
  detail: { label: "Close-up detail", hint: "show_manufacturer_details" }
};
/**
 * Phase 35: one two-column grid in a fixed order — Front, Back | Left, Right | Top, Bottom. Front and Back first; the
 * four optional sides appear (same box, "(optional)" in the label) once a Front and a Back photo have been added. None of
 * them is ever required: packs without such sides (a sachet) simply leave them empty, and the evidence rules decide
 * what is enough. Other photos (a close-up the inspection asked for) follow the grid.
 */
const GRID: SlotKey[] = ["front", "back", "left", "right", "top", "bottom"];
const OPTIONAL_SIDES: SlotKey[] = ["left", "right", "top", "bottom"];
/** Without a recorded choice (e.g. after a reload): the view the photo was requested for, else what it showed. */
function slotFromRequest(v: ScanView): SlotKey {
  if (v.request === "show_front") return "front";
  if (v.request === "show_back_label") return "back";
  if (v.request === "show_bottom") return "bottom";
  if (v.surfaces.includes("front")) return "front";
  if (v.surfaces.includes("back")) return "back";
  return "detail";
}

/** The one upload icon used for every "add a photo" action (upload, replace, retake, needed-next slot). */
const UploadIcon = ({ size = 20 }: { size?: number }) => <img src="/figma/upload-purple.svg" width={size} height={size} alt="" className={styles.uploadIcon} />;

type Busy = { kind: "upload"; preview: string; slot: SlotKey } | { kind: "replace"; id: string; preview: string } | { kind: "remove"; id: string } | null;

const withCode = (text: string, diag: string | null) => (diag ? `${text} Code ${diag}.` : text);
const issueText = (issues: string[]) => [...new Set(issues.map((i) => QUALITY_GUIDANCE[i as QualityIssue] ?? "Use a clearer photo."))];

/**
 * Photo upload (desktop, and the secondary "add photos" path on mobile) — PRD §7–§10.
 * Show product → P.O.V.A says what it understood and the one view it still needs → user adds only that.
 * Every photo stays visible and can be previewed, replaced or removed; evidence and guidance are
 * recalculated by the server after each change. "Enough to verify" comes only from the evidence engine.
 */
export function UploadCapture(props: {
  /** DEMO_MODE: show the "not uploaded or saved" notice. */
  demo?: boolean;
  /** null until the first photo is added: that first upload creates this session's scan (via ensureScan). */
  scanId: string | null;
  /** Creates (or returns) this session's scan, single-flight in the parent; null when it couldn't. */
  ensureScan: () => Promise<string | null>;
  progress: Progress | null;
  onProgress: (p: Progress) => void;
  onVerify: () => void;
  /** Mobile only: return to camera scanning, which stays the primary path there. */
  onUseCamera?: () => void;
  /** An AI service problem found outside this screen (a verification attempt, or the status check). */
  serviceError?: { code: string; diag: string | null; retryAfterSeconds: number | null; at: number } | null;
  /** Local photo previews by image id, shared with the camera scanner (lifted to ScanFlow). */
  previews: Record<string, string>;
  setPreviews: React.Dispatch<React.SetStateAction<Record<string, string>>>;
}) {
  const { scanId, progress, onProgress, previews, setPreviews } = props;
  const inputRef = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<ScanView | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<ScanView | null>(null);
  const [announce, setAnnounce] = useState("");
  // Service problems reported by the parent show here, with their safe code (never as a photo problem).
  const serviceError = props.serviceError;
  const [shownService, setShownService] = useState<number | null>(null);
  if (serviceError && shownService !== serviceError.at) {
    setShownService(serviceError.at);
    setError(withCode(errorText(new ApiError(503, serviceError.code)), serviceError.diag));
  }


  const views = progress?.images ?? [];
  // Same rule the server enforces on the verify endpoint (verificationEligibility), over server-computed progress.
  const eligibility = progress ? verificationEligibility(progress) : null;
  // Desktop upload keeps its one "Verify now" step, offered as soon as the server's inspection says nothing further is
  // reasonably obtainable (complete, or complete with limitations) — never a separate "continue without…" choice.
  const sufficient = eligibility?.mode === "complete" || eligibility?.mode === "with_limitations";
  const next = progress ? progress.next : nextView(null, new Set(), ["product_identity", "packaging", "barcode", "manufacturer"], 0);
  const latest = views.at(-1);
  const retake = latest && !latest.usable ? latest : null;
  const empty = views.length === 0 && busy?.kind !== "upload";

  // ---------------------------------------------------------------- guided views (Phase 33)
  // The slot a photo was put in is the person's choice; what it SHOWS is the server's reading. Both are kept apart:
  // a photo in the Back slot that shows the front says so, and evidence always follows what was seen.
  const [slots, setSlots] = useState<Record<string, SlotKey>>({});
  const pendingSlot = useRef<SlotKey | null>(null);
  const pendingHint = useRef<CaptureRequest | null>(null);
  const slotOf = (v: ScanView): SlotKey => slots[v.id] ?? slotFromRequest(v);
  const filled = (k: SlotKey) => views.some((v) => slotOf(v) === k);
  // The optional sides appear once Front and Back photos are in — and stay while any side photo exists (a removed
  // Front never hides, or discards, side photos already added).
  const sidesOpen = (filled("front") && filled("back")) || OPTIONAL_SIDES.some(filled);
  const ordered = [...views].sort((a, b) => SLOT_KEYS.indexOf(slotOf(a)) - SLOT_KEYS.indexOf(slotOf(b)) || VIEW_ORDER.indexOf(a.view) - VIEW_ORDER.indexOf(b.view));
  const missingRequired = (["front", "back"] as const).filter((k) => !filled(k));

  function pick(target: ScanView | null, slot: SlotKey | null = null, hint: CaptureRequest | null = null) {
    replaceTarget.current = target;
    pendingSlot.current = target ? slotOf(target) : slot;
    pendingHint.current = hint;
    inputRef.current?.click();
  }

  /** Several photos at once (drop or multi-select): one after another, each into the next view still needed. */
  async function uploadMany(list: File[]) {
    const queue = list.slice(0, 8);
    const target = replaceTarget.current;
    const chosen = pendingSlot.current;
    // Planned up front (state from this render): the chosen slot first, then the required views still missing.
    // (Each slot once: without a chosen slot the plan is simply the missing required views in order.)
    const plan: SlotKey[] = chosen ? [chosen, ...missingRequired.filter((k) => k !== chosen)] : [...missingRequired];
    for (const [i, f] of queue.entries()) {
      replaceTarget.current = i === 0 ? target : null;
      pendingSlot.current = plan[i] ?? "detail";
      if (i > 0) pendingHint.current = null;
      await upload(f);
    }
  }

  async function upload(file: File) {
    const target = replaceTarget.current;
    replaceTarget.current = null;
    // The view this photo is for: the slot chosen, the replaced photo's slot, or the next required one.
    const slot: SlotKey = pendingSlot.current ?? (target ? slotOf(target) : missingRequired[0] ?? "detail");
    const chosenHint = pendingHint.current;
    pendingSlot.current = null;
    pendingHint.current = null;
    setError(null);
    let preview = "";
    let decoded = false;
    setBusy(target ? { kind: "replace", id: target.id, preview: "" } : { kind: "upload", preview: "", slot }); // lock actions immediately
    try {
      const jpeg = await fileToJpeg(file);
      decoded = true;
      preview = URL.createObjectURL(jpeg);
      setBusy(target ? { kind: "replace", id: target.id, preview } : { kind: "upload", preview, slot });
      // Context for the reading (never evidence of what the photo shows): the view it was added for.
      const hint = chosenHint ?? target?.request ?? SLOTS[slot].hint;
      const id0 = scanId ?? (await props.ensureScan());
      if (!id0) return; // the parent shows why (e.g. too many new scans); nothing was uploaded
      const p = await api.uploadImage(id0, jpeg, "gallery", hint, target?.id);
      const id = p.lastImage?.id;
      if (id) setSlots((prev) => ({ ...Object.fromEntries(Object.entries(prev).filter(([k]) => k !== target?.id)), [id]: slot }));
      const added = preview;
      setPreviews((prev) => {
        if (target && prev[target.id]) URL.revokeObjectURL(prev[target.id] as string);
        const out = Object.fromEntries(Object.entries(prev).filter(([k]) => k !== target?.id));
        if (id) out[id] = added;
        return out;
      });
      preview = "";
      onProgress(p);
      const view = p.images.find((v) => v.id === id);
      setAnnounce(view ? (view.usable ? `${view.label} added.` : `${view.label} needs a retake.`) + (p.sufficient ? " Ready to verify." : p.next ? ` ${p.next.title}.` : "") : "");
    } catch (e) {
      setError(decoded ? withCode(errorText(e), e instanceof ApiError ? e.diag : null) : "We couldn't read that file. Use a JPEG, PNG or WebP photo.");
    } finally {
      if (preview) URL.revokeObjectURL(preview);
      setBusy(null);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function remove(v: ScanView) {
    if (!scanId) return;
    setError(null);
    setBusy({ kind: "remove", id: v.id });
    try {
      const p = await api.removeImage(scanId, v.id);
      setPreviews((prev) => {
        if (prev[v.id]) URL.revokeObjectURL(prev[v.id] as string);
        return Object.fromEntries(Object.entries(prev).filter(([k]) => k !== v.id));
      });
      onProgress(p);
      setAnnounce(`${v.label} removed.${p.next ? ` ${p.next.title}.` : ""}`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  const working = busy !== null;
  const slotLabel = (k: SlotKey) => SLOTS[k].label;
  // The required view to ask for next (front, then back); after both, the server's next needed detail.
  const neededRequired = missingRequired[0] ?? null;

  // ---------------------------------------------------------------- next-step guidance (Phase 36)
  // Shown as text ABOVE the grid once a photo is in (no separate panel, no second upload button: each box uploads).
  // A side, top or bottom the inspection would like maps onto that optional box — named "(optional)", never required.
  // A specific close-up (barcode, manufacturer, expiry, a closer back…) keeps its own targeted box after the grid.
  const SIDE_OF: Partial<Record<string, SlotKey[]>> = { side: ["left", "right"], top: ["top"], cap: ["top"], seal: ["top"], bottom: ["bottom"] };
  const sideFor = (view: string | undefined): SlotKey | null => (SIDE_OF[view ?? ""] ?? []).find((k) => !filled(k)) ?? null;
  const serverSide = !neededRequired && next && !sufficient ? sideFor(next.view) : null;
  const closeUp = !neededRequired && !sufficient && !retake && next && !SIDE_OF[next.view] ? next : null;
  const firstEmptySide = OPTIONAL_SIDES.find((k) => !filled(k)) ?? null;
  const guidance: { title: string; reason: string | null; optional: boolean } | null =
    empty || retake ? null
      : neededRequired ? (next && next.view === neededRequired ? { title: next.title, reason: next.reason, optional: false } : { title: `Next: ${slotLabel(neededRequired)} of the product`, reason: null, optional: false })
        : closeUp ? { title: closeUp.title, reason: closeUp.reason, optional: false }
          : serverSide ? { title: `Next: ${slotLabel(serverSide)} of the package (optional)`, reason: next?.reason ?? null, optional: true }
            : sidesOpen && firstEmptySide ? { title: `Next: ${slotLabel(firstEmptySide)} of the package (optional)`, reason: "We need more details, if available.", optional: true }
              : null;

  /** An empty view box — the same box for every view; only the label differs ("Left (optional)"). */
  function box(k: SlotKey) {
    const required = k === "front" || k === "back";
    const first = required && neededRequired === k;
    return (
      <li key={`slot-${k}`} className={`${styles.view} ${styles.slot}`} data-testid={`slot-${k}`} data-optional={!required || undefined}>
        <button className={styles.slotBtn} onClick={() => pick(null, k, k === serverSide && next ? next.request : null)} disabled={working}
          aria-label={required ? `Add ${slotLabel(k).toLowerCase()} photo` : `Add ${slotLabel(k).toLowerCase()} photo (optional)`}>
          <span className={styles.slotIcon} data-testid={first ? "slot-upload-icon" : undefined}><UploadIcon size={22} /></span>
          <span className={styles.viewLabel}>{required ? slotLabel(k) : `${slotLabel(k)} (optional)`}</span>
          {required && <span className={styles.slotHint}>{first ? "Needed next" : "Required"}</span>}
        </button>
      </li>
    );
  }
  function pendingCard(k: SlotKey) {
    return (
      <li key={`pending-${k}`} className={styles.view} aria-busy="true" data-testid="view-pending">
        <div className={styles.thumb}>{busy?.kind === "upload" && busy.preview && <img src={busy.preview} alt="" />}<span className={styles.thumbBusy}><span className={styles.spinner} />Checking photo…</span></div>
        <div className={styles.viewBody}><p className={styles.viewLabel}>{k === "detail" ? next?.slotLabel ?? "New view" : slotLabel(k)}</p></div>
      </li>
    );
  }
  function card(v: ScanView) {
    const replacing = busy?.kind === "replace" && busy.id === v.id;
    const src = replacing ? busy.preview : previews[v.id];
    const slot = slotOf(v);
    // The slot says what it was meant to be; the reading says what it showed.
    const shows = v.surfaces.includes("front") ? "front" : v.surfaces.includes("back") ? "back" : null;
    const misplaced = v.usable && (slot === "front" || slot === "back") && shows !== null && shows !== slot;
    const details = v.details ?? [];
    const state = v.state ?? (v.usable ? "readable" : "unusable");
    // One concise instruction from this photo's own reading (Phase 35); older answers: the issue's own text.
    const guidance = v.guidance ?? (v.usable ? null : issueText(v.issues)[0]?.replace(/\.$/, "") ?? null);
    return (
      <li key={v.id} className={`${styles.view} ${v.usable ? "" : styles.viewRetake}`} data-testid="view-card" data-view={v.view} data-slot={slot} data-usable={v.usable} data-state={state}>
        <button className={styles.thumb} onClick={() => src && setZoom(v)} aria-label={`Preview ${slotLabel(slot)}`} disabled={!src}>
          {src ? <img src={src} alt="" /> : replacing ? null : <span className={styles.thumbGone}>Photo added</span>}
          {(replacing || (busy?.kind === "remove" && busy.id === v.id)) && <span className={styles.thumbBusy}><span className={styles.spinner} />{replacing ? "Checking…" : "Removing…"}</span>}
        </button>
        <div className={styles.viewBody}>
          <p className={styles.viewLabel}>
            {slotLabel(slot)}
            {state === "unusable" ? <span className={styles.warnTag}>Unclear</span>
              : state === "partial" ? <span className={styles.partTag} data-testid="view-partial">Partly readable</span>
                : <span className={styles.ok}><CheckIcon size={14} /><span className="sr-only">analysed</span></span>}
          </p>
          {state !== "unusable" && (
            <ul className={styles.found} data-testid="view-details">
              {details.length
                ? details.map((d) => (
                  <li key={d.key} data-detail={d.key} data-state={d.state} className={d.state === "read" ? undefined : styles.foundPartial}>
                    {d.state === "read" ? (d.value ? <>{d.label}: <span className={styles.foundValue}>{d.value}</span></> : d.label)
                      : `${d.label} — ${d.state === "partial" ? "partly visible" : "unclear"}`}
                  </li>
                ))
                : <li className={styles.foundNone}>No details read from this photo</li>}
            </ul>
          )}
          {guidance && <p className={state === "unusable" ? styles.cardFix : styles.cardHint} data-testid="view-guidance">{guidance}</p>}
          {misplaced && (
            <p className={styles.slotNote} data-testid="view-misplaced">
              This looks like the {shows}.{" "}
              {!filled(shows) && <button className={styles.inlineLink} onClick={() => setSlots((p) => ({ ...p, [v.id]: shows }))} data-testid="view-reassign">Use as {shows}</button>}
            </p>
          )}
          <div className={styles.viewActions}>
            {!v.usable
              ? <button onClick={() => pick(v)} disabled={working} data-testid={retake?.id === v.id ? "next-action" : "replace-view"}><UploadIcon size={14} />Retry image</button>
              : <button onClick={() => pick(v)} disabled={working} data-testid="replace-view"><UploadIcon size={14} />Replace</button>}
            <button onClick={() => void remove(v)} disabled={working} aria-label={`Remove ${slotLabel(slot)}`} title="Remove" data-testid="remove-view"><TrashIcon size={14} /><span className={styles.removeText}>Remove</span></button>
          </div>
        </div>
      </li>
    );
  }

  return (
    <section className={styles.page} data-testid="upload-capture">
      <header className={styles.head}>
        <h1 className={styles.title}>Upload your product</h1>
        <p className={styles.subtitle}>Add the front and back. Other sides help when they show more details.</p>
        {props.demo && <p className={styles.demoNote} data-testid="demo-notice">Demo scan — images are not uploaded or saved.</p>}
      </header>

      <div
        className={`${styles.card} ${drag ? styles.cardDrag : ""}`}
        onDragOver={(e) => { e.preventDefault(); if (!working) setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); const list = Array.from(e.dataTransfer.files); if (list.length && !working) { replaceTarget.current = null; pendingSlot.current = null; void uploadMany(list); } }}
      >
        {/* Inspection progress stays internal (a hidden mirror for tests and diagnostics): each photo's card says what it showed. */}
        <AiChecks progress={progress} mirror />
        {progress?.productName && <p className={styles.identified}>Identified: {progress.productName}</p>}

        <div className={styles.work}>
            <div className={styles.gridCol}>
            {guidance && (
              <div className={styles.guideText} aria-live="polite" data-testid="upload-guidance" data-optional={guidance.optional || undefined}>
                <h2 className={styles.guideTitle} data-testid="next-title">{guidance.title}</h2>
                {guidance.reason && <p className={styles.nextReason} data-testid="next-reason">{guidance.reason}</p>}
              </div>
            )}
            {/* Phase 35: one two-column grid in a fixed order. Each cell is the photo's card, or the same upload box. */}
            <ul className={styles.views} aria-label="Your product views" data-testid="view-grid">
              {(sidesOpen ? GRID : GRID.slice(0, 2)).flatMap((k) => {
                const here = ordered.filter((v) => slotOf(v) === k);
                if (here.length) return here.map(card);
                if (busy?.kind === "upload" && busy.slot === k) return [pendingCard(k)];
                return [box(k)];
              })}
              {/* Photos outside the six views (e.g. a close-up the inspection asked for). */}
              {ordered.filter((v) => !GRID.includes(slotOf(v))).map(card)}
              {busy?.kind === "upload" && !GRID.includes(busy.slot) && pendingCard(busy.slot)}
              {/* Front and back in, evidence still short, and a specific close-up is needed: its own targeted box. */}
              {closeUp && busy?.kind !== "upload" && (
                <li className={`${styles.view} ${styles.slot}`}>
                  <button className={styles.slotBtn} onClick={() => pick(null, "detail", closeUp.request)} disabled={working} aria-label={closeUp.action} data-testid="next-closeup">
                    <span className={styles.slotIcon} data-testid="slot-upload-icon"><UploadIcon size={22} /></span>
                    <span className={styles.viewLabel}>{closeUp.slotLabel}</span>
                    <span className={styles.slotHint}>Needed next</span>
                  </button>
                </li>
              )}
            </ul>
            {empty && <p className={styles.formats}>Drag photos here or choose them · JPEG, PNG or WebP, up to 10 MB</p>}
            </div>
            {/* Wide screens: the next step / Verify now sits beside the grid, so it stays in view as the grid grows. */}

            {(sufficient || (empty && next)) && (
            <div className={styles.guide} aria-live="polite">
              {sufficient ? (
                <button className={`${styles.primaryCta} ${styles.block}`} onClick={props.onVerify} disabled={working} data-testid="verify-now">
                  Verify now <img src="/figma/arrow-right-white.svg" width={20} height={20} alt="" />
                </button>
              ) : next ? ( /* initial state only (before the first photo): unchanged */
                <div className={styles.nextRow}>
                  <div>
                    <h2 className={styles.nextTitle} data-testid="next-title">{neededRequired && next.view !== neededRequired ? `Next: ${slotLabel(neededRequired)} of the product` : next.title}</h2>
                    {!empty && (!neededRequired || next.view === neededRequired) && <p className={styles.nextReason}>{next.reason}</p>}
                  </div>
                  <button className={styles.secondaryCta} onClick={() => (neededRequired ? pick(null, neededRequired) : pick(null, "detail", next.request))} disabled={working} data-testid={empty ? "upload-button" : "next-action"}>
                    <UploadIcon /> {neededRequired ? `Upload ${slotLabel(neededRequired).toLowerCase()} view` : next.action}
                  </button>
                </div>
              ) : null}
            </div>
            )}
        </div>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <p className="sr-only" aria-live="polite">{announce}</p>
        <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden data-testid="file-input"
          onChange={(e) => { const list = Array.from(e.target.files ?? []); if (list.length) void uploadMany(list); }} />
      </div>

      {props.onUseCamera && (
        <button className={styles.textLink} onClick={props.onUseCamera} data-testid="back-to-camera">Scan with your camera instead</button>
      )}

      {zoom && previews[zoom.id] && (
        <div className={styles.lightbox} role="dialog" aria-modal="true" aria-label={`${slotLabel(slotOf(zoom))} photo`} onClick={() => setZoom(null)}
          onKeyDown={(e) => e.key === "Escape" && setZoom(null)}>
          <img src={previews[zoom.id]} alt={`Your ${slotLabel(slotOf(zoom)).toLowerCase()} photo`} onClick={(e) => e.stopPropagation()} />
          <button className={styles.lightboxClose} onClick={() => setZoom(null)} aria-label="Close preview" autoFocus><CrossIcon size={20} color="#fff" /></button>
        </div>
      )}
    </section>
  );
}
