// verify-edit-save-reload: drive two real editors on local synthetic Alpha through
// open -> edit -> save -> saved state -> hard reload -> public page, with a screenshot per step.
// Lane 1: About (POST /api/admin/about-editor -> save_about_editor -> revalidateClub).
// Lane 2: classic roster (`players` update via createClient() in lib/admin-client.ts -> POST /api/admin/data -> revalidateClub).
// Local only. Run with .claude/skills/verify-edit-save-reload/playwright.config.ts; see SKILL.md.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { EMPTY_ABOUT_PAGE_CONTENT } from "../../../lib/about-content";
import { aboutPageEditableContent } from "../../../lib/about-editor/save";
import type { DBAboutPageContent } from "../../../lib/db-types";

const BASE_URL = process.env.VESR_BASE_URL ?? "http://alpha.localhost:3110";
const OUT = process.env.VESR_OUT ?? "/tmp/verify-edit-save-reload";
const STORAGE = process.env.VESR_STORAGE ?? "/private/tmp/onzio-homepage-tests/local-auth.json";
const ALPHA = "11111111-1111-4111-8111-111111111111";
const ALPHA_KEEPER = "55555555-5555-4555-8555-555555555551"; // seeded "Alpha Keeper"
const ABOUT_API = "/api/admin/about-editor";

const isLocalHost = (host: string) => host === "localhost" || host === "127.0.0.1" || host.endsWith(".localhost");
if (!new URL(BASE_URL).hostname.endsWith(".localhost")) throw new Error(`VESR_BASE_URL must be a *.localhost URL (got ${BASE_URL}).`);
const localDb = () => new Client({ host: "127.0.0.1", port: 54322, user: "postgres", password: "postgres", database: "postgres" });
const token = (lane: string) => `vesr-${lane}-${Date.now()}`;

test.beforeAll(() => {
  if (!existsSync(STORAGE)) {
    throw new Error(`Storage state ${STORAGE} is missing. Sign in first: export .env.test, then run node scripts/homepage-local-auth.mjs (or set VESR_STORAGE).`);
  }
});

// Every request leaves only for local hosts, and the page never follows a navigation off them.
test.beforeEach(async ({ context, page }) => {
  await context.route("**/*", route => isLocalHost(new URL(route.request().url()).hostname) ? route.fallback() : route.abort());
  // A dirty editor installs beforeunload; Playwright's default dismiss would cancel the hard reload.
  page.on("dialog", dialog => dialog.type() === "beforeunload" ? dialog.accept() : dialog.dismiss());
});

async function go(page: Page, path: string) {
  const url = new URL(path, BASE_URL);
  if (!url.hostname.endsWith(".localhost")) throw new Error(`Refusing to open non-local URL ${url.href}`);
  await page.goto(url.href);
  if (!isLocalHost(new URL(page.url()).hostname)) throw new Error(`Navigation left local hosts: ${page.url()}`);
}

