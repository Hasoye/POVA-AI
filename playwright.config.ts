import { defineConfig, devices } from "@playwright/test";

const chrome = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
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
          args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${process.env.FAKE_CAMERA ?? "/tmp/fake-camera.y4m"}`]
        }
      },
      testMatch: /mobile/
    },
    // DEMO_MODE server (scripts/e2e-demo.sh: only DEMO_MODE=true in its environment). Fake camera for the mobile path.
    {
      name: "demo",
      use: {
        ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, permissions: ["camera"],
        baseURL: process.env.E2E_DEMO_BASE_URL ?? "http://localhost:3200",
        launchOptions: {
          executablePath: chrome,
          args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${process.env.FAKE_CAMERA ?? "/tmp/fake-camera.y4m"}`]
        }
      },
      testMatch: /demo-mode/
    }
  ]
});
