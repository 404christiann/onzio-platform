import { existsSync } from "node:fs";
import { chromium, defineConfig } from "@playwright/test";

// Self-contained: the spec starts its own Vite fixture server, so no tenant, auth or env is needed.
// Falls back to system Chrome when Playwright's bundled Chromium is not installed.
const systemChrome = "/usr/bin/google-chrome-stable";
const executablePath = !existsSync(chromium.executablePath()) && existsSync(systemChrome) ? systemChrome : undefined;

export default defineConfig({
  testDir: "./tests/browser",
  testMatch: ["roster-visibility-toggle.spec.ts"],
  outputDir: "test-results/roster-visibility",
  workers: 1,
  timeout: 60_000,
  reporter: "list",
  use: {
    browserName: "chromium",
    colorScheme: "light",
    contextOptions: { reducedMotion: "no-preference" },
    launchOptions: { executablePath, args: ["--no-sandbox", "--disable-dev-shm-usage"] },
    trace: "retain-on-failure",
  },
});
