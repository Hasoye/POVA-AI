"use client";
import { useCallback, useEffect, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { AUTO, autoInstruction, autoReducer, CAPTURED_TEXT, canRetryService, holdGuidance, initialAuto, isAutoRunning, ISSUE_TEXT, LIGHT_TEXT, lightingText, measureFrame, TRY_PHOTO_TEXT, UNCERTAIN_SURFACE_TEXT, type AutoMemory, type ServiceKind, type ShownGuidance } from "@/lib/scan/autocapture";
import { CHECK_LABELS, retryChecklist, verificationEligibility, type QualityIssue } from "@/lib/scan/evidence";
import { IDLE_ATTEMPT_MS } from "@/lib/scan/inspection";
import { setTorch as applyTorch, torchSupported, TORCH_OFF_UNSUPPORTED, type TorchState } from "@/lib/scan/torch";
import { AiChecks } from "./AiChecks";
import { RetryCard } from "./RetryCard";
import { AI_SERVICE_ERRORS, api, ApiError, errorText, toJpeg, type Progress, type ScanView } from "./api";
import { cameraSession, type CameraSnapshot } from "./camera-session";
import { dbg } from "./scan-debug";
import { scanMark } from "./timing";
import { CheckIcon, CrossIcon, FlashIcon, GalleryIcon, ScanIcon, TrashIcon } from "../Icons";
import styles from "./Scan.module.css";

/** Stable display order, shared in spirit with the upload grid: a retaken view keeps its place. */
const VIEW_ORDER = ["front", "back", "side", "top", "bottom", "cap", "seal", "barcode", "manufacturer", "expiry", "extra"];
const AUTO_VERIFY_MS = 900; // brief "Enough details captured" before the loader
const ANNOUNCE_MS = 700; // the live region speaks an instruction once it has settled (no chatter while framing)

/**
 * Dedicated mobile scanner — one tap to start, then hands-free. The camera stays open for the whole session.
 * After Start scan, a lightweight on-device loop (lib/scan/autocapture) samples the preview a few times a second
 * and captures a frame only when the product is in the guide, readable, steady and a view we don't have yet.
 * Each candidate frame goes to the server once (AI frame analysis); the server's progress then says what was
 * found and what to show next, and verification starts by itself when the shared eligibility rule says so.
 *
 * This component holds NO evidence rules: the next instruction is progress.next, eligibility is
 * verificationEligibility(progress). Only one upload is ever in flight. A small shutter stays available as a
 * manual fallback (unusual packaging, accessibility, auto-capture struggling), and gallery upload is unchanged.
 */
const SERVICE_ITEMS: Record<ServiceKind, string[]> = {
  config: ["Your photos and progress are kept", "The verification service needs attention — please try again later"],
  rate: ["Your photos and progress are kept", "The verification limit was reached for now"],
  temporary: ["Your photos and progress are kept", "Nothing more is sent until you tap Try again"],
  budget: ["Your photos and progress are kept", "This scan reached its verification limit"]
};
/** What the camera is doing before it shows a real frame (shown in the instruction pill). */
const CAMERA_TEXT: Partial<Record<CameraSnapshot["state"], string>> = {
  idle: "Starting camera…",
  awaiting_permission: "Allow camera access to scan",
  initialising: "Starting camera…",
  waiting_for_frame: "Starting camera…",
  needs_gesture: "Tap Start scan to turn on the camera",
  closed: "Starting camera…"
};
/** Camera states that need the person: explained plainly, with an explicit retry and the gallery. */
const CAMERA_PROBLEM: Partial<Record<CameraSnapshot["state"], { title: string; body: string }>> = {
  denied: { title: "Camera access is off",
    body: "Allow camera access for this site (on iPhone: the aA button › Website Settings › Camera, or Settings › Safari › Camera), then tap Try the camera again. Or add photos from your gallery." },
  unavailable: { title: "Camera not available",
    body: "Another app may be using it, or this browser can't open it. Try again, or add photos from your gallery instead." },
  interrupted: { title: "Camera paused",
    body: "The camera was interrupted, for example by a call or another app. Your photos are kept — tap Try the camera again to continue." }
};
const serviceKind = (code: string): ServiceKind =>
  code === "ai_unavailable" ? "config" : code === "ai_rate_limited" ? "rate" : code === "ai_budget_exhausted" ? "budget" : "temporary";

export function CameraCapture(props: {
  /** DEMO_MODE: show the "not uploaded or saved" notice. */
  demo?: boolean;
  /**
   * null until the person taps Start scan: opening (or reloading) the scanner prepares the camera only and creates
   * nothing. Start calls onStart(), which creates the scan once (or reuses this session's scan).
   */
  scanId: string | null;
  /** Creates (or returns) this session's scan. Single-flight in the parent; resolves null when it couldn't. */
  onStart: () => Promise<string | null>;
  /** The scan was restored after a reload: Start reads "Continue scan" and creates nothing. */
  resumed?: boolean;
  /** Resumed, but the person wants a different product: closes this session and starts a fresh one in place. */
  onStartOver?: () => void;
  progress: Progress | null;
  onProgress: (p: Progress) => void;
  onVerify: () => void;
  onUseUpload: () => void;
  onClose: () => void;
  /** Returning to the camera within a scan (e.g. from the gallery): resume hands-free scanning without another tap. */
  autoStart?: boolean;
  /**
   * Capture has finished (verification, the code step, the result): the camera is released and the flashlight
   * switched off, while the screen stays as it is behind the next step. Back to capture → the camera reopens.
   */
  suspended?: boolean;
  /** Views already captured in this scan (kept by the parent across camera remounts): never captured twice. */
  memory?: React.MutableRefObject<AutoMemory>;
  /** An AI service problem reported outside the camera (verification attempt, or the status check before scanning). */
  serviceError?: { code: string; diag: string | null; retryAfterSeconds: number | null; at: number } | null;
  previews: Record<string, string>;
  setPreviews: React.Dispatch<React.SetStateAction<Record<string, string>>>;
}) {
  const { scanId, progress, onProgress, onVerify, previews, setPreviews } = props;
  const videoRef = useRef<HTMLVideoElement>(null);
  const inFlight = useRef(false); // single-flight guard (the reducer enforces it too)
  // Leaving the scanner: abort what is in flight and ignore any late answer (the server may still have analysed it —
  // a request a provider already accepted can't be recalled — but nothing here reacts to it, and nothing new is sent).
  const alive = useRef(true);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; pending.current?.abort(); };
  }, []);
  const lastHeld = useRef(0);
  // A camera photo that only repeated a surface we already have (or showed no clear surface): the next capture
  // replaces it instead of piling up. (Repeated BACK photos are kept: they count as barcode attempts.)
  const disposable = useRef<string | null>(null);
  const autoStarted = useRef(false); // client guard: auto-verification fires once per eligible state
  const [auto, dispatch] = useReducer(autoReducer, props.memory?.current, initialAuto);
  const memory = props.memory;
  useEffect(() => {
    if (memory) memory.current = { accepted: auto.accepted, rejected: auto.rejected };
  }, [memory, auto.accepted, auto.rejected]);
  const [now, setNow] = useState(0);
  const [torch, setTorch] = useState<TorchState>(TORCH_OFF_UNSUPPORTED);
  const [busy, setBusy] = useState(false); // photo removal in progress
  const [managing, setManaging] = useState(false);
  const [retake, setRetake] = useState<ScanView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  const [flashNote, setFlashNote] = useState<string | null>(null);
  const [tipNote, setTipNote] = useState<string | null>(null); // a short pointer (e.g. to the shutter) after a choice
  const [stallSeen, setStallSeen] = useState(0); // analysed-photo count at which the person dismissed the "can't read" sheet

  // ---------------------------------------------------------------- camera (one stream per page, see camera-session)
  // The page's single camera session: a remount (Strict Mode, gallery ↔ camera) reuses the pending request or the
  // live stream instead of prompting again; leaving releases it; a late stream is stopped on arrival.
  const cam = cameraSession(dbg);
  const camera: CameraSnapshot = useSyncExternalStore(cam.subscribe, () => cam.snapshot, () => cam.snapshot);
  const cameraReady = camera.state === "ready";
  const suspended = props.suspended === true;
  // Latest torch state and track, for switching the flashlight off when capture ends (cleanup can't read state).
  const torchRef = useRef<{ on: boolean; track: MediaStreamTrack | null }>({ on: false, track: null });
  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;
  useEffect(() => {
    if (suspended) return; // capture finished: nothing held (the cleanup below released it)
    dbg("scanner_mount");
    const release = cam.acquire();
    cam.reopen();
    void cam.start();
    return () => {
      dbg("scanner_unmount");
      // Flashlight off first (the tracks are stopped one task later by the camera session as well).
      const t = torchRef.current;
      if (t.on && t.track) void applyTorch(t.track, false).catch(() => undefined);
      torchRef.current = { on: false, track: t.track };
      release();
    };
  }, [cam, suspended]);
  useEffect(() => {
    void cam.attach(videoRef.current);
  }, [cam, camera.stream]);
  useEffect(() => () => { void cam.attach(null); }, [cam]);
  const stream = camera.stream;
  useEffect(() => {
    const track = stream?.getVideoTracks()[0];
    if (!track) { setTorch(TORCH_OFF_UNSUPPORTED); return; }
    setTorch({ supported: torchSupported(track), on: false });
    // If the camera stream ends (device unplugged, OS takes the camera…), never keep a stale "flash on".
    const off = () => setTorch(TORCH_OFF_UNSUPPORTED);
    track.addEventListener("ended", off);
    return () => track.removeEventListener("ended", off);
  }, [stream]);
  // "Ready" means a decoded frame is on screen (not merely a granted stream): only then can Start capture.
  useEffect(() => {
    if (camera.stream) scanMark("camera");
    if (!cameraReady) return;
    scanMark("first_frame");
    dbg("camera_ready");
    dispatch({ type: "camera_ready" });
  }, [cameraReady, camera.stream]);

  // Start: the ONE intentional tap. It also plays a preview that autoplay refused (Safari needs that gesture), then
  // creates this session's scan (single-flight in the parent), then hands-free scanning begins once a real frame is
  // on screen. Double taps do nothing more: one tap = at most one scan request.
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);
  const [wantStart, setWantStart] = useState(props.autoStart === true && props.scanId !== null);
  async function onStartTap() {
    if (startingRef.current) return;
    startingRef.current = true;
    setStarting(true);
    scanMark("tap");
    dbg("start_tap", { camera: cam.snapshot.state, resumed: props.resumed === true });
    try {
      await cam.playFromGesture();
      const id = scanId ?? (await props.onStart());
      if (id && alive.current) setWantStart(true);
    } finally {
      startingRef.current = false;
      if (alive.current) setStarting(false);
    }
  }
  useEffect(() => {
    if (wantStart && cameraReady && scanId && auto.phase === "idle") dispatch({ type: "start" });
  }, [wantStart, cameraReady, scanId, auto.phase]);

  useEffect(() => { torchRef.current = { on: torch.on, track: stream?.getVideoTracks()[0] ?? null }; }, [torch.on, stream]);
  async function toggleTorch() {
    const track = stream?.getVideoTracks()[0];
    if (!track || !torch.supported || suspended) return;
    const next = await applyTorch(track, !torch.on);
    // Resolved after capture ended (or the scanner was left): never leave the light on.
    if (!alive.current || torchRef.current.track !== track || suspendedRef.current) {
      if (next.on) void applyTorch(track, false).catch(() => undefined);
      return;
    }
    torchRef.current = { on: next.on, track };
    setTorch(next);
    if (next.on) dispatch({ type: "acted", now: performance.now() }); // light added: reassess soon, don't wait it out
    if (!next.supported) {
      setFlashNote("Flashlight not available");
      setTimeout(() => setFlashNote(null), 1800);
    }
  }

  // ---------------------------------------------------------------- derived (server progress + shared rules)
  const views = [...(progress?.images ?? [])].sort((a, b) => VIEW_ORDER.indexOf(a.view) - VIEW_ORDER.indexOf(b.view));
  const latest = progress?.images.at(-1) ?? null;
  const eligibility = progress ? verificationEligibility(progress) : null;
  // The server's inspection decides when nothing further is worth capturing: every detail in, or the rest isn't
  // reasonably obtainable. Either way verification starts by itself — no button, no confirmation.
  const complete = eligibility?.mode === "complete" || eligibility?.mode === "with_limitations";
  const next = progress ? progress.next : null;
  const started = views.some((v) => v.usable);
  // ONE contextual instruction, composed by the server's inspection from what the product and photos showed.
  const step = next?.short ?? "Show the front of the product";
  const checkingText = started ? "Analysing packaging…" : "Checking product details…";
  // Until a real frame is on screen, the pill says what the camera is doing (never a scanning instruction).
  // Capture finished (camera released on purpose): no camera status — the pill keeps the scan's own state.
  const cameraText = suspended ? undefined : CAMERA_TEXT[camera.state];
  const raw = flashNote ? { tone: "warn" as const, text: flashNote }
    : cameraText ? { tone: "neutral" as const, text: cameraText }
    : tipNote ? { tone: "neutral" as const, text: tipNote }
    : autoInstruction(auto, retake ? `Retake: ${retake.label}` : step, now, checkingText);
  // Low light: suggest the flashlight only when this device has one and it is off (copy only; same pill).
  const candidate = raw.text === LIGHT_TEXT ? { ...raw, text: lightingText(torch.supported && !torch.on) } : raw;
  // Stable guidance: competing neutral instructions don't flicker; camera state, processing and problems show at once.
  const shownRef = useRef<ShownGuidance | null>(null);
  const urgent = !!cameraText || !!flashNote || auto.phase === "capturing" || auto.phase === "analyzing_frame" || auto.phase === "verifying" || auto.phase === "ready_to_verify";
  const shown = holdGuidance(shownRef.current, candidate, now, urgent);
  shownRef.current = shown;
  const said = shown.msg;
  const running = isAutoRunning(auto);
  const checking = auto.phase === "capturing" || auto.phase === "analyzing_frame";
  const currentTargets = complete || retake ? [] : next?.targets ?? ["product_identity", "packaging"];
  // Sample while scanning runs and the photo manager is closed (the reducer ignores samples while busy/paused).
  // Sampling starts as soon as the camera is live (before the tap: steadiness only, nothing is captured).
  // Nothing readable and the inspection has stopped: no more automatic captures (manual shutter only), so an
  // unreadable product can't keep sending frames.
  const autoOff = complete && progress?.inspection.noEvidence === true;
  const askingFirst = progress?.inspection.noEvidence === true && (progress?.inspection.analysed ?? 0) >= 2 && stallSeen === 0; // the sheet is open
  const sampling = (running || auto.phase === "idle") && !managing && cameraReady && !autoOff && !askingFirst;

  useEffect(() => { dispatch({ type: "eligibility", complete: complete && progress?.inspection.noEvidence !== true }); }, [complete, progress?.inspection.noEvidence]);
  // A service problem found outside the camera pauses the camera too (verification failed, or known before starting).
  const serviceError = props.serviceError;
  useEffect(() => {
    if (!serviceError) return;
    dispatch({ type: "service", now: performance.now(), kind: serviceKind(serviceError.code), retryAfterMs: serviceError.retryAfterSeconds ? serviceError.retryAfterSeconds * 1000 : null,
      text: errorText(new ApiError(503, serviceError.code)), diag: serviceError.diag });
  }, [serviceError]);
  const imageIds = (progress?.images ?? []).map((i) => i.id).join(",");
  useEffect(() => { if (progress) dispatch({ type: "present", imageIds: imageIds ? imageIds.split(",") : [] }); }, [imageIds, progress]);
  useEffect(() => { dispatch({ type: "retake", on: !!retake }); }, [retake]);

  // ---------------------------------------------------------------- sampling loop (on device, tiny frames)
  useEffect(() => {
    if (!sampling) return;
    const canvas = document.createElement("canvas");
    canvas.width = AUTO.sampleW;
    canvas.height = AUTO.sampleH;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const t = setInterval(() => {
      const v = videoRef.current;
      const at = performance.now();
      setNow(at);
      if (!ctx || !v || !v.videoWidth || document.hidden) return;
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      dispatch({ type: "sample", now: at, m: measureFrame(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height) });
    }, AUTO.sampleMs);
    return () => clearInterval(t);
  }, [sampling]);


  // Automatic verification: only when the shared rule over SERVER progress says the evidence is complete; the
  // server gate re-checks on /analyze. Fires once; re-arms only if eligibility is lost.
  const noEvidence = progress?.inspection.noEvidence === true;
  useEffect(() => {
    if (!complete) {
      autoStarted.current = false;
      return;
    }
    // Nothing could be read at all: never verify by itself — the person chooses (see the "can't read" sheet).
    if (retake || busy || managing || checking || autoStarted.current || noEvidence) return;
    const t = setTimeout(() => {
      if (autoStarted.current) return;
      autoStarted.current = true;
      onVerify();
      dispatch({ type: "verifying" }); // stop automatic capture
    }, AUTO_VERIFY_MS);
    return () => clearTimeout(t);
  }, [complete, retake, busy, managing, checking, onVerify, noEvidence]);

  // Screen readers hear the instruction once it settles, not every framing flicker.
  useEffect(() => {
    const t = setTimeout(() => setAnnounce(said.text), ANNOUNCE_MS);
    return () => clearTimeout(t);
  }, [said.text]);

  // ---------------------------------------------------------------- capture (automatic or manual; one at a time)
  const capture = useCallback(async () => {
    const v = videoRef.current;
    if (inFlight.current) return;
    // Never capture without a real frame and a scan: hand the turn back (no penalty) instead of waiting forever.
    if (!v || !v.videoWidth || !scanId || cam.snapshot.state !== "ready") { dispatch({ type: "busy", now: performance.now() }); return; }
    inFlight.current = true;
    scanMark("capture");
    dispatch({ type: "upload_started" });
    setError(null);
    // A poor photo, or a camera photo that only repeated a surface, is replaced — not piled up.
    const target = retake ?? (latest && (!latest.usable || latest.id === disposable.current) ? latest : null);
    const before = new Set((progress?.items ?? []).filter((i) => i.captured).map((i) => i.item));
    const surfacesBefore = new Set((progress?.surfaces ?? []).filter((x) => x.confirmed).map((x) => x.surface));
    let preview = "";
    const abort = new AbortController();
    pending.current = abort;
    try {
      const t0 = performance.now();
      const blob = await toJpeg(v, v.videoWidth, v.videoHeight);
      const tEncoded = performance.now();
      preview = URL.createObjectURL(blob);
      const p = await api.uploadImage(scanId, blob, "camera", target ? target.request : next?.request ?? "show_front", target?.id, abort.signal);
      if (!alive.current) return; // left the scanner meanwhile
      scanMark("analysed");
      if (process.env.NODE_ENV !== "production") {
        console.info(`[scan:timing] encode=${Math.round(tEncoded - t0)}ms bytes=${blob.size} round_trip=${Math.round(performance.now() - tEncoded)}ms`);
      }
      const id = p.lastImage?.id ?? null;
      const added = preview;
      setPreviews((prev) => {
        if (target && prev[target.id]) URL.revokeObjectURL(prev[target.id] as string);
        const out = Object.fromEntries(Object.entries(prev).filter(([k]) => k !== target?.id));
        if (id) out[id] = added;
        return out;
      });
      preview = "";
      if (target) dispatch({ type: "removed", imageId: target.id });
      onProgress(p);
      setRetake(null);
      setManaging(false);
      const at = performance.now();
      const view = p.images.find((x) => x.id === id);
      disposable.current = null;
      // Received ≠ useful: the server says whether this photo added anything (an HTTP 200 alone proves nothing).
      const serverNew = p.lastImage?.newEvidence;
      if (!view || !p.lastImage?.usable) {
        const issue = (p.lastImage?.issues[0] ?? "blur") as QualityIssue;
        dispatch({ type: "poor", now: at, text: ISSUE_TEXT[issue] ?? ISSUE_TEXT.blur, issue }); // never counts against the product
        return;
      }
      // Progress = new evidence OR a newly confirmed physical surface (both server-judged). A retake/replacement
      // confirms what the new photo shows (its evidence may already have been ticked).
      const gained = target ? p.items.filter((i) => i.captured && view.found.includes(i.item)) : p.items.filter((i) => i.captured && !before.has(i.item));
      const newSurfaces = view.surfaces.filter((x) => !surfacesBefore.has(x));
      // A retake / replacement confirms what the new photo shows (its evidence was already counted before).
      const confirmsRetake = !!target && (retake !== null || !target.usable) && view.surfaces.length > 0;
      if (serverNew === true || confirmsRetake || (serverNew === undefined && (gained.length || newSurfaces.length))) {
        const mode = verificationEligibility(p).mode;
        const done = (mode === "complete" || mode === "with_limitations") && !p.inspection.noEvidence;
        dispatch({ type: "gained", now: at, imageId: id, text: CAPTURED_TEXT, complete: done });
        setAnnounce(`${view.label} captured. ${gained.map((g) => CHECK_LABELS[g.item].done).join(", ")}. ${done ? "Reviewing collected details." : p.next ? p.next.short + "." : ""}`);
      } else {
        // Nothing new: say WHY, in the person's terms. The surface named is the one OBSERVED in the photo.
        const repeated = view.surfaces.length > 0;
        const barcode = !view.surfaces.includes("front") && (view.view === "barcode" || p.next?.view === "barcode");
        // Only a photo that added NOTHING (server-judged) may be replaced by the next one — so a repeated or
        // unsuccessful capture never erases evidence another photo holds.
        if (id && !barcode && (!repeated || !view.surfaces.includes("back"))) disposable.current = id;
        // Never just "already captured": say the next physical movement (the server's inspection has already taken
        // this photo into account, so its instruction is the next useful view).
        dispatch({ type: "nothing_new", now: at,
          // The server's next instruction whenever it has one (Phase 33: an uncertain surface used to replace it with a
          // generic line, hiding contextual requests such as "Show manufacturer details (usually on the back)").
          text: p.next?.short ?? (repeated || barcode ? "Show another side" : UNCERTAIN_SURFACE_TEXT) });
      }
    } catch (e) {
      if (!alive.current || abort.signal.aborted) return;
      const at = performance.now();
      if (e instanceof ApiError && AI_SERVICE_ERRORS.has(e.code)) {
        // The AI service failed (not the photo): stop at once — no more automatic or manual requests until allowed.
        dispatch({ type: "service", now: at, kind: serviceKind(e.code), retryAfterMs: e.retryAfterSeconds ? e.retryAfterSeconds * 1000 : null, text: errorText(e), diag: e.diag });
      } else if (e instanceof ApiError && e.code === "analysis_in_progress") dispatch({ type: "busy", now: at });
      else if (e instanceof ApiError && (e.code === "frame_unreadable" || e.status >= 500)) dispatch({ type: "failed", now: at });
      else {
        dispatch({ type: "error", now: at, text: errorText(e) });
        setError(errorText(e));
      }
    } finally {
      if (preview) URL.revokeObjectURL(preview);
      if (pending.current === abort) pending.current = null;
      inFlight.current = false;
    }
  }, [cam, latest, next, onProgress, progress, retake, scanId, setPreviews]);

  // A view the scanner already has, held for a while: nothing is sent, but the server may count it as an idle
  // attempt so a detail the product doesn't have (a barcode, say) never keeps the person waiting. No AI request.
  const heldFor = auto.phase === "product_detected" && auto.stuckSince !== null ? now - auto.stuckSince : 0;
  useEffect(() => {
    // A little longer than the server's own minimum gap, so each report counts (none is refused as too early).
    if (!scanId || complete || retake || managing || busy || heldFor < IDLE_ATTEMPT_MS || now - lastHeld.current < IDLE_ATTEMPT_MS + 1500) return;
    lastHeld.current = now;
    const abort = new AbortController();
    pending.current = abort;
    api.held(scanId, abort.signal).then((p) => { if (alive.current) onProgress(p); }).catch(() => undefined);
  }, [heldFor, now, complete, retake, managing, busy, scanId, onProgress]);

  // The state machine decides WHEN; this effect performs the capture it asked for.
  useEffect(() => {
    if (auto.phase === "capturing") void capture();
  }, [auto.phase, capture]);

  async function remove(v: ScanView) {
    if (!scanId) return;
    setError(null);
    setBusy(true);
    try {
      const p = await api.removeImage(scanId, v.id);
      setPreviews((prev) => {
        if (prev[v.id]) URL.revokeObjectURL(prev[v.id] as string);
        return Object.fromEntries(Object.entries(prev).filter(([k]) => k !== v.id));
      });
      dispatch({ type: "removed", imageId: v.id }); // that view may be captured again
      onProgress(p);
      setRetake(null);
      if (p.images.length === 0) setManaging(false);
      setAnnounce(`${v.label} removed. ${p.next?.short ?? ""}`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  // "Can't find it?" (the barcode): the inspection moves on; never recorded as "not printed". No AI request.
  const canSkip = !!scanId && running && !checking && !retake && !managing && (progress?.inspection.skippable ?? []).includes("barcode");
  const [skipping, setSkipping] = useState(false);
  async function skipBarcode() {
    if (!scanId || skipping) return;
    setSkipping(true);
    setError(null);
    try {
      const p = await api.skip(scanId, "barcode");
      if (!alive.current) return;
      onProgress(p);
      setAnnounce(`Continuing without the barcode. ${p.next?.short ?? ""}`);
    } catch (e) {
      if (alive.current) setError(errorText(e));
    } finally {
      if (alive.current) setSkipping(false);
    }
  }
  // Nothing at all could be read from several photos (an unfamiliar or unreadable product): explain and offer the
  // alternatives instead of asking again and again. Finishing is the person's choice and can only give an
  // "unable to verify" result — never a verdict the photos don't support.
  const analysed = progress?.inspection.analysed ?? 0;
  // Shown once after two such photos, and again when the inspection has stopped (then: finish, gallery or manual photo).
  const stalled = noEvidence && !checking && !managing && auto.pauseReason !== "service"
    && (complete ? stallSeen < analysed : analysed >= 2 && stallSeen === 0);

  const showStartOver = !!(props.resumed && props.onStartOver && !running && !starting && !wantStart);
  // Anything to show under the camera? Usually not — then the camera fills the screen (Phase 33).
  const hasBelow = managing || !!retake || canSkip || showStartOver || !!props.demo || !!error;

  // ---------------------------------------------------------------- render
  const problem = suspended ? null : CAMERA_PROBLEM[camera.state] ?? null;
  const unavailable = problem !== null;
  const canStart = (cameraReady || camera.state === "needs_gesture") && !starting;
  const frameState = auto.phase === "accepted" || auto.phase === "ready_to_verify" || auto.phase === "verifying" ? "accepted"
    : auto.phase === "stabilising" || checking ? "locked" : "searching";
  const retryItems = auto.pauseReason === "failed"
    ? ["Try another view of the product", "Keep the label facing the camera"]
    : auto.pauseReason === "poor" ? retryChecklist(progress?.lastImage?.issues ?? [], progress?.next ?? null) : null;
  const service = auto.pauseReason === "service" ? auto.service : null;
  const serviceRetry = service ? canRetryService(auto, now) : false;
  const serviceWait = service && Number.isFinite(service.until) ? Math.max(0, Math.ceil((service.until - now) / 1000)) : null;
  return (
    <div className={styles.mobile} data-testid="camera-capture" data-auto-phase={auto.phase} data-camera={camera.state}>
      <div className={`${styles.camera} ${hasBelow ? "" : styles.cameraFull}`} data-testid="camera-view">
        <video ref={videoRef} className={styles.video} playsInline muted aria-label="Camera preview" />
        <div className={styles.topBar}>
          <button className={`${styles.iconBtn} ${styles.glass} ${torch.on ? styles.flashOn : ""}`} onClick={toggleTorch} disabled={!torch.supported}
            aria-label={torch.supported ? (torch.on ? "Turn flashlight off" : "Turn flashlight on") : "Flashlight not available"}
            aria-pressed={torch.supported ? torch.on : undefined} title={torch.supported ? undefined : "Flashlight not available"} data-testid="flash">
            <FlashIcon color="currentColor" />
          </button>
          {/* Closes on the touch itself (pointerup) as well as on click: a touch always delivers pointerup, while the
              synthesised click can be withheld by mobile browsers while the camera view keeps updating. Closing is
              idempotent, so the click that may follow does nothing more. */}
          <button className={styles.iconBtn} onClick={props.onClose}
            onPointerUp={(e) => {
              if (e.pointerType === "mouse" || !e.isPrimary) return;
              const r = e.currentTarget.getBoundingClientRect(); // released on the X itself (not slid off it)
              if (e.clientX >= r.left - 8 && e.clientX <= r.right + 8 && e.clientY >= r.top - 8 && e.clientY <= r.bottom + 8) props.onClose();
            }}
            aria-label="Close scanner" data-testid="close-scanner"><CrossIcon size={20} color="#fff" /></button>
        </div>

        {unavailable ? (
          <div className={styles.unavailable} role="alert" data-testid="camera-unavailable" data-reason={camera.state}>
            <p className={styles.unavailableTitle}>{problem.title}</p>
            <p className={styles.unavailableBody}>{problem.body}</p>
            {/* An explicit tap is the only way the camera is asked for again: no automatic re-request, no loop. */}
            <button className={styles.unavailableBtn} onClick={() => { dbg("camera_retry_tap", { from: camera.state }); void cam.retry(); }} data-testid="camera-retry">
              <ScanIcon /> Try the camera again
            </button>
            <button className={styles.unavailableBtn} onClick={props.onUseUpload} data-testid="fallback-photos">
              <img src="/figma/upload-purple.svg" width={20} height={20} alt="" /> Add photos
            </button>
          </div>
        ) : (
          <div className={styles.frame} data-state={frameState} data-running={running} data-testid="scan-frame" aria-hidden>
            <span className={`${styles.corner} ${styles.tl}`} />
            <span className={`${styles.corner} ${styles.tr}`} />
            <span className={`${styles.corner} ${styles.bl}`} />
            <span className={`${styles.corner} ${styles.br}`} />
            {checking && <span className={styles.scanLine} />}
          </div>
        )}

        {/* Control cluster: the one instruction (glass pill) directly above the centre control. */}
        <div className={styles.controls}>
          {!unavailable && (
            <p className={`${styles.glass} ${styles.instructionPill} ${said.tone !== "neutral" ? styles[`tone_${said.tone}`] : ""}`}
              data-testid="camera-guidance" data-tone={said.tone} aria-hidden="true">
              {said.tone === "ok" && <CheckIcon size={14} />}
              <span>{said.text}</span>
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
            {!unavailable && (auto.phase === "idle" || auto.phase === "starting_camera" ? (
              // The one tap: starts hands-free scanning. Disappears once scanning runs.
              <button className={styles.tapBtn} onClick={() => void onStartTap()} disabled={!canStart} aria-busy={starting || undefined} data-testid="scanner-start">
                <ScanIcon /> {starting || (wantStart && !running) ? "Starting…" : props.resumed ? "Continue scan" : "Start scan"}
              </button>
            ) : complete && !retake && !noEvidence ? (
              <span className={styles.statusPill} data-testid="scan-complete">Product scanned <CheckIcon size={14} /></span>
            ) : (
              // Subtle manual fallback: never the primary workflow.
              <button className={`${styles.shutter} ${styles.glass}`} onClick={() => dispatch({ type: "manual" })} disabled={checking || busy || auto.pauseReason === "service"}
                aria-label={retake ? `Capture ${retake.label} now` : "Capture this view now"} data-testid="manual-capture">
                <span className={styles.shutterDot} aria-hidden />
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Hidden mirror of the server's progress (tests and diagnostics only) and the screen-reader announcer: kept
          outside the visible area so an empty bottom band never appears. */}
      {!managing && <AiChecks progress={progress} current={currentTargets} layout="row" mirror />}
      <p className="sr-only" aria-live="polite" data-testid="scan-announcer">{announce}</p>
      {hasBelow && <div className={styles.below}>
        {managing ? (
          <div className={styles.manage} data-testid="photo-manager">
            <div className={styles.manageHead}>
              <span>Your photos</span>
              <button className={styles.textLink} onClick={() => setManaging(false)} data-testid="close-photos">Done</button>
            </div>
            <ul className={styles.manageList}>
              {views.map((v) => {
                // A barcode attempt that didn't read: a photo of the barcode/back while the barcode is still needed.
                const unreadable = v.usable && !v.found.includes("barcode") && (v.view === "barcode" || (v.surfaces.includes("back") && next?.view === "barcode"));
                const note = !v.usable ? "Retake needed" : unreadable ? "Barcode not readable" : v.found.map((f) => CHECK_LABELS[f].done).join(" · ") || "No new details";
                return (
                  <li key={v.id} className={styles.manageItem} data-testid="photo-item" data-view={v.view} data-usable={v.usable}>
                    {previews[v.id] ? <img src={previews[v.id]} alt="" className={styles.manageThumb} /> : <span className={styles.manageThumb} aria-hidden />}
                    <span className={styles.manageText}>
                      <span className={styles.manageLabel}>{v.label}</span>
                      <span className={`${styles.manageNote} ${!v.usable || unreadable ? styles.manageWarn : ""}`}>{note}</span>
                    </span>
                    <button className={styles.manageBtn} onClick={() => { setRetake(v); setManaging(false); }} disabled={busy || unavailable || checking}
                      aria-label={`Retake ${v.label}`} data-testid="retake-view">
                      <img src="/figma/upload-purple.svg" width={14} height={14} alt="" />
                    </button>
                    <button className={styles.manageBtn} onClick={() => void remove(v)} disabled={busy || checking} aria-label={`Remove ${v.label}`} data-testid="remove-view">
                      <TrashIcon size={14} />
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        {retake && (
          <button className={styles.textLink} onClick={() => setRetake(null)} data-testid="cancel-retake">Cancel retake</button>
        )}
        {canSkip && (
          <button className={styles.quietAction} onClick={() => void skipBarcode()} disabled={skipping} data-testid="skip-barcode">
            Can&apos;t find the barcode?
          </button>
        )}
        {showStartOver && props.onStartOver && (
          <button className={styles.textLink} onClick={props.onStartOver} data-testid="start-over">Start a new scan instead</button>
        )}

        {props.demo && <p className={styles.continueNote} data-testid="demo-notice">Demo scan — images are not uploaded or saved.</p>}
        {error && <p className={styles.error} role="alert">{error}</p>}
      </div>}
      {service && (
        // AI service problem — never presented as a photo problem. Photos and progress are kept; nothing is sent
        // until the person explicitly tries again after the cool-down (configuration / budget: not from here).
        <RetryCard variant="sheet" testId="service-sheet" title={auto.message?.text ?? "Verification is temporarily unavailable."}
          lead={service.diag ? `Code ${service.diag}` : undefined}
          items={SERVICE_ITEMS[service.kind]}
          action={service.kind === "config" || service.kind === "budget"
            ? { label: "Close scanner", icon: "scan", onClick: props.onClose, testId: "service-close" }
            : { label: serviceRetry ? "Try again" : `Try again in ${serviceWait ?? 0}s`, icon: "scan", disabled: !serviceRetry, testId: "service-retry",
                onClick: () => { dispatch({ type: "resume", now: performance.now() }); if (complete) props.onVerify(); } }} />
      )}
      {!service && stalled && (
        <RetryCard variant="sheet" testId="stall-sheet" title={complete ? "We couldn't read this product's details" : "We can't read this product's details yet"}
          lead={complete ? "You can finish now — the result will say the product couldn't be verified — or try again." : undefined}
          items={["Show the side with the product name", "Move somewhere brighter", "Bring the product slightly closer"]}
          action={complete
            ? { label: "Finish scan", icon: "scan", onClick: () => { setStallSeen(analysed); props.onVerify(); }, testId: "stall-finish" }
            : { label: TRY_PHOTO_TEXT, icon: "scan", onClick: () => { setStallSeen(analysed); setTipNote("Tap the shutter when the label is clear"); window.setTimeout(() => setTipNote(null), 5000); dispatch({ type: "resume", now: performance.now() }); }, testId: "stall-photo" }}
          secondary={{ label: "Upload from gallery instead", onClick: () => { setStallSeen(analysed); props.onUseUpload(); }, testId: "stall-gallery" }}
          onDismiss={() => setStallSeen(analysed)} />
      )}
      {!stalled && retryItems && (
        <RetryCard variant="sheet" testId="retry-sheet" items={retryItems}
          lead={auto.pauseReason === "failed" ? "We couldn't read the last few views. Nothing is wrong with your product." : undefined}
          action={{ label: "Retry scan", icon: "scan", onClick: () => dispatch({ type: "resume" }), testId: "retry-sheet-action" }}
          secondary={{ label: "Upload from gallery instead", onClick: () => { dispatch({ type: "resume" }); props.onUseUpload(); }, testId: "retry-sheet-gallery" }}
          onDismiss={() => dispatch({ type: "resume" })} />
      )}
    </div>
  );
}
