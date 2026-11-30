import { defineConfig } from "@playwright/test";

const baseURL = process.env.PAGE_EDITOR_BASE_URL ?? "http://alpha.localhost:3110";
if (!new URL(baseURL).hostname.endsWith(".localhost")) {
  throw new Error("Public-page editor browser checks require a local tenant.");
}
if (!process.env.PAGE_EDITOR_STORAGE_STATE) {
  throw new Error("Set PAGE_EDITOR_STORAGE_STATE to local authenticated browser state.");
}

export default defineConfig({
  // Alpha stands in for Diverse City, whose Shop switch is on.
  globalSetup: ["./tests/browser/alpha-store-enabled.global-setup.ts", "./tests/browser/alpha-time-zone.global-setup.ts", "./tests/browser/local-test-data-cleanup.global-setup.ts"],
  outputDir: "test-results/public-page-editors",
  testDir: "./tests/browser",
  testMatch: ["public-page-about-viewport.spec.ts", "public-page-about-save.spec.ts", "public-page-editor-recovery.spec.ts", "public-page-editor-phone.spec.ts", "public-page-isr-revalidation.spec.ts"],
  workers: 1,
  timeout: 60_000,
  reporter: "list",
  use: {
    baseURL,
    storageState: process.env.PAGE_EDITOR_STORAGE_STATE,
    viewport: { width: 390, height: 844 },
    trace: "retain-on-failure",
  },
});
