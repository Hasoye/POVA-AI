"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { CHECK_LABELS, QUALITY_FEEDBACK, retryChecklist, verificationEligibility, type QualityIssue } from "@/lib/scan/evidence";
import { setTorch as applyTorch, torchSupported, TORCH_OFF_UNSUPPORTED, type TorchState } from "@/lib/scan/torch";
import { AiChecks } from "./AiChecks";
import { RetryCard } from "./RetryCard";
import { api, errorText, toJpeg, type Progress, type ScanView } from "./api";
import { CheckIcon, CrossIcon, FlashIcon, GalleryIcon, ScanIcon, TrashIcon } from "../Icons";
import styles from "./Scan.module.css";

/** Stable display order, shared in spirit with the upload grid: a retaken view keeps its place. */
const VIEW_ORDER = ["front", "back", "side", "barcode", "manufacturer", "expiry", "extra"];
const CAPTURED_MS = 1000; // "moves immediately to next step after a second"
const NOTHING_NEW_MS = 1800;
const RETRY_SHEET_AFTER = 2; // consecutive unusable captures before the "check the following" sheet
const HINT_INTERVAL_MS = 700;
const AUTO_VERIFY_MS = 900; // brief "All required details captured" before the loader

type Feedback = { tone: "ok" | "warn" | "bad"; title: string; body?: string };

/**
 * Dedicated mobile scanner — one continuous guided session. The camera stays open while P.O.V.A guides the
 * person with one short instruction at a time; each tap captures a frame that the server validates, and the
 * guidance moves straight on to the next useful evidence (package-aware, shared with upload and the server
 * gate). Progress is shown with the SAME evidence checkpoints as desktop (AiChecks over progress.items), not
 * package sides. This component holds NO evidence rules: what is needed comes from progress.next, and whether
 * verification is allowed comes from verificationEligibility(). Capture stays a deliberate tap: there is no
 * reliable on-device signal for auto-capture, and every frame costs a model call. Pre-capture hints
 * (too dark / glare) are presentation-only; the server still judges every photo.
 */
