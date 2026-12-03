import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const ALLOWLIST_PATH = "tests/architecture/use-effect-allowlist.json";
const HOOKS_DIR = "hooks";

// Directories never scanned at any depth: dependencies and test/build output.
// Every dot-directory (.git, .next, .vercel, .codex-work, .claude, supabase/.temp, ...) is skipped too.
const SKIPPED_DIRS = new Set(["node_modules", "coverage", "playwright-report", "test-results"]);
// Root-anchored skips: the git-ignored ./output and ./tmp folders, and hooks/ (where raw effects belong).
const SKIPPED_PATHS = new Set([HOOKS_DIR, "output", "tmp"]);

const SCRIPT_KINDS: Record<string, ts.ScriptKind> = {
  ".ts": ts.ScriptKind.TS,
  ".tsx": ts.ScriptKind.TSX,
  ".js": ts.ScriptKind.JS,
  ".jsx": ts.ScriptKind.JSX,
  ".mjs": ts.ScriptKind.JS,
  ".cjs": ts.ScriptKind.JS,
};

const EFFECT_HOOKS = new Set(["useEffect", "useLayoutEffect", "useInsertionEffect"]);

const RATCHET_RULE = [
  `${ALLOWLIST_PATH} records every file that still calls useEffect/useLayoutEffect/useInsertionEffect directly.`,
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
    } else if (entry.isFile() && extname(entry.name) in SCRIPT_KINDS) {
      out.push(path);
    }
  }
  return out;
}

function isReactModule(specifier: ts.Expression | undefined): boolean {
  return !!specifier && ts.isStringLiteralLike(specifier) && (specifier.text === "react" || specifier.text.startsWith("react/"));
}

function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current)
    || ts.isNonNullExpression(current) || ts.isTypeAssertionExpression(current)
  ) current = current.expression;
  return current;
}

/** `require("react")` (possibly wrapped). */
function isReactRequire(node: ts.Expression): boolean {
  const expr = unwrap(node);
  return ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === "require"
    && isReactModule(expr.arguments[0]);
}

/**
 * Counts direct calls to React's useEffect, useLayoutEffect and useInsertionEffect in one source file. Bindings are
 * found from imports (named, aliased, default, namespace) and `require("react")`, then followed through same-file
 * aliases such as `const e = useEffect`, `const { useEffect: e } = React` and
 * `const iso = typeof window === "undefined" ? useEffect : useLayoutEffect`. Name-based: no scope analysis.
 */
