import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AUTO, autoInstruction, autoReducer, canRetryService, FRAME_UNREADABLE_TEXT, frameHint, hashDistance, initialAuto, isCapturing, ISSUE_TEXT, measureFrame,
  type AutoEvent, type AutoState, type FrameMetrics
} from "@/lib/scan/autocapture";
import { scanProgress } from "@/lib/scan/evidence";

const W = AUTO.sampleW, H = AUTO.sampleH;
/** Synthetic camera sample: `fill(x, y)` gives a grey level for each pixel (0–1 coordinates). */
function frame(fill: (x: number, y: number) => number): FrameMetrics {
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = Math.max(0, Math.min(255, fill(x / W, y / H)));
    rgba.set([v, v, v, 255], (y * W + x) * 4);
  }
  return measureFrame(rgba, W, H);
}
const inGuide = (x: number, y: number) => x > 0.12 && x < 0.88 && y > 0.12 && y < 0.82;
/** A textured "label" filling the guide; `seed` changes the printed pattern (a different side of the pack). */
const label = (seed: number, shift = 0) => frame((x, y) => {
  if (!inGuide(x, y)) return 120;
  const cell = Math.floor((x + shift) * 12) * 7 + Math.floor(y * 16) * 3;
  return ((cell * (seed * 13 + 5)) % 11) > 5 ? 220 : 60;
});
const FRONT = label(1), BACK = label(2), FRONT_MOVED = label(1, 0.004);

describe("on-device frame checks (presentation only; the server still judges every photo)", () => {
  it("a clear product label filling the guide is capturable", () => {
    expect(frameHint(FRONT)).toBeNull();
    expect(frameHint(BACK)).toBeNull();
  });
  it("too dark → better light; blown out → glare", () => {
    expect(frameHint(frame(() => 20))).toBe("dark");
    expect(frameHint(frame((x, y) => (inGuide(x, y) ? 255 : 120)))).toBe("glare");
  });
  it("nothing in frame / product too small / off to one side / blurred", () => {
    expect(frameHint(frame(() => 128))).toBe("no_product");
    expect(frameHint(frame((x, y) => (x > 0.45 && x < 0.55 && y > 0.42 && y < 0.52 ? (Math.floor(x * 300) % 2 ? 230 : 40) : 128)))).toBe("too_far");
    expect(frameHint(frame((x, y) => (x > 0.6 ? (Math.floor(x * 40 + y * 40) % 2 ? 220 : 60) : 128)))).toBe("off_centre");
    expect(frameHint(frame((x, y) => (inGuide(x, y) ? 128 + 50 * Math.sin(x * 40) * Math.sin(y * 30) : 128)))).toBe("blur");
  });
  it("tells a new view from the same view held slightly differently", () => {
    expect(hashDistance(FRONT.hash, FRONT.hash)).toBe(0);
    expect(hashDistance(FRONT.hash, FRONT_MOVED.hash)).toBeLessThan(AUTO.novelty);
    expect(hashDistance(FRONT.hash, BACK.hash)).toBeGreaterThanOrEqual(AUTO.novelty);
  });
});

/** Drive the state machine like the camera does: events at increasing times. */
function run(events: AutoEvent[], s: AutoState = initialAuto()) {
  return events.reduce(autoReducer, s);
}
const samples = (m: FrameMetrics, from: number, n: number): AutoEvent[] => Array.from({ length: n }, (_, i) => ({ type: "sample", now: from + i * AUTO.sampleMs, m }));
const started = () => run([{ type: "camera_ready" }, { type: "start" }]);
/** Steady product → capture → server analysing. */
function captureAt(s: AutoState, m: FrameMetrics, t: number) {
  let out = run(samples(m, t, AUTO.stableSamples + 1), s);
  expect(out.phase).toBe("capturing");
  out = autoReducer(out, { type: "upload_started" });
  expect(out.phase).toBe("analyzing_frame");
  return out;
}
const T = 10_000;

