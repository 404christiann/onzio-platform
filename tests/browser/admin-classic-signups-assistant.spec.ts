import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";

import { CLUB_IDS } from "../fixtures/entities";

// The Onzio assistant and the form builder's version history, on the real app and local database.

const SCREEN = "/admin/signups/assistant";
const API = "/api/admin/signups";
const database = { host: "127.0.0.1", port: 54322, user: "postgres", password: "postgres", database: "postgres" };
type Flags = Record<string, boolean>;

async function setFlags(change: (flags: Flags) => Flags): Promise<Flags> {
  const db = new Client(database);
  await db.connect();
  try {
    const { rows } = await db.query<{ admin_flags: Flags }>("select admin_flags from onzio.clubs where id=$1", [CLUB_IDS.alpha]);
    await db.query("update onzio.clubs set admin_flags=$2 where id=$1", [CLUB_IDS.alpha, JSON.stringify(change(rows[0].admin_flags))]);
    return rows[0].admin_flags;
  } finally {
    await db.end();
  }
}

let before: Flags;
test.beforeAll(async () => {
  before = await setFlags((flags) => ({ ...flags, signups_v2: true, signups_assistant: true, league: false }));
});
test.afterAll(async () => {
  await setFlags(() => before);
});

type Draft = { title: string; fields: { field_key: string }[] } & Record<string, unknown>;
type Form = { id: string; revision: number; status: string; draft: Draft };

/** Same-origin calls from the page, so they carry the session and the Origin header the API asks for. */
const call = <T,>(page: Page, method: string, path: string, body?: unknown) =>
  page.evaluate(async ([url, verb, json]) => {
    const response = await fetch(url, { method: verb, headers: { "Content-Type": "application/json" }, body: json });
    if (!response.ok) throw new Error(`${verb} ${url}: ${response.status} ${await response.text()}`);
    return response.json();
  }, [`${API}${path}`, method, body === undefined ? undefined : JSON.stringify(body)] as const) as Promise<T>;
const read = async (page: Page, id: string) => (await call<{ form: Form }>(page, "GET", `/forms/${id}`)).form;
async function rename(page: Page, id: string, title: string) {
  const form = await read(page, id);
  await call(page, "PUT", `/forms/${id}`, { operationId: crypto.randomUUID(), expectedRevision: form.revision, form: { ...form.draft, title } });
}

/** A new open form with a title of its own, on the assistant screen. */
async function newForm(page: Page) {
  const title = `Assistant ${crypto.randomUUID().slice(0, 8)}`;
  await page.goto(SCREEN);
  const core = (field_key: string, label: string, field_type: string) => ({ field_key, label, field_type, options: [], required: true, is_core: true, participant_scope: "all" });
  const made = await call<{ formId: string; revision: number }>(page, "POST", "/forms", {
    operationId: crypto.randomUUID(),
    form: {
      slug: title.toLowerCase().replace(" ", "-"), title, description: "", kind: "registration", participant_mode: "both", capacity: 40,
      collect_payment: false, prices: [], payment_method_ids: [], waiver_ids: [],
      fields: [core("participant_name", "Player name", "name"), core("contact_email", "Parent email", "email")],
    },
  });
  await call(page, "POST", `/forms/${made.formId}/publish`, { operationId: crypto.randomUUID(), expectedRevision: made.revision });
  await page.reload();
  return { id: made.formId, title };
}

const button = (page: Page, name: string) => page.getByRole("region", { name: "Onzio assistant" }).getByRole("button", { name, exact: true });
const heading = (page: Page, name: string) => page.getByRole("heading", { name, exact: true });
/** Typed and picked with the keyboard alone. */
async function choose(page: Page, search: string) {
  const box = page.getByRole("combobox");
  await box.fill(search);
  await box.press("Enter");
}
async function pick(page: Page, title: string, change: string) {
  await choose(page, title);
  await expect(heading(page, "What do you want to change?")).toBeFocused();
  await choose(page, change);
}

test("request, card, Apply and Undo", async ({ page }) => {
  const form = await newForm(page);
  await pick(page, form.title, "title");
  await expect(heading(page, "What should it be?")).toBeFocused();
  await page.getByLabel("New title").fill(`${form.title} new`);
  await button(page, "Add another change").click();
  await choose(page, "spots");
  await page.getByLabel("Spots").fill("60");
  await page.getByLabel("Spots").press("Enter");

  await expect(heading(page, "Here's what will change.")).toBeFocused();
  const rows = page.locator("[data-assistant-card] li");
  await expect(rows.filter({ hasText: "Title" })).toContainText(`Now: ${form.title}→After: ${form.title} new`);
  await expect(rows.filter({ hasText: "Spots" })).toContainText("Now: 40 spots→After: 60 spots");
  expect((await read(page, form.id)).draft.title).toBe(form.title);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await button(page, "Apply").click();
  await expect(heading(page, "Done.")).toBeFocused();
  expect((await read(page, form.id)).draft).toMatchObject({ title: `${form.title} new`, capacity: 60 });

  // Fewer spots and the old title: nothing reopens, so Undo asks nothing.
  await button(page, "Undo").click();
  await expect(heading(page, "Undone.")).toBeFocused();
  expect((await read(page, form.id)).draft).toMatchObject({ title: form.title, capacity: 40 });
});

