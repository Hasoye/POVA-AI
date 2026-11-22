/**
 * Rear-camera torch (flashlight) control via the real MediaStreamTrack capability — never simulated.
 * Support varies: many browsers/devices (desktop, iOS Safari, front cameras) expose no torch at all.
 * The UI shows the control as unavailable unless the active video track reports `torch` in its capabilities.
 */
export type TorchTrack = Pick<MediaStreamTrack, "readyState"> & {
  getCapabilities?: () => MediaTrackCapabilities & { torch?: boolean };
  getSettings?: () => MediaTrackSettings & { torch?: boolean };
  applyConstraints: (c: MediaTrackConstraints) => Promise<void>;
};

export interface TorchState {
  supported: boolean;
  on: boolean;
}

export const TORCH_OFF_UNSUPPORTED: TorchState = { supported: false, on: false };

/** True only when the live track itself advertises torch support. */
export function torchSupported(track: TorchTrack | null | undefined): boolean {
  if (!track || track.readyState !== "live" || typeof track.getCapabilities !== "function") return false;
  try {
    return track.getCapabilities()?.torch === true;
  } catch {
    return false;
  }
}

/**
 * Switches the torch and returns the state the device actually reports.
 * - unsupported / ended track → unsupported, off (nothing applied)
 * - constraint rejected → unsupported, off (the device can't do it; don't keep a control that does nothing)
 * - otherwise → reads back getSettings().torch when available, else the requested value
 */
export async function setTorch(track: TorchTrack | null | undefined, on: boolean): Promise<TorchState> {
  if (!track || !torchSupported(track)) return TORCH_OFF_UNSUPPORTED;
  try {
    await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
  } catch {
    return TORCH_OFF_UNSUPPORTED;
  }
  let actual = on;
  try {
    const reported = track.getSettings?.().torch;
    if (typeof reported === "boolean") actual = reported;
  } catch {
    /* settings unavailable: trust the applied constraint */
  }
  return { supported: true, on: actual };
}