function countRawEffects(source: string, fileName = "sample.tsx"): number {
  const kind = SCRIPT_KINDS[extname(fileName)] ?? ts.ScriptKind.TSX;
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
  const effects = new Set<string>();
  // `React` is always treated as the namespace so `React.useEffect` counts even with a global/UMD React.
  const namespaces = new Set<string>(["React"]);

  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !isReactModule(statement.moduleSpecifier)) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    if (clause.name) namespaces.add(clause.name.text);
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        if (element.isTypeOnly) continue;
        const imported = (element.propertyName ?? element.name).text;
        if (EFFECT_HOOKS.has(imported)) effects.add(element.name.text);
        else if (imported === "default") namespaces.add(element.name.text);
      }
    }
  }

  const isNamespace = (node: ts.Expression): boolean => {
    const expr = unwrap(node);
    return (ts.isIdentifier(expr) && namespaces.has(expr.text)) || isReactRequire(expr);
  };
  const memberName = (node: ts.Expression): string | undefined => {
    const expr = unwrap(node);
    if (ts.isPropertyAccessExpression(expr) && isNamespace(expr.expression)) return expr.name.text;
    if (ts.isElementAccessExpression(expr) && isNamespace(expr.expression) && ts.isStringLiteralLike(expr.argumentExpression)) {
      return expr.argumentExpression.text;
    }
    return undefined;
  };
  const isEffect = (node: ts.Expression): boolean => {
    const expr = unwrap(node);
    if (ts.isIdentifier(expr)) return effects.has(expr.text);
    const member = memberName(expr);
    if (member !== undefined) return EFFECT_HOOKS.has(member);
    if (ts.isConditionalExpression(expr)) return isEffect(expr.whenTrue) || isEffect(expr.whenFalse);
    if (ts.isBinaryExpression(expr)) {
      const op = expr.operatorToken.kind;
      if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) return isEffect(expr.left) || isEffect(expr.right);
      if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.CommaToken) return isEffect(expr.right);
    }
    return false;
  };

  // Every `name = value` / `{ a: b } = value` in the file, resolved to a fixpoint so alias chains in any order resolve.
  const links: { target: ts.BindingName | ts.Expression; value: ts.Expression }[] = [];
  const collect = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.initializer) links.push({ target: node.name, value: node.initializer });
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      links.push({ target: node.left, value: node.right });
    }
    ts.forEachChild(node, collect);
  };
  collect(sourceFile);

  const bind = (target: ts.BindingName | ts.Expression, value: ts.Expression): boolean => {
    const name = ts.isIdentifier(target) ? target.text : undefined;
    if (name !== undefined) {
      if (isEffect(value) && !effects.has(name)) { effects.add(name); return true; }
      if (isNamespace(value) && !namespaces.has(name)) { namespaces.add(name); return true; }
      return false;
    }
    if (!ts.isObjectBindingPattern(target) || !isNamespace(value)) return false;
    let changed = false;
    for (const element of target.elements) {
      if (element.dotDotDotToken || !ts.isIdentifier(element.name)) continue;
      const key = element.propertyName;
      const imported = key === undefined ? element.name.text
        : ts.isIdentifier(key) || ts.isStringLiteralLike(key) ? key.text : undefined;
      if (imported !== undefined && EFFECT_HOOKS.has(imported) && !effects.has(element.name.text)) {
        effects.add(element.name.text);
        changed = true;
      }
    }
    return changed;
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const { target, value } of links) if (bind(target, value)) changed = true;
  }

  let count = 0;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && isEffect(node.expression)) count += 1;
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return count;
}

function scanRawEffects(): EffectTable {
  const table: EffectTable = {};
  for (const path of listSourceFiles(ROOT).sort()) {
    const count = countRawEffects(readFileSync(join(ROOT, path), "utf8"), path);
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

  it("follows aliases, assignments, namespaces and useInsertionEffect", () => {
    const sample = [
      'import Default, * as R from "react";',
      'import { useEffect as onMount, useInsertionEffect as insert, useEffectEvent, type EffectCallback } from "react";',
      'import type { useLayoutEffect as typeOnly } from "react";',
      'import { useLayoutEffect } from "react/index";',
      'const useIso = typeof window === "undefined" ? onMount : useLayoutEffect;',
      "const again = useIso;",
      "const { useInsertionEffect: fromNs } = R;",
      "let later;",
      "later = Default.useLayoutEffect;",
      "onMount(() => {}, []);",
      "useIso(() => {});",
      "again(() => {});",
      "insert(() => {});",
      "fromNs(() => {});",
      "later(() => {});",
      "Default.useEffect(() => {});",
      "R.useInsertionEffect(() => {});",
      'R["useLayoutEffect"](() => {});',
      "useEffectEvent(() => {});",
      "R.useEffectEvent(() => {});",
      "typeOnly(() => {});",
      "R.useState(0);",
      "// onMount(() => {});",
      'const s = "useIso(() => {})";',
      "const t = `insert(() => {})`;",
    ].join("\n");
    expect(countRawEffects(sample)).toBe(9);
  });

  it("counts React.* effects and require() bindings in JavaScript files", () => {
    const sample = [
      'const React = require("react");',
      'const { useEffect, useLayoutEffect: layout } = require("react");',
      "React.useLayoutEffect(() => {});",
      "React.useInsertionEffect(() => {});",
      "useEffect(() => {});",
      "layout(() => {});",
    ].join("\n");
    expect(countRawEffects(sample, "sample.cjs")).toBe(4);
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
