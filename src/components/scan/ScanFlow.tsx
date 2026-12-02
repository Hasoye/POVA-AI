"use client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { AI_SERVICE_ERRORS, api, ApiError, ERROR_TEXT, errorText, newKey, type Progress } from "./api";
import { dbg } from "./scan-debug";
import { clearSession, loadSession, saveSession } from "./scan-session";
import { ScanDebugOverlay } from "./ScanDebugOverlay";
import { resetScanMarks, scanMark } from "./timing";
import { RetryCard } from "./RetryCard";
import { CameraCapture } from "./CameraCapture";
import { UploadCapture } from "./UploadCapture";
import { VerificationProgress } from "./VerificationProgress";
import { VerifyModal } from "./VerifyModal";
import type { AutoMemory } from "@/lib/scan/autocapture";
import type { StageState } from "@/lib/scan/stages";
import { Footer } from "../Footer";
import { Nav } from "../Nav";
import styles from "./Scan.module.css";

type Phase = "capture" | "analyzing" | "analyzing_wait" | "verify" | "error" | "blocked";

/**
 * Flow 1: Start scan → adaptive capture → analysis → verification gate → result (PRD §5).
 * Mobile with a camera uses guided capture; desktop (or no camera) uses photo upload.
 *
 * Opening (or reloading) this page prepares the camera only. The scan record is created when the person
 * intentionally starts: the Start scan tap, or the first gallery photo (ensureScan — single-flight, so double taps
 * and remounts never create a second scan). An unused scanner therefore never consumes the scan-creation allowance,
 * however often the page is reloaded. A reload during an active scan resumes that scan (scan-session.ts).
 */
