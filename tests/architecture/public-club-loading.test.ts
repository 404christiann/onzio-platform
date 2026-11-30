import { existsSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { CINEMATIC_PLACEHOLDER_ROUTES } from "@/lib/cinematic-routes";

// Follow-ups to the public club ISR work (#268). Both rules are about HTTP status on cached pages:
//  - A loading.tsx above a dynamic segment makes Next stream the shell first, so notFound() in a news article or
//    program page arrives after the 200 status line is already sent. No loading file under app/%5Fclubs.
//  - A catch-all under [slug] turns every unknown URL into an ISR render with its own cache entry. Unknown URLs must
//    fall through to the framework 404 instead, so there is no catch-all segment.
// Live proof of the status codes and cache headers: scripts/check-isr-followups.mjs.
const clubsRoot = resolve(process.cwd(), "app/%5Fclubs");
const slugRoot = join(clubsRoot, "[slug]");

/** Every file and directory under `directory`, as paths relative to app/%5Fclubs with forward slashes. */
function walk(directory: string): Array<{ path: string; name: string; isDirectory: boolean }> {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = join(directory, entry.name);
    const here = { path: relative(clubsRoot, full).split(sep).join("/"), name: entry.name, isDirectory: entry.isDirectory() };
    return entry.isDirectory() ? [here, ...walk(full)] : [here];
  });
}

describe("public club routes have no loading file", () => {
  it("has no loading.tsx or loading.js anywhere under app/%5Fclubs", () => {
    const loadingFiles = walk(clubsRoot)
      .filter((entry) => !entry.isDirectory && /^loading\.(tsx|ts|jsx|js)$/.test(entry.name))
      .map((entry) => entry.path);
    expect(loadingFiles).toEqual([]);
  });
});

describe("public club routes have no catch-all", () => {
  it("has no [...segment] or [[...segment]] directory under app/%5Fclubs/[slug]", () => {
    const catchAlls = walk(slugRoot)
      .filter((entry) => entry.isDirectory && /^\[\[?\.\.\./.test(entry.name))
      .map((entry) => entry.path);
    expect(catchAlls).toEqual([]);
  });

  // The catch-all used to be the fallback for these destinations. Each one must keep its own page, or removing the
  // catch-all would have turned it into a 404.
  it.each(Object.keys(CINEMATIC_PLACEHOLDER_ROUTES))("%s has a dedicated page", (path) => {
    const file = path === "/news/injury-report" ? "news/[articleSlug]/page.tsx" : `${path.slice(1)}/page.tsx`;
    expect(existsSync(join(slugRoot, file)), file).toBe(true);
  });
});
