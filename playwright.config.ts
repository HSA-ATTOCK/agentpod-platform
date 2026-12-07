import { defineConfig, devices } from "@playwright/test";

/**
 * Browser tests (tests/e2e). Run against a production build:
 *   npm run build && npm run e2e
 * E2E_BASE_URL points them at a server that's already running instead (e.g. the live app).
 * Signed-in tests (tests/e2e/signed-in.spec.ts) only run when E2E_EMAIL and E2E_PASSWORD are set
 * (a test account, e.g. e2e-ci@baba.test).
 */

const PORT = Number(process.env.E2E_PORT ?? 3127);
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`;
// The Claude Code cloud container has its own Chromium; GitHub's runner installs one with `npx playwright install`
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: {
    baseURL,
    trace: "off",
    screenshot: "only-on-failure",
    launchOptions: executablePath ? { executablePath } : undefined,
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], launchOptions: executablePath ? { executablePath } : undefined } },
    {
      name: "phone",
      // A small Android phone (360 px wide); Chromium only, so it runs everywhere
      use: { ...devices["Galaxy S9+"], viewport: { width: 360, height: 740 }, launchOptions: executablePath ? { executablePath } : undefined },
      testMatch: /(responsive|public)\.spec\.ts/,
    },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `npx next start -p ${PORT}`,
        url: `${baseURL}/sign-in`,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        stdout: "ignore",
        stderr: "pipe",
      },
});
