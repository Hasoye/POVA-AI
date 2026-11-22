"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { verificationEligibility } from "@/lib/scan/evidence";
import { api, errorText, toJpeg, type Progress } from "./api";
import { AiChecks } from "./AiChecks";
import { CheckIcon, CrossIcon, FlashIcon, GalleryIcon, ScanIcon } from "../Icons";
import styles from "./Scan.module.css";

const FRAME_INTERVAL_MS = 1300;
const MAX_FRAMES_PER_RUN = 8;
const SCANNING_PROMPTS = ["Scanning product..", "Center the product...", "Avoid movement...", "Keep the product still..."];

/**
 * Adaptive guided capture (PRD §7–§9). No side count: after "Tap to scan" the camera captures
 * frames automatically and the server says which evidence is still missing; capture stops when
 * evidence is sufficient. Poor frames only produce guidance, never mismatches.
 */
export function CameraCapture(props: {
  scanId: string;
  progress: Progress | null;
  onProgress: (p: Progress) => void;
  onVerify: () => void;
  onUseUpload: () => void;
  onClose: () => void;
}) {
  const { scanId, progress, onProgress } = props;
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const runRef = useRef(false);
  const [camera, setCamera] = useState<"starting" | "ready" | "unavailable">("starting");
  const [scanning, setScanning] = useState(false);
  const [pill, setPill] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("no camera api");
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 } }, audio: false });
        if (cancelled) return stream.getTracks().forEach((t) => t.stop());
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
        setCamera("ready");
      } catch {
        if (!cancelled) setCamera("unavailable");
      }
    })();
    return () => {
      cancelled = true;
      runRef.current = false;
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const captureFrame = useCallback(async (hint: string | null): Promise<Progress | null> => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return null;
    const blob = await toJpeg(v, v.videoWidth, v.videoHeight);
    return api.uploadImage(scanId, blob, "guided", hint);
  }, [scanId]);

  const startScan = useCallback(async () => {
    if (runRef.current) return;
    runRef.current = true;
    setScanning(true);
    setError(null);
    let current = progress;
    let frames = 0;
    try {
      while (runRef.current && frames < MAX_FRAMES_PER_RUN && !(current?.sufficient ?? false)) {
        setPill(current?.guidance ?? SCANNING_PROMPTS[frames % SCANNING_PROMPTS.length] ?? null);
        const before = current?.items.filter((i) => i.captured).length ?? 0;
        const next = await captureFrame(current?.nextRequest ?? "show_front");
        frames++;
        if (!next) break;
        current = next;
        onProgress(next);
        const gained = next.items.filter((i) => i.captured).length > before;
        if (gained) {
          setPill("Product scanned");
          await new Promise((r) => setTimeout(r, 900)); // "moves immediately to next step after a second"
        } else {
          setPill(next.guidance ?? SCANNING_PROMPTS[frames % SCANNING_PROMPTS.length] ?? null);
          await new Promise((r) => setTimeout(r, FRAME_INTERVAL_MS));
        }
        if (next.offerFallbacks) break;
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      runRef.current = false;
      setScanning(false);
    }
  }, [captureFrame, onProgress, progress]);

  // Same rule the server enforces on the verify endpoint.
  const sufficient = progress ? verificationEligibility(progress).mode === "complete" : false;
  const next = progress?.next ?? null;
  const showFallbacks = camera === "unavailable" || (progress?.offerFallbacks ?? false);
  const scannedPill = !scanning && (progress?.imageCount ?? 0) > 0;

  return (
    <div className={styles.mobile} data-testid="camera-capture">
      <div className={styles.camera}>
        <video ref={videoRef} className={styles.video} playsInline muted aria-label="Camera preview" />
        <div className={styles.topBar}>
          <span className={styles.iconBtn} aria-hidden><FlashIcon /></span>
          <button className={styles.iconBtn} onClick={props.onClose} aria-label="Close scanner"><CrossIcon size={20} color="#fff" /></button>
        </div>
        <div className={styles.frame} aria-hidden>
          <span className={`${styles.corner} ${styles.tl}`} />
          <span className={`${styles.corner} ${styles.tr}`} />
          <span className={`${styles.corner} ${styles.bl}`} />
          <span className={`${styles.corner} ${styles.br}`} />
          {scanning && <span className={styles.scanLine} />}
        </div>
        {scanning && pill && <span className={`${styles.statusPill} ${styles.guidePill}`} role="status">{pill}</span>}
        <div className={styles.bottomBar}>
          <button className={styles.galleryBtn} onClick={props.onUseUpload} aria-label="Add photos manually"><GalleryIcon /></button>
          {scanning ? (
            <span className={styles.statusPill}>{pill === "Product scanned" ? <>Product scanned <CheckIcon size={14} /></> : "Scanning product.."}</span>
          ) : sufficient || scannedPill ? (
            sufficient ? (
              <span className={styles.statusPill}>Product scanned <CheckIcon size={14} /></span>
            ) : (
              <button className={styles.tapBtn} onClick={startScan} disabled={camera !== "ready"} data-testid="tap-to-scan"><ScanIcon /> Tap to scan</button>
            )
          ) : (
            <button className={styles.tapBtn} onClick={startScan} disabled={camera !== "ready"} data-testid="tap-to-scan"><ScanIcon /> Tap to scan</button>
          )}
        </div>
      </div>

      <div className={styles.below}>
        {sufficient && (
          <button className={styles.verifyBtn} onClick={props.onVerify} data-testid="verify-now">
            Verify now <img src="/figma/arrow-right-white.svg" width={20} height={20} alt="" />
          </button>
        )}
        <AiChecks progress={progress} />
        {progress?.productName && <span className={styles.productFound}>Identified: {progress.productName}</span>}
        {!sufficient && (
          <p className={styles.instruction}><span className={styles.dot} />
            {camera === "unavailable"
              ? "We couldn't open your camera. You can add photos instead."
              : next ? `${next.title}. ${next.reason} Keep it clearly within the frame.` : "Keep the product clearly within the frame."}
          </p>
        )}
        {error && <p className={styles.error} role="alert">{error}</p>}
        {showFallbacks && !sufficient && (
          <div className={styles.fallbacks}>
            <button className={styles.secondaryBtn} onClick={props.onUseUpload} data-testid="fallback-photos">Add photos manually</button>
          </div>
        )}
      </div>
    </div>
  );
}