async function shot(page: Page, info: TestInfo, lane: string, step: string) {
  const dir = join(OUT, "screenshots", lane);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${step}.png`);
  await page.screenshot({ path, fullPage: true });
  await info.attach(`${lane}-${step}`, { path, contentType: "image/png" });
}

// ---------------------------------------------------------------------------------------------
// Lane 1: About. Helpers follow tests/browser/public-page-about-save.spec.ts and admin-classic-about.spec.ts.
type AboutSnapshot = { page: "about"; revision: string; designRevision: string; content: Partial<DBAboutPageContent> | null };

async function aboutSnapshot(page: Page): Promise<AboutSnapshot> {
  const response = await page.request.get(`${ABOUT_API}?page=about`);
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

// Put back the About content the test found, through the same route the editor uses.
async function restoreAbout(page: Page, baseline: AboutSnapshot) {
  if (!baseline.content) {
    test.info().annotations.push({ type: "restore", description: "Alpha had no About row before the run; the test row was left in place." });
    return;
  }
  const current = await aboutSnapshot(page);
  const content = aboutPageEditableContent({ page: "about", content: { ...EMPTY_ABOUT_PAGE_CONTENT, ...baseline.content } as DBAboutPageContent });
  const response = await page.request.post(ABOUT_API, {
    data: { page: "about", content, operationId: crypto.randomUUID(), expectedRevision: current.revision, designRevision: current.designRevision },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

async function closeAboutDialog(page: Page) {
  const done = page.getByRole("button", { name: "Done", exact: true });
  if (await done.isVisible()) {
    await done.click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator('[data-slot="admin-dialog-backdrop"]:visible')).toHaveCount(0);
  }
}

async function openHeading(page: Page) {
  await closeAboutDialog(page);
  await page.frameLocator(".aep-frame").getByRole("button", { name: "Edit Page heading", exact: true }).last().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  return page.getByRole("textbox", { name: "Page heading", exact: true });
}

async function openAboutEditor(page: Page) {
  await go(page, "/admin/about");
  await expect(page.locator(".aep-browser")).toHaveAttribute("data-phase", "content", { timeout: 45_000 });
}

const aboutSave = (page: Page) => page.locator("[data-admin-save-button]");
const isAboutPost = (method: string, url: string) => method === "POST" && new URL(url).pathname === ABOUT_API;

test.describe("lane 1: About", () => {
  test("About heading: edit, save, hard reload and public page all show the token", async ({ page }, info) => {
    const marker = token("about");
    const baseline = await aboutSnapshot(page);
    try {
      await openAboutEditor(page);
      await shot(page, info, "about", "01-open");

      const heading = await openHeading(page);
      await heading.fill(marker);
      await expect(page.frameLocator(".aep-frame").getByText(marker, { exact: true })).toBeVisible();
      await closeAboutDialog(page);
      await expect(aboutSave(page)).toHaveAttribute("data-state", "dirty");
      await shot(page, info, "about", "02-edited");

      const saved = page.waitForResponse(response => isAboutPost(response.request().method(), response.url()));
      await aboutSave(page).click();
      expect((await saved).ok()).toBe(true);
      await expect(aboutSave(page)).toHaveAttribute("data-state", "saved");
      expect((await aboutSnapshot(page)).content?.hero_title).toBe(marker);
      await shot(page, info, "about", "03-saved");

      await page.reload({ waitUntil: "load" });
      await expect(page.locator(".aep-browser")).toHaveAttribute("data-phase", "content", { timeout: 45_000 });
      await expect(await openHeading(page)).toHaveValue(marker);
      await shot(page, info, "about", "04-reloaded");

      // save_about_editor's route calls revalidateClub, so the public page must already show it.
      await go(page, "/club/about");
      await expect(page.getByRole("heading", { level: 1 }).filter({ hasText: marker })).toBeVisible();
      await shot(page, info, "about", "05-public");
    } finally {
      await restoreAbout(page, baseline);
    }
  });

  test("About empty heading is refused in the browser and nothing is persisted", async ({ page }, info) => {
    const baseline = await aboutSnapshot(page);
    expect(baseline.content?.hero_title?.trim(), "Alpha needs a saved About heading for this check").toBeTruthy();
    const posts: string[] = [];
    page.on("request", request => { if (isAboutPost(request.method(), request.url())) posts.push(request.url()); });

    await openAboutEditor(page);
    await shot(page, info, "about-empty-heading", "01-open");
    await (await openHeading(page)).fill("");
    await closeAboutDialog(page);
    await expect(aboutSave(page)).toHaveAttribute("data-state", "dirty");
    await shot(page, info, "about-empty-heading", "02-edited");
    await aboutSave(page).click();
    await expect(page.locator(".aep-error-bar")).toHaveText("Add a page heading before saving.");
    await shot(page, info, "about-empty-heading", "03-refused");
    expect(posts, "no save request may be sent for an empty heading").toEqual([]);

    await page.reload({ waitUntil: "load" });
    await expect(page.locator(".aep-browser")).toHaveAttribute("data-phase", "content", { timeout: 45_000 });
    await expect(await openHeading(page)).toHaveValue(baseline.content!.hero_title!);
    await shot(page, info, "about-empty-heading", "04-reloaded");
    const after = await aboutSnapshot(page);
    expect(after.revision).toBe(baseline.revision);
    expect(after.content).toEqual(baseline.content);
    expect(posts).toEqual([]);
  });

  for (const failure of ["500", "network"] as const) {
    test(`About save that fails with ${failure} offers "Retry exact save" and keeps the draft`, async ({ page }, info) => {
      const lane = `about-retry-${failure}`;
      const marker = token(lane);
      const baseline = await aboutSnapshot(page);
      let failed = 0;
      // Only the save POST is forced to fail; the receipt probe (GET ?operationId=) reaches the real
      // route, which reports the save as not committed, so the editor must offer the exact retry.
      await page.route(`**${ABOUT_API}**`, async route => {
        if (route.request().method() !== "POST") return route.fallback();
        failed++;
        if (failure === "network") return route.abort("failed");
        return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "DATABASE_OPERATION_FAILED", message: "Forced by verify-edit-save-reload" } }) });
      });
      try {
        await openAboutEditor(page);
        await shot(page, info, lane, "01-open");
        await (await openHeading(page)).fill(marker);
        await closeAboutDialog(page);
        await shot(page, info, lane, "02-edited");
        await aboutSave(page).click();
        await expect(page.getByRole("button", { name: "Retry exact save", exact: true })).toBeVisible();
        expect(failed).toBe(1);
        await shot(page, info, lane, "03-retry-offered");
        // The draft is kept (locked until the retry resolves) and the preview still shows it.
        const heading = await openHeading(page);
        await expect(heading).toHaveValue(marker);
        await expect(page.frameLocator(".aep-frame").getByText(marker, { exact: true })).toBeVisible();
        await shot(page, info, lane, "04-draft-kept");
      } finally {
        await page.unrouteAll({ behavior: "wait" });
      }
      const after = await aboutSnapshot(page);
      expect(after.revision).toBe(baseline.revision);
      expect(after.content).toEqual(baseline.content);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// Lane 2: classic roster. Selectors follow tests/browser/admin-classic-roster.spec.ts.
// Serial: the public check reads the token the persist test saved; afterAll restores the row.
test.describe("lane 2: classic roster", () => {
  test.describe.configure({ mode: "serial" });
  const marker = token("roster");
  let originalHometown: string | null = null;

  const readHometown = async () => {
    const db = localDb();
    await db.connect();
    try {
      return (await db.query<{ hometown: string }>("select hometown from onzio.players where club_id=$1 and id=$2", [ALPHA, ALPHA_KEEPER])).rows[0]?.hometown ?? null;
    } finally { await db.end(); }
  };

  test.beforeAll(async () => {
    originalHometown = await readHometown();
    if (originalHometown === null) throw new Error("Seeded Alpha Keeper is missing from local Supabase.");
  });

  test.afterAll(async () => {
    if (originalHometown === null) return;
    const db = localDb();
    await db.connect();
    try {
      await db.query("update onzio.players set hometown=$1 where club_id=$2 and id=$3", [originalHometown, ALPHA, ALPHA_KEEPER]);
    } finally { await db.end(); }
    expect(await readHometown()).toBe(originalHometown);
  });

  async function openRoster(page: Page) {
    await go(page, "/admin/roster");
    await expect(page.getByRole("heading", { level: 1, name: "Roster", exact: true })).toBeVisible();
    await expect(page.locator("[data-admin-loading-region]")).toHaveAttribute("data-phase", "content", { timeout: 30_000 });
  }

  async function editKeeper(page: Page) {
    await page.getByRole("searchbox").fill("Alpha Keeper");
    await page.getByRole("button", { name: "Edit Alpha Keeper", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Edit Alpha Keeper", exact: true });
    await expect(dialog).toBeVisible();
    return dialog;
  }

  test("roster hometown: edit, save, hard reload keep the token", async ({ page }, info) => {
    await openRoster(page);
    await shot(page, info, "roster", "01-open");

    const dialog = await editKeeper(page);
    await dialog.locator("#player-hometown").fill(marker);
    await shot(page, info, "roster", "02-edited");

    const saved = page.waitForResponse(response => response.url().endsWith("/api/admin/data")
      && response.request().method() === "POST"
      && response.request().postDataJSON()?.table === "players"
      && response.request().postDataJSON()?.operation === "update");
    await dialog.locator("[data-admin-save-button]").click();
    const response = await saved;
    expect(response.ok()).toBe(true);
    expect((await response.json()).error).toBeNull();
    await expect(dialog).not.toBeVisible();
    await expect.poll(readHometown).toBe(marker);
    await shot(page, info, "roster", "03-saved");

    await page.reload({ waitUntil: "load" });
    await expect(page.locator("[data-admin-loading-region]")).toHaveAttribute("data-phase", "content", { timeout: 30_000 });
    const reopened = await editKeeper(page);
    await expect(reopened.locator("#player-hometown")).toHaveValue(marker);
    await shot(page, info, "roster", "04-reloaded");
    await reopened.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(reopened).not.toBeVisible();
  });

  // The roster save goes through POST /api/admin/data, which calls revalidateClub on every
  // non-select operation, so the public roster must show the token at once. Do not add waits here.
  // Caveat: Alpha's public /roster (Academy) is client-rendered, and `next dev` ignores revalidate, so
  // a green result here does not prove revalidation. A stale-public regression is only observable on a
  // production build against a server-rendered club.
  test("roster hometown: public roster shows the token right after save", async ({ page }, info) => {
    await go(page, "/roster");
    const card = page.locator('[data-roster-player-card="true"]').filter({ hasText: "Alpha Keeper" }).first();
    await card.scrollIntoViewIfNeeded();
    await card.click();
    await expect(page.getByText("Hometown", { exact: true }).first()).toBeVisible();
    await shot(page, info, "roster", "05-public");
    await expect(page.getByText(marker, { exact: true })).toBeVisible();
  });
});
