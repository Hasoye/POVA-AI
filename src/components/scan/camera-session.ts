/**
 * The scanner's camera, owned ONCE per document — not per React mount.
 *
 * Why: a component that calls getUserMedia in its own mount effect starts a second, concurrent permission request
 * whenever it is mounted twice (React Strict Mode in development, switching to the gallery and back, a remount after
 * an error) and can report "ready" before any frame exists. On iPhone Safari that shows up as a permission sheet
 * that never settles and a preview that flickers. Here:
 *
 *   • one request at a time: a pending getUserMedia is shared by every mount (no second prompt);
 *   • reference-counted: the stream stops when the last user releases it — deferred by one task, so Strict Mode's
 *     unmount/remount keeps the same stream instead of stopping and re-requesting it;
 *   • a stream that arrives after the scanner was closed is stopped at once (never left running);
 *   • "ready" only once a real video frame has been decoded (requestVideoFrameCallback, or a playing element with
 *     dimensions); a rejected play() becomes "needs_gesture" and the Start tap plays it (the one intentional action);
 *   • a denial is final for this page: it is never re-requested automatically (no permission loop) — only from an
 *     explicit "Try the camera again" tap;
 *   • waiting for the person to answer the permission prompt has NO timeout; only waiting for frames after access was
 *     granted is bounded (FRAME_TIMEOUT_MS), and that failure offers a retry.
 *
 * Framework-free and dependency-injected, so its state machine is unit tested without a browser.
 */
export type CameraState =
  | "idle" // nothing requested yet
  | "awaiting_permission" // getUserMedia pending (the person may be reading the prompt)
  | "initialising" // stream granted, attaching to the preview
  | "waiting_for_frame" // playing, no decoded frame yet
  | "ready" // a real frame is on screen
  | "needs_gesture" // play() refused without a user gesture (Start will play it)
  | "denied" // the person (or a policy) refused camera access
  | "unavailable" // no camera / in use elsewhere / unsupported / no frames in time
  | "interrupted" // the track ended or was muted by the system (call, other app, lock screen)
  | "closed"; // released because the scanner was left

export interface CameraSnapshot { state: CameraState; stream: MediaStream | null; reason: string | null; requests: number }

/** The parts of a <video> element the session uses (structural, so tests can pass a small fake). */
export interface VideoLike {
  play(): Promise<void>;
  readonly videoWidth: number;
  readonly videoHeight: number;
  readonly readyState: number;
  srcObject: unknown;
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
  requestVideoFrameCallback?: (cb: () => void) => number;
}
export interface CameraDeps {
  getUserMedia: ((c: MediaStreamConstraints) => Promise<MediaStream>) | null;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (t: unknown) => void;
  log?: (event: string, data?: Record<string, unknown>) => void;
}

export const FRAME_TIMEOUT_MS = 10_000;
const CONSTRAINTS: MediaStreamConstraints = { video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 } }, audio: false };

export class CameraSession {
  private snap: CameraSnapshot = { state: "idle", stream: null, reason: null, requests: 0 };
  private listeners = new Set<() => void>();
  private owners = 0;
  private stopTimer: unknown = null;
  private pending: Promise<void> | null = null;
  private generation = 0; // bumps on close: late async results of an older generation are discarded
  private video: VideoLike | null = null;
  private frameTimer: unknown = null;
  private detachVideo: (() => void) | null = null;
  constructor(private deps: CameraDeps) {}

  get snapshot(): CameraSnapshot { return this.snap; }
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private set(patch: Partial<CameraSnapshot>) {
    const before = this.snap.state;
    this.snap = { ...this.snap, ...patch };
    if (patch.state && patch.state !== before) this.deps.log?.("camera_state", { from: before, to: patch.state, reason: this.snap.reason });
    for (const l of this.listeners) l();
  }

