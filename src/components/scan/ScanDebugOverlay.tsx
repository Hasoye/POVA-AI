"use client";
import { useEffect, useState } from "react";
import { clearEvents, overlayRequested, readEvents, subscribeEvents, summarise, type DebugEvent } from "./scan-debug";

/**
 * On-screen scanner diagnostics for a phone without a computer attached: shown only with ?scan-debug=1.
 * Counters first (document loads, reloads, mounts, camera requests, scan creations), then the last events.
 * Contains no identifiers or product data (see scan-debug.ts).
 */
export function ScanDebugOverlay() {
  const [on, setOn] = useState(false);
  const [events, setEvents] = useState<DebugEvent[]>([]);
  const [open, setOpen] = useState(true);
  useEffect(() => {
    if (!overlayRequested()) return;
    setOn(true);
    setEvents(readEvents());
    return subscribeEvents(() => setEvents(readEvents()));
  }, []);
  if (!on) return null;
  const s = summarise(events);
  return (
    <div data-testid="scan-debug" style={{ position: "fixed", left: 4, top: 4, zIndex: 9999, maxWidth: "70vw", font: "10px/1.3 ui-monospace, monospace",
      background: "rgba(0,0,0,.72)", color: "#d7ffd7", padding: 6, borderRadius: 6 }}>
      <button onClick={() => setOpen((o) => !o)} style={{ color: "inherit", background: "none", border: 0, font: "inherit", padding: 0 }}>
        loads {s.documentLoads} · reloads {s.reloads} · mounts {s.mounts} · cam req {s.cameraRequests} · streams {s.streamsStarted}/{s.streamsStopped} · scans {s.scanCreates} · reused {s.scanReused} · 429 {s.rateLimited} · hmr {s.hmr} · err {s.errors}
      </button>
      {open && (
        <>
          <ol data-testid="scan-debug-events" style={{ margin: "4px 0 0", padding: 0, listStyle: "none", maxHeight: 160, overflow: "auto" }}>
            {events.slice(-14).map((x, i) => (
              <li key={`${x.doc}-${x.t}-${i}`}>#{x.doc} +{x.t} {x.e}{x.d ? " " + Object.entries(x.d).map(([k, v]) => `${k}=${String(v)}`).join(" ") : ""}</li>
            ))}
          </ol>
          <button onClick={clearEvents} style={{ marginTop: 4, font: "inherit" }}>Clear</button>
        </>
      )}
    </div>
  );
}