describe("hands-free capture state machine", () => {
  it("one Start tap: camera → idle → searching; no capture before it", () => {
    let s = initialAuto();
    expect(s.phase).toBe("starting_camera");
    s = run([{ type: "camera_ready" }, ...samples(FRONT, T, 10)], s);
    expect(s.phase).toBe("idle"); // waits for the one tap; never captures on its own before it
    s = autoReducer(s, { type: "start" });
    expect(s.phase).toBe("searching");
    expect(autoReducer(s, { type: "start" })).toBe(s);
  });

  it("captures only once the product has been steady for a moment", () => {
    let s = run(samples(FRONT, T, AUTO.stableSamples), started());
    expect(s.phase).toBe("stabilising");
    // Phase 31.2: a normal brief settle keeps the instruction; "Keep still" appears only if settling takes a moment.
    expect(autoInstruction(s, "Show the front of the product", T).text).toBe("Show the front of the product");
    expect(autoInstruction(s, "Show the front of the product", (s.stabilisingSince ?? T) + AUTO.keepStillAfterMs).text).toBe("Keep still for a moment");
    s = autoReducer(s, { type: "sample", now: T + 1000, m: FRONT });
    expect(isCapturing(s)).toBe(true);
    // A product that keeps moving is never captured.
    const moving = run(Array.from({ length: 12 }, (_, i) => ({ type: "sample" as const, now: T + i * 250, m: i % 2 ? FRONT : BACK })), started());
    expect(moving.phase).not.toBe("capturing");
  });

  it("never two uploads at once: frames and the manual shutter are ignored while one is analysed", () => {
    const s = captureAt(started(), FRONT, T);
    const after = run([...samples(BACK, T + 2000, 8), { type: "manual" }], s);
    expect(after.phase).toBe("analyzing_frame");
    expect(autoReducer(autoReducer(started(), { type: "manual" }), { type: "manual" }).phase).toBe("capturing"); // one pending capture, not two
  });

  it("accepted view → brief success → the server's next instruction, without a tap", () => {
    let s = captureAt(started(), FRONT, T);
    s = autoReducer(s, { type: "gained", now: T + 2000, imageId: "img-1", text: "Front captured", complete: false });
    expect(s.phase).toBe("accepted");
    expect(autoInstruction(s, "Now show the back of the box", T + 2100)).toEqual({ tone: "ok", text: "Front captured" });
    s = autoReducer(s, { type: "sample", now: T + 2000 + AUTO.acceptedMs + 10, m: FRONT });
    expect(s.phase).toBe("requesting_next_view");
    expect(autoInstruction(s, "Now show the back of the box", T + 4000).text).toBe("Now show the back of the box");
  });

  it("duplicate prevention: the same side again → the server's instruction stays, not another capture", () => {
    let s = captureAt(started(), FRONT, T);
    s = autoReducer(s, { type: "gained", now: T + 2000, imageId: "img-1", text: "Front captured", complete: false });
    s = run(samples(FRONT_MOVED, T + 4000, 20), s);
    expect(s.phase).toBe("product_detected");
    expect(autoInstruction(s, "Now show the back of the box", T + 4500).text).toBe("Now show the back of the box"); // first: what to show
    // Still the same side: the SERVER's contextual instruction stays (it adapts by itself as the view is held) —
    // no generic "turn the product" text that could contradict it.
    expect(autoInstruction(s, "Turn the box over to show the back", T + 4500 + AUTO.turnMs).text).toBe("Turn the box over to show the back");
    expect(autoInstruction(s, "Show a side panel of the box", T + 4500 + AUTO.stuckMs + 100).text).toBe("Show a side panel of the box");
    // Turn it → a new view → captured automatically.
    s = run(samples(BACK, T + 12_000, AUTO.stableSamples + 1), s);
    expect(isCapturing(s)).toBe(true);
  });

  it("cooldown: nothing is captured during the success state or right after a capture", () => {
    let s = captureAt(started(), FRONT, T);
    s = autoReducer(s, { type: "gained", now: T + 2000, imageId: "img-1", text: "Front captured", complete: false });
    s = run(samples(BACK, T + 2000, Math.floor(AUTO.acceptedMs / AUTO.sampleMs)), s);
    expect(s.phase).toBe("accepted");
    // A new view held steady DURING the success state is tracked (no capture yet)…
    expect(s.stable).toBeGreaterThanOrEqual(AUTO.stableSamples);
    // …and captured as soon as the minimum gap has passed — no fresh wait for stability, no fixed extra delay.
    const after = run(samples(BACK, T + 2000 + AUTO.acceptedMs, 3), s);
    expect(after.phase).toBe("capturing");
    expect(after.lastCaptureAt).toBe(T + 2000);
    // Never before the minimum gap, however steady.
    expect(AUTO.minGapMs).toBeGreaterThanOrEqual(AUTO.acceptedMs);
  });

  it("steadiness is tracked before the one tap (nothing captured) so a held product is captured right after it", () => {
    let s = autoReducer(initialAuto(), { type: "camera_ready" });
    s = run(samples(FRONT, T, 4), s);
    expect(s.phase).toBe("idle"); // never a capture before Start scan
    expect(s.stable).toBeGreaterThanOrEqual(AUTO.stableSamples);
    s = autoReducer(s, { type: "start" });
    s = autoReducer(s, { type: "sample", now: T + 1000, m: FRONT });
    expect(s.phase).toBe("capturing"); // first sample after the tap
  });

  it("a view that added nothing isn't sent again until the product moves", () => {
    let s = captureAt(started(), BACK, T);
    s = autoReducer(s, { type: "nothing_new", now: T + 2000, text: "Nothing new — turn the product" });
    expect(autoInstruction(s, "x", T + 2100).text).toBe("Nothing new — turn the product");
    s = run(samples(BACK, T + 4000, 12), s);
    expect(s.phase).toBe("product_detected");
  });

  it("a removed photo's view may be captured again", () => {
    let s = captureAt(started(), FRONT, T);
    s = autoReducer(s, { type: "gained", now: T + 2000, imageId: "img-1", text: "Front captured", complete: false });
    s = autoReducer(s, { type: "removed", imageId: "img-1" });
    s = run(samples(FRONT, T + 5000, AUTO.stableSamples + 1), s);
    expect(isCapturing(s)).toBe(true);
  });

  it("views remembered across camera remounts (e.g. after the gallery) are still not captured twice", () => {
    let s = captureAt(started(), FRONT, T);
    s = autoReducer(s, { type: "gained", now: T + 2000, imageId: "img-1", text: "Front captured", complete: false });
    const again = run([{ type: "camera_ready" }, { type: "start" }, ...samples(FRONT, T + 9000, 10)], initialAuto({ accepted: s.accepted, rejected: s.rejected }));
    expect(again.phase).toBe("product_detected");
    // …unless that photo was removed meanwhile (server progress no longer lists it).
    const gone = run([{ type: "present", imageIds: [] }, ...samples(FRONT, T + 12_000, AUTO.stableSamples + 1)], again);
    expect(isCapturing(gone)).toBe(true);
  });

  it("retake of a view ignores novelty (the same side is wanted again)", () => {
    let s = captureAt(started(), FRONT, T);
    s = autoReducer(s, { type: "gained", now: T + 2000, imageId: "img-1", text: "Front captured", complete: false });
    s = autoReducer(s, { type: "retake", on: true });
    s = run(samples(FRONT, T + 5000, AUTO.stableSamples + 1), s);
    expect(isCapturing(s)).toBe(true);
  });

  it("low light / glare / blur: a short corrective instruction once it persists, and no capture", () => {
    const dark = frame(() => 15);
    let s = autoReducer(started(), { type: "sample", now: T, m: dark });
    expect(autoInstruction(s, "Show the front of the product", T).text).toBe("Show the front of the product"); // one sample: no flicker
    s = run(samples(dark, T + 250, 20), s);
    expect(autoInstruction(s, "Show the front of the product", T + 6000).text).toBe("Move somewhere brighter");
    expect(s.phase).toBe("searching");
    const glare = frame((x, y) => (inGuide(x, y) ? 255 : 120));
    expect(autoInstruction(run(samples(glare, T, 3), started()), "x", T + 1000).text).toBe("Tilt the product slightly"); // live hint
    const blur = frame((x, y) => (inGuide(x, y) ? 128 + 50 * Math.sin(x * 40) * Math.sin(y * 30) : 128));
    // Motion blur = clearly softer than what the camera showed a moment ago.
    const shaken = run([...samples(FRONT, T, 1), ...samples(blur, T + 200, 3)], started());
    expect(shaken.phase).toBe("searching");
    expect(autoInstruction(shaken, "x", T + 1200).text).toBe("Keep still for a moment");
  });

  it("a poor photo from the server gives its fix; repeated poor photos (AUTO.maxPoor) pause auto-capture (retry / manual shutter stay)", () => {
    let s = captureAt(started(), FRONT, T);
    s = autoReducer(s, { type: "poor", now: T + 2000, text: ISSUE_TEXT.poor_lighting, issue: "poor_lighting" });
    expect(ISSUE_TEXT.blur).toBe("We need a clearer photo — keep still for a moment");
    expect(ISSUE_TEXT.glare).toBe("Tilt the product slightly");
    expect(s.phase).toBe("searching");
    expect(autoInstruction(s, "x", T + 2100).text).toBe("Move somewhere brighter");
    // Poor results don't block the same view (fix the light and hold it again).
    // Phase 33: the light fix stays on screen with no capture for the act window (time to find light / the flashlight).
    expect(run(samples(FRONT, T + 2000 + AUTO.poorMs, 4), s).phase).not.toBe("capturing");
    let t = T + 2000 + AUTO.lightActMs;
    for (let i = 1; i < AUTO.maxPoor; i++) {
      s = captureAt(s, FRONT, t);
      expect(s.phase).toBe("analyzing_frame");
      t += 1000;
      s = autoReducer(s, { type: "poor", now: t, text: ISSUE_TEXT.glare, issue: "glare" });
      t += AUTO.lightActMs;
    }
    expect(s).toMatchObject({ phase: "paused", pauseReason: "poor" });
    expect(run(samples(BACK, t + 9000, 10), s).phase).toBe("paused");
    expect(autoReducer(s, { type: "manual" }).phase).toBe("capturing"); // manual fallback still works
    expect(autoReducer(s, { type: "resume" }).phase).toBe("searching");
  });

  it("frame analysis failed: recoverable message and backoff, never a mismatch; repeated failures pause", () => {
    let s = captureAt(started(), FRONT, T);
    s = autoReducer(s, { type: "failed", now: T + 2000 });
    expect(s.phase).toBe("searching");
    expect(autoInstruction(s, "x", T + 2100)).toEqual({ tone: "bad", text: FRAME_UNREADABLE_TEXT });
    expect(FRAME_UNREADABLE_TEXT).toBe("We couldn't check that photo. Try another view.");
    expect(FRAME_UNREADABLE_TEXT).not.toMatch(/blur|steady|light|glare/i); // not a photo-quality message
    expect(run(samples(FRONT, T + 2000, 6), s).phase).not.toBe("capturing"); // backoff
    s = captureAt(s, FRONT, T + 2000 + AUTO.failBaseMs);
    s = autoReducer(s, { type: "failed", now: T + 6000 });
    expect(s).toMatchObject({ phase: "paused", pauseReason: "failed" }); // two unusable answers in a row
  });

  it("inspection complete (server eligibility) → 'Reviewing collected details…' → verifying; capture stops", () => {
    let s = captureAt(started(), BACK, T);
    s = autoReducer(s, { type: "gained", now: T + 2000, imageId: "img-2", text: "Back captured", complete: true });
    expect(s.phase).toBe("ready_to_verify");
    expect(autoInstruction(s, "x", T + 2100)).toEqual({ tone: "ok", text: "Reviewing collected details…" });
    expect(run(samples(label(3), T + 5000, 10), s).phase).toBe("ready_to_verify"); // no more automatic captures
    expect(autoReducer(s, { type: "manual" }).phase).toBe("ready_to_verify");
    s = autoReducer(s, { type: "verifying" });
    expect(s.phase).toBe("verifying");
    // Eligibility lost (a photo removed) before verifying → scanning resumes.
    expect(autoReducer(autoReducer(started(), { type: "eligibility", complete: true }), { type: "eligibility", complete: false }).phase).toBe("searching");
  });

  it("manual shutter: captures the current view on demand, bypassing detection", () => {
    const s = run(samples(frame(() => 128), T, 3), started()); // nothing detected
    expect(autoReducer(s, { type: "manual" })).toMatchObject({ phase: "capturing", manual: true });
  });
});