export function ScanFlow() {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("capture");
  const [scanId, setScanId] = useState<string | null>(null);
  const scanIdRef = useRef<string | null>(null);
  const [resumed, setResumed] = useState(false);
  const [epoch, setEpoch] = useState(0); // a new session in place remounts the capture views (fresh local state)
  const [blocked, setBlocked] = useState<{ until: number } | null>(null);
  const [demo, setDemo] = useState(false); // DEMO_MODE deployments: show one restrained notice during the scan
  const [progress, setProgress] = useState<Progress | null>(null);
  const [mode, setMode] = useState<"camera" | "upload" | null>(null);
  const [cameraFirst, setCameraFirst] = useState(false);
  // Hands-free scanning starts with ONE tap. Coming back to the camera (e.g. from the gallery) resumes it directly.
  const [resumeCamera, setResumeCamera] = useState(false);
  const autoMemory = useRef<AutoMemory>({ accepted: [], rejected: [] });
  // AI service problems (verification attempt, or known before scanning): shown as such, never as a photo problem,
  // and the scan with its evidence is kept so the person can continue later.
  const [serviceError, setServiceError] = useState<{ code: string; diag: string | null; retryAfterSeconds: number | null; at: number } | null>(null);
  // Photo previews (object URLs) by image id, shared by camera and gallery so every view stays visible in both.
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const previewsRef = useRef(previews);
  previewsRef.current = previews;
  useEffect(() => () => Object.values(previewsRef.current).forEach((u) => URL.revokeObjectURL(u)), []);
  const [outcome, setOutcome] = useState<{ status: "completed" | "awaiting_auth"; stages: StageState[] } | null>(null);
  const [error, setError] = useState<{ message: string; code: string | null; stage: "start" | "verify" } | null>(null);
  const fail = (e: unknown, stage: "start" | "verify") =>
    setError({ message: errorText(e), code: e instanceof ApiError ? e.code : null, stage });

  // One scanning session = one scan, created on intent. The key and the guards live in refs, so React Strict Mode's
  // double effects and remounts change nothing.
  const sessionKey = useRef<string | null>(null);
  const creating = useRef<Promise<string | null> | null>(null);
  const restoring = useRef<Promise<void> | null>(null);
  const initialised = useRef(false);
  // The result opens once (no duplicate navigation from the progress screen, the code step or a status follow-up).
  const navigated = useRef(false);

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    dbg("scanflow_mount");
    return () => { alive.current = false; dbg("scanflow_unmount"); };
  }, []);
  useEffect(() => {
    if (initialised.current) return;
    initialised.current = true;
    resetScanMarks();
    scanMark("page");
    const small = window.matchMedia("(max-width: 767px)").matches;
    const hasCamera = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
    setMode(small && hasCamera ? "camera" : "upload");
    setCameraFirst(small && hasCamera);
    // A reload during an active scan: resume it (read-only request; nothing is created). Anything else is discarded.
    const stored = loadSession();
    if (stored) {
      restoring.current = api.scanProgress(stored.scanId)
        .then((r) => {
          // Analysed but not yet revealed (anonymous scan waiting for verification): continue THAT step — the scan and
          // its result are kept; nothing is analysed again. Completed: straight to the result.
          if (r.status === "awaiting_auth" || r.status === "completed" || r.status === "analyzing") {
            scanIdRef.current = stored.scanId;
            setScanId(stored.scanId);
            dbg("scan_resumed_after_analysis", { status: r.status });
            void followAnalysis(stored.scanId);
            return;
          }
          if (r.status !== "capturing" || !r.progress) { clearSession(); dbg("scan_resume_discarded", { status: r.status }); return; }
          sessionKey.current = stored.key;
          scanIdRef.current = stored.scanId;
          setScanId(stored.scanId);
          setProgress(r.progress);
          setResumed(true);
          dbg("scan_resumed", { images: r.progress.images.length });
        })
        .catch((e) => { clearSession(); dbg("scan_resume_discarded", { status: e instanceof ApiError ? e.code : "network" }); })
        .finally(() => { restoring.current = null; });
    }
    // DEMO_MODE deployments say so before anything is created (the scan itself is only created on Start).
    api.session().then((r) => { if (r.demo === true) setDemo(true); }).catch(() => undefined);
    // Known service problems up front (no generation request is made by this check).
    api.aiStatus()
      .then((st) => {
        if (st.state === "available") return;
        const code = st.state === "unavailable" ? "ai_unavailable" : st.state === "limited" ? "ai_rate_limited" : "ai_temporarily_unavailable";
        setServiceError({ code, diag: st.diag, retryAfterSeconds: st.retryAfterSeconds, at: Date.now() });
      })
      .catch(() => undefined);
  }, []);

  /** This session's scan: created once, on intent. Concurrent callers share one request; never retried by itself. */
  const ensureScan = useCallback(async (): Promise<string | null> => {
    if (restoring.current) await restoring.current;
    if (scanIdRef.current) return scanIdRef.current;
    if (creating.current) return creating.current;
    sessionKey.current ??= newKey();
    const key = sessionKey.current;
    dbg("scan_create_request");
    creating.current = api.createScan(key)
      .then((r) => {
        scanMark("scan_created");
        dbg(r.reused ? "scan_create_reused" : "scan_created");
        scanIdRef.current = r.scanId;
        saveSession({ scanId: r.scanId, key, createdAt: Date.now() });
        if (alive.current) { setScanId(r.scanId); setDemo(r.demo === true); }
        return r.scanId;
      })
      .catch((e: unknown) => {
        if (!alive.current) return null;
        if (e instanceof ApiError && e.code === "rate_limited") {
          // The scan-creation allowance (not an AI budget): explain, show when it is back, release the camera, and
          // wait for the person — nothing is retried automatically.
          dbg("scan_create_rate_limited", { retry_s: e.retryAfterSeconds });
          setBlocked({ until: Date.now() + Math.max(1, e.retryAfterSeconds ?? 60) * 1000 });
          setPhase("blocked");
          return null;
        }
        // A key that can no longer be used (session finished elsewhere, signed in/out, duplicate in flight): the
        // next attempt starts a new session.
        if (e instanceof ApiError && (e.code === "session_closed" || e.code === "session_pending" || e.code === "session_changed")) sessionKey.current = null;
        dbg("scan_create_failed", { code: e instanceof ApiError ? e.code : "network" });
        fail(e, "start");
        setPhase("error");
        return null;
      })
      .finally(() => { creating.current = null; });
    return creating.current;
  }, []);

  /** A clean new session in place (no page reload, so the camera permission isn't asked again). */
  const startAfresh = useCallback(() => {
    clearSession();
    sessionKey.current = null;
    scanIdRef.current = null;
    navigated.current = false;
    verifying.current = false;
    autoMemory.current = { accepted: [], rejected: [] };
    Object.values(previewsRef.current).forEach((u) => URL.revokeObjectURL(u));
    setPreviews({});
    setScanId(null);
    setProgress(null);
    setOutcome(null);
    setResumed(false);
    setResumeCamera(false);
    setError(null);
    setBlocked(null);
    resetScanMarks();
    scanMark("page");
    setEpoch((n) => n + 1);
    setPhase("capture");
    dbg("scan_start_afresh");
  }, []);

  // Close (X): immediate. The scanner is taken off screen at once — which stops automatic capture, aborts an upload in
  // flight, switches the flashlight off and releases the camera (CameraCapture's cleanup) — and nothing that answers
  // later may reopen anything or navigate (closing.current). Home was prefetched, so the navigation itself is quick.
  const closing = useRef(false);
  const [closed, setClosed] = useState(false);
  const closeScanner = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    navigated.current = true; // no late result / verification navigation from this session
    alive.current = false;
    clearSession(); // an abandoned session is never resumed
    dbg("scanner_close");
    setClosed(true); // unmounts the camera now: capture stops, torch off, tracks released, uploads aborted
    router.push("/");
    // Never left on a blank screen: if the in-app navigation hasn't completed shortly (slow network, cold server,
    // a stalled transition), leave by a full page load instead (Phase 34).
    window.setTimeout(() => { if (location.pathname.startsWith("/scan")) location.assign("/"); }, 2500);
  }, [router]);
  useEffect(() => { router.prefetch("/"); }, [router]);

  /** Straight to the result — once; the saved session ends here. */
  const openResult = useCallback((id: string) => {
    if (navigated.current) return;
    navigated.current = true;
    clearSession();
    dbg("result_open");
    router.push(`/result/${id}`);
  }, [router]);

  /**
   * Analysed, waiting for the person's verification (an anonymous scan). A scan started while signed in — or signed in
   * during scanning in any tab of this browser (the code verification attaches it then) — is already "completed" and
   * opens the result directly, so a signed-in session never sees this step.
   */
  const toVerification = useCallback(() => {
    verifying.current = true;
    setPhase("verify");
  }, []);

  /**
   * Where does this scan stand after analysis (or after an analyze answer that never arrived)? Read-only status
   * checks, bounded: awaiting verification → the verification step; completed → the result; capturing again → back
   * to capture (photos kept); failed → an explanation. Never starts another analysis.
   */
  const followAnalysis = useCallback(async (id: string) => {
    for (let i = 0; i < 90; i++) {
      let status: string;
      try { status = (await api.status(id)).status; } catch (e) {
        if (e instanceof ApiError && e.code === "not_found") { clearSession(); fail(e, "verify"); setPhase("error"); return; }
        status = "unknown";
      }
      if (!alive.current) return;
      if (status === "awaiting_auth") { toVerification(); return; }
      if (status === "completed") { openResult(id); return; }
      if (status === "capturing") { verifying.current = false; setPhase("capture"); return; }
      if (status === "failed") { clearSession(); fail(new ApiError(500, "analysis_failed"), "verify"); setPhase("error"); return; }
      await new Promise((r) => setTimeout(r, 1000)); // analysing (or unknown): look again shortly
    }
    fail(new ApiError(504, "analysis_slow"), "verify");
    setPhase("error");
  }, [openResult, toVerification]);

  // One verification per scan at a time (auto-verify on mobile, Verify now on desktop). The server also locks
  // the scan (capturing → analyzing), so a second request could never run a second analysis.
  const verifying = useRef(false);
  const verifyNow = useCallback(async () => {
    if (!scanId || verifying.current) return;
    verifying.current = true;
    setPhase("analyzing");
    setOutcome(null);
    try {
      const r = await api.analyze(scanId);
      // Analysed. The session stays remembered until the result is revealed, so a reload during verification
      // continues there instead of losing the scan.
      dbg("scan_analysed", { status: r.status });
      if (alive.current) setOutcome(r); // left the page meanwhile: the result is stored server-side, nothing to show here
    } catch (e) {
      if (!alive.current) return;
      // AI service problem during verification: no result was produced and the scan keeps its photos/evidence.
      // Back to capture with the problem shown; trying again is an explicit tap (never automatic).
      // The scan was already analysed or is being analysed (a repeated request, or the answer to the first one was
      // lost on the way): follow where it actually stands instead of showing an error.
      if (!(e instanceof ApiError) || e.code === "bad_state" || e.code === "analysis_in_progress") {
        dbg("analyze_recover", { code: e instanceof ApiError ? e.code : "network" });
        setPhase("analyzing_wait");
        void followAnalysis(scanId);
        return;
      }
      if (e instanceof ApiError && (AI_SERVICE_ERRORS.has(e.code) || e.code === "frame_unreadable")) {
        setServiceError({ code: AI_SERVICE_ERRORS.has(e.code) ? e.code : "ai_temporarily_unavailable", diag: e.diag, retryAfterSeconds: e.retryAfterSeconds, at: Date.now() });
        verifying.current = false;
        setPhase("capture");
        return;
      }
      // The server's evidence gate disagreed (e.g. photos changed in another tab): back to capture, guidance stays current.
      if (e instanceof ApiError && e.code === "evidence_required") {
        verifying.current = false; // evidence changed; allow a new attempt once it is sufficient again
        setPhase("capture");
        return;
      }
      fail(e, "verify");
      setPhase("error");
    }
  }, [scanId, followAnalysis]);

  const checksFinished = useCallback(() => {
    if (!scanId) return;
    if (outcome?.status === "completed") openResult(scanId);
    else toVerification();
  }, [outcome, scanId, openResult, toVerification]);

  // After the code is confirmed: the scan is attached to the account and its result shown. If it could not be attached
  // (the scan was started in another browser, or its 24-hour pre-verification window passed), say exactly that —
  // never send the person to a result page they can't open.
  const revealed = useCallback(async (claimed: string | null) => {
    const id = claimed ?? scanId;
    if (!id) return;
    if (claimed) { openResult(claimed); return; }
    try {
      const st = await api.status(id);
      if (st.status === "completed") { openResult(id); return; }
    } catch { /* falls through to the explanation */ }
    dbg("scan_claim_failed");
    clearSession();
    setError({ message: ERROR_TEXT.claim_failed ?? "", code: "claim_failed", stage: "verify" });
    setPhase("error");
  }, [openResult, scanId]);

  if (closed) return <div className={styles.closing} aria-busy="true" data-testid="scanner-closing" />;
  if (phase === "blocked" && blocked) return <ScanCreationPaused until={blocked.until} onRetry={startAfresh} onHome={closeScanner} />;

  if (phase === "error" && error) {
    // A fixable problem, never a dead end: what to check, then one clear retry (a fresh session, in place — no page
    // reload, so the camera isn't asked for again and nothing is created until Start is tapped).
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    const items = error.code === "claim_failed" ? ["Scan the product again in this browser", "Verify straight after the checks finish"] : [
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
            action={{ label: "Try again", icon: "scan", onClick: startAfresh, testId: "scan-retry-action" }} />
        </section>
      </>
    );
  }

  // The camera opens straight away; the scan record is created only when Start is tapped (or a photo is added).
  const capture =
    mode === "camera" ? (
      <CameraCapture key={epoch} suspended={phase !== "capture"} scanId={scanId} onStart={ensureScan} resumed={resumed} onStartOver={startAfresh} demo={demo} progress={progress} onProgress={setProgress} onVerify={verifyNow}
        previews={previews} setPreviews={setPreviews} autoStart={resumeCamera} memory={autoMemory} serviceError={serviceError}
        onUseUpload={() => { setResumeCamera(true); setMode("upload"); }} onClose={closeScanner} />
    ) : mode === "upload" ? (
      <>
        <Nav />
        <UploadCapture key={epoch} scanId={scanId} ensureScan={ensureScan} demo={demo} progress={progress} onProgress={setProgress} onVerify={verifyNow} serviceError={serviceError}
          previews={previews} setPreviews={setPreviews}
          onUseCamera={cameraFirst ? () => { setResumeCamera(true); setMode("camera"); } : undefined} />
        <Footer />
      </>
    ) : (
      <div className={styles.desktop} aria-busy="true"><p className={styles.subtitle}>Getting ready…</p></div>
    );

  return (
    <>
      {capture}
      {phase === "analyzing" && scanId && <VerificationProgress scanId={scanId} final={outcome?.stages ?? null} onFinished={checksFinished} />}
      {/* Following a scan whose analyze answer didn't arrive (or a reload during it): live stages, then followAnalysis routes on. */}
      {phase === "analyzing_wait" && scanId && <VerificationProgress scanId={scanId} final={null} onFinished={() => undefined} />}
      {phase === "verify" && <VerifyModal onRevealed={revealed} />}
      <ScanDebugOverlay />
    </>
  );
}

