import { test } from "@playwright/test";

/**
 * The admin-classic config defaults to Alpha (academy). Editors that exist only on Rose City (cinematic@2), such as the
 * Crest features editor (RoseCityAboutEditor) and the Edit-button branding dialog with its footer preview
 * (RoseCityBranding), are checked against the Rose City tenant on the same local server, signed in as its owner
 * (ADMIN_CLASSIC_ROSE_CITY_STORAGE_STATE). Does nothing when ADMIN_CLASSIC_BASE_URL already points at Rose City.
 *
 * Call once at the top level of a spec file.
 */
export function useRoseCityAdminClassic(checks: string) {
  const configuredHost = new URL(process.env.ADMIN_CLASSIC_BASE_URL ?? "http://alpha.localhost:3110").hostname;
  if (configuredHost.split(".")[0] === "rose-city") return;
  const roseCityBaseURL = process.env.ADMIN_CLASSIC_ROSE_CITY_BASE_URL ?? "http://rose-city.localhost:3110";
  if (!new URL(roseCityBaseURL).hostname.endsWith(".localhost")) throw new Error(`${checks} require a loopback Rose City tenant.`);
  const roseCityState = process.env.ADMIN_CLASSIC_ROSE_CITY_STORAGE_STATE;
  test.use({ baseURL: roseCityBaseURL, ...(roseCityState ? { storageState: roseCityState } : {}) });
  test.beforeEach(() => {
    if (!roseCityState) throw new Error("Set ADMIN_CLASSIC_ROSE_CITY_STORAGE_STATE to the local Rose City owner's browser state.");
  });
}
