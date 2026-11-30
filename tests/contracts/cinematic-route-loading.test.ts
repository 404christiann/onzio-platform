import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("cinematic route loading fallback", () => {
  // A loading.tsx above the dynamic segments streams the shell first, so a missing news article or program answered
  // HTTP 200 instead of 404. The route file is gone on purpose. The component it rendered (TenantPageLoading) and the
  // cinematic CSS that sized it had no other caller and are gone with it.
  it("has no club-level route fallback file", () => {
    expect(existsSync(resolve(process.cwd(), "app/%5Fclubs/[slug]/loading.tsx"))).toBe(false);
  });
});
