import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const ALLOWLIST_PATH = "tests/architecture/use-effect-allowlist.json";
const HOOKS_DIR = "hooks";

// Directories never scanned: dependencies, build output, and the git-ignored output folders from .gitignore.
// Every dot-directory (.git, .next, .vercel, .codex-work, .claude, supabase/.temp, ...) is skipped too.
const SKIPPED_DIRS = new Set(["node_modules", "coverage", "playwright-report", "test-results", "output", "tmp"]);
const SKIPPED_PATHS = new Set([HOOKS_DIR]);

const RAW_EFFECT = /\b(?:React\.)?use(?:Layout)?Effect\s*\(/g;

const RATCHET_RULE = [
  `${ALLOWLIST_PATH} records every file that still calls useEffect/useLayoutEffect directly.`,
  `Raw effects belong in ${HOOKS_DIR}/ (useNearViewport, useGsapContext, useMediaQuery, useReducedMotion, useInterval, useTimeout).`,
  "Counts can only go down: after removing raw effects, lower the file's count (delete the entry at zero).",
].join("\n");

type EffectTable = Record<string, number>;

function toPosix(path: string): string {
  return path.split(sep).join("/");
}

function listSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const path = toPosix(relative(ROOT, full));
    if (entry.isDirectory()) {
      if (entry.name.startsWith(".") || SKIPPED_DIRS.has(entry.name) || SKIPPED_PATHS.has(path)) continue;
      listSourceFiles(full, out);
    } else if (entry.isFile() && /\.tsx?$/.test(entry.name)) {
      out.push(path);
    }
  }
  return out;
}

const REGEX_PRECEDERS = new Set(["", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^"]);
const REGEX_KEYWORD_BEFORE = /(?:^|[^\w$.])(?:return|typeof|case|do|else|in|of|void|yield|await|throw|delete)\s*$/;

/**
 * Blanks comments, string literals, template literal text and regex literals so only code remains. Template
 * `${...}` expressions stay code. Good enough for counting call sites; it is not a full JavaScript lexer.
 */
function stripNonCode(source: string): string {
  let out = "";
  let i = 0;
  let lastSignificant = "";
  // Brace depth of each open template `${`, so the matching `}` resumes the template text.
  const templateStack: number[] = [];
  let braceDepth = 0;

  const readTemplateText = () => {
    // Called just after an opening backtick or a closing `}` of an expression.
    while (i < source.length) {
      const ch = source[i];
      if (ch === "\\") { out += "  "; i += 2; continue; }
      if (ch === "`") { out += "`"; i += 1; lastSignificant = "`"; return; }
      if (ch === "$" && source[i + 1] === "{") {
        out += "${";
        i += 2;
        templateStack.push(braceDepth);
        braceDepth += 1;
        lastSignificant = "{";
        return;
      }
      out += ch === "\n" ? "\n" : " ";
      i += 1;
    }
  };

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") { out += " "; i += 1; }
      continue;
    }
    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) { out += source[i] === "\n" ? "\n" : " "; i += 1; }
      out += "  ";
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      out += ch;
      i += 1;
      while (i < source.length && source[i] !== ch && source[i] !== "\n") {
        if (source[i] === "\\") { out += " "; i += 1; }
        out += " ";
        i += 1;
      }
      out += ch;
      i += 1;
      lastSignificant = ch;
      continue;
    }
    if (ch === "`") {
      out += "`";
      i += 1;
      readTemplateText();
      continue;
    }
    if (ch === "/" && (REGEX_PRECEDERS.has(lastSignificant) || (lastSignificant === "word" && REGEX_KEYWORD_BEFORE.test(out.slice(-16))))) {
      out += "/";
      i += 1;
      let inClass = false;
      while (i < source.length && source[i] !== "\n" && (inClass || source[i] !== "/")) {
        if (source[i] === "\\") { out += " "; i += 1; }
        else if (source[i] === "[") inClass = true;
        else if (source[i] === "]") inClass = false;
        out += " ";
        i += 1;
      }
      out += "/";
      i += 1;
      lastSignificant = "/regex";
      continue;
    }
    if (ch === "{") braceDepth += 1;
    if (ch === "}") {
      braceDepth -= 1;
      if (templateStack.length > 0 && templateStack[templateStack.length - 1] === braceDepth) {
        templateStack.pop();
        out += "}";
        i += 1;
        readTemplateText();
        continue;
      }
    }
    out += ch;
    i += 1;
    if (!/\s/.test(ch)) lastSignificant = /[\w$]/.test(ch) ? "word" : ch;
  }
  return out;
}

