import { defineConfig } from "@playwright/test";

// Config for the verify-edit-save-reload skill. Local only: the base URL must be a *.localhost host.
// No globalSetup on purpose: the spec restores what it changes, and the repo's global setups are not
// needed to drive one editor end to end.
// The storage-state file is checked in the spec (beforeAll), not here, so `--list` works without it.
const BASE_URL = process.env.VESR_BASE_URL ?? "http://alpha.localhost:3110";
const OUT = process.env.VESR_OUT ?? "/tmp/verify-edit-save-reload";
const STORAGE = process.env.VESR_STORAGE ?? "/private/tmp/onzio-homepage-tests/local-auth.json";

if (!new URL(BASE_URL).hostname.endsWith(".localhost")) {
  throw new Error(`VESR_BASE_URL must be a *.localhost URL (got ${BASE_URL}); this skill never runs against a hosted site.`);
}

export default defineConfig({
  testDir: ".",
  testMatch: "verify-edit-save-reload.spec.ts",
  outputDir: `${OUT}/playwright`,
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  reporter: [["list"], ["json", { outputFile: `${OUT}/playwright.json` }]],
  use: {
    baseURL: BASE_URL,
    storageState: STORAGE,
    headless: true,
    viewport: { width: 1440, height: 900 },
    actionTimeout: 20_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
