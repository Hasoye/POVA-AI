"use client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, errorText, type Progress } from "./api";
import { RetryCard } from "./RetryCard";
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
  const [demo, setDemo] = useState(false); // DEMO_MODE deployments: show one restrained notice during the scan
  const [progress, setProgress] = useState<Progress | null>(null);
  const [mode, setMode] = useState<"camera" | "upload" | null>(null);
  const [cameraFirst, setCameraFirst] = useState(false);
  // Photo previews (object URLs) by image id, shared by camera and gallery so every view stays visible in both.
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const previewsRef = useRef(previews);
  previewsRef.current = previews;
  useEffect(() => () => Object.values(previewsRef.current).forEach((u) => URL.revokeObjectURL(u)), []);
  const [outcome, setOutcome] = useState<{ status: "completed" | "awaiting_auth"; stages: StageState[] } | null>(null);
  const [error, setError] = useState<{ message: string; code: string | null; stage: "start" | "verify" } | null>(null);
  const fail = (e: unknown, stage: "start" | "verify") =>
    setError({ message: errorText(e), code: e instanceof ApiError ? e.code : null, stage });

  useEffect(() => {
    const small = window.matchMedia("(max-width: 767px)").matches;
    const hasCamera = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
    setMode(small && hasCamera ? "camera" : "upload");
    setCameraFirst(small && hasCamera);
    api.createScan()
      .then((r) => { setScanId(r.scanId); setDemo(r.demo === true); setPhase("capture"); })
      .catch((e) => { fail(e, "start"); setPhase("error"); });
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
      fail(e, "verify");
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

  if (phase === "error" && error) {
    // A fixable problem, never a dead end: what to check, then one clear retry (a fresh scan — the failed one is closed).
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    const items = [
      offline || error.code !== "rate_limited" ? "Check that you're connected to the internet" : null,
      error.code === "rate_limited" ? "Wait a few minutes before trying again" : null,
      error.stage === "verify" ? "Use clear, well-lit photos of the front and back" : null,
      error.stage === "verify" ? "Keep the whole product inside the frame" : null,
      "If it keeps happening, wait a minute and try again"
    ].filter((t): t is string => !!t);
    return (
      <>
        <Nav />
        <section className={styles.desktop} data-testid="scan-error">
          <h1 className={styles.title}>{error.stage === "verify" ? "We couldn't finish that check" : "We couldn't start your scan"}</h1>
          <p className={styles.subtitle} role="alert">{error.message}</p>
          <RetryCard variant="page" items={items} testId="scan-retry"
            action={{ label: "Try again", icon: "scan", onClick: () => window.location.reload(), testId: "scan-retry-action" }} />
        </section>
      </>
    );
  }

  const capture =
    scanId && mode === "camera" ? (
      <CameraCapture scanId={scanId} demo={demo} progress={progress} onProgress={setProgress} onVerify={verifyNow}
        previews={previews} setPreviews={setPreviews}
        onUseUpload={() => setMode("upload")} onClose={() => router.push("/")} />
    ) : scanId && mode === "upload" ? (
      <>
        <Nav />
        <UploadCapture scanId={scanId} demo={demo} progress={progress} onProgress={setProgress} onVerify={verifyNow}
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