/**
 * The scan-creation allowance (20 new scans per hour per network) was reached. This is NOT the AI verification
 * budget and says nothing about any product. Shown instead of the camera (which is released), with the exact time
 * the allowance returns; "Try again" stays disabled until then and is never pressed for the person.
 */
function ScanCreationPaused(props: { until: number; onRetry: () => void; onHome: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  const left = Math.max(0, Math.ceil((props.until - now) / 1000));
  const ready = left === 0;
  const at = new Date(props.until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const wait = left >= 120 ? `${Math.ceil(left / 60)} minutes` : left >= 60 ? "about a minute" : `${left} seconds`;
  return (
    <>
      <Nav />
      <section className={styles.desktop} data-testid="scan-paused" data-retry-seconds={left}>
        <h1 className={styles.title}>New scans are paused for a moment</h1>
        <p className={styles.subtitle} role="alert">
          {ready ? "You can start a new scan now." : `Several scans were started from this network in a short time. You can start a new one at ${at} (in ${wait}).`}
        </p>
        <RetryCard variant="page" testId="scan-paused-card"
          items={[
            "This protects the service — it isn't about your product",
            "It isn't the verification limit: scans you already finished are unaffected",
            "The camera is off until you start again"
          ]}
          action={{ label: ready ? "Start a new scan" : `Try again at ${at}`, icon: "scan", disabled: !ready, onClick: props.onRetry, testId: "scan-paused-retry" }}
          secondary={{ label: "Back to home", onClick: props.onHome, testId: "scan-paused-home" }} />
      </section>
    </>
  );
}
