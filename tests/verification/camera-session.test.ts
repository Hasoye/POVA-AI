import { describe, expect, it, vi } from "vitest";
import { CameraSession, FRAME_TIMEOUT_MS, type CameraDeps } from "@/components/scan/camera-session";

/**
 * The scanner's camera lifecycle (Phase 31.1), without a browser: one permission request per page, Strict-Mode-safe
 * reuse, late streams released, "ready" only on a real frame, a refused play() handled, no permission loop.
 */
type Listener = () => void;
function fakeTrack() {
  const ls: Record<string, Listener[]> = {};
  return {
    stopped: false,
    stop() { this.stopped = true; },
    addEventListener(ev: string, fn: Listener) { (ls[ev] ??= []).push(fn); },
    emit(ev: string) { for (const f of ls[ev] ?? []) f(); }
  };
}
function fakeStream() {
  const track = fakeTrack();
  return { track, stream: { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream };
}
function fakeVideo(opts: { playRejects?: string; frames?: boolean } = {}) {
  const ls: Record<string, Listener[]> = {};
  const v = {
    srcObject: null as unknown,
    videoWidth: 0, videoHeight: 0, readyState: 0, paused: true,
    rejectNext: opts.playRejects ?? null as string | null,
    async play() {
      if (v.rejectNext) { const name = v.rejectNext; v.rejectNext = null; throw Object.assign(new Error(name), { name }); }
      v.paused = false;
    },
    addEventListener(ev: string, fn: Listener) { (ls[ev] ??= []).push(fn); },
    removeEventListener(ev: string, fn: Listener) { ls[ev] = (ls[ev] ?? []).filter((f) => f !== fn); },
    frame() { v.videoWidth = 1280; v.videoHeight = 720; v.readyState = 4; for (const f of ls.loadeddata ?? []) f(); }
  };
  return v;
}
function harness(gum: CameraDeps["getUserMedia"]) {
  const timers: { fn: () => void; ms: number; done: boolean }[] = [];
  const deps: CameraDeps = {
    getUserMedia: gum,
    setTimeout: (fn, ms) => { const t = { fn, ms, done: false }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) (t as { done: boolean }).done = true; }
  };
  const runTimers = (maxMs = Infinity) => { for (const t of [...timers]) if (!t.done && t.ms <= maxMs) { t.done = true; t.fn(); } };
  return { cam: new CameraSession(deps), runTimers, timers };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

describe("CameraSession", () => {
  it("one permission request even when mounted twice concurrently (React Strict Mode)", async () => {
    const d = deferred<MediaStream>();
    const gum = vi.fn(() => d.promise);
    const { cam, runTimers } = harness(gum);
    // mount → unmount → mount, while the permission prompt is still open
    const r1 = cam.acquire(); void cam.start();
    r1();
    const r2 = cam.acquire(); void cam.start();
    runTimers(0); // the deferred stop finds an owner again and does nothing
    expect(gum).toHaveBeenCalledTimes(1);
    expect(cam.snapshot.state).toBe("awaiting_permission");
    const { stream, track } = fakeStream();
    d.resolve(stream);
    await tick();
    expect(cam.snapshot.stream).toBe(stream);
    expect(track.stopped).toBe(false);
    r2();
  });

  it("waiting for the permission answer has no timeout (deliberating is not a failure)", async () => {
    const gum = vi.fn(() => new Promise<MediaStream>(() => undefined));
    const { cam, timers } = harness(gum);
    cam.acquire(); void cam.start();
    await tick();
    expect(cam.snapshot.state).toBe("awaiting_permission");
    expect(timers.filter((t) => t.ms === FRAME_TIMEOUT_MS)).toHaveLength(0);
  });

  it("'ready' only after a real decoded frame, not when the stream is granted", async () => {
    const { stream } = fakeStream();
    const { cam } = harness(async () => stream);
    const video = fakeVideo();
    cam.acquire();
    await cam.attach(video);
    await cam.start();
    await tick();
    expect(cam.snapshot.state).toBe("waiting_for_frame");
    video.frame();
    expect(cam.snapshot.state).toBe("ready");
  });

  it("a stream that arrives after the scanner was left is stopped at once", async () => {
    const d = deferred<MediaStream>();
    const { cam, runTimers } = harness(() => d.promise);
    const release = cam.acquire(); void cam.start();
    release(); runTimers(0); // left during the permission prompt
    expect(cam.snapshot.state).toBe("closed");
    const { stream, track } = fakeStream();
    d.resolve(stream);
    await tick();
    expect(track.stopped).toBe(true);
    expect(cam.snapshot.stream).toBeNull();
  });

  it("leaving releases the tracks (deferred one task so a remount can keep them)", async () => {
    const { stream, track } = fakeStream();
    const { cam, runTimers } = harness(async () => stream);
    const release = cam.acquire();
    await cam.start();
    release();
    expect(track.stopped).toBe(false);
    runTimers(0);
    expect(track.stopped).toBe(true);
    expect(cam.snapshot.state).toBe("closed");
  });

  it("a refused play() becomes needs_gesture; the Start tap plays it", async () => {
    const { stream } = fakeStream();
    const { cam } = harness(async () => stream);
    const video = fakeVideo({ playRejects: "NotAllowedError" });
    cam.acquire();
    await cam.attach(video);
    await cam.start();
    await tick();
    expect(cam.snapshot.state).toBe("needs_gesture");
    expect(await cam.playFromGesture()).toBe(true);
    video.frame();
    expect(cam.snapshot.state).toBe("ready");
  });

  it("a denial is never re-requested automatically — only by an explicit retry", async () => {
    const gum = vi.fn(async () => { throw Object.assign(new Error("denied"), { name: "NotAllowedError" }); });
    const { cam, runTimers } = harness(gum);
    const r = cam.acquire();
    await cam.start();
    expect(cam.snapshot.state).toBe("denied");
    await cam.start(); await cam.start(); // remounts / re-renders
    r(); runTimers(0);
    cam.acquire(); cam.reopen(); await cam.start(); // coming back to the scanner in the same page
    expect(cam.snapshot.state).toBe("denied");
    expect(gum).toHaveBeenCalledTimes(1);
    await cam.retry(); // the person tapped "Try the camera again"
    expect(gum).toHaveBeenCalledTimes(2);
  });

  it("no frames after access was granted: bounded, then 'unavailable' with a retry", async () => {
    const { stream } = fakeStream();
    const { cam, runTimers } = harness(async () => stream);
    cam.acquire();
    await cam.attach(fakeVideo());
    await cam.start();
    await tick();
    runTimers(FRAME_TIMEOUT_MS);
    expect(cam.snapshot.state).toBe("unavailable");
    expect(cam.snapshot.reason).toBe("no_frames");
  });

  it("a track that ends (call, other app) is 'interrupted', and no camera at all is 'unavailable'", async () => {
    const { stream, track } = fakeStream();
    const { cam } = harness(async () => stream);
    cam.acquire();
    const video = fakeVideo();
    await cam.attach(video);
    await cam.start();
    await tick();
    video.frame();
    track.emit("ended");
    expect(cam.snapshot.state).toBe("interrupted");

    const none = harness(null).cam;
    none.acquire();
    await none.start();
    expect(none.snapshot.state).toBe("unavailable");
    const busy = harness(async () => { throw Object.assign(new Error("x"), { name: "NotReadableError" }); }).cam;
    busy.acquire();
    await busy.start();
    expect(busy.snapshot.state).toBe("unavailable");
  });
});

describe("CameraSession attach", () => {
  it("one play() per element and stream, even when attached twice (session + component, Strict Mode)", async () => {
    const { stream } = fakeStream();
    const { cam } = harness(async () => stream);
    const video = fakeVideo({ playRejects: "NotAllowedError" });
    const play = vi.spyOn(video, "play");
    cam.acquire();
    void cam.attach(video);
    await cam.start();
    await cam.attach(video);
    await cam.attach(null);
    await cam.attach(video);
    await tick();
    expect(play).toHaveBeenCalledTimes(1);
    expect(cam.snapshot.state).toBe("needs_gesture"); // a refusal is not retried automatically
  });
  it("re-attaching the same element after detach keeps watching for the first frame", async () => {
    const { stream } = fakeStream();
    const { cam } = harness(async () => stream);
    const video = fakeVideo();
    cam.acquire();
    void cam.attach(video);
    await cam.start();
    await tick();
    await cam.attach(null);
    await cam.attach(video);
    await tick();
    video.frame();
    expect(cam.snapshot.state).toBe("ready");
  });
});
