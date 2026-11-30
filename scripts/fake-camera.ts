// Builds the fake camera recordings used by the mobile E2E tests (cross-platform; needs FFmpeg on PATH).
// Usage: node scripts/fake-camera.ts   (writes to the OS temp folder; see tests/e2e/support/fake-camera.ts)
import { buildFakeCameras, fakeCamera } from "../tests/e2e/support/fake-camera.ts";

buildFakeCameras();
console.log(`fake cameras ready:\n  ${Object.values(fakeCamera).join("\n  ")}`);
