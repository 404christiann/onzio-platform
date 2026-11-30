// Runs in the public-page-editors config (playwright.public-page-editors.config.ts): it needs a local
// app on a *.localhost tenant (alpha), the local Supabase, and PAGE_EDITOR_STORAGE_STATE for a signed-in
// Alpha admin. Not part of CI without those. Proves ISR (PR 1b): a public club page is served from the
// cache, and an admin save is visible on it within 5 seconds, with no deploy and no cookie on the visitor.
import { expect, request as playwrightRequest, test } from "@playwright/test";
import { EMPTY_ABOUT_PAGE_CONTENT } from "../../lib/about-content";
import { aboutPageEditableContent } from "../../lib/about-editor/save";
import type { DBAboutPageContent } from "../../lib/db-types";

const REFRESH_BUDGET_MS = 5_000;

type Snapshot = { page: "about"; content: Partial<DBAboutPageContent> | null; revision: string; designRevision: string };

test("an admin save shows on the cached public About page within 5 seconds", async ({ page, baseURL }) => {
  const read = async (): Promise<Snapshot> => {
    const response = await page.request.get("/api/admin/about-editor?page=about");
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const save = async (content: unknown) => {
    const current = await read();
    const response = await page.request.post("/api/admin/about-editor", {
      data: { page: "about", content, operationId: crypto.randomUUID(), expectedRevision: current.revision, designRevision: current.designRevision },
    });
    expect(response.ok(), await response.text()).toBe(true);
  };

  const baseline = await read();
  const editable = (story: string[]) => ({
    ...aboutPageEditableContent({ page: "about", content: { ...EMPTY_ABOUT_PAGE_CONTENT, ...baseline.content } as DBAboutPageContent }),
    // Academy fixes the closing button to the Schedule page.
    closing_cta_href: "/schedule",
    story_paragraphs: story,
  });

  // The visitor has no session: a fresh context with no storage state.
  const visitor = await playwrightRequest.newContext({ baseURL: baseURL! });
  try {
    // Prime the cache so the check below proves invalidation, not a first render.
    const before = await visitor.get("/club/about");
    expect(before.ok()).toBe(true);
    await before.text();

    const marker = `ISR check ${crypto.randomUUID().slice(0, 8)}`;
    await save(editable([marker]));

    await expect
      .poll(async () => (await (await visitor.get("/club/about")).text()).includes(marker), {
        timeout: REFRESH_BUDGET_MS,
        intervals: [250, 500, 500, 1_000],
      })
      .toBe(true);
  } finally {
    // Put the page back the way it was, whatever happened above.
    await save(editable(baseline.content?.story_paragraphs ?? []));
    await visitor.dispose();
  }
});
