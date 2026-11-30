#!/usr/bin/env node
// Live check for the three route-shape rules that keep public club pages honest under on-demand ISR (Next 15.5):
//
//  1. No loading.tsx above the dynamic segments. With one, Next streams the shell first and a notFound() in a
//     news/program page arrives after the 200 status line: a missing id answers HTTP 200 instead of 404.
//  2. No catch-all under [slug]. With one, every unknown URL is an ISR render and gets its own cacheable entry
//     (Cache-Control: s-maxage=300). Without one, unknown URLs get the framework 404 with a private/no-store header.
//  3. No <Suspense> above the page. A hand-written boundary around {children} (in the layout, or in a "use client"
//     shell the layout hands the page to) behaves like a loading file: a missing id answers HTTP 200, and that 200 is
//     cached (MISS, then HIT with s-maxage=300). A boundary beside the page is fine: the Diverse City layout
//     suspends only its header and footer on branding, as siblings of <main>{children}</main>.
//
// Source pins (tests/architecture/public-club-loading.test.ts) cannot see a status code, so this builds a throwaway
// fixture, runs `next build` + `next start`, and fetches it. The fixture has two club trees, each with revalidate = 300,
// generateStaticParams() => [], and news-like and program-like dynamic pages that call plain notFound():
//   /club/[slug]     the bare layout (same shape as the default and cinematic branches of app/%5Fclubs/[slug])
//   /academy/[slug]  the Diverse City shape: an async branding read, a client branding provider, and a "use client"
//                    shell with header/footer slots; each slot has its own Suspense, the page has none
// The fixture lives in a temp dir and is removed afterwards; nothing is added to the repo tree.
//
// Usage:  node scripts/check-isr-followups.mjs        (PORT=4398 to change the port)
// Negative controls, each EXPECTED TO FAIL (they prove the checks can fail):
//   FIXTURE_WITH_LOADING=1          node scripts/check-isr-followups.mjs   adds [slug]/loading.js to both trees
//   FIXTURE_WITH_CATCH_ALL=1        node scripts/check-isr-followups.mjs   adds [slug]/[...rest]/page.js to both trees
//   FIXTURE_ACADEMY_OLD_SUSPENSE=1  node scripts/check-isr-followups.mjs   builds /academy/[slug] the way a7943303 built
//       the Diverse City branch: a server <Suspense> around an async branded shell that contains {children}, plus a
//       "use client" shell with a second <Suspense> around {children}. Expected: the four /academy missing-id checks
//       FAIL with HTTP 200 (x-nextjs-cache MISS, then HIT, s-maxage=300); every /club check still passes.
// Not part of `npm run test:unit` (it runs a real `next build`).

import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const next = join(repo, "node_modules", ".bin", "next");
const port = Number(process.env.PORT ?? 4398);
const withLoading = process.env.FIXTURE_WITH_LOADING === "1";
const withCatchAll = process.env.FIXTURE_WITH_CATCH_ALL === "1";
const academyOldSuspense = process.env.FIXTURE_ACADEMY_OLD_SUSPENSE === "1";
const dir = mkdtempSync(join(tmpdir(), "isr-followups-"));
let server;

const write = (path, body) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), body);
};

function cleanup() {
  server?.kill("SIGTERM");
  rmSync(dir, { recursive: true, force: true });
}
process.on("exit", cleanup);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));

const CLUB = "app/club/[slug]";
const ACADEMY = "app/academy/[slug]";
const TREES = [CLUB, ACADEMY];
const DETAIL_ROUTES = ["/club/[slug]", "/academy/[slug]"].flatMap((tree) => [`${tree}/news/[articleSlug]`, `${tree}/programs/[programSlug]`]);
// One club URL per tree: the bare layout and the academy-shaped layout.
const SITES = ["/club/rc", "/academy/dc"];

write("package.json", JSON.stringify({ name: "isr-followups-fixture", private: true }));
write("next.config.js", "module.exports = {};\n");
write("app/layout.js", `export default function Root({ children }) { return <html><body>{children}</body></html>; }\n`);
// Same shape as app/%5Fclubs/[slug]/layout.tsx: 300s ISR, nothing prebuilt, no loading file next to it.
write(`${CLUB}/layout.js`, `export const revalidate = 300;
export async function generateStaticParams() { return []; }
export default function Club({ children }) { return <main>{children}</main>; }
`);
write(`${CLUB}/page.js`, `export default function Home() { return <p>home</p>; }\n`);
// Same shape as the real detail pages: an async lookup, then plain notFound() for a missing id.
const detail = (param, label) => `import { notFound } from "next/navigation";
export async function generateStaticParams() { return []; }
export default async function Detail({ params }) {
  const { ${param} } = await params;
  await new Promise((r) => setTimeout(r, 20));
  if (${param} !== "real") notFound();
  return <p>${label} {${param}}</p>;
}
`;

