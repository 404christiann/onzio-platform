// CI-only: turns the Playwright JSON reports written by .github/workflows/e2e-browser.yml into a per-spec
// "passed/total" markdown table (stdout) and exits 1 when any acceptance spec failed or a selected config
// produced no usable report. Not a test file (the browser configs only match *.spec.ts).
//
//   node tests/browser/ci/summarize-results.mjs <results-dir> <config-key>...
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

// Acceptance specs per config: a list of spec file names, or "*" for every spec file the config runs.
const ACCEPTANCE = {
  "admin-classic": [
    "admin-classic-programs.spec.ts", "admin-classic-homepage.spec.ts", "admin-classic-about.spec.ts",
    "admin-classic-analytics.spec.ts", "admin-classic-crest-icon-sliders.spec.ts", "admin-classic-schedule.spec.ts",
    "admin-classic-shell-logo-sidebar.spec.ts", "admin-classic-shop.spec.ts", "admin-classic-standings.spec.ts",
    "admin-classic-shop-photo-manager.spec.ts",
  ],
  "cinematic-homepage": "*",
  "schedule-click": "*",
  "shop-click": "*",
  "about-contact-policies": "*",
  "hero-video": "*",
};

const [resultsDir, ...keys] = process.argv.slice(2);
if (!resultsDir || keys.length === 0) {
  console.error("usage: summarize-results.mjs <results-dir> <config-key>...");
  process.exit(64);
}

const isAcceptance = (key, file) => ACCEPTANCE[key] === "*" || (ACCEPTANCE[key] ?? []).includes(file);

function collect(suite, files) {
  for (const spec of suite.specs ?? []) {
    const file = basename(spec.file ?? suite.file ?? "unknown");
    const row = files.get(file) ?? { passed: 0, failed: 0, flaky: 0, skipped: 0, failures: [] };
    for (const test of spec.tests ?? []) {
      if (test.status === "expected") row.passed++;
      else if (test.status === "flaky") { row.passed++; row.flaky++; }
      else if (test.status === "skipped") row.skipped++;
      else { row.failed++; row.failures.push(`${test.projectName ? `[${test.projectName}] ` : ""}${spec.title}`); }
    }
    files.set(file, row);
  }
  for (const child of suite.suites ?? []) collect(child, files);
}

const lines = ["## Browser e2e results", "", "| Config | Spec | Acceptance | Passed / total | Failed | Skipped | Flaky |", "|---|---|---|---|---|---|---|"];
const notes = [];
let failing = false;

for (const key of keys) {
  const path = join(resultsDir, `${key}.json`);
  let report;
  try {
    report = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
  } catch (error) {
    notes.push(`- **${key}**: report could not be parsed (${error.message}).`);
  }
  if (!report) {
    failing = true;
    lines.push(`| ${key} | _no report_ | yes | 0 / 0 | – | – | – |`);
    if (!existsSync(path)) notes.push(`- **${key}**: no JSON report (config failed to load, server or auth step failed, or the step was skipped).`);
    continue;
  }
  const files = new Map();
  for (const suite of report.suites ?? []) collect(suite, files);
  for (const error of report.errors ?? []) {
    failing = true;
    notes.push(`- **${key}** run error: ${String(error.message ?? error).split("\n")[0].slice(0, 300)}`);
  }
  if (files.size === 0) {
    failing = true;
    lines.push(`| ${key} | _no tests ran_ | yes | 0 / 0 | – | – | – |`);
    continue;
  }
  for (const [file, row] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    const acceptance = isAcceptance(key, file);
    const total = row.passed + row.failed + row.skipped;
    if (acceptance && row.failed > 0) failing = true;
    const mark = row.failed > 0 ? (acceptance ? "❌" : "⚠️") : "✅";
    lines.push(`| ${key} | ${mark} ${file} | ${acceptance ? "yes" : "no"} | ${row.passed} / ${total} | ${row.failed} | ${row.skipped} | ${row.flaky} |`);
    if (row.failed > 0) notes.push(`- **${file}** failures:\n${row.failures.slice(0, 25).map((title) => `  - ${title}`).join("\n")}${row.failures.length > 25 ? `\n  - … ${row.failures.length - 25} more` : ""}`);
  }
}

console.log([...lines, "", ...(notes.length ? ["### Details", "", ...notes] : []), "", failing ? "**Result: acceptance failures present.**" : "**Result: all acceptance specs passed.**"].join("\n"));
process.exit(failing ? 1 : 0);
