import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// The root layout wraps every route, so any next/font it loads with the default `preload: true`
// is preloaded on every page, including ones that never render it (Rose City paints in cinematic
// fonts). Every next/font call reachable from app/layout.tsx must say `preload: false` explicitly;
// a missing option counts as a failure because next/font defaults to preloading.

const ROOT = process.cwd();
const ROOT_LAYOUT = "app/layout.tsx";

type FontCall = { file: string; loader: string; preload: "false" | "true" | "missing" | "dynamic" };

function parse(file: string, text: string) {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

/** Every next/font loader call in one source file, with how its `preload` option is set. */
function fontCalls(file: string, text: string): FontCall[] {
  const sourceFile = parse(file, text);
  const loaders = new Set<string>();
  const namespaces = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (!statement.moduleSpecifier.text.startsWith("next/font")) continue;
    const clause = statement.importClause;
    if (clause?.name) loaders.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) for (const item of bindings.elements) loaders.add(item.name.text);
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
  }
  const calls: FontCall[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const loader = ts.isIdentifier(callee) && loaders.has(callee.text) ? callee.text
        : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && namespaces.has(callee.expression.text) ? callee.getText(sourceFile)
          : null;
      if (loader) {
        const options = node.arguments[0];
        let preload: FontCall["preload"] = "dynamic";
        if (options && ts.isObjectLiteralExpression(options)) {
          const spreads = options.properties.some(ts.isSpreadAssignment);
          const property = options.properties.find(
            (item): item is ts.PropertyAssignment => ts.isPropertyAssignment(item) && item.name.getText(sourceFile) === "preload",
          );
          if (!property) preload = spreads ? "dynamic" : "missing";
          else if (property.initializer.kind === ts.SyntaxKind.FalseKeyword) preload = "false";
          else if (property.initializer.kind === ts.SyntaxKind.TrueKeyword) preload = "true";
        }
        calls.push({ file, loader, preload });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return calls;
}

function resolveLocal(fromFile: string, specifier: string) {
  const base = specifier.startsWith("@/") ? resolve(ROOT, specifier.slice(2))
    : specifier.startsWith(".") ? resolve(ROOT, dirname(fromFile), specifier)
      : null;
  if (!base) return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
    if (/\.tsx?$/.test(candidate) && existsSync(candidate)) return relative(ROOT, candidate);
  }
  return null;
}

/** app/layout.tsx plus every local TS module it transitively imports. */
function rootLayoutModules() {
  const seen = new Set<string>();
  const queue = [ROOT_LAYOUT];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const sourceFile = parse(file, readFileSync(resolve(ROOT, file), "utf8"));
    for (const statement of sourceFile.statements) {
      if ((ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
        const next = resolveLocal(file, statement.moduleSpecifier.text);
        if (next) queue.push(next);
      }
    }
  }
  return [...seen];
}

describe("root layout font preloads", () => {
  it("treats a missing or true preload option as preloading", () => {
    const source = `import { Inter, Geist } from "next/font/google";
import localFont from "next/font/local";
import * as google from "next/font/google";
const a = Inter({ subsets: ["latin"] });
const b = Geist({ subsets: ["latin"], preload: true });
const c = localFont({ src: "./x.woff2", preload: false });
const d = google.Montserrat({ subsets: ["latin"], preload: false });
const e = Inter(options);`;
    expect(fontCalls("fixture.tsx", source).map(call => [call.loader, call.preload])).toEqual([
      ["Inter", "missing"],
      ["Geist", "true"],
      ["localFont", "false"],
      ["google.Montserrat", "false"],
      ["Inter", "dynamic"],
    ]);
  });

  it("loads the shared font variables from app/layout.tsx", () => {
    const layout = readFileSync(resolve(ROOT, ROOT_LAYOUT), "utf8");
    for (const variable of ["--font-geist-sans", "--font-geist-mono", "--font-academy-heading", "--font-academy-body", "--font-academy-nav"]) {
      expect(layout).toContain(`variable: "${variable}"`);
    }
    expect(fontCalls(ROOT_LAYOUT, layout).length).toBeGreaterThanOrEqual(5);
  });

  it("every next/font reachable from app/layout.tsx sets preload: false", () => {
    const calls = rootLayoutModules().flatMap(file => fontCalls(file, readFileSync(resolve(ROOT, file), "utf8")));
    expect(calls.length).toBeGreaterThan(0);
    const preloading = calls.filter(call => call.preload !== "false").map(call => `${call.file}: ${call.loader} (preload ${call.preload})`);
    expect(preloading, "root-layout fonts must set preload: false explicitly; next/font preloads by default").toEqual([]);
  });
});
