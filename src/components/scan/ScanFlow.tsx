"use client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, errorText, type Progress } from "./api";
import { CameraCapture } from "./CameraCapture";
import { UploadCapture } from "./UploadCapture";
import { VerificationProgress } from "./VerificationProgress";
import { VerifyModal } from "./VerifyModal";
import type { StageState } from "@/lib/scan/stages";
import { Footer } from "../Footer";
import { Nav } from "../Nav";
import styles from "./Scan.module.css";

type Phase = "starting" | "capture" | "analyzing" | "verify" | "error";

/**
 * Flow 1: Start scan → adaptive capture → analysis → verification gate → result (PRD §5).
 * Mobile with a camera uses guided capture; desktop (or no camera) uses photo upload.
 */
export function ScanFlow() {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("starting");
  const [scanId, setScanId] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [mode, setMode] = useState<"camera" | "upload" | null>(null);
  const [cameraFirst, setCameraFirst] = useState(false);
  // Photo previews (object URLs) by image id, shared by camera and gallery so every view stays visible in both.
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const previewsRef = useRef(previews);
  previewsRef.current = previews;
  useEffect(() => () => Object.values(previewsRef.current).forEach((u) => URL.revokeObjectURL(u)), []);
  const [outcome, setOutcome] = useState<{ status: "completed" | "awaiting_auth"; stages: StageState[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const small = window.matchMedia("(max-width: 767px)").matches;
    const hasCamera = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
    setMode(small && hasCamera ? "camera" : "upload");
    setCameraFirst(small && hasCamera);
    api.createScan()
      .then((r) => { setScanId(r.scanId); setPhase("capture"); })
      .catch((e) => { setError(errorText(e)); setPhase("error"); });
  }, []);

  // One verification per scan at a time (auto-verify on mobile, Verify now on desktop). The server also locks
  // the scan (capturing → analyzing), so a second request could never run a second analysis.
  const verifying = useRef(false);
  const verifyNow = useCallback(async () => {
    if (!scanId || verifying.current) return;
    verifying.current = true;
    setPhase("analyzing");
    setOutcome(null);
    try {
      setOutcome(await api.analyze(scanId));
    } catch (e) {
      // The server's evidence gate disagreed (e.g. photos changed in another tab): back to capture, guidance stays current.
      if (e instanceof ApiError && e.code === "evidence_required") {
        verifying.current = false; // evidence changed; allow a new attempt once it is sufficient again
        setPhase("capture");
        return;
      }
      setError(errorText(e));
      setPhase("error");
    }
  }, [scanId]);

  const checksFinished = useCallback(() => {
    if (outcome?.status === "completed") router.push(`/result/${scanId}`);
    else setPhase("verify");
  }, [outcome, router, scanId]);

  const revealed = useCallback((claimed: string | null) => {
    router.push(`/result/${claimed ?? scanId}`);
  }, [router, scanId]);

  if (phase === "error") {
    return (
      <>
        <Nav />
        <section className={styles.desktop}>
          <h1 className={styles.title}>Something went wrong</h1>
          <p className={styles.subtitle} role="alert">{error}</p>
          <button className={styles.verifyBtn} style={{ maxWidth: 320 }} onClick={() => window.location.reload()}>Start again</button>
        </section>
      </>
    );
  }

  const capture =
    scanId && mode === "camera" ? (
      <CameraCapture scanId={scanId} progress={progress} onProgress={setProgress} onVerify={verifyNow}
        previews={previews} setPreviews={setPreviews}
        onUseUpload={() => setMode("upload")} onClose={() => router.push("/")} />
    ) : scanId && mode === "upload" ? (
      <>
        <Nav />
        <UploadCapture scanId={scanId} progress={progress} onProgress={setProgress} onVerify={verifyNow}
          previews={previews} setPreviews={setPreviews}
          onUseCamera={cameraFirst ? () => setMode("camera") : undefined} />
        <Footer />
      </>
    ) : (
      <div className={styles.desktop} aria-busy="true"><p className={styles.subtitle}>Getting ready…</p></div>
    );

  return (
    <>
      {capture}
      {phase === "analyzing" && scanId && <VerificationProgress scanId={scanId} final={outcome?.stages ?? null} onFinished={checksFinished} />}
      {phase === "verify" && <VerifyModal onRevealed={revealed} />}
    </>
  );
}
