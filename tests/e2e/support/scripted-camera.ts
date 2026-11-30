import { readFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

/**
 * A DETERMINISTIC test camera: getUserMedia returns a canvas stream whose picture the test sets explicitly, so a
 * test decides exactly when the product is turned — no recording timeline, no race with a slow first request or a
 * cold server. (The recorded fake cameras in fake-camera.ts stay for the hands-free smoke test.)
 *
 *   await installScriptedCamera(page);           // before page.goto
 *   await showView(page, "product.jpg");         // a fixture photo…
 *   await showView(page, "product.jpg", { rotate: 9, dim: 0.85 });   // …tilted / shifted / zoomed / dimmer
 *   await showView(page, { rgb: [200, 60, 200], seed: 1 });          // a striped test colour (dev stand-in hooks)
 *
 * Striped colours keep the colour's mean (the dev AI stand-in keys on it) while giving the on-device checks the
 * texture a real label has; a different seed draws a different stripe layout, i.e. a visibly different view.
 */
const FIX = path.join(import.meta.dirname, "..", "fixtures");
/** scaleX / scaleY draw the product narrower or wider (a different SHAPE of pack — not a distortion of a real photo). */
export interface ViewTransform { rotate?: number; zoom?: number; shiftX?: number; shiftY?: number; dim?: number; scaleX?: number; scaleY?: number }
export type ScriptedView = string | { rgb: [number, number, number]; seed?: number };

/**
 * Camera behaviour for lifecycle tests: a slow permission answer (delayMs), a denial, or a preview whose first
 * play() is refused without a gesture (as iOS low-power mode can). window.__gum counts getUserMedia calls and
 * window.__liveTracks() counts tracks that were handed out and not stopped.
 */
export interface CameraBehaviour { delayMs?: number; deny?: boolean; rejectFirstPlay?: boolean }

export async function installScriptedCamera(page: Page, behaviour: CameraBehaviour = {}) {
  await page.addInitScript((opts: CameraBehaviour) => {
    const W = 640, H = 852;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");
    const state: { img: HTMLImageElement | null; rgb: number[] | null; seed: number; t: Record<string, number> } = { img: null, rgb: null, seed: 0, t: {} };
    const draw = () => {
      if (!ctx) return;
      ctx.save();
      ctx.fillStyle = "#d8d8dc";
      ctx.fillRect(0, 0, W, H);
      const { rotate = 0, zoom = 1, shiftX = 0, shiftY = 0, dim = 1, scaleX = 1, scaleY = 1 } = state.t;
      ctx.translate(W / 2 + shiftX * W, H / 2 + shiftY * H);
      ctx.rotate((rotate * Math.PI) / 180);
      ctx.scale(zoom * scaleX, zoom * scaleY);
      ctx.filter = dim !== 1 ? `brightness(${dim})` : "none";
      if (state.img) {
        const s = Math.max(W / state.img.width, H / state.img.height);
        ctx.drawImage(state.img, (-state.img.width * s) / 2, (-state.img.height * s) / 2, state.img.width * s, state.img.height * s);
      } else if (state.rgb) {
        const [r = 0, g = 0, b = 0] = state.rgb;
        // Equal light/dark bands (the mean stays the colour); seed → band width and direction (a different view).
        const band = 36 + (state.seed % 4) * 8;
        if (state.seed % 2 === 1) ctx.rotate(Math.PI / 2);
        for (let y = -H; y < H; y += band) {
          const k = Math.floor((y + H) / band) % 2 === 0 ? 30 : -30;
          ctx.fillStyle = `rgb(${r + k},${g + k},${b + k})`;
          ctx.fillRect(-H, y, 2 * H, band);
        }
      }
      ctx.restore();
    };
    setInterval(draw, 100);
    const live = new Set<MediaStreamTrack>();
    const counters = window as unknown as { __gum: number; __liveTracks: () => number; __gumDelayMs: number };
    counters.__gum = 0;
    counters.__gumDelayMs = opts.delayMs ?? 0;
    counters.__liveTracks = () => [...live].filter((t) => t.readyState === "live").length;
    if (opts.rejectFirstPlay) {
      const play = HTMLMediaElement.prototype.play;
      let refused = false;
      HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
        if (!refused) { refused = true; return Promise.reject(new DOMException("play() needs a user gesture", "NotAllowedError")); }
        return play.call(this);
      };
    }
    const w = window as unknown as { __camera: { show(src: string | null, rgb: number[] | null, seed: number, t: Record<string, number>): Promise<void> } };
    w.__camera = {
      async show(src, rgb, seed, t) {
        state.t = t;
        state.seed = seed;
        state.rgb = rgb;
        if (src) {
          const img = new Image();
          img.src = src;
          await img.decode();
          state.img = img;
        } else state.img = null;
        draw();
      }
    };
    // Like a real camera: every request gets its own stream (a stopped stream never restarts).
    const getUserMedia = async () => {
      counters.__gum += 1;
      if (counters.__gumDelayMs) await new Promise((r) => setTimeout(r, counters.__gumDelayMs));
      if (opts.deny) throw new DOMException("Permission denied", "NotAllowedError");
      const stream = canvas.captureStream(10);
      for (const t of stream.getTracks()) live.add(t);
      return stream;
    };
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  }, behaviour);
}

export async function showView(page: Page, view: ScriptedView, t: ViewTransform = {}) {
  const src = typeof view === "string" ? `data:image/jpeg;base64,${readFileSync(path.join(FIX, view)).toString("base64")}` : null;
  const rgb = typeof view === "string" ? null : view.rgb;
  const seed = typeof view === "string" ? 0 : view.seed ?? 0;
  await page.evaluate(({ src, rgb, seed, t }) => (window as unknown as { __camera: { show(a: string | null, b: number[] | null, c: number, d: object): Promise<void> } }).__camera.show(src, rgb, seed, t),
    { src, rgb, seed, t: t as Record<string, number> });
}