// The academy tree mirrors the Diverse City branch of app/%5Fclubs/[slug]/layout.tsx. Shared pieces first: a client
// branding provider (ClubBrandingProvider), client Nav/Footer that read it, and an async branding read (50ms, so the boundaries really suspend).
write(`${ACADEMY}/branding.js`, `"use client";
import { createContext, useContext } from "react";
const Branding = createContext(null);
export function BrandingProvider({ initialBranding = null, children }) {
  return <Branding.Provider value={initialBranding}>{children}</Branding.Provider>;
}
export const useBranding = () => useContext(Branding);
`);
write(`${ACADEMY}/chrome.js`, `"use client";
import { useBranding } from "./branding";
export function Nav({ loadingAppearance = false }) {
  const branding = useBranding();
  return <header data-loading={loadingAppearance ? "" : undefined}>{branding?.crest ?? "no crest"}</header>;
}
export function Footer() { return <footer>{useBranding()?.crest ?? "no crest"}</footer>; }
`);
const academyLayoutHead = `import { Suspense } from "react";
import { BrandingProvider } from "./branding";
import { Nav, Footer } from "./chrome";
import Shell from "./shell";
export const revalidate = 300;
export async function generateStaticParams() { return []; }
async function loadBranding() {
  await new Promise((r) => setTimeout(r, 50));
  return { crest: "crest" };
}
`;
if (academyOldSuspense) {
  // a7943303: one server boundary around the branded shell AND the page, then a second boundary in the client shell.
  write(`${ACADEMY}/layout.js`, `${academyLayoutHead}
function RouteLoadingSkeleton() {
  return <BrandingProvider><Nav loadingAppearance /><main><p>loading page</p></main></BrandingProvider>;
}
async function BrandedShell({ children }) {
  const branding = await loadBranding().catch(() => null);
  return <BrandingProvider initialBranding={branding}><Shell>{children}</Shell></BrandingProvider>;
}
export default async function Academy({ children, params }) {
  await params;
  return <Suspense fallback={<RouteLoadingSkeleton />}><BrandedShell>{children}</BrandedShell></Suspense>;
}
`);
  write(`${ACADEMY}/shell.js`, `"use client";
import { Suspense } from "react";
import { Nav, Footer } from "./chrome";
export default function Shell({ children }) {
  return <div><Nav /><main><Suspense fallback={<p>loading page</p>}>{children}</Suspense></main><Footer /></div>;
}
`);
} else {
  // Current structure: only the header and footer slots wait on branding. The page is a sibling of both boundaries.
  write(`${ACADEMY}/layout.js`, `${academyLayoutHead}
async function Branding({ children }) {
  const branding = await loadBranding().catch(() => null);
  return <BrandingProvider initialBranding={branding}>{children}</BrandingProvider>;
}
function HeaderLoading() {
  return <BrandingProvider><Nav loadingAppearance /></BrandingProvider>;
}
export default async function Academy({ children, params }) {
  await params;
  const header = <Suspense fallback={<HeaderLoading />}><Branding><Nav /></Branding></Suspense>;
  const footer = <Suspense fallback={null}><Branding><Footer /></Branding></Suspense>;
  return <BrandingProvider><Shell header={header} footer={footer}>{children}</Shell></BrandingProvider>;
}
`);
  write(`${ACADEMY}/shell.js`, `"use client";
import { Nav, Footer } from "./chrome";
export default function Shell({ children, header, footer }) {
  return <div>{header ?? <Nav />}<main>{children}</main>{footer ?? <Footer />}</div>;
}
`);
}
write(`${ACADEMY}/page.js`, `export default function Home() { return <p>academy home</p>; }\n`);

for (const tree of TREES) {
  write(`${tree}/news/[articleSlug]/page.js`, detail("articleSlug", "news"));
  write(`${tree}/programs/[programSlug]/page.js`, detail("programSlug", "program"));
  if (withLoading) write(`${tree}/loading.js`, `export default function Loading() { return <p>loading</p>; }\n`);
  if (withCatchAll) {
    write(`${tree}/[...rest]/page.js`, `import { notFound } from "next/navigation";
export async function generateStaticParams() { return []; }
export default async function Rest({ params }) { await params; notFound(); }
`);
  }
}
symlinkSync(join(repo, "node_modules"), join(dir, "node_modules"), "dir");

