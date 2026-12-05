import { defineConfig, devices } from "@playwright/test";
import { chromePath, fakeCamera } from "./tests/e2e/support/fake-camera";

// Cross-platform: Chrome from CHROME_PATH or the usual install location (else Playwright's own browser); the fake
// camera recordings live in the OS temp folder (built by `node scripts/fake-camera.ts`; env overrides still apply).
const chrome = chromePath();
const fakeVideo = (file: string) => ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${file}`];
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 90_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: { baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000", trace: "retain-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, launchOptions: { executablePath: chrome } }, testMatch: /desktop|responsive|security|user-features|admin|evidence-gate/ },
    {
      name: "mobile",
      use: {
        viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
        userAgent: devices["Pixel 7"].userAgent,
        permissions: ["camera"],
        launchOptions: {
          executablePath: chrome,
          args: fakeVideo(fakeCamera.still)
        }
      },
      testMatch: /mobile/
    },
    // Hands-free capture: a fake camera that shows the front of a pack, then its back (scripts/e2e.sh builds it).
    {
      name: "mobile-auto",
      use: {
        viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
        userAgent: devices["Pixel 7"].userAgent,
        permissions: ["camera"],
        launchOptions: {
          executablePath: chrome,
          args: fakeVideo(fakeCamera.turn)
        }
      },
      testMatch: /hands-free/
    },
    // Real-device regression: the front shown again (tilted, shifted, zoomed, dimmer) must never count as the back.
    {
      name: "mobile-surface",
      use: {
        viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
        userAgent: devices["Pixel 7"].userAgent,
        permissions: ["camera"],
        launchOptions: { executablePath: chrome, args: fakeVideo(fakeCamera.tilt) }
      },
      testMatch: /surface-regression/
    },
    // BUG-02: Supabase-provider server + local fake Supabase Auth (scripts/e2e-auth-refresh.sh) — session refresh.
    {
      name: "auth-refresh",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, baseURL: process.env.E2E_AUTH_BASE_URL ?? "http://localhost:3300", launchOptions: { executablePath: chrome } },
      testMatch: /auth-refresh/
    },
    // DEMO_MODE server (scripts/e2e-demo.sh: only DEMO_MODE=true in its environment). Fake camera for the mobile path.
    {
      name: "demo",
      use: {
        ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, permissions: ["camera"],
        baseURL: process.env.E2E_DEMO_BASE_URL ?? "http://localhost:3200",
        launchOptions: {
          executablePath: chrome,
          args: fakeVideo(fakeCamera.still)
        }
      },
      testMatch: /demo-mode/
    }
  ]
});
