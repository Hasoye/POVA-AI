import { chromePath } from "./tests/e2e/support/fake-camera";
import { defineConfig, devices } from "@playwright/test";

/** Real-services e2e. Runs against E2E_BASE_URL (deployed preview) or a locally started server. */
export default defineConfig({
  testDir: "tests/e2e/real",
  timeout: 6 * 60_000,
  workers: 1,
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 900 },
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3200",
    launchOptions: { executablePath: chromePath() },
    trace: "retain-on-failure"
  }
});
