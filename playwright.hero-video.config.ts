import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/browser",
  testMatch: "hero-video-completion.spec.ts",
  timeout: 60_000,
  workers: 1,
  reporter: "list",
  // Playwright empties outputDir on start; the default (test-results/) would wipe the traces of configs that ran
  // earlier in the same CI job. The spec writes its own screenshots to test-results/hero-video-completion.
  outputDir: "test-results/hero-video",
  use: { viewport: { width: 1280, height: 800 }, trace: "retain-on-failure" },
});
