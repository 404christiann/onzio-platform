import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buttonVariants } from "@/components/ui/button";

const minHeights = (classes: string) => classes.split(" ").filter(name => /^min-h-/.test(name));

describe("admin button sizing", () => {
  it("is 38px by default, and a caller's 44px replaces it instead of competing with it", () => {
    expect(minHeights(buttonVariants())).toEqual(["min-h-[38px]"]);
    expect(minHeights(buttonVariants({ className: "min-h-11" }))).toEqual(["min-h-11"]);
    expect(minHeights(buttonVariants({ variant: "outline", className: "min-h-11 px-4 text-base" }))).toEqual(["min-h-11"]);
    expect(buttonVariants({ className: "min-h-11" }).split(" ")).toContain("max-md:min-h-11");
  });

  it("is never given extra classes in a template string, where they would not be merged", () => {
    const files = ["app", "components"]
      .flatMap(root => readdirSync(root, { recursive: true, encoding: "utf8" }).map(file => `${root}/${file}`))
      .filter(file => file.endsWith(".tsx") && readFileSync(file, "utf8").includes("buttonVariants("));
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) expect(readFileSync(file, "utf8"), file).not.toMatch(/\$\{\s*buttonVariants\(/);
  });
});
