// Fake camera recordings for the mobile E2E projects (Chrome's --use-file-for-fake-video-capture), built with
// FFmpeg. Cross-platform: written to the OS temp folder (not a hard-coded /tmp), paths overridable by env.
//
// Colour range: Chrome reads .y4m as limited-range ("tv") YUV. JPEG fixtures are full-range, so they are converted
// with scale=out_range=tv and tagged -color_range tv; without that, white packaging is stretched to blown-out
// highlights on some builds (found on Windows: a false "Reduce glare" on the hands-free test).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
const FIX = path.join(ROOT, "tests", "e2e", "fixtures");
export const FAKE_CAMERA_DIR = process.env.FAKE_CAMERA_DIR ?? path.join(os.tmpdir(), "pova-fake-camera");

/** Recording paths (env overrides kept for existing setups). */
export const fakeCamera = {
  /** The front of the Demo Dairy carton, held still. */
  still: process.env.FAKE_CAMERA ?? path.join(FAKE_CAMERA_DIR, "fake-camera.y4m"),
  /** Front for 5 s, then the back for 5 s: a person turning the product. */
  turn: process.env.FAKE_CAMERA_TURN ?? path.join(FAKE_CAMERA_DIR, "fake-camera-turn.y4m"),
  /** Front, then the SAME front tilted / shifted / zoomed / dimmed (never the back), then the actual back. */
  tilt: process.env.FAKE_CAMERA_TILT ?? path.join(FAKE_CAMERA_DIR, "fake-camera-tilt.y4m")
};

const FRAME = "scale=640:852:force_original_aspect_ratio=increase,crop=640:852,setsar=1";
const TV = "scale=out_range=tv,format=yuv420p";

/** One still segment: an image (optionally transformed) shown for `seconds`. */
interface Segment { image: string; seconds: number; filter?: string }

function render(out: string, segments: Segment[]) {
  const inputs = segments.flatMap((s) => ["-loop", "1", "-t", String(s.seconds), "-i", path.join(FIX, s.image)]);
  const chains = segments.map((s, i) => `[${i}:v]${s.filter ? `${s.filter},` : ""}${FRAME},fps=10[s${i}]`);
  const graph = `${chains.join(";")};${segments.map((_, i) => `[s${i}]`).join("")}concat=n=${segments.length}:v=1,${TV}[out]`;
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...inputs, "-filter_complex", graph, "-map", "[out]", "-color_range", "tv", "-pix_fmt", "yuv420p", out], { stdio: "inherit" });
}

export function buildFakeCameras() {
  mkdirSync(FAKE_CAMERA_DIR, { recursive: true });
  if (!process.env.FAKE_CAMERA) render(fakeCamera.still, [{ image: "product.jpg", seconds: 30 }]);
  if (!process.env.FAKE_CAMERA_TURN) render(fakeCamera.turn, [{ image: "product.jpg", seconds: 5 }, { image: "real/genuine-back.jpg", seconds: 5 }]);
  if (!process.env.FAKE_CAMERA_TILT) {
    // The front keeps being shown in different ways — none of them is the back — before the back appears.
    render(fakeCamera.tilt, [
      { image: "product.jpg", seconds: 4 },
      { image: "product.jpg", seconds: 3, filter: "rotate=8*PI/180:fillcolor=0xd8d8dc:ow=iw:oh=ih" },
      { image: "product.jpg", seconds: 3, filter: "scale=iw*1.18:ih*1.18,crop=iw/1.18:ih/1.18:iw*0.05:ih*0.06" },
      { image: "product.jpg", seconds: 3, filter: "rotate=-11*PI/180:fillcolor=0xc8c8cc:ow=iw:oh=ih,eq=brightness=-0.06" },
      { image: "real/genuine-back.jpg", seconds: 8 }
    ]);
  }
  for (const f of Object.values(fakeCamera)) if (!existsSync(f)) throw new Error(`fake camera not built: ${f}`);
}

/** Chrome for Playwright: CHROME_PATH, else a system Chrome where one exists, else Playwright's own browser. */
export function chromePath(): string | undefined {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = process.platform === "win32"
    ? [path.join(process.env.PROGRAMFILES ?? "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
       path.join(process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe"),
       path.join(process.env.LOCALAPPDATA ?? "", "Google", "Chrome", "Application", "chrome.exe")]
    : process.platform === "darwin" ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"] : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"];
  return candidates.find((c) => existsSync(c));
}
