import { describe, expect, it, vi } from "vitest";
import { setTorch, torchSupported, type TorchTrack } from "@/lib/scan/torch";

/** A mock video track with optional torch capability (no physical torch is simulated). */
function track(opts: { torch?: boolean; fail?: boolean; reports?: boolean; state?: "live" | "ended"; settingsThrows?: boolean } = {}) {
  let on = false;
  const t: TorchTrack & { applied: unknown[] } = {
    readyState: opts.state ?? "live",
    applied: [],
    getCapabilities: () => (opts.torch ? ({ torch: true } as MediaTrackCapabilities) : ({} as MediaTrackCapabilities)),
    getSettings: () => {
      if (opts.settingsThrows) throw new Error("no settings");
      return (opts.reports === false ? {} : { torch: on }) as MediaTrackSettings;
    },
    applyConstraints: vi.fn(async (c: MediaTrackConstraints) => {
      t.applied.push(c);
      if (opts.fail) throw new DOMException("OverconstrainedError");
      on = (c.advanced?.[0] as { torch?: boolean } | undefined)?.torch === true;
    })
  };
  return t;
}

describe("torch (flashlight) capability", () => {
  it("is supported only when the live track advertises it", () => {
    expect(torchSupported(track({ torch: true }))).toBe(true);
    expect(torchSupported(track())).toBe(false); // e.g. front camera / desktop webcam
    expect(torchSupported(track({ torch: true, state: "ended" }))).toBe(false); // stream ended
    expect(torchSupported(null)).toBe(false);
    expect(torchSupported({ readyState: "live", applyConstraints: async () => undefined })).toBe(false); // no getCapabilities (older browsers)
  });

  it("toggles on and off through real constraints and reports the device state", async () => {
    const t = track({ torch: true });
    expect(await setTorch(t, true)).toEqual({ supported: true, on: true });
    expect(await setTorch(t, false)).toEqual({ supported: true, on: false });
    expect(t.applied).toEqual([{ advanced: [{ torch: true }] }, { advanced: [{ torch: false }] }]);
  });

  it("trusts the applied constraint when the device doesn't report torch in settings", async () => {
    expect(await setTorch(track({ torch: true, reports: false }), true)).toEqual({ supported: true, on: true });
    expect(await setTorch(track({ torch: true, settingsThrows: true }), true)).toEqual({ supported: true, on: true });
  });

  it("unsupported device: nothing is applied, stays off", async () => {
    const t = track();
    expect(await setTorch(t, true)).toEqual({ supported: false, on: false });
    expect(t.applyConstraints).not.toHaveBeenCalled();
  });

  it("constraint failure never throws; the control becomes unavailable and off", async () => {
    await expect(setTorch(track({ torch: true, fail: true }), true)).resolves.toEqual({ supported: false, on: false });
  });

  it("an ended stream resets to off/unsupported", async () => {
    expect(await setTorch(track({ torch: true, state: "ended" }), true)).toEqual({ supported: false, on: false });
  });
});
