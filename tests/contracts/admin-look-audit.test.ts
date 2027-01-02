import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

describe("admin look", () => {
  // The sheet was once deleted as unused, because nothing but its class names tied the two together.
  it("styles every cc- and cep- class the classic Contact editor uses", () => {
    const editor = read("components/admin/contact/ClassicContactEditor.tsx");
    const sheet = read("components/admin/contact/contact-editor.css");
    expect(editor).toContain('import "./contact-editor.css"');
    const used = new Set([...editor.matchAll(/className="([^"]*)"/g)].flatMap(([, names]) => names.split(/\s+/)).filter((name) => /^(cc|cep)-/.test(name)));
    expect(used.size).toBeGreaterThan(5);
    expect([...used].filter((name) => !sheet.includes(`.${name}`))).toEqual([]);
  });

  it("never animates a button's size, and gives the outline button the theme's border", () => {
    const button = read("components/ui/button.tsx");
    expect(button).not.toContain("transition-all");
    expect(button).toContain("border border-border bg-background");
    expect(read("styles/globals.css")).not.toMatch(/admin-press[^}]*transition: all/);
  });
});
