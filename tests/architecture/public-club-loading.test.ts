import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { CINEMATIC_PLACEHOLDER_ROUTES } from "@/lib/cinematic-routes";

// Follow-ups to the public club ISR work (#268). The rules are about HTTP status on cached pages:
//  - A loading.tsx above a dynamic segment makes Next stream the shell first, so notFound() in a news article or
//    program page arrives after the 200 status line is already sent. No loading file under app/%5Fclubs.
//  - A hand-written <Suspense> around the page does the same thing. The page is never inside a boundary.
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

// Same failure as a loading file, by hand: a <Suspense> above the page (in a layout, a template, or the shell a layout
// hands the page to) lets the shell finish first, so a later notFound() answers HTTP 200 and is cached for 300s.
// A boundary may wrap chrome that sits beside the page (the academy header and footer wait on branding that way).
describe("public club pages render outside every Suspense boundary", () => {
  const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
  const suspenseBlocks = (source: string) => source.match(/<Suspense\b[\s\S]*?<\/Suspense>/g) ?? [];
  const frames = walk(clubsRoot)
    .filter((entry) => !entry.isDirectory && /^(layout|template)\.(tsx|ts|jsx|js)$/.test(entry.name))
    .map((entry) => `app/%5Fclubs/${entry.path}`);

  it("finds the club layout", () => {
    expect(frames).toContain("app/%5Fclubs/[slug]/layout.tsx");
  });

  it.each(frames)("%s has no Suspense around children", (path) => {
    for (const boundary of suspenseBlocks(read(path))) expect(boundary).not.toMatch(/\bchildren\b/);
  });

  // The shells receive the page as children, so they hold no boundary at all.
  it.each(["components/sites/diverse-city/Shell.tsx", "components/cinematic/CinematicShell.tsx"])("%s has no Suspense", (path) => {
    expect(read(path)).not.toMatch(/\bSuspense\b/);
  });

  // The layout's own async components must not take the page either: only the branding wrapper is async, and it is
  // only ever given the header or the footer.
  it("the club layout suspends only the academy header and footer", () => {
    const layout = read("app/%5Fclubs/[slug]/layout.tsx");
    const boundaries = suspenseBlocks(layout);
    expect(boundaries).toHaveLength(2);
    expect(boundaries[0]).toContain("<AcademyBranding club={club}><AcademyNav /></AcademyBranding>");
    expect(boundaries[1]).toContain("<AcademyBranding club={club}><AcademyFooter /></AcademyBranding>");
    expect(layout.match(/^async function \w+/gm)).toEqual(["async function AcademyBranding"]);
    expect(read("components/sites/diverse-city/Shell.tsx")).toContain("<main>{children}</main>");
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
