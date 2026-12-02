import { resolve } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { ViteDevServer } from "vite";

// The Rose City roster card's Shown/Hidden switch, rendered in the real admin portal typography and theme with no auth and no writes.
const repo = process.cwd();
const fixture = "/tests/browser/fixtures/roster-visibility-toggle/";
const mocks = `.${fixture}`;
const viewports = [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
];
// Light-theme tokens shared with desktop and AdminSwitch: muted-foreground, --ios-green, secondary, white knob.
const light = {
  label: "rgb(97, 100, 107)",
  on: "rgb(52, 199, 89)",
  off: "rgb(238, 238, 241)",
  knob: "rgb(255, 255, 255)",
};
let server: ViteDevServer | undefined;
let origin: string;

test.beforeAll(async () => {
  const { createServer } = await import("vite");
  server = await createServer({
    root: repo,
    configFile: false,
    envDir: false,
    publicDir: false,
    cacheDir: resolve(repo, "test-results/roster-visibility/vite-cache"),
    resolve: {
      alias: [
        { find: "@/components/ClubBrandingProvider", replacement: resolve(repo, `${mocks}/mock-branding.tsx`) },
        { find: "@/components/NationalityFlag", replacement: resolve(repo, `${mocks}/mock-nationality-flag.tsx`) },
        { find: "@", replacement: repo },
      ],
    },
    define: {
      "process.env.NODE_ENV": JSON.stringify("development"),
      "process.env.NEXT_PUBLIC_SUPABASE_URL": JSON.stringify("http://127.0.0.1:54321"),
      "process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY": JSON.stringify("fixture-anon-key"),
    },
    oxc: { jsx: { runtime: "automatic" } },
    server: { host: "127.0.0.1", port: 0, ws: false },
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Fixture server has no TCP address");
  origin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await server?.close();
});

async function openFixture(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
  const response = await page.goto(`${origin}${fixture}?theme=light`);
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Roster visibility toggle" })).toBeVisible();
  return errors;
}

function card(page: Page, playerId: string) {
  const item = page.locator(`li[data-player-id="${playerId}"]`);
  const label = item.locator("label").filter({ has: page.getByRole("switch") });
  const toggle = label.getByRole("switch");
  return { item, label, word: label.locator(":scope > span[aria-hidden=true]"), toggle, knob: toggle.locator("span[aria-hidden=true]") };
}

async function expectVisibleBox(locator: Locator) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThan(0);
  expect(box?.height ?? 0).toBeGreaterThan(0);
}

for (const viewport of viewports) {
  test.describe(`${viewport.width}px light`, () => {
    test.use({ viewport });

    test("each card shows its Shown/Hidden word and switch knob in the desktop colors and normal tracking", async ({ page }) => {
      const errors = await openFixture(page);
      for (const [playerId, word, checked, track] of [
        ["shown-player", "Shown", true, light.on],
        ["hidden-player", "Hidden", false, light.off],
      ] as const) {
        const c = card(page, playerId);
        await expect(c.word).toHaveText(word);
        await expectVisibleBox(c.word);
        await expectVisibleBox(c.knob);
        await expect(c.toggle).toHaveAttribute("aria-checked", String(checked));

        // AdminGuided's `.portal :where(label)` sets -0.015em (-0.18px at 12px); label.visibility resets it.
        for (const el of [c.label, c.word]) {
          const spacing = await el.evaluate(node => getComputedStyle(node).letterSpacing);
          expect(["normal", "0px"]).toContain(spacing);
        }

        await expect(c.label).toHaveCSS("color", light.label);
        await expect(c.word).toHaveCSS("color", light.label);
        await expect(c.toggle).toHaveCSS("background-color", track);
        await expect(c.knob).toHaveCSS("background-color", light.knob);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
        await page.evaluate(() => document.documentElement.clientWidth),
      );
      expect(errors).toEqual([]);
    });
  });
}