function countRawEffects(source: string): number {
  return stripNonCode(source).match(RAW_EFFECT)?.length ?? 0;
}

function scanRawEffects(): EffectTable {
  const table: EffectTable = {};
  for (const path of listSourceFiles(ROOT).sort()) {
    const count = countRawEffects(readFileSync(join(ROOT, path), "utf8"));
    if (count > 0) table[path] = count;
  }
  return table;
}

function canonicalJson(table: EffectTable): string {
  const sorted: EffectTable = {};
  for (const key of Object.keys(table).sort()) sorted[key] = table[key];
  return `${JSON.stringify(sorted, null, 2)}\n`;
}

describe("useEffect ratchet", () => {
  const raw = readFileSync(join(ROOT, ALLOWLIST_PATH), "utf8");
  const allowlist = JSON.parse(raw) as EffectTable;
  const found = scanRawEffects();

  it("counts call sites, not comments, strings or imports", () => {
    const sample = [
      'import { useEffect, useLayoutEffect } from "react";',
      "// useEffect(() => {});",
      "/* useLayoutEffect(() => {}) */",
      'const label = "useEffect(";',
      "const tpl = `useEffect( ${useEffect(() => {})} )`;",
      "const re = /useEffect\\(/;",
      "useEffect(() => {}, []);",
      "React.useEffect(() => {});",
      "useLayoutEffect (() => {});",
      "useEffectEvent(() => {});",
    ].join("\n");
    expect(countRawEffects(sample)).toBe(4);
  });

  it("keeps the allowlist sorted, canonical and made of positive integer counts", () => {
    for (const [path, count] of Object.entries(allowlist)) {
      expect(Number.isInteger(count) && count > 0, `${path}: ${count} is not a positive integer`).toBe(true);
      expect(path.startsWith(`${HOOKS_DIR}/`), `${path}: ${HOOKS_DIR}/ needs no allowlist entry`).toBe(false);
    }
    expect(raw, `${ALLOWLIST_PATH} must be sorted by path, 2-space JSON with a trailing newline`).toBe(canonicalJson(allowlist));
  });

  it("adds no raw effect outside hooks/ or beyond a file's allowlisted count", () => {
    const problems: string[] = [];
    for (const [path, count] of Object.entries(found)) {
      const allowed = allowlist[path];
      if (allowed === undefined) {
        problems.push(`${path}: ${count} new raw effect(s), use a hook from ${HOOKS_DIR}/`);
      } else if (count > allowed) {
        problems.push(`${path}: ${count} raw effects, allowlist permits ${allowed}; use a hook from ${HOOKS_DIR}/`);
      }
    }
    expect(problems, `${problems.join("\n")}\n\n${RATCHET_RULE}`).toEqual([]);
  });

  it("has no stale allowlist entries (counts only ratchet down)", () => {
    const stale: string[] = [];
    for (const [path, allowed] of Object.entries(allowlist)) {
      const count = found[path] ?? 0;
      if (count < allowed) {
        stale.push(count === 0
          ? `${path}: no raw effects left (or file removed); delete its entry`
          : `${path}: ${count} raw effects, allowlist says ${allowed}; lower it to ${count}`);
      }
    }
    expect(stale, `${stale.join("\n")}\n\n${RATCHET_RULE}`).toEqual([]);
  });
});