  /** A mount wants the camera. Returns its release function. */
  acquire(): () => void {
    this.owners += 1;
    if (this.stopTimer !== null) { this.deps.clearTimeout(this.stopTimer); this.stopTimer = null; }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.owners -= 1;
      // Deferred: a Strict Mode remount (or a quick camera ↔ gallery switch) re-acquires before this runs.
      if (this.owners === 0) this.stopTimer = this.deps.setTimeout(() => { this.stopTimer = null; if (this.owners === 0) this.close(); }, 0);
    };
  }

  /** Requests the camera once. Never re-requests after a denial (that needs retry() from an explicit tap). */
  async start(): Promise<void> {
    const s = this.snap.state;
    if (s === "denied" || s === "unavailable" || s === "interrupted") return;
    if (this.snap.stream || this.pending) return this.pending ?? undefined;
    const getUserMedia = this.deps.getUserMedia;
    if (!getUserMedia) { this.set({ state: "unavailable", reason: "unsupported" }); return; }
    const gen = this.generation;
    this.set({ state: "awaiting_permission", reason: null, requests: this.snap.requests + 1 });
    this.deps.log?.("camera_request", { n: this.snap.requests });
    this.pending = (async () => {
      try {
        const stream = await getUserMedia(CONSTRAINTS);
        if (gen !== this.generation || this.owners === 0) {
          // Late arrival: the scanner was left while the person was deciding. Release it at once.
          for (const t of stream.getTracks()) t.stop();
          this.deps.log?.("camera_late_stream_released");
          return;
        }
        this.deps.log?.("stream_start", { tracks: stream.getVideoTracks().length });
        for (const t of stream.getVideoTracks()) {
          t.addEventListener("ended", () => { if (this.snap.stream === stream) this.set({ state: "interrupted", reason: "ended" }); });
          t.addEventListener("mute", () => { if (this.snap.stream === stream && this.snap.state === "ready") this.set({ state: "interrupted", reason: "muted" }); });
          t.addEventListener("unmute", () => {
            if (this.snap.stream !== stream || this.snap.state !== "interrupted" || this.snap.reason !== "muted") return;
            this.set({ state: "waiting_for_frame", reason: null });
            this.watchFrames();
          });
        }
        this.set({ state: "initialising", stream });
        if (this.video) void this.attach(this.video);
      } catch (e) {
        if (gen !== this.generation) return;
        const name = e instanceof Error ? e.name : "";
        const denied = name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError";
        this.set({ state: denied ? "denied" : "unavailable", reason: name || "error" });
      } finally {
        this.pending = null;
      }
    })();
    return this.pending;
  }

  /** The mounted preview element (one at a time). Plays the stream and waits for a real frame. */
  async attach(video: VideoLike | null): Promise<void> {
    if (this.video !== video) { this.detachVideo?.(); this.detachVideo = null; }
    this.video = video;
    const stream = this.snap.stream;
    if (!video || !stream) return;
    // One play() per (element, stream): the session and the component may both attach the same pair; and after a
    // refusal only the Start gesture plays again (playFromGesture) — never an automatic retry loop.
    if (this.attaching && this.attaching.video === video && this.attaching.stream === stream) {
      // Re-attached (Strict Mode, a remount keeping the element): keep the single play(); resume frame watching.
      const done = this.attaching.done;
      void done.then(() => { if (this.video === video && this.snap.stream === stream && this.snap.state === "waiting_for_frame") this.watchFrames(); });
      return done;
    }
    if (video.srcObject !== stream) video.srcObject = stream;
    const done = this.play(video, stream);
    this.attaching = { video, stream, done };
    return done;
  }

  private attaching: { video: VideoLike; stream: MediaStream; done: Promise<void> } | null = null;

  private async play(video: VideoLike, stream: MediaStream): Promise<void> {
    try {
      await video.play();
      if (this.snap.stream === stream && this.snap.state !== "ready") this.set({ state: "waiting_for_frame", reason: null });
      this.watchFrames();
    } catch (e) {
      if (this.snap.stream !== stream) return;
      const name = e instanceof Error ? e.name : "";
      // Autoplay refused (e.g. low-power mode, no gesture yet): the Start tap plays it. Not a failure, not a loop.
      if (name === "NotAllowedError") this.set({ state: "needs_gesture", reason: name });
      else if (name !== "AbortError") this.set({ state: "unavailable", reason: name || "play_failed" });
    }
  }

  /** From the Start tap (a user gesture): plays a preview that autoplay refused. */
  async playFromGesture(): Promise<boolean> {
    if (this.snap.state !== "needs_gesture" || !this.video) return this.snap.state === "ready";
    try {
      await this.video.play();
      this.set({ state: "waiting_for_frame", reason: null });
      this.watchFrames();
      return true;
    } catch {
      this.set({ state: "unavailable", reason: "play_refused" });
      return false;
    }
  }

  private watchFrames() {
    const video = this.video;
    if (!video || this.snap.state === "ready") return;
    if (this.frameTimer !== null) this.deps.clearTimeout(this.frameTimer);
    const gen = this.generation;
    let done = false;
    const ready = () => {
      if (done || gen !== this.generation || !this.snap.stream) return;
      if (!video.videoWidth || !video.videoHeight || video.readyState < 2) return;
      done = true;
      if (this.frameTimer !== null) { this.deps.clearTimeout(this.frameTimer); this.frameTimer = null; }
      this.detachVideo?.();
      this.detachVideo = null;
      this.set({ state: "ready", reason: null });
    };
    if (typeof video.requestVideoFrameCallback === "function") {
      video.requestVideoFrameCallback(() => ready());
    }
    const events = ["loadeddata", "playing", "timeupdate", "resize"] as const;
    for (const ev of events) video.addEventListener(ev, ready);
    this.detachVideo = () => { for (const ev of events) video.removeEventListener(ev, ready); };
    ready();
    // Bounded wait for frames AFTER access was granted (never for the permission prompt itself).
    this.frameTimer = this.deps.setTimeout(() => {
      this.frameTimer = null;
      if (!done && gen === this.generation && this.snap.stream) this.set({ state: "unavailable", reason: "no_frames" });
    }, FRAME_TIMEOUT_MS);
  }

  /** Explicit "Try the camera again" (a tap): one new attempt, never automatic. */
  async retry(): Promise<void> {
    this.releaseStream();
    this.set({ state: "idle", reason: null, stream: null });
    await this.start();
  }

  private releaseStream() {
    this.attaching = null;
    const stream = this.snap.stream;
    if (stream) {
      for (const t of stream.getTracks()) {
        // A flashlight that is on is switched off before the track stops (some browsers keep the light on otherwise).
        try {
          const settings = (t.getSettings?.() ?? {}) as MediaTrackSettings & { torch?: boolean };
          if (settings.torch === true) void t.applyConstraints({ advanced: [{ torch: false } as MediaTrackConstraintSet] }).catch(() => undefined);
        } catch { /* not supported: stopping the track is enough */ }
        t.stop();
      }
      this.deps.log?.("stream_stop");
    }
    if (this.frameTimer !== null) { this.deps.clearTimeout(this.frameTimer); this.frameTimer = null; }
    this.detachVideo?.();
    this.detachVideo = null;
    if (this.video && this.video.srcObject) this.video.srcObject = null;
  }

  /** The scanner was left: stop everything; anything still pending is discarded when it arrives. */
  close() {
    this.generation += 1;
    this.releaseStream();
    this.video = null;
    // A denial stays known for this page (so coming back never re-prompts in a loop); everything else resets.
    const keep = this.snap.state === "denied" ? "denied" : "closed";
    this.set({ state: keep, stream: null, reason: keep === "denied" ? this.snap.reason : null });
  }

  /** Re-opening the scanner in the same page after it was closed (not after a denial). */
  reopen() {
    if (this.snap.state === "closed") this.set({ state: "idle", reason: null });
  }
}

let shared: CameraSession | null = null;
/** The page's one camera session (browser only). */
export function cameraSession(log?: CameraDeps["log"]): CameraSession {
  // Never a process-wide instance on the server (it would be shared between requests); it is inert there anyway.
  if (typeof window === "undefined") return new CameraSession({ getUserMedia: null, setTimeout: () => null, clearTimeout: () => undefined });
  shared ??= new CameraSession({
    getUserMedia: typeof navigator !== "undefined" && navigator.mediaDevices?.getUserMedia ? (c) => navigator.mediaDevices.getUserMedia(c) : null,
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (t) => window.clearTimeout(t as number),
    log
  });
  return shared;
}
