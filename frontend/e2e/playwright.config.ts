import { defineConfig } from "@playwright/test";

// A dedicated port so a developer's `bun run dev:web` on 5173 is never the page
// under test; the Vite config's strictPort makes a taken port fail the run.
const port = 5179;
const ci = Boolean(process.env.CI);

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  outputDir: "../../test-results",
  // A retry would hide a flaky check; failures block.
  retries: 0,
  forbidOnly: ci,
  // One Vite dev server serves the page; parallel pages slow it on 2-vCPU runners.
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: ci ? [["github"], ["list"]] : "list",
  webServer: {
    command: `bun run dev:web --port ${port}`,
    url: `http://localhost:${port}`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
  use: {
    baseURL: `http://localhost:${port}`,
    // The system Google Chrome; Playwright downloads no browser.
    channel: "chrome",
    viewport: { width: 1280, height: 800 },
    locale: "en-US",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
