#!/usr/bin/env node
// Live check that notFound() under on-demand ISR returns a real 404 on this repo's Next version.
//
// Why: Next 15.5 turns unstable_noStore()/dynamic APIs during an ISR render into DYNAMIC_SERVER_USAGE (HTTP 500).
// A unit test that mocks next/cache cannot see that, so this builds a tiny throwaway fixture with the same shape as
// app/%5Fclubs/[slug] (layout with revalidate = 300 and generateStaticParams() => []), starts it with `next start`,
// and curls it. The fixture lives in a temp dir and is removed afterwards; nothing is added to the repo tree.
//
// Usage:  node scripts/check-isr-not-found.mjs        (PORT=4399 to change the port)
// Not part of `npm run test:unit` (it runs a real `next build`).

import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const next = join(repo, "node_modules", ".bin", "next");
const port = Number(process.env.PORT ?? 4399);
const dir = mkdtempSync(join(tmpdir(), "isr-not-found-"));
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

write("package.json", JSON.stringify({ name: "isr-not-found-fixture", private: true }));
write("next.config.js", "module.exports = {};\n");
write("app/layout.js", `export default function Root({ children }) { return <html><body>{children}</body></html>; }\n`);
write("app/[slug]/layout.js", `export const revalidate = 300;
export async function generateStaticParams() { return []; }
export default function Club({ children }) { return <main>{children}</main>; }
`);
write("app/[slug]/ok/page.js", `export default function Ok() { return <p>ok</p>; }\n`);
// Same pattern as the real pages: plain notFound() for a bad shape.
write("app/[slug]/items/[id]/page.js", `export const revalidate = 300;
export async function generateStaticParams() { return []; }
import { notFound } from "next/navigation";
export default async function Item({ params }) {
  const { id } = await params;
  if (id === "bad") notFound();
  return <p>item {id}</p>;
}
`);
// Negative control: the old uncachedNotFound() pattern. Expected to 500 on Next 15.5; informational only.
write("app/[slug]/legacy/[id]/page.js", `export const revalidate = 300;
export async function generateStaticParams() { return []; }
import { unstable_noStore as noStore } from "next/cache";
import { notFound } from "next/navigation";
export default async function Legacy({ params }) {
  await params;
  noStore();
  notFound();
}
`);
symlinkSync(join(repo, "node_modules"), join(dir, "node_modules"), "dir");

const env = { ...process.env, NEXT_TELEMETRY_DISABLED: "1", NODE_ENV: "production" };
const failures = [];

console.log(`fixture: ${dir}`);
const build = spawnSync(next, ["build"], { cwd: dir, env, stdio: "inherit" });
if (build.status !== 0) {
  console.error("FAIL: fixture build failed");
  process.exit(1);
}

server = spawn(next, ["start", "-p", String(port)], { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] });
let log = "";
server.stdout.on("data", (chunk) => (log += chunk));
server.stderr.on("data", (chunk) => (log += chunk));

const base = `http://127.0.0.1:${port}`;
for (let i = 0; ; i++) {
  try {
    await fetch(`${base}/x/ok`);
    break;
  } catch {
    if (i > 60) {
      console.error("FAIL: server did not start\n" + log);
      process.exit(1);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function status(path) {
  const res = await fetch(base + path);
  await res.text();
  return { code: res.status, cache: res.headers.get("x-nextjs-cache") };
}

function expect(label, actual, wanted) {
  const good = actual.code === wanted;
  console.log(`${good ? "ok  " : "FAIL"} ${label}: HTTP ${actual.code} (x-nextjs-cache: ${actual.cache ?? "-"}), wanted ${wanted}`);
  if (!good) failures.push(label);
}

expect("GET /x/ok (200 control)", await status("/x/ok"), 200);
expect("GET /x/items/bad (1st, plain notFound)", await status("/x/items/bad"), 404);
expect("GET /x/items/bad (2nd, plain notFound)", await status("/x/items/bad"), 404);
expect("GET /x/items/fine (render)", await status("/x/items/fine"), 200);

const legacy = await status("/x/legacy/bad");
console.log(`info  GET /x/legacy/bad (noStore + notFound, negative control): HTTP ${legacy.code}${legacy.code === 500 ? " (500 as expected: noStore cannot be used on ISR routes here)" : ""}`);

if (failures.length) {
  console.error(`\nFAILED: ${failures.join(", ")}\n--- server log ---\n${log}`);
  process.exit(1);
}
console.log("\nPASS: notFound() under on-demand ISR returns 404 twice");
process.exit(0);
