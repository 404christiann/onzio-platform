import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const ADMIN_DIR = "app/api/admin";
const IMPORT_RE = /import[^;]*\brevalidateClub\b[^;]*from\s+["']@\/lib\/revalidate-club["']/;
const CALL_RE = /\brevalidateClub\(/;

// Mutating admin routes that intentionally do not call revalidateClub.
// Every entry needs a one-line reason; the tests below fail if an entry rots.
const ALLOWLIST: Record<string, string> = {
  "app/api/admin/draft/route.ts":
    "enables or disables Next draft mode; it does not change public club content.",
  "app/api/admin/members/route.ts":
    "invite/remove club admins and set display names; not public site content.",
  "app/api/admin/media/authorize/route.ts":
    "issues an upload token and reserves quota; the public page changes only after media/finalize, which already revalidates.",
  "app/api/admin/media/cleanup/route.ts":
    "retires unreferenced media (retire_unreferenced_media_asset); referenced assets still on the public page are left alone.",
  "app/api/admin/homepage/upload-cleanup/route.ts":
    "retires unreferenced leftover homepage uploads that are not on the public page.",
  "app/api/admin/visitor-pages/[page]/route.ts":
    "POST delegates to handleVisitorPageRequest in lib/visitor-page-route.ts, which already calls revalidateClub after a committed save.",
  "app/api/admin/signups/forms/route.ts":
    "every form write goes through lib/signups/form-mutations.ts, which already calls revalidateClub after a committed write.",
  "app/api/admin/signups/forms/[formId]/route.ts":
    "every form write goes through lib/signups/form-mutations.ts, which already calls revalidateClub after a committed write.",
  "app/api/admin/signups/forms/[formId]/publish/route.ts":
    "every form write goes through lib/signups/form-mutations.ts, which already calls revalidateClub after a committed write.",
  "app/api/admin/signups/forms/[formId]/close/route.ts":
    "every form write goes through lib/signups/form-mutations.ts, which already calls revalidateClub after a committed write.",
  "app/api/admin/signups/forms/[formId]/archive/route.ts":
    "every form write goes through lib/signups/form-mutations.ts, which already calls revalidateClub after a committed write.",
  "app/api/admin/signups/forms/[formId]/restore/route.ts":
    "every form write goes through lib/signups/form-mutations.ts, which already calls revalidateClub after a committed write.",
  "app/api/admin/signups/assistant/actions/[actionId]/apply/route.ts":
    "every form write goes through lib/signups/form-mutations.ts, which already calls revalidateClub after a committed write.",
  "app/api/admin/signups/assistant/actions/[actionId]/undo/route.ts":
    "every form write goes through lib/signups/form-mutations.ts, which already calls revalidateClub after a committed write.",
  "app/api/admin/signups/assistant/chat/route.ts":
    "writes one row to the assistant's log and one to its spending count; nothing on the form or the site changes.",
  "app/api/admin/signups/assistant/preview/route.ts":
    "writes one row to the assistant's log; nothing on the form or the site changes.",
};

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(resolve(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...walk(rel));
    else if (/^route\.tsx?$/.test(entry.name)) out.push(rel);
  }
  return out.sort();
}

// `export async function POST`, `export function POST`, `export const POST =`,
// and `export { POST }` re-exports.
const MUTATING_RE =
  /export\s+(?:async\s+function|function|const)\s+(?:POST|PUT|PATCH|DELETE)\b|export\s*\{[^}]*\b(?:POST|PUT|PATCH|DELETE)\b[^}]*\}/;

const read = (path: string) => readFileSync(resolve(root, path), "utf8");
const allRoutes = walk(ADMIN_DIR);
const mutatingRoutes = allRoutes.filter((path) => MUTATING_RE.test(read(path)));
const requiredRoutes = mutatingRoutes.filter((path) => !(path in ALLOWLIST));

describe("admin route discovery", () => {
  it("finds admin routes and mutating routes", () => {
    expect(allRoutes.length).toBeGreaterThan(0);
    expect(mutatingRoutes.length).toBeGreaterThan(0);
    expect(requiredRoutes.length).toBeGreaterThan(0);
  });
});

describe("mutating admin routes revalidate the club cache", () => {
  it.each(requiredRoutes)("%s imports and calls revalidateClub", (path) => {
    const source = read(path);
    expect(source, `${path} must import revalidateClub from "@/lib/revalidate-club"`).toMatch(IMPORT_RE);
    expect(source, `${path} must call revalidateClub(...)`).toMatch(CALL_RE);
  });
});

describe("revalidateClub allowlist", () => {
  const entries = Object.entries(ALLOWLIST);

  it.each(entries)("%s has a reason", (_path, reason) => {
    expect(reason.trim().length).toBeGreaterThan(0);
  });

  it.each(entries)("%s exists, is mutating, and does not call revalidateClub", (path) => {
    expect(existsSync(resolve(root, path)), `${path} no longer exists; remove it from the allowlist`).toBe(true);
    const source = read(path);
    expect(MUTATING_RE.test(source), `${path} has no mutating handler; remove it from the allowlist`).toBe(true);
    expect(CALL_RE.test(source), `${path} now calls revalidateClub; remove it from the allowlist`).toBe(false);
  });

  it("the sign-up form writes still import and call revalidateClub, in the one place every write returns through", () => {
    const source = read("lib/signups/form-mutations.ts");
    expect(source).toMatch(IMPORT_RE);
    expect(source.match(/\brevalidateClub\(/g)).toHaveLength(1);
    // Each call to a form RPC wrapper is wrapped in finish(), which revalidates.
    expect(source.match(/await (?:saveForm|changeFormLifecycle|restoreFormSnapshot)\(/g)).toHaveLength(3);
    expect(source.match(/finish\(input\.clubId, await (?:saveForm|changeFormLifecycle|restoreFormSnapshot)\(/g)).toHaveLength(3);
  });

  it("visitor-pages delegate still imports and calls revalidateClub", () => {
    const source = read("lib/visitor-page-route.ts");
    expect(source).toMatch(IMPORT_RE);
    expect(source).toMatch(CALL_RE);
  });
});

describe("Rose City schedule cache", () => {
  it("reads the time zone outside the cached loader", () => {
    const source = readFileSync(resolve(root, "components/sites/rose-city/RoseCitySchedulePage.tsx"), "utf8");
    const start = source.indexOf("cachedPublicClubRead(");
    expect(start).toBeGreaterThan(-1);
    // The loader callback is the async arrow body that opens after the call and closes at its matching brace.
    const open = source.indexOf("{", source.indexOf("async", start));
    let depth = 0;
    let end = -1;
    for (let i = open; i < source.length; i++) {
      if (source[i] === "{") depth++;
      else if (source[i] === "}" && --depth === 0) { end = i; break; }
    }
    expect(open).toBeGreaterThan(start);
    expect(end).toBeGreaterThan(open);
    expect(source.slice(start, end)).not.toContain("readPublicClubTimeZone");
    expect(source).toContain("readPublicClubTimeZone(club.id)");
  });
});
