import { defineConfig, devices } from "@playwright/test";
import { loadRunnerEnvFile } from "./scripts/env-loader.mjs";

loadRunnerEnvFile();

const port = Number.parseInt(process.env.PLAYWRIGHT_PORT ?? "3100", 10);
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./tests/e2e",
  // audit-capture is a manual screenshot utility (writes docs/audit-screenshots-*),
  // not a verification gate: hammering every page + networkidle waits destabilized
  // subsequent auth-heavy specs. Run it explicitly:
  //   pnpm exec playwright test tests/e2e/audit-capture.spec.ts
  testIgnore: /audit-capture\.spec\.ts/,
  outputDir: "./test-results",
  fullyParallel: false,
  workers: 1,
  // Hosted Supabase pooler latency makes full-page refreshes after mutations
  // take well over the Playwright defaults; keep generous budgets so a slow
  // (but successful) refresh is not reported as a failure.
  timeout: 180_000,
  expect: {
    timeout: 30_000,
  },
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { outputFolder: "playwright-report", open: "never" }]],
  use: {
    baseURL,
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium-desktop",
      // Project-level ignore overrides the root one, so repeat audit-capture here.
      testIgnore: /.*[-_]mobile\.spec\.ts|audit-capture\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 800 },
      },
    },
    {
      name: "chromium-mobile",
      testMatch: /.*(shared|mobile)\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 375, height: 812 },
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  webServer: {
    command: `pnpm exec next start --hostname 127.0.0.1 --port ${port}`,
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