export function CameraCapture(props: {
  /** DEMO_MODE: show the "not uploaded or saved" notice. */
  demo?: boolean;
  scanId: string;
  progress: Progress | null;
  onProgress: (p: Progress) => void;
  onVerify: () => void;
  onUseUpload: () => void;
  onClose: () => void;
  previews: Record<string, string>;
  setPreviews: React.Dispatch<React.SetStateAction<Record<string, string>>>;
}) {
  const { scanId, progress, onProgress, onVerify, previews, setPreviews } = props;
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const checksRef = useRef<HTMLUListElement>(null);
  const autoStarted = useRef(false); // client guard: auto-verification fires once per eligible state
  const [camera, setCamera] = useState<"starting" | "ready" | "unavailable">("starting");
  const [torch, setTorch] = useState<TorchState>(TORCH_OFF_UNSUPPORTED);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [managing, setManaging] = useState(false);
  const [retake, setRetake] = useState<ScanView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  // Consecutive unusable captures. After RETRY_SHEET_AFTER in a row, the pill alone isn't enough: show the retry sheet.
  const poorStreak = useRef(0);
  const [retrySheet, setRetrySheet] = useState<string[] | null>(null);

  // ---------------------------------------------------------------- camera
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("unsupported");
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 } }, audio: false });
        if (cancelled) return stream.getTracks().forEach((t) => t.stop());
        streamRef.current = stream;
        const track = stream.getVideoTracks()[0];
        setTorch({ supported: torchSupported(track), on: false });
        // If the camera stream ends (device unplugged, OS takes the camera…), never keep a stale "flash on".
        track?.addEventListener("ended", () => setTorch(TORCH_OFF_UNSUPPORTED));
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
        setCamera("ready");
      } catch {
        // Permission denied, no camera or unsupported browser: never show the technical error; offer the gallery.
        if (!cancelled) setCamera("unavailable");
      }
    })();
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    };
  }, []);

  async function toggleTorch() {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torch.supported) return;
    const next = await applyTorch(track, !torch.on);
    setTorch(next);
    if (!next.supported) showFeedback({ tone: "warn", title: "Flashlight not available" }, NOTHING_NEW_MS);
  }

  // Presentation-only pre-capture hints from a tiny downscaled frame (luminance and blown highlights).
  useEffect(() => {
    if (camera !== "ready") return;
    const canvas = document.createElement("canvas");
    canvas.width = 48;
    canvas.height = 64;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const t = setInterval(() => {
      const v = videoRef.current;
      if (!ctx || !v || !v.videoWidth) return;
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let sum = 0;
      let blown = 0;
      for (let i = 0; i < data.length; i += 4) {
        const y = 0.299 * (data[i] ?? 0) + 0.587 * (data[i + 1] ?? 0) + 0.114 * (data[i + 2] ?? 0);
        sum += y;
        if (y > 250) blown++;
      }
      const n = data.length / 4;
      setHint(sum / n < 45 ? "Too dark — move to better light" : blown / n > 0.2 ? "Tilt slightly to reduce glare" : null);
    }, HINT_INTERVAL_MS);
    return () => clearInterval(t);
  }, [camera]);

  // ---------------------------------------------------------------- derived (all from server progress + shared rules)
  const views = [...(progress?.images ?? [])].sort((a, b) => VIEW_ORDER.indexOf(a.view) - VIEW_ORDER.indexOf(b.view));
  const latest = progress?.images.at(-1) ?? null;
  const eligibility = progress ? verificationEligibility(progress) : null;
  const complete = eligibility?.mode === "complete";
  const next = progress ? progress.next : null;
  const started = views.some((v) => v.usable);
  // Flowing guidance: the shared next step's short instruction (server progress), phrased as a continuation once
  // scanning has begun, and as "Almost done — …" when the server reports one required item left.
  const step = next?.short ?? "Show the front of the product";
  const lower = (t: string) => `${t[0]?.toLowerCase() ?? ""}${t.slice(1)}`;
  const left = progress?.items.filter((i) => i.required && !i.captured).length ?? 4;
  const flowing = !started || next?.view === "front" ? step : left === 1 ? `Almost done — ${lower(step)}` : /^Show /.test(step) ? `Now ${lower(step)}` : step;
  const instruction = retake ? `Retake: ${retake.label}` : complete ? "All required details captured" : flowing;
  const pill = busy ? "Scanning product…" : feedback ? (feedback.body ? `${feedback.title} — ${lower(feedback.body).replace(/\.$/, "")}` : feedback.title) : hint ?? instruction;
  const currentTargets = complete || retake ? [] : next?.targets ?? ["product_identity", "packaging"];

  // Keep the checkpoint the current step is collecting in sight when the row overflows (scrolls the row only).
  const targetKey = `${currentTargets.join(",")}|${progress?.items.filter((i) => i.captured).length ?? 0}`;
  useEffect(() => {
    const row = checksRef.current;
    const el = row?.querySelector<HTMLElement>('[data-current="true"]');
    if (!row || !el) return;
    const left = el.offsetLeft - row.offsetLeft;
    if (left < row.scrollLeft || left + el.offsetWidth > row.scrollLeft + row.clientWidth) row.scrollLeft = Math.max(0, left - 8);
  }, [targetKey, managing]); // the row remounts when the photo manager closes

  // Automatic verification: only when the shared rule over SERVER progress says the evidence is complete
  // (verificationEligibility → "complete"); the server gate re-checks on /analyze. Fires once; re-arms only if
  // eligibility is lost (e.g. a photo was removed or the server rejected the request).
  useEffect(() => {
    if (!complete) {
      autoStarted.current = false;
      return;
    }
    if (retake || busy || managing || autoStarted.current) return;
    const t = setTimeout(() => {
      if (autoStarted.current) return;
      autoStarted.current = true;
      onVerify();
    }, AUTO_VERIFY_MS);
    return () => clearTimeout(t);
  }, [complete, retake, busy, managing, onVerify]);

  const showFeedback = useCallback((f: Feedback | null, ms?: number) => {
    if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    setFeedback(f);
    if (f && ms) feedbackTimer.current = setTimeout(() => setFeedback(null), ms);
  }, []);

  // ---------------------------------------------------------------- capture
  async function capture() {
    const v = videoRef.current;
    if (busy || !v || !v.videoWidth) return;
    setBusy(true);
    setError(null);
    showFeedback(null);
    const target = retake ?? (latest && !latest.usable ? latest : null); // a poor photo is replaced, not piled up
    const before = new Set((progress?.items ?? []).filter((i) => i.captured).map((i) => i.item));
    let preview = "";
    try {
      const blob = await toJpeg(v, v.videoWidth, v.videoHeight);
      preview = URL.createObjectURL(blob);
      const p = await api.uploadImage(scanId, blob, "camera", target ? target.request : next?.request ?? "show_front", target?.id);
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
      setRetake(null);
      setManaging(false);
      const view = p.images.find((x) => x.id === id);
      if (!view || !p.lastImage?.usable) {
        const issue = (p.lastImage?.issues[0] ?? "blur") as QualityIssue;
        const f = QUALITY_FEEDBACK[issue] ?? QUALITY_FEEDBACK.blur;
        showFeedback({ tone: "bad", ...f }); // stays until the retake
        poorStreak.current += 1;
        if (poorStreak.current >= RETRY_SHEET_AFTER) {
          setRetrySheet(retryChecklist(p.lastImage?.issues ?? [issue], p.next));
          setAnnounce(`${f.title}. Please check the following before trying again.`);
        } else setAnnounce(`${f.title}. ${f.body}`);
        return;
      }
      poorStreak.current = 0;
      // A retake/replacement confirms what the new photo shows (its evidence may already have been ticked).
      const gained = target
        ? p.items.filter((i) => i.captured && view.found.includes(i.item))
        : p.items.filter((i) => i.captured && !before.has(i.item));
      if (gained.length) {
        // Confirm the evidence that was actually captured (server-validated), then move straight on.
        const done = verificationEligibility(p).mode === "complete";
        const title = done ? "All required details captured" : CHECK_LABELS[gained[0]?.item ?? "product_identity"].done;
        showFeedback({ tone: "ok", title }, done ? undefined : CAPTURED_MS);
        setAnnounce(`${gained.map((g) => CHECK_LABELS[g.item].done).join(", ")}. ${done ? "All required details captured. Starting verification." : p.next ? p.next.short + "." : ""}`);
      } else {
        const title = view.view === "barcode" || p.next?.view === "barcode" ? "Couldn't read the barcode" : "Nothing new found in that photo";
        showFeedback({ tone: "warn", title }, NOTHING_NEW_MS);
        setAnnounce(`${title}. ${p.next?.short ?? ""}`);
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      if (preview) URL.revokeObjectURL(preview);
      setBusy(false);
    }
  }

  async function remove(v: ScanView) {
    setError(null);
    setBusy(true);
    try {
      const p = await api.removeImage(scanId, v.id);
      setPreviews((prev) => {
        if (prev[v.id]) URL.revokeObjectURL(prev[v.id] as string);
        return Object.fromEntries(Object.entries(prev).filter(([k]) => k !== v.id));
      });
      onProgress(p);
      setRetake(null);
      if (p.images.length === 0) setManaging(false); // nothing left to manage: back to the checkpoints
      showFeedback(null);
      setAnnounce(`${v.label} removed. ${p.next?.short ?? ""}`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  // ---------------------------------------------------------------- render
  const unavailable = camera === "unavailable";
  return (
    <div className={styles.mobile} data-testid="camera-capture">
      <div className={styles.camera} data-testid="camera-view">
        <video ref={videoRef} className={styles.video} playsInline muted aria-label="Camera preview" />
        <div className={styles.topBar}>
          <button className={`${styles.iconBtn} ${styles.glass} ${torch.on ? styles.flashOn : ""}`} onClick={toggleTorch} disabled={!torch.supported}
            aria-label={torch.supported ? (torch.on ? "Turn flashlight off" : "Turn flashlight on") : "Flashlight not available"}
            aria-pressed={torch.supported ? torch.on : undefined} title={torch.supported ? undefined : "Flashlight not available"} data-testid="flash">
            <FlashIcon color="currentColor" />
          </button>
          <button className={styles.iconBtn} onClick={props.onClose} aria-label="Close scanner"><CrossIcon size={20} color="#fff" /></button>
        </div>

        {unavailable ? (
          <div className={styles.unavailable} role="alert" data-testid="camera-unavailable">
            <p className={styles.unavailableTitle}>Camera not available</p>
            <p className={styles.unavailableBody}>You can add photos from your gallery instead.</p>
            <button className={styles.unavailableBtn} onClick={props.onUseUpload} data-testid="fallback-photos">
              <img src="/figma/upload-purple.svg" width={20} height={20} alt="" /> Add photos
            </button>
          </div>
        ) : (
          <>
            <div className={styles.frame} aria-hidden>
              <span className={`${styles.corner} ${styles.tl}`} />
              <span className={`${styles.corner} ${styles.tr}`} />
              <span className={`${styles.corner} ${styles.bl}`} />
              <span className={`${styles.corner} ${styles.br}`} />
              {busy && <span className={styles.scanLine} />}
            </div>
          </>
        )}

        {/* Control cluster: the one primary instruction (glass pill) directly above Tap to scan. */}
        <div className={styles.controls}>
          {!unavailable && (
            <p className={`${styles.glass} ${styles.instructionPill} ${feedback ? styles[`tone_${feedback.tone}`] : complete && !retake ? styles.tone_ok : ""}`}
              data-testid="camera-guidance" aria-hidden="true">
              {(feedback?.tone === "ok" || (complete && !retake && !feedback)) && <CheckIcon size={14} />}
              <span>{pill}</span>
            </p>
          )}
        <div className={styles.bottomBar}>
          <button className={`${styles.galleryBtn} ${styles.glass}`} onClick={props.onUseUpload} aria-label="Upload photos from gallery" data-testid="open-gallery"><GalleryIcon /></button>
          {views.length > 0 && (
            <button className={styles.photosBtn} onClick={() => setManaging((m) => !m)} aria-expanded={managing}
              aria-label={`Your photos (${views.length})`} data-testid="manage-photos">
              {previews[views.at(-1)?.id ?? ""] ? <img src={previews[views.at(-1)?.id ?? ""]} alt="" /> : <GalleryIcon size={18} />}
              <span className={styles.photosCount} aria-hidden>{views.length}</span>
            </button>
          )}
          {!unavailable && (complete && !retake ? (
            <span className={styles.statusPill} data-testid="scan-complete">Product scanned <CheckIcon size={14} /></span>
          ) : (
            <button className={styles.tapBtn} onClick={capture} disabled={camera !== "ready" || busy} data-testid="tap-to-scan"
              aria-label={retake ? `Retake ${retake.label}` : `Capture: ${instruction}`}>
              <ScanIcon /> {busy ? "Scanning…" : retake ? "Retake" : "Tap to scan"}
            </button>
          ))}
        </div>
        </div>
      </div>

      <div className={styles.below}>
        {managing ? (
          <div className={styles.manage} data-testid="photo-manager">
            <div className={styles.manageHead}>
              <span>Your photos</span>
              <button className={styles.textLink} onClick={() => setManaging(false)} data-testid="close-photos">Done</button>
            </div>
            <ul className={styles.manageList}>
              {views.map((v) => {
                const unreadable = v.usable && v.view === "barcode" && !v.found.includes("barcode");
                const note = !v.usable ? "Retake needed" : unreadable ? "Barcode not readable" : v.found.map((f) => CHECK_LABELS[f].done).join(" · ") || "No new details";
                return (
                  <li key={v.id} className={styles.manageItem} data-testid="photo-item" data-view={v.view} data-usable={v.usable}>
                    {previews[v.id] ? <img src={previews[v.id]} alt="" className={styles.manageThumb} /> : <span className={styles.manageThumb} aria-hidden />}
                    <span className={styles.manageText}>
                      <span className={styles.manageLabel}>{v.label}</span>
                      <span className={`${styles.manageNote} ${!v.usable || unreadable ? styles.manageWarn : ""}`}>{note}</span>
                    </span>
                    <button className={styles.manageBtn} onClick={() => { setRetake(v); setManaging(false); showFeedback(null); }} disabled={busy || unavailable}
                      aria-label={`Retake ${v.label}`} data-testid="retake-view">
                      <img src="/figma/upload-purple.svg" width={14} height={14} alt="" />
                    </button>
                    <button className={styles.manageBtn} onClick={() => void remove(v)} disabled={busy} aria-label={`Remove ${v.label}`} data-testid="remove-view">
                      <TrashIcon size={14} />
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : (
          <AiChecks progress={progress} current={currentTargets} layout="row" ref={checksRef} />
        )}

        {retake && (
          <button className={styles.textLink} onClick={() => setRetake(null)} data-testid="cancel-retake">Cancel retake</button>
        )}

        {eligibility?.mode === "without_barcode" && !retake && (
          <p className={styles.continueNote}>
            Still can&apos;t get a clear barcode photo?{" "}
            <button className={styles.textLink} onClick={props.onVerify} disabled={busy} data-testid="continue-without-barcode">Verify with the evidence we have</button>
          </p>
        )}

        {props.demo && <p className={styles.continueNote} data-testid="demo-notice">Demo scan — images are not uploaded or saved.</p>}
        {error && <p className={styles.error} role="alert">{error}</p>}
        <p className="sr-only" aria-live="polite">{announce}</p>
      </div>
      {retrySheet && (
        <RetryCard variant="sheet" testId="retry-sheet" items={retrySheet}
          action={{ label: "Retry scan", icon: "scan", onClick: () => { setRetrySheet(null); poorStreak.current = 0; }, testId: "retry-sheet-action" }}
          secondary={{ label: "Upload from gallery instead", onClick: () => { setRetrySheet(null); props.onUseUpload(); }, testId: "retry-sheet-gallery" }}
          onDismiss={() => setRetrySheet(null)} />
      )}
    </div>
  );
}
