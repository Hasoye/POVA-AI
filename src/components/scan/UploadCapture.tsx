"use client";
import { useRef, useState } from "react";
import { FOUND_LABELS, nextView, QUALITY_GUIDANCE, retryChecklist, verificationEligibility, type QualityIssue } from "@/lib/scan/evidence";
import { AiChecks } from "./AiChecks";
import { RetryCard } from "./RetryCard";
import { api, ApiError, errorText, fileToJpeg, type Progress, type ScanView } from "./api";
import { CheckIcon, CrossIcon, TrashIcon } from "../Icons";
import styles from "./Capture.module.css";

/** Display order: views keep a stable place, so a replaced photo doesn't jump to the end. */
const VIEW_ORDER = ["front", "back", "side", "top", "bottom", "cap", "seal", "barcode", "manufacturer", "expiry", "extra"];

/** The one upload icon used for every "add a photo" action (upload, replace, retake, needed-next slot). */
const UploadIcon = ({ size = 20 }: { size?: number }) => <img src="/figma/upload-purple.svg" width={size} height={size} alt="" className={styles.uploadIcon} />;

type Busy = { kind: "upload"; preview: string } | { kind: "replace"; id: string; preview: string } | { kind: "remove"; id: string } | null;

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
  const ordered = [...views].sort((a, b) => VIEW_ORDER.indexOf(a.view) - VIEW_ORDER.indexOf(b.view));
  // Same rule the server enforces on the verify endpoint (verificationEligibility), over server-computed progress.
  const eligibility = progress ? verificationEligibility(progress) : null;
  // Desktop upload keeps its one "Verify now" step, offered as soon as the server's inspection says nothing further is
  // reasonably obtainable (complete, or complete with limitations) — never a separate "continue without…" choice.
  const sufficient = eligibility?.mode === "complete" || eligibility?.mode === "with_limitations";
  const next = progress ? progress.next : nextView(null, new Set(), ["product_identity", "packaging", "barcode", "manufacturer"], 0);
  const latest = views.at(-1);
  const retake = latest && !latest.usable ? latest : null;
  const empty = views.length === 0 && busy?.kind !== "upload";

  function pick(target: ScanView | null) {
    replaceTarget.current = target;
    inputRef.current?.click();
  }

  async function upload(file: File) {
    const target = replaceTarget.current;
    replaceTarget.current = null;
    setError(null);
    let preview = "";
    let decoded = false;
    setBusy(target ? { kind: "replace", id: target.id, preview: "" } : { kind: "upload", preview: "" }); // lock actions immediately
    try {
      const jpeg = await fileToJpeg(file);
      decoded = true;
      preview = URL.createObjectURL(jpeg);
      setBusy(target ? { kind: "replace", id: target.id, preview } : { kind: "upload", preview });
      const hint = target ? target.request : next?.request ?? "show_front";
      const id0 = scanId ?? (await props.ensureScan());
      if (!id0) return; // the parent shows why (e.g. too many new scans); nothing was uploaded
      const p = await api.uploadImage(id0, jpeg, "gallery", hint, target?.id);
      const id = p.lastImage?.id;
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

  return (
    <section className={styles.page} data-testid="upload-capture">
      <header className={styles.head}>
        <h1 className={styles.title}>Upload your product</h1>
        <p className={styles.subtitle}>Add a photo and we&apos;ll tell you exactly which views we still need.</p>
        {props.demo && <p className={styles.demoNote} data-testid="demo-notice">Demo scan — images are not uploaded or saved.</p>}
      </header>

      <div
        className={`${styles.card} ${drag ? styles.cardDrag : ""}`}
        onDragOver={(e) => { e.preventDefault(); if (!working) setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f && !working) { replaceTarget.current = null; void upload(f); } }}
      >
        <div className={styles.cardTop}>
          <AiChecks progress={progress} />
          {progress?.productName && <p className={styles.identified}>Identified: {progress.productName}</p>}
        </div>

        {empty ? (
          <div className={styles.empty}>
            <h2 className={styles.subheading} data-testid="next-title">{next?.title ?? "Start with the front"}</h2>
            <button className={styles.secondaryCta} onClick={() => pick(null)} disabled={working} data-testid="upload-button">
              <UploadIcon /> {next?.action ?? "Upload front view"}
            </button>
            <p className={styles.formats}>or drag a photo here · JPEG, PNG or WebP, up to 10 MB</p>
          </div>
        ) : (
          <>
            <ul className={styles.views} aria-label="Your product views">
              {ordered.map((v) => {
                const replacing = busy?.kind === "replace" && busy.id === v.id;
                const src = replacing ? busy.preview : previews[v.id];
                return (
                  <li key={v.id} className={`${styles.view} ${v.usable ? "" : styles.viewRetake}`} data-testid="view-card" data-view={v.view} data-usable={v.usable}>
                    <button className={styles.thumb} onClick={() => src && setZoom(v)} aria-label={`Preview ${v.label}`} disabled={!src}>
                      {src ? <img src={src} alt="" /> : replacing ? null : <span className={styles.thumbGone}>Photo added</span>}
                      {(replacing || (busy?.kind === "remove" && busy.id === v.id)) && <span className={styles.thumbBusy}><span className={styles.spinner} />{replacing ? "Checking…" : "Removing…"}</span>}
                    </button>
                    <div className={styles.viewBody}>
                      <p className={styles.viewLabel}>
                        {v.label}
                        {!v.usable ? <span className={styles.warnTag}>Retake</span>
                          : v.view === "barcode" && !v.found.includes("barcode") ? <span className={styles.warnTag}>Not readable</span>
                          : <span className={styles.ok}><CheckIcon size={14} /><span className="sr-only">captured</span></span>}
                      </p>
                      <ul className={styles.found}>
                        {v.usable && v.view === "barcode" && !v.found.includes("barcode") && <li className={styles.foundWarn}>Barcode couldn&apos;t be read</li>}
                        {v.usable
                          ? v.found.length
                            ? v.found.map((f) => <li key={f}>{FOUND_LABELS[f]}</li>)
                            : <li className={styles.foundNone}>No new details found</li>
                          : issueText(v.issues).map((t) => <li key={t} className={styles.foundWarn}>{t}</li>)}
                      </ul>
                      <div className={styles.viewActions}>
                        <button onClick={() => pick(v)} disabled={working} data-testid="replace-view"><UploadIcon size={14} />Replace</button>
                        <button onClick={() => void remove(v)} disabled={working} aria-label={`Remove ${v.label}`} title="Remove" data-testid="remove-view"><TrashIcon size={14} /><span className={styles.removeText}>Remove</span></button>
                      </div>
                    </div>
                  </li>
                );
              })}
              {busy?.kind === "upload" && (
                <li className={styles.view} aria-busy="true">
                  <div className={styles.thumb}>{busy.preview && <img src={busy.preview} alt="" />}<span className={styles.thumbBusy}><span className={styles.spinner} />Checking photo…</span></div>
                  <div className={styles.viewBody}><p className={styles.viewLabel}>{next?.slotLabel ?? "New view"}</p></div>
                </li>
              )}
              {!sufficient && !retake && next && busy?.kind !== "upload" && (
                <li className={`${styles.view} ${styles.slot}`}>
                  <button className={styles.slotBtn} onClick={() => pick(null)} disabled={working} aria-label={next.action}>
                    <span className={styles.slotIcon} data-testid="slot-upload-icon"><UploadIcon size={22} /></span>
                    <span className={styles.viewLabel}>{next.slotLabel}</span>
                    <span className={styles.slotHint}>Needed next</span>
                  </button>
                </li>
              )}
            </ul>

            <div className={styles.guide} aria-live="polite">
              {sufficient ? (
                <button className={`${styles.primaryCta} ${styles.block}`} onClick={props.onVerify} disabled={working} data-testid="verify-now">
                  Verify now <img src="/figma/arrow-right-white.svg" width={20} height={20} alt="" />
                </button>
              ) : retake ? (
                <RetryCard variant="inline" testId="retry-card"
                  lead={`That ${retake.label.toLowerCase()} photo wasn't clear enough to read.`}
                  items={retryChecklist(retake.issues, next)}
                  action={{ label: "Retry image", icon: "upload", onClick: () => pick(retake), testId: "next-action", disabled: working }} />
              ) : next ? (
                <div className={styles.nextRow}>
                  <div>
                    <h2 className={styles.nextTitle} data-testid="next-title">{next.title}</h2>
                    <p className={styles.nextReason}>{next.reason}</p>
                  </div>
                  <button className={styles.secondaryCta} onClick={() => pick(null)} disabled={working} data-testid="next-action">
                    <UploadIcon /> {next.action}
                  </button>
                </div>
              ) : null}

            </div>
          </>
        )}
        {error && <p className={styles.error} role="alert">{error}</p>}
        <p className="sr-only" aria-live="polite">{announce}</p>
        <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp" hidden data-testid="file-input"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />
      </div>

      {props.onUseCamera && (
        <button className={styles.textLink} onClick={props.onUseCamera} data-testid="back-to-camera">Scan with your camera instead</button>
      )}

      {zoom && previews[zoom.id] && (
        <div className={styles.lightbox} role="dialog" aria-modal="true" aria-label={`${zoom.label} photo`} onClick={() => setZoom(null)}
          onKeyDown={(e) => e.key === "Escape" && setZoom(null)}>
          <img src={previews[zoom.id]} alt={`Your ${zoom.label.toLowerCase()} photo`} onClick={(e) => e.stopPropagation()} />
          <button className={styles.lightboxClose} onClick={() => setZoom(null)} aria-label="Close preview" autoFocus><CrossIcon size={20} color="#fff" /></button>
        </div>
      )}
    </section>
  );
}
