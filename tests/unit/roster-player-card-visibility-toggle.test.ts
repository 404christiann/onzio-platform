import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Player } from "@/components/admin/roster/roster-model";
import { RosterPlayerCard } from "@/components/admin/roster/rose-city/RosterPlayerCard";

vi.mock("@/components/ClubBrandingProvider", () => ({ useClubBranding: () => ({ clubLogoUrl: "/crest.png" }) }));
vi.mock("@/components/NationalityFlag", () => ({ default: ({ nationality }: { nationality: string }) => createElement("i", { "data-flag": nationality }) }));
vi.mock("@/components/ResilientNativeImage", () => ({ default: ({ src, alt, ...rest }: { src: string; alt: string }) => createElement("img", { src, alt, ...rest }) }));

const player = (over: Partial<Player> = {}): Player => ({
  id: "p1", active: true, number: 1, name: "Andre Walker", caption: "", nationality: "American", position: "Goalkeeper",
  height: "6'2\"", weight: "180 lbs", hometown: "Altadena, CA", age: 24, school: "", previous_club: "", photo_url: "",
  bio: "", pronunciation: "", foot: "Right", ...over,
});

const noop = () => undefined;
const card = (p: Player) => renderToStaticMarkup(createElement(RosterPlayerCard, { player: p, totals: undefined, flash: false, switching: false, onEdit: noop, onVisibleChange: noop }));

/** The footer's visibility control: from its <label> to the label's close. */
const visibility = (html: string) => {
  const match = html.match(/<label[^>]*for="([^"]+)"[^>]*>([\s\S]*?)<\/label>/);
  expect(match, "the visibility control is a <label for=…>").not.toBeNull();
  return { forId: match?.[1] ?? "", inner: match?.[2] ?? "" };
};

describe("Rose City roster card: the Shown/Hidden switch", () => {
  it.each([
    [true, "Shown", "true"],
    [false, "Hidden", "false"],
  ])("active=%s shows the visible %s label next to a switch with aria-checked=%s and its existing name", (active, word, checked) => {
    const { inner } = visibility(card(player({ active })));
    expect(inner).toContain(`>${word}<`);
    expect(inner).toContain('role="switch"');
    expect(inner).toContain(`aria-checked="${checked}"`);
    expect(inner).toContain('aria-label="Show Andre Walker on the public roster"');
    expect(inner.indexOf(`>${word}<`)).toBeLessThan(inner.indexOf('role="switch"'));
  });

  it("renders the switch's thumb inside the switch", () => {
    const { inner } = visibility(card(player()));
    expect(inner).toMatch(/<button[^>]*role="switch"[^>]*>\s*<span[^>]*aria-hidden="true"[^>]*><\/span>\s*<\/button>/);
  });

  it("ties the label to the switch's id, so tapping the word toggles the switch", () => {
    const { forId, inner } = visibility(card(player()));
    expect(forId).not.toBe("");
    expect(inner).toMatch(new RegExp(`<button[^>]*id="${forId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*role="switch"`));
  });

  it("no small-screen rule hides the visibility label or the switch thumb", () => {
    const css = readFileSync(resolve(process.cwd(), "components/admin/roster/rose-city/rose-city-roster.module.css"), "utf8");
    const mediaBlocks = [...css.matchAll(/@media\s*\(max-width:[^)]*\)\s*\{([\s\S]*?)\n\}/g)].map(m => m[1]);
    expect(mediaBlocks.length).toBeGreaterThan(0);
    for (const block of mediaBlocks) {
      expect(block).not.toMatch(/\.visibility[^{]*\{[^}]*display\s*:\s*none/);
      expect(block).not.toMatch(/\.thumb[^{]*\{[^}]*display\s*:\s*none/);
    }
  });

  it("on a narrow card (max-width:700px) the footer wraps the label+switch as one unit; desktop keeps it on the badges' row", () => {
    const css = readFileSync(resolve(process.cwd(), "components/admin/roster/rose-city/rose-city-roster.module.css"), "utf8");
    const narrow = css.match(/@media\s*\(max-width:\s*700px\)\s*\{([\s\S]*?)\n\}/)?.[1];
    expect(narrow, "the max-width:700px block exists").toBeDefined();
    // Top-level rules only: drop one-line @media rules and every line inside a multi-line @media block.
    let inMedia = false;
    const base = css.split("\n").filter(line => {
      if (inMedia) { if (line === "}") inMedia = false; return false; }
      if (!line.startsWith("@media")) return true;
      inMedia = !line.trimEnd().endsWith("}");
      return false;
    }).join("\n");
    const rules = (scope: string, selector: string) =>
      [...scope.matchAll(new RegExp(`(?:^|\\n)\\s*\\${selector}\\s*\\{([^}]*)\\}`, "g"))].map(m => m[1]).join(";");
    expect(rules(base, ".foot"), "base .foot rule is still in scope").toMatch(/display\s*:\s*flex/);
    expect(rules(narrow ?? "", ".foot")).toMatch(/flex-wrap\s*:\s*wrap/);
    expect(rules(narrow ?? "", ".visibility")).toMatch(/flex\s*:\s*none|flex-shrink\s*:\s*0/);
    expect(rules(base, ".foot")).not.toMatch(/flex-wrap\s*:\s*wrap/);
    expect(rules(base, ".visibility")).not.toMatch(/(?:^|;|\s)flex\s*:\s*none|flex-shrink\s*:\s*0/);
  });
});
