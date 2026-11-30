import { describe, expect, it } from "vitest";
import {
  AUTO, autoInstruction, autoReducer, blockDiff, frameHint, hashDistance, holdGuidance, initialAuto, measureFrame,
  type AutoEvent, type AutoState, type FrameMetrics
} from "@/lib/scan/autocapture";

/**
 * Phase 31.2 — natural automatic capture on a real phone (observed on an iPhone with a mostly-white oats pack: the
 * scanner kept asking to "Hold steady"). Synthetic camera samples model what a hand-held phone actually produces:
 * a few pixels of jitter, auto-exposure drift, plain low-texture packaging, and genuine motion blur.
 */
const W = AUTO.sampleW, H = AUTO.sampleH;
function frame(fill: (x: number, y: number) => number): FrameMetrics {
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = Math.max(0, Math.min(255, fill(x / W, y / H)));
    rgba.set([v, v, v, 255], (y * W + x) * 4);
  }
  return measureFrame(rgba, W, H);
}
const inGuide = (x: number, y: number) => x > 0.12 && x < 0.88 && y > 0.12 && y < 0.82;
/** A printed label; dx/dy = hand jitter (fraction of the frame), gain = exposure drift. */
const label = (seed: number, dx = 0, dy = 0, gain = 0) => frame((x, y) => {
  const X = x + dx, Y = y + dy;
  if (!inGuide(X, Y)) return 120 + gain;
  const cell = Math.floor(X * 12) * 7 + Math.floor(Y * 16) * 3;
  return (((cell * (seed * 13 + 5)) % 11) > 5 ? 220 : 60) + gain;
});
/** A mostly white pack with a little dark print (low texture, but sharp). */
const plain = (dx = 0, gain = 0) => frame((x, y) => {
  const X = x + dx;
  if (!inGuide(X, y)) return 110 + gain;
  const print = (y > 0.3 && y < 0.36 && X > 0.25 && X < 0.75) || (y > 0.55 && y < 0.58 && X > 0.3 && X < 0.6);
  return (print ? (Math.floor(X * 90) % 2 ? 40 : 235) : 235) + gain;
});
const blurred = frame((x, y) => (inGuide(x, y) ? 128 + 50 * Math.sin(x * 40) * Math.sin(y * 30) : 128));

const run = (events: AutoEvent[], s: AutoState) => events.reduce(autoReducer, s);
const started = () => run([{ type: "camera_ready" }, { type: "start" }], initialAuto());
const T = 50_000;
/** A hand-held sequence: alternating tiny offsets and exposure drift, one sample every sampleMs. */
const handheld = (make: (i: number) => FrameMetrics, n: number, from = T): AutoEvent[] =>
  Array.from({ length: n }, (_, i) => ({ type: "sample", now: from + i * AUTO.sampleMs, m: make(i) }));
const firstCaptureAt = (events: AutoEvent[], s: AutoState) => {
  let cur = s;
  for (const e of events) {
    cur = autoReducer(cur, e);
    if (cur.phase === "capturing") return e.type === "sample" ? e.now : null;
  }
  return null;
};

describe("natural automatic capture (Phase 31.2)", () => {
  it("exposure drift alone is not movement", () => {
    expect(blockDiff(label(1).blocks, label(1, 0, 0, 12).blocks)).toBeLessThan(AUTO.stableDiff);
  });

  it("a reasonably steady hand (small jitter + exposure drift) is captured within ~1.5 s", () => {
    const jitter = (i: number) => label(1, (i % 3 - 1) * 0.008, (i % 2) * 0.006, (i % 4) * 3);
    const at = firstCaptureAt(handheld(jitter, 20), started());
    expect(at).not.toBeNull();
    expect((at ?? Infinity) - T).toBeLessThanOrEqual(AUTO.settleMs + AUTO.sampleMs);
  });

  it("plain, low-texture packaging held still is capturable (not 'blurred' forever)", () => {
    expect(frameHint(plain(), { sharpRef: plain().sharpness })).toBeNull();
    const at = firstCaptureAt(handheld((i) => plain((i % 2) * 0.006, i % 3), 20), started());
    expect(at).not.toBeNull();
  });

  it("a product that keeps moving is never captured", () => {
    const moving = handheld((i) => label(i % 2 ? 1 : 2), 30);
    expect(firstCaptureAt(moving, started())).toBeNull();
  });

  it("genuine motion blur (softer than a moment ago) is held back with one plain instruction", () => {
    const s = run([...handheld(() => label(1), 1), ...handheld(() => blurred, 4, T + AUTO.sampleMs)], started());
    expect(s.phase).toBe("searching");
    expect(s.hint).toBe("blur");
    expect(autoInstruction(s, "Show the front of the product", T + 2000).text).toBe("Keep still for a moment");
  });

  it("the same plain view held slightly differently is not 'new' (no repeated uploads of one view)", () => {
    expect(hashDistance(plain().hash, plain(0.008, 4).hash)).toBeLessThan(AUTO.novelty);
    expect(hashDistance(label(1).hash, label(2).hash)).toBeGreaterThanOrEqual(AUTO.novelty);
  });

  it("the shape of the pack doesn't matter: wide and tall products are capturable", () => {
    const wide = frame((x, y) => (x > 0.08 && x < 0.92 && y > 0.36 && y < 0.56 ? (Math.floor(x * 30 + y * 50) % 2 ? 220 : 50) : 120));
    const tall = frame((x, y) => (x > 0.38 && x < 0.62 && y > 0.14 && y < 0.8 ? (Math.floor(x * 50 + y * 30) % 2 ? 220 : 50) : 120));
    expect(frameHint(wide)).toBeNull();
    expect(frameHint(tall)).toBeNull();
  });
});

describe("stable guidance (Phase 31.2)", () => {
  const n = (text: string) => ({ tone: "neutral" as const, text });
  it("a neutral instruction stays long enough to read; competing neutral ones don't flicker", () => {
    let g = holdGuidance(null, n("Show the front of the product"), 0);
    g = holdGuidance(g, n("Keep still for a moment"), 300);
    expect(g.msg.text).toBe("Show the front of the product");
    g = holdGuidance(g, n("Keep still for a moment"), AUTO.guidanceHoldMs + 10);
    expect(g.msg.text).toBe("Keep still for a moment");
  });
  it("confirmations, processing and problems are never delayed", () => {
    const g = holdGuidance(null, n("Show the front of the product"), 0);
    expect(holdGuidance(g, { tone: "ok", text: "Photo captured" }, 100).msg.text).toBe("Photo captured");
    expect(holdGuidance(g, { tone: "bad", text: "Move somewhere brighter" }, 100).msg.text).toBe("Move somewhere brighter");
    expect(holdGuidance(g, n("Checking product details…"), 100, true).msg.text).toBe("Checking product details…");
  });
});

describe("lighting copy (Phase 31.3)", () => {
  it("suggests the flashlight only when there is one and it is off", async () => {
    const { lightingText, HINT_TEXT, ISSUE_TEXT, LIGHT_TEXT } = await import("@/lib/scan/autocapture");
    expect(HINT_TEXT.dark).toBe(LIGHT_TEXT);
    expect(ISSUE_TEXT.poor_lighting).toBe(LIGHT_TEXT);
    expect(lightingText(true)).toBe("Find better light or use the flashlight");
    expect(lightingText(false)).toBe("Move somewhere brighter");
  });
});
