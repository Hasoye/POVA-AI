"use client";
/**
 * Scanner lifecycle diagnostics — bounded, local and free of personal data.
 *
 * Purpose: tell apart, on a real phone, the things that all LOOK like "the scanner keeps restarting":
 *   • a full document load (and whether the browser calls it navigate / reload / back_forward),
 *   • a React remount without a reload (Strict Mode, error recovery, camera ↔ gallery),
 *   • a new camera permission request vs. reuse of the stream we already have,
 *   • a stream start / stop, and when the preview first showed a real frame,
 *   • a scan-creation attempt vs. reuse of the session's scan, and a rate-limit answer,
 *   • a development full reload announced by Next's HMR client ("[Fast Refresh] performing full reload").
 *
 * Enabled in development builds, or in any build with ?scan-debug=1 (then an on-screen overlay shows it too, useful
 * on an iPhone without a Mac). Kept in sessionStorage (max MAX_EVENTS) so it SURVIVES reloads — the point is to
 * count them. Development builds also relay events to the terminal (POST /api/dev/scan-log, refused in production)
 * so they appear next to "✓ Compiled" and "GET /scan" lines. Never recorded: scan ids, keys, tokens, cookies, URLs
 * with query strings, image data or product data.
 */
export interface DebugEvent { t: number; doc: number; e: string; d?: Record<string, string | number | boolean | null> }

const STORE = "pova:scan-debug";
const DOC = "pova:scan-debug-doc";
export const MAX_EVENTS = 150;
const DEV = process.env.NODE_ENV !== "production";
const SENSITIVE = /id|key|token|cookie|auth|url|secret|session/i;

let doc = 0;
let started = false;
let queue: DebugEvent[] = [];
let flushTimer: number | null = null;
const listeners = new Set<() => void>();

function storage(): Storage | null {
  try { return window.sessionStorage; } catch { return null; }
}

export function debugEnabled(): boolean {
  if (typeof window === "undefined") return false;
  return DEV || overlayRequested();
}
export function overlayRequested(): boolean {
  if (typeof window === "undefined") return false;
  try { return new URLSearchParams(window.location.search).get("scan-debug") === "1"; } catch { return false; }
}

/** Only short primitives, and never anything that looks like an identifier or credential. */
export function sanitise(d?: Record<string, unknown>): DebugEvent["d"] {
  if (!d) return undefined;
  const out: NonNullable<DebugEvent["d"]> = {};
  for (const [k, v] of Object.entries(d).slice(0, 8)) {
    if (SENSITIVE.test(k)) continue;
    if (typeof v === "number" || typeof v === "boolean" || v === null) out[k] = v;
    else if (typeof v === "string") out[k] = v.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, "<uuid>").slice(0, 60);
  }
  return out;
}

export function readEvents(): DebugEvent[] {
  try { return JSON.parse(storage()?.getItem(STORE) ?? "[]") as DebugEvent[]; } catch { return []; }
}
export function clearEvents() {
  try { storage()?.removeItem(STORE); } catch { /* ignore */ }
  for (const l of listeners) l();
}
export const subscribeEvents = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

function flush() {
  flushTimer = null;
  if (!DEV || !queue.length) return;
  const batch = queue.splice(0, 40);
  queue = [];
  try {
    const body = new Blob([JSON.stringify({ events: batch })], { type: "text/plain" });
    if (!navigator.sendBeacon?.("/api/dev/scan-log", body)) void fetch("/api/dev/scan-log", { method: "POST", body, keepalive: true }).catch(() => undefined);
  } catch { /* diagnostics never break the scanner */ }
}

export function dbg(e: string, d?: Record<string, unknown>) {
  if (!debugEnabled()) return;
  start();
  const ev: DebugEvent = { t: Math.round(performance.now()), doc, e, d: sanitise(d) };
  const s = storage();
  try {
    const all = readEvents();
    all.push(ev);
    s?.setItem(STORE, JSON.stringify(all.slice(-MAX_EVENTS)));
  } catch { /* quota: drop */ }
  if (DEV) {
    queue.push(ev);
    if (queue.length > 60) queue = queue.slice(-60);
    flushTimer ??= window.setTimeout(flush, 400);
  }
  for (const l of listeners) l();
}

/** Once per document: counts document loads, records how this one was reached, and watches for HMR reloads. */
function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  const s = storage();
  try { doc = Number(s?.getItem(DOC) ?? "0") + 1; s?.setItem(DOC, String(doc)); } catch { doc = 1; }
  const nav = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
  dbg("document_load", { nav: nav?.type ?? "unknown", path: window.location.pathname, hmr: DEV });
  window.addEventListener("pagehide", (ev) => { dbg("page_hide", { persisted: ev.persisted }); flush(); });
  window.addEventListener("pageshow", (ev) => { if (ev.persisted) dbg("page_restored_from_bfcache"); });
  document.addEventListener("visibilitychange", () => dbg(document.hidden ? "hidden" : "visible"));
  window.addEventListener("error", (ev) => dbg("runtime_error", { msg: String(ev.message ?? "").slice(0, 60) }));
  window.addEventListener("unhandledrejection", () => dbg("unhandled_rejection"));
  if (DEV) {
    // Next's dev client announces the reloads it performs; record them (it then reloads — the next document_load
    // with nav=reload confirms it). The original console method still runs.
    for (const level of ["log", "warn", "info"] as const) {
      const original = console[level].bind(console);
      console[level] = (...args: unknown[]) => {
        const first = typeof args[0] === "string" ? args[0] : "";
        if (/\[Fast Refresh\]|\[HMR\]|full reload/i.test(first)) dbg("hmr_message", { msg: first.slice(0, 60) });
        original(...args);
      };
    }
  }
}

/** Overlay summary: the counters that answer "what keeps restarting?". */
export function summarise(events: DebugEvent[]) {
  const n = (name: string) => events.filter((x) => x.e === name).length;
  return {
    documentLoads: n("document_load"),
    reloads: events.filter((x) => x.e === "document_load" && x.d?.nav === "reload").length,
    mounts: n("scanner_mount"),
    cameraRequests: n("camera_request"),
    streamsStarted: n("stream_start"),
    streamsStopped: n("stream_stop"),
    scanCreates: n("scan_create_request"),
    scanReused: n("scan_resumed") + n("scan_create_reused"),
    rateLimited: n("scan_create_rate_limited"),
    hmr: n("hmr_message"),
    errors: n("runtime_error") + n("unhandled_rejection")
  };
}
