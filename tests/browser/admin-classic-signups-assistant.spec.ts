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

/** What the card and the history row of one form say about the change. */
const cardStatus = (page: Page) => page.locator("[data-assistant-card] [data-status]");
const mascot = (page: Page) => page.getByRole("region", { name: "Onzio assistant" }).locator("[data-mood]").first();
const historyRow = (page: Page, title: string) => page.getByRole("region", { name: "Recent changes" }).getByRole("listitem").filter({ hasText: title }).first();
/** Holds the next Apply or Undo until `release`, so what the screen says meanwhile can be read. The server answers, and `lost` drops its answer. */
async function hold(page: Page, kind: "apply" | "undo", lost = false) {
  let release = () => {};
  const released = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**/${kind}`, async (route) => {
    const response = await route.fetch();
    await released;
    return lost ? route.abort() : route.fulfill({ response });
  }, { times: 1 });
  return () => release();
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
  await expect(page.getByRole("button", { name: `Undo the change to ${form.title} edited` })).toHaveCount(0);
  expect((await read(page, form.id)).draft.title).toBe(`${form.title} later`);
});

test("an answer that never came is checked again, and applied once", async ({ page }) => {
  const form = await newForm(page);
  await pick(page, form.title, "title");
  await page.getByLabel("New title").fill(`${form.title} once`);
  await button(page, "Show me the change").click();
  await expect(cardStatus(page)).toHaveText("Not applied");
  const lose = await hold(page, "apply", true);
  await button(page, "Apply").click();
  await expect(cardStatus(page)).toHaveText("Working…");
  lose();
  await expect(heading(page, "Not sure that went through.")).toBeVisible();
  await expect(cardStatus(page)).toHaveText("Not sure yet");
  const { revision } = await read(page, form.id);
  const answer = await hold(page, "apply");
  await button(page, "Check again").click();
  await expect(cardStatus(page)).toHaveText("Working…");
  await expect(heading(page, "Not sure that went through.")).toBeVisible();
  await expect(button(page, "Checking…")).toBeVisible();
  answer();
  await expect(heading(page, "Done.")).toBeVisible();
  await expect(cardStatus(page)).toHaveText("Applied");
  expect(await read(page, form.id)).toMatchObject({ revision, draft: { title: `${form.title} once` } });
});

test("an undo that was never answered reads as neither applied nor undone", async ({ page }) => {
  const form = await newForm(page);
  await pick(page, form.title, "title");
  await page.getByLabel("New title").fill(`${form.title} new`);
  await button(page, "Show me the change").click();
  await button(page, "Apply").click();
  const row = historyRow(page, form.title);
  await expect(row.locator("small")).toContainText("Applied");

  const lose = await hold(page, "undo", true);
  await button(page, "Undo").click();
  await expect(cardStatus(page)).toHaveText("Working…");
  await expect(row.locator("small")).toContainText("Working…");
  lose();
  await expect(cardStatus(page)).toHaveText("Not sure yet");
  await expect(row.locator("small")).toContainText("Not sure yet");
  await expect(heading(page, "Not sure that went through.")).toBeFocused();
  await expect(mascot(page)).toHaveAttribute("data-mood", "unsure");

  const loseAgain = await hold(page, "undo", true);
  await button(page, "Check again").click();
  await expect(cardStatus(page)).toHaveText("Working…");
  await expect(heading(page, "Not sure that went through.")).toBeVisible();
  loseAgain();
  await expect(cardStatus(page)).toHaveText("Not sure yet");

  // Moving on without checking: the history asks the server, which knows the undo went through, and claims nothing before.
  let answer = () => {};
  const asked = new Promise<void>((resolve) => { answer = resolve; });
  await page.route("**/assistant/actions", async (route) => {
    await asked;
    await route.continue();
  });
  await button(page, "Make another change").click();
  await expect(heading(page, "What do you want to change?")).toBeVisible();
  await expect(row.locator("small")).toContainText("Not sure yet");
  answer();
  await expect(row.locator("small")).toContainText("Undone");
  expect((await read(page, form.id)).draft.title).toBe(form.title);
});

test("undoing another change takes an unanswered undo's card away, and a refused one never says Done", async ({ page }) => {
  const renameIt = async (form: { title: string }) => {
    await pick(page, form.title, "title");
    await page.getByLabel("New title").fill(`${form.title} new`);
    await button(page, "Show me the change").click();
    await button(page, "Apply").click();
    await expect(heading(page, "Done.")).toBeVisible();
  };
  const [other, another] = [await newForm(page), await newForm(page)];
  await renameIt(other);
  await button(page, "Make another change").click();
  await button(page, "Change form").click();
  await renameIt(another);
  const form = await newForm(page);
  await renameIt(form);
  (await hold(page, "undo", true))();
  await button(page, "Undo").click();
  await expect(cardStatus(page)).toHaveText("Not sure yet");
  await page.getByRole("button", { name: `Undo the change to ${other.title}` }).click();
  await expect(page.locator("[data-assistant-card]")).toHaveCount(0);
  await expect(historyRow(page, other.title).locator("small")).toContainText("Undone");
  await expect(historyRow(page, form.title).locator("small")).toContainText("Undone");

  // A refused undo: the change stays applied.
  const third = await newForm(page);
  await renameIt(third);
  await rename(page, third.id, `${third.title} later`);
  await button(page, "Undo").click();
  await expect(heading(page, "That wasn't undone.")).toBeVisible();
  await expect(cardStatus(page)).toHaveText("Applied");
  await expect(mascot(page)).toHaveAttribute("data-mood", "unsure");
  // Undoing another change says nothing new about this one.
  await page.getByRole("button", { name: `Undo the change to ${another.title}` }).click();
  await expect(historyRow(page, another.title).locator("small")).toContainText("Undone");
  await expect(heading(page, "That wasn't undone.")).toBeVisible();
  await expect(mascot(page)).toHaveAttribute("data-mood", "unsure");
});

test("leaving an unanswered undo of an archived form starts at the list of forms", async ({ page }) => {
  const other = await newForm(page);
  await pick(page, other.title, "close sign-ups");
  await button(page, "Apply").click();
  await expect(heading(page, "Done.")).toBeVisible();
  const form = await newForm(page);
  await pick(page, form.title, "archive");
  await button(page, "Apply").click();
  await expect(heading(page, "Done.")).toBeVisible();
  await expect(historyRow(page, form.title)).toBeVisible();
  await page.route("**/undo", (route) => route.abort(), { times: 1 });
  await button(page, "Undo").click();
  await expect(cardStatus(page)).toHaveText("Not sure yet");
  await page.getByRole("button", { name: `Undo the change to ${other.title}` }).click();
  await expect(heading(page, "Which form do you want to change?")).toBeVisible();
});

test("an expired session while checking again never says the change was not applied", async ({ page }) => {
  const form = await newForm(page);
  await pick(page, form.title, "title");
  await page.getByLabel("New title").fill(`${form.title} once`);
  await button(page, "Show me the change").click();
  const expired = { status: 401, json: { error: { code: "SESSION_EXPIRED", message: "Your session expired. Sign in again." } } };
  const answers = ["lost", "expired", "live", "lost", "expired", "live"];
  await page.route(/\/(apply|undo)$/, async (route) => {
    const next = answers.shift();
    if (next === "expired") return route.fulfill(expired);
    if (next === "live") return route.continue();
    await route.fetch();
    return route.abort();
  });
  await button(page, "Apply").click();
  await button(page, "Check again").click();
  await expect(page.getByText("We still can't tell if this went through. Your session expired.")).toBeVisible();
  await expect(heading(page, "Not sure that went through.")).toBeVisible();
  await expect(cardStatus(page)).toHaveText("Not sure yet");
  await button(page, "Check again").click();
  await expect(heading(page, "Done.")).toBeVisible();
  // Undo, the same way.
  await button(page, "Undo").click();
  await button(page, "Check again").click();
  await expect(page.getByText("We still can't tell if this was undone.").first()).toBeVisible();
  await expect(cardStatus(page)).toHaveText("Not sure yet");
  await button(page, "Check again").click();
  await expect(heading(page, "Undone.")).toBeVisible();
  expect((await read(page, form.id)).draft.title).toBe(form.title);
});

test("a first Apply turned away by an expired session can be pressed again", async ({ page }) => {
  const form = await newForm(page);
  await pick(page, form.title, "title");
  await page.getByLabel("New title").fill(`${form.title} twice`);
  await button(page, "Show me the change").click();
  await page.route("**/apply", (route) => route.fulfill({ status: 401, json: { error: { code: "SESSION_EXPIRED", message: "Sign in again." } } }), { times: 1 });
  await button(page, "Apply").click();
  await expect(page.getByText("Nothing was applied. Sign in again.")).toBeVisible();
  await button(page, "Apply").click();
  await expect(heading(page, "Done.")).toBeVisible();
});

test("a waiver another admin attaches meanwhile is kept, before the card and after a conflict", async ({ page }) => {
  const form = await newForm(page);
  const waiver = async (name: string) => {
    const title = `${name} ${crypto.randomUUID().slice(0, 8)}`;
    const id = await page.evaluate(async (body) => {
      const response = await fetch("/api/admin/waivers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return (await response.json()).version.waiverId as string;
    }, { action: "publish", operationId: crypto.randomUUID(), title, body: "I agree to the rules of play for this season." });
    return { id, title };
  };
  const [photo, concussion, medical] = [await waiver("Photo"), await waiver("Concussion"), await waiver("Medical")];
  const attach = async (id: string) => {
    const now = await read(page, form.id);
    await call(page, "PUT", `/forms/${form.id}`, {
      operationId: crypto.randomUUID(), expectedRevision: now.revision, form: { ...now.draft, waiver_ids: [...(now.draft.waiver_ids as string[]), id] },
    });
  };
  const row = page.locator("[data-assistant-card] li").filter({ hasText: "Waivers" });

  await pick(page, form.title, "waivers");
  await page.getByLabel(photo.title).check();
  await attach(concussion.id);
  await button(page, "Show me the change").click();
  await expect(row).toContainText(`Now: ${concussion.title}→After: ${concussion.title}, ${photo.title}`);

  await attach(medical.id);
  await button(page, "Apply").click();
  await expect(page.getByText("nothing was applied")).toBeVisible();
  await expect(row).toContainText(`After: ${concussion.title}, ${medical.title}, ${photo.title}`);
  await button(page, "Apply").click();
  await expect(heading(page, "Done.")).toBeVisible();
  expect((await read(page, form.id)).draft.waiver_ids).toEqual([concussion.id, medical.id, photo.id]);
});

test("putting a value back drops the earlier pick", async ({ page }) => {
  const form = await newForm(page);
  await pick(page, form.title, "title");
  await page.getByLabel("New title").fill(`${form.title} new`);
  await button(page, "Add another change").click();
  const remove = button(page, `Remove: Title: ${form.title} new`);
  await expect(remove).toBeVisible();
  await choose(page, "title");
  await page.getByLabel("New title").fill(form.title);
  await button(page, "Show me the change").click();
  await expect(heading(page, "What do you want to change?")).toBeFocused();
  await expect(remove).toHaveCount(0);
});

test("the current tab is in view on a small phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  for (const path of ["assistant", "payment-methods"]) {
    await page.goto(`/admin/signups/${path}`);
    const tab = page.getByRole("navigation", { name: "Sign-ups sections" }).locator("[aria-current=page]");
    await expect(tab).toBeInViewport({ ratio: 0.99 });
  }
  expect(await page.evaluate(() => scrollX)).toBe(0);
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
