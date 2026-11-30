import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Every code path that writes public_access / suspends a club must drop the public ISR cache via revalidateClub.
const ROOT = process.cwd();
const WRITER = /public_access:\s*"(preview|live|grace|suspended)"|p_public_access|"billing_suspended"/;
const CALLS_REVALIDATE = /import\s*\{[^}]*\brevalidateClub\b[^}]*\}\s*from\s*"@\/lib\/revalidate-club"[\s\S]*\brevalidateClub\(/;
const SKIP = /(^|\/)(__tests__|migration|scripts|node_modules)(\/|$)|\.test\.tsx?$|database\.generated\.ts$/;

const ALLOWLIST: Record<string, string> = {
  "lib/operator/provision-club.ts": "first insert of a new club; there is no public cache to drop yet",
};

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = join(dir, name);
    const rel = relative(ROOT, full).split("\\").join("/");
    if (SKIP.test(rel)) return [];
    if (statSync(full).isDirectory()) return walk(full);
    return /\.tsx?$/.test(name) ? [rel] : [];
  });
}

const read = (rel: string) => readFileSync(resolve(ROOT, rel), "utf8");
const writers = ["app", "lib"].flatMap(walk).filter(f => WRITER.test(read(f))).sort();

describe("public_access writers revalidate the club cache", () => {
  it("discovers the known lifecycle writers", () => {
    for (const f of [
      "lib/billing-lifecycle.ts",
      "lib/operator/archive-club.ts",
      "lib/operator/reactivate-club.ts",
      "app/api/stripe/webhook/route.ts",
    ]) expect(writers).toContain(f);
  });

  it("every non-allowlisted writer imports and calls revalidateClub", () => {
    const missing = writers.filter(f => !(f in ALLOWLIST) && !CALLS_REVALIDATE.test(read(f)));
    expect(missing).toEqual([]);
  });

  it("allowlist entries are real, still writers, justified, and do not revalidate", () => {
    for (const [path, reason] of Object.entries(ALLOWLIST)) {
      expect(existsSync(resolve(ROOT, path)), path).toBe(true);
      expect(WRITER.test(read(path)), `${path} no longer matches writer pattern`).toBe(true);
      expect(reason.trim().length, path).toBeGreaterThan(0);
      expect(/\brevalidateClub\(/.test(read(path)), `${path} calls revalidateClub; remove from allowlist`).toBe(false);
    }
  });
});
