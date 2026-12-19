import { defineConfig } from "@playwright/test"

// Drive the browser demo (apps/web) with the real shell and cartridge registry.
// Locally this uses the installed Chrome channel; CI installs Playwright's
// Chromium. Set PLAYWRIGHT_CHANNEL to force another channel.
export default defineConfig({
  testDir: "./e2e",
  timeout: 120_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:5199",
    headless: true,
    // Locally use the installed Chrome channel; CI installs Playwright's Chromium.
    channel: process.env.PLAYWRIGHT_CHANNEL || (process.env.CI ? undefined : "chrome"),
    viewport: { width: 1280, height: 900 },
  },
  webServer: {
    command: "npm run dev -- --host 127.0.0.1",
    url: "http://127.0.0.1:5199",
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
})