const env = { ...process.env, NEXT_TELEMETRY_DISABLED: "1", NODE_ENV: "production" };
const failures = [];
const check = (label, good, detailText) => {
  console.log(`${good ? "ok  " : "FAIL"} ${label}: ${detailText}`);
  if (!good) failures.push(label);
};

console.log(`fixture: ${dir}${withLoading ? " (negative control: loading.js)" : ""}${withCatchAll ? " (negative control: catch-all)" : ""}${academyOldSuspense ? " (negative control: academy layout with the a7943303 Suspense around children; the /academy missing-id checks are expected to FAIL with HTTP 200)" : ""}`);
const build = spawnSync(next, ["build"], { cwd: dir, env, encoding: "utf8" });
const buildOutput = `${build.stdout ?? ""}${build.stderr ?? ""}`;
process.stdout.write(buildOutput);
if (build.status !== 0) {
  console.error("FAIL: fixture build failed");
  process.exit(1);
}

// The build route table must still mark the detail routes ● (SSG / on-demand ISR), not ƒ (dynamic).
for (const route of DETAIL_ROUTES) {
  const line = buildOutput.split("\n").find((text) => text.trimEnd().split(/\s+/).includes(route));
  const marker = line?.match(/[○●ƒ]/)?.[0] ?? "(not listed)";
  check(`build route table ${route}`, marker === "●", `marked ${marker}, wanted ●`);
}

server = spawn(next, ["start", "-p", String(port)], { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] });
let log = "";
server.stdout.on("data", (chunk) => (log += chunk));
server.stderr.on("data", (chunk) => (log += chunk));

const base = `http://127.0.0.1:${port}`;
for (let i = 0; ; i++) {
  try {
    await fetch(`${base}/club/rc`);
    break;
  } catch {
    if (i > 60) {
      console.error("FAIL: server did not start\n" + log);
      process.exit(1);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function get(path) {
  const res = await fetch(base + path);
  await res.text();
  return { code: res.status, cache: res.headers.get("x-nextjs-cache"), cacheControl: res.headers.get("cache-control") ?? "" };
}
const show = (r) => `HTTP ${r.code} (x-nextjs-cache: ${r.cache ?? "-"}; cache-control: ${r.cacheControl || "-"})`;

// Missing ids: a real 404 status both times (the second request is the cached answer). A boundary above the page
// shows up here as HTTP 200 with x-nextjs-cache MISS, then HIT, and cache-control s-maxage=300.
for (const site of SITES) {
  for (const path of [`${site}/news/missing-article`, `${site}/programs/missing-program`]) {
    for (const attempt of ["1st", "2nd"]) {
      const r = await get(path);
      check(`GET ${path} (${attempt})`, r.code === 404, `${show(r)}, wanted 404`);
    }
  }
}

// Real ids: 200, then 200 served from the ISR cache.
for (const site of SITES) {
  for (const path of [`${site}/news/real`, `${site}/programs/real`]) {
    const first = await get(path);
    check(`GET ${path} (1st)`, first.code === 200, `${show(first)}, wanted 200`);
    const second = await get(path);
    check(`GET ${path} (2nd)`, second.code === 200 && second.cache === "HIT", `${show(second)}, wanted 200 with x-nextjs-cache: HIT`);
  }
}

// Unknown URLs: framework 404 with a private / no-store header, never a per-URL s-maxage=300 ISR entry.
// (A shared _not-found may report x-nextjs-cache: HIT; that is fine.)
for (const site of SITES) {
  for (const path of [`${site}/this-is-random-xyz`, `${site}/this-is-random-xyz`, `${site}/another/random/deep-path`]) {
    const r = await get(path);
    const uncacheable = /private|no-store/.test(r.cacheControl) && !/s-maxage/.test(r.cacheControl);
    check(`GET ${path} (unknown path)`, r.code === 404 && uncacheable, `${show(r)}, wanted 404 with private/no-store and no s-maxage`);
  }
}

if (failures.length) {
  console.error(`\nFAILED: ${failures.join(", ")}\n--- server log ---\n${log}`);
  process.exit(1);
}
console.log("\nPASS (bare and academy-shaped layouts): missing ids 404 twice, real ids 200 then HIT, unknown paths 404 without a cacheable entry, detail routes stay ●");
process.exit(0);