describe("poor quality never counts against the product", () => {
  it("instructions are about the photo only", () => {
    for (const t of [...Object.values(ISSUE_TEXT), FRAME_UNREADABLE_TEXT]) expect(t).not.toMatch(/fake|counterfeit|suspicious|mismatch|genuine|authentic/i);
  });
  it("a poor frame adds no evidence (server rule unchanged)", () => {
    const p = scanProgress({ packagingType: "box_carton", requireBatchExpiry: false, frames: [{ frameId: "1", issues: ["poor_lighting"], found: ["product_identity", "packaging", "barcode", "manufacturer"] }] });
    expect(p.items.every((i) => !i.captured)).toBe(true);
  });
  it("a failed frame analysis stores nothing and is reported as a classified failure (not evidence, not a verdict)", () => {
    const scans = readFileSync("src/lib/server/scans.ts", "utf8").replace(/\r\n/g, "\n");
    // (Phase 32: the photo upload runs alongside the AI request; a failed analysis still removes it and records nothing.)
    const call = scans.indexOf("guardedAnalyzeFrame(scanId, ");
    expect(call).toBeGreaterThan(0);
    const after = scans.slice(call, call + 500);
    expect(after).toMatch(/if \(!r\.ok\) \{\n\s+await stored\.then\(\(\) => storage\(\)\.remove\("scan-images", \[objectPath\]\)\)/);
    expect(after).toContain("throw aiScanError(r);");
    expect(after.indexOf("throw aiScanError(r);")).toBeLessThan(after.indexOf("await stored;"));
    expect(readFileSync("src/lib/server/http.ts", "utf8")).toMatch(/frame_unreadable: 503, ai_unavailable: 503, ai_rate_limited: 429/);
  });
});

describe("the camera component wiring", () => {
  const cam = readFileSync("src/components/scan/CameraCapture.tsx", "utf8");
  it("one camera per page: the component never calls getUserMedia itself (camera-session owns the one request)", () => {
    expect(cam).not.toMatch(/getUserMedia\(/);
    expect(cam).toMatch(/const release = cam\.acquire\(\);[\s\S]*?void cam\.start\(\);[\s\S]*?release\(\);/);
  });
  it("single-flight upload guard, never without a real frame and a scan, and machine-driven capture", () => {
    expect(cam).toMatch(/if \(inFlight\.current\) return;[\s\S]{0,200}?if \(!v \|\| !v\.videoWidth \|\| !scanId \|\| cam\.snapshot\.state !== "ready"\)[^\n]*\n\s*inFlight\.current = true;/);
    expect(cam).toMatch(/if \(auto\.phase === "capturing"\) void capture\(\);/);
  });
  it("sends small samples on device only; full frames go to the server only for a capture", () => {
    expect(cam).toMatch(/canvas\.width = AUTO\.sampleW;/);
    expect(cam.match(/api\.uploadImage\(/g)).toHaveLength(1);
  });
  it("Start scan once, then a subtle manual shutter (no Tap to scan per photo)", () => {
    expect(cam).toMatch(/data-testid="scanner-start"/);
    expect(cam).toMatch(/data-testid="manual-capture"/);
    expect(cam).not.toMatch(/Tap to scan|tap-to-scan/);
  });
  it("progress shows evidence checkpoints, never a side count", () => {
    expect(cam).not.toMatch(/of \d+ sides|\bsides\b/);
  });
});

describe("AI service failures stop the scanner (real-device incident: 10 photos sent into a 404)", () => {
  const svc = (s: AutoState, kind: "config" | "rate" | "temporary" | "budget", now: number, retryAfterMs: number | null = null) =>
    autoReducer(s, { type: "service", now, kind, retryAfterMs, text: "Verification service is unavailable.", diag: kind === "config" ? "AI-404" : null });

  it("a provider/configuration failure (e.g. HTTP 404) stops automatic capture immediately", () => {
    let s = captureAt(started(), FRONT, T);
    s = svc(s, "config", T + 2000);
    expect(s).toMatchObject({ phase: "paused", pauseReason: "service", service: { kind: "config", diag: "AI-404" } });
    // A steady product in front of the camera for a long time: no capture, ever.
    for (let t = T + 2000; t < T + 120_000; t += 5000) {
      s = run(samples(BACK, t, 8), s);
      expect(isCapturing(s), `at ${t}`).toBe(false);
    }
    expect(autoInstruction(s, "x", T + 60_000)).toEqual({ tone: "bad", text: "Verification service is unavailable." });
  });
  it("no manual-shutter bypass, and no resume for configuration or budget problems", () => {
    for (const kind of ["config", "budget"] as const) {
      const s = svc(captureAt(started(), FRONT, T), kind, T + 2000);
      expect(autoReducer(s, { type: "manual" }).phase, kind).toBe("paused");
      expect(autoReducer(s, { type: "resume", now: T + 10_000_000 }).phase, kind).toBe("paused");
      expect(canRetryService(s, T + 10_000_000), kind).toBe(false);
    }
  });
  it("rate limit / temporary outage: paused for the cool-down (or Retry-After), then ONE explicit try", () => {
    let s = svc(captureAt(started(), FRONT, T), "rate", T + 2000, 45_000);
    expect(autoReducer(s, { type: "manual" }).phase).toBe("paused");
    expect(autoReducer(s, { type: "resume", now: T + 30_000 }).phase).toBe("paused"); // before Retry-After
    expect(canRetryService(s, T + 2000 + 45_000)).toBe(true);
    s = autoReducer(s, { type: "resume", now: T + 2000 + 45_000 });
    expect(s.phase).toBe("searching");
    // The retry fails again → paused again (never a loop).
    s = svc(captureAt(s, BACK, T + 60_000), "temporary", T + 62_000);
    expect(s.phase).toBe("paused");
    expect(canRetryService(s, T + 62_000 + AUTO.serviceCooldownMs - 1)).toBe(false);
    // A rate limit without Retry-After still waits the minimum.
    expect(canRetryService(svc(started(), "rate", T), T + AUTO.rateLimitCooldownMs - 1)).toBe(false);
  });
  it("a service pause outranks 'enough evidence' — no verification starts while paused", () => {
    let s = svc(started(), "temporary", T);
    s = autoReducer(s, { type: "eligibility", complete: true });
    expect(s.phase).toBe("paused");
  });
  it("previously accepted views survive a service failure (evidence is the server's; the scanner keeps its memory)", () => {
    let s = captureAt(started(), FRONT, T);
    s = autoReducer(s, { type: "gained", now: T + 2000, imageId: "img-1", text: "Front captured", complete: false });
    s = svc(captureAt(autoReducer(s, { type: "sample", now: T + 5000, m: BACK }), BACK, T + 5000), "temporary", T + 8000);
    expect(s.accepted.map((a) => a.id)).toEqual(["img-1"]);
  });
  it("'still analysing the last photo' is not a failure and sends nothing new", () => {
    const s = autoReducer(captureAt(started(), FRONT, T), { type: "busy", now: T + 2000 });
    expect(s).toMatchObject({ phase: "searching", failures: 0, poor: 0 });
    expect(run(samples(FRONT, T + 2000, 4), s).phase).not.toBe("capturing"); // cool-down first
  });
});

describe("Phase 33 — guidance persistence (time to act, hysteresis, reassessment)", () => {
  const DARK = frame(() => 20);
  it("a lighting fix from the server stays (no capture, no 'Checking…') for the light act window, then reassesses", () => {
    let s = captureAt(started(), FRONT, T);
    s = autoReducer(s, { type: "poor", now: T + 1000, text: ISSUE_TEXT.poor_lighting, issue: "poor_lighting" });
    const mid = run(samples(FRONT, T + 1000 + AUTO.poorMs, 3), s);
    expect(mid.phase).not.toBe("capturing");
    expect(autoInstruction(mid, "Show the back", T + 1000 + AUTO.lightActMs - 100).text).toBe(ISSUE_TEXT.poor_lighting);
    // After the window the same steady view is captured again (reassessed) — no extra waiting.
    const after = run(samples(FRONT, T + 1000 + AUTO.lightActMs, AUTO.stableSamples + 1), s);
    expect(after.phase).toBe("capturing");
    expect(AUTO.lightActMs).toBeLessThanOrEqual(5000); // no arbitrary long waits
  });
  it("other fixes get the shorter act window; acting on the fix (flashlight on) reassesses after AUTO.reassessMs", () => {
    let s = captureAt(started(), FRONT, T);
    s = autoReducer(s, { type: "poor", now: T + 1000, text: ISSUE_TEXT.blur, issue: "blur" });
    expect(s.until).toBe(T + 1000 + AUTO.actMs);
    let l = captureAt(started(), FRONT, T);
    l = autoReducer(l, { type: "poor", now: T + 1000, text: ISSUE_TEXT.poor_lighting, issue: "poor_lighting" });
    const acted = autoReducer(l, { type: "acted", now: T + 1500 });
    expect(acted.until).toBe(T + 1500 + AUTO.reassessMs);
    expect(acted.phase).toBe("searching"); // acting never captures by itself
    // Outside a running window "acted" changes nothing.
    const idle = started();
    expect(autoReducer(idle, { type: "acted", now: T })).toBe(idle);
  });
  it("hysteresis: a shown on-device fix stays until the frame is clean for AUTO.hintClearSamples samples (no flicker)", () => {
    let s = run(samples(DARK, T, AUTO.hintSamples), started());
    expect(autoInstruction(s, "next", T + 1000).text).toBe(autoInstruction(s, "next", T + 1000).text);
    const shown = autoInstruction(s, "next", T + 1000).text;
    expect(shown).not.toBe("next");
    // One clean sample, then dark again: the fix never disappears in between.
    s = run(samples(FRONT, T + 1000, 1), s);
    expect(autoInstruction(s, "next", T + 1200).text).toBe(shown);
    s = run(samples(DARK, T + 1400, 1), s);
    expect(autoInstruction(s, "next", T + 1500).text).toBe(shown);
    // Clean for long enough: the fix gives way.
    s = run(samples(FRONT, T + 2000, AUTO.hintClearSamples + AUTO.stableSamples + 1), s);
    expect(autoInstruction(s, "next", T + 5000).text).not.toBe(shown);
  });
});
