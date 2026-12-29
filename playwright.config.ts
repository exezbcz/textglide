import { defineConfig, devices } from "@playwright/test";

/** Set E2E_PORT to run the specs of two checkouts at the same time. */
const url = `http://localhost:${process.env.E2E_PORT ?? 5189}`;

export default defineConfig({
  testDir: "./tests/e2e",
  outputDir: "./test-results",
  timeout: 45_000,
  expect: { timeout: 5_000 },
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  // A retry would hide the timing bugs these specs exist to catch.
  retries: 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: url,
    viewport: { width: 1000, height: 900 },
    deviceScaleFactor: 1,
    trace: "retain-on-failure",
  },
  // The installed Firefox, when it is asked for: `npm run test:e2e:firefox`. It has no `isMobile` or `deviceScaleFactor`.
  projects: process.env.E2E_FIREFOX ? [{ name: "firefox", use: { browserName: "firefox", channel: "moz-firefox", deviceScaleFactor: undefined } }] : [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1000, height: 900 }, deviceScaleFactor: 1 } },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1000, height: 900 }, deviceScaleFactor: 1 } },
  ],
  webServer: {
    command: "npx vite --config tests/e2e/harness/vite.config.ts",
    url,
    // Never silently test whichever core version an old server was started with.
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