test("a form that changed since gives a fresh card and keeps the other edit", async ({ page }) => {
  const form = await newForm(page);
  await pick(page, form.title, "number of spots");
  await page.getByLabel("Spots").fill("60");
  await button(page, "Show me the change").click();
  await expect(button(page, "Apply")).toBeVisible();
  await rename(page, form.id, `${form.title} edited`);
  await button(page, "Apply").click();
  await expect(page.getByText("nothing was applied")).toBeVisible();
  await expect(page.locator("[data-assistant-card] h3")).toHaveText(`${form.title} edited`);
  expect((await read(page, form.id)).draft).toMatchObject({ title: `${form.title} edited`, capacity: 40 });
  await button(page, "Apply").click();
  await expect(heading(page, "Done.")).toBeVisible();
  expect((await read(page, form.id)).draft).toMatchObject({ title: `${form.title} edited`, capacity: 60 });

  // And an edit after Apply is never undone.
  await rename(page, form.id, `${form.title} later`);
  await button(page, "Undo").click();
  await expect(button(page, "Undo")).toHaveCount(0);
  expect((await read(page, form.id)).draft.title).toBe(`${form.title} later`);
});

test("an answer that never came is checked again, and applied once", async ({ page }) => {
  const form = await newForm(page);
  await pick(page, form.title, "title");
  await page.getByLabel("New title").fill(`${form.title} once`);
  await button(page, "Show me the change").click();
  await page.route("**/apply", async (route) => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await button(page, "Apply").click();
  await expect(heading(page, "Not sure that went through.")).toBeVisible();
  const { revision } = await read(page, form.id);
  await button(page, "Check again").click();
  await expect(heading(page, "Done.")).toBeVisible();
  expect(await read(page, form.id)).toMatchObject({ revision, draft: { title: `${form.title} once` } });
});

test("undoing a close asks before families can sign up again", async ({ page }) => {
  const form = await newForm(page);
  await pick(page, form.title, "close sign-ups");
  await button(page, "Apply").click();
  await expect(heading(page, "Done.")).toBeVisible();

  await button(page, "Undo").click();
  const dialog = page.getByRole("dialog", { name: "Let families sign up again?" });
  await expect(dialog).toContainText("Families can sign up right away, with no last day");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  expect((await read(page, form.id)).status).toBe("closed");

  // From the history this time.
  await page.getByRole("button", { name: `Undo the change to ${form.title}` }).click();
  await dialog.getByRole("button", { name: "Yes, undo it" }).click();
  await expect(heading(page, "Undone.")).toBeVisible();
  expect((await read(page, form.id)).status).toBe("open");
});

test("what staff type in the search never leaves the browser", async ({ page }) => {
  const form = await newForm(page);
  const sent: string[] = [];
  page.on("request", (request) => sent.push(request.url() + (request.postData() ?? "")));
  await page.getByRole("combobox").pressSequentially("zebra stripes");
  await expect(page.getByText("Nothing matches. Try another word.")).toBeVisible();
  await choose(page, form.title);
  await expect(heading(page, "What do you want to change?")).toBeVisible();
  expect(sent.length).toBeGreaterThan(0);
  expect(sent.filter((text) => /zebra/i.test(text))).toEqual([]);
});

test("the page and its API are gone with the switch off", async ({ page }) => {
  await setFlags((flags) => ({ ...flags, signups_assistant: false }));
  try {
    await page.goto(SCREEN);
    await expect(page.getByRole("region", { name: "Onzio assistant" })).toHaveCount(0);
    expect((await page.request.get(`${API}/assistant/actions`)).status()).toBe(404);
    await page.goto("/admin/signups/forms");
    await expect(page.getByRole("link", { name: "Forms", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Assistant", exact: true })).toHaveCount(0);
  } finally {
    await setFlags((flags) => ({ ...flags, signups_assistant: true }));
  }
});

test("the form builder's version history lists versions and restores one", async ({ page }) => {
  const form = await newForm(page);
  await rename(page, form.id, `${form.title} renamed`);
  const { revision } = await read(page, form.id);
  await page.goto(`/admin/signups/forms/${form.id}`);
  await page.getByRole("button", { name: "Version history" }).click();
  await expect(page.getByText(`Version ${revision}`, { exact: false }).first()).toBeVisible();
  await page.getByRole("listitem").filter({ hasText: `Version ${revision - 1}` }).getByRole("button", { name: "Restore this version" }).click();
  const confirm = page.getByRole("dialog", { name: `Restore version ${revision - 1}?` });
  await expect(confirm).toContainText("Sign-ups were open in this version");
  await confirm.getByRole("button", { name: "Restore this version" }).click();
  await expect(confirm).toBeHidden();
  expect(await read(page, form.id)).toMatchObject({ revision: revision + 1, draft: { title: form.title } });
});
