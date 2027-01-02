import { createServer, type Server } from "node:http";

import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";

import { CLUB_IDS } from "../fixtures/entities";

// The Onzio assistant's chat and the form builder's version history, on the real app and local database. Only the AI is
// stood in for, by a server here that answers in its shape: start the app with ANTHROPIC_API_KEY=local-test and
// ANTHROPIC_BASE_URL=http://127.0.0.1:3199, and nothing is ever sent to Anthropic.

const SCREEN = "/admin/signups/assistant";
const API = "/api/admin/signups";
const database = { host: "127.0.0.1", port: 54322, user: "postgres", password: "postgres", database: "postgres" };
type Flags = Record<string, boolean>;

type Json = Record<string, any>;
/** What the AI answers. `name` gives the short name this request has for a form. */
type Answer = (name: (title: string) => string) => Json;
let answer: Answer | "down";
/** What the app sent it. */
const asked: string[] = [];
let ai: Server;
test.beforeAll(async () => {
  ai = createServer((request, response) => {
    let text = "";
    request.on("data", (part) => { text += part; }).on("end", () => {
      const { content } = JSON.parse(text).messages[0];
      asked.push(content);
      if (answer === "down") return void response.writeHead(500).end("{}");
      const { forms } = JSON.parse(content.match(/<club>\s*([\s\S]*?)\s*<\/club>/)[1]);
      const { cannot_do = [], ...rest } = answer((title) => forms.find((form: Json) => form.title === title).form);
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        id: "m", type: "message", role: "assistant", stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 },
        content: [{ type: "text", text: JSON.stringify({ answer: rest, cannot_do }) }],
      }));
    });
  });
  await new Promise<void>((resolve) => { ai.listen(3199, "127.0.0.1", resolve); });
});
test.afterAll(() => void ai.close());
const change = (...forms: [title: string, ...actions: Json[]][]): Answer => (name) =>
  ({ kind: "changes", forms: forms.map(([title, ...actions]) => ({ form: name(title), actions })) });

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

const panel = (page: Page) => page.getByRole("region", { name: "Onzio Assistant" });
const button = (page: Page, name: string | RegExp) => panel(page).getByRole("button", { name, exact: true });
const box = (page: Page) => page.getByLabel("Tell Onzio what to change");
async function say(page: Page, text: string, reply: Answer | "down") {
  answer = reply;
  await box(page).fill(text);
  await box(page).press("Enter");
}
const card = (page: Page) => page.locator("[data-assistant-card]").last();
/** Both texts of the pill stay in place while one fades into the other, so this reads the one that is said. */
const status = (page: Page) => card(page).locator("[data-status] > span:not([aria-hidden])");
/** What the chat says, as a screen reader gets it. */
const says = (page: Page, text: string) => page.getByRole("log").getByText(text, { exact: true }).last();
const mascot = (page: Page) => page.getByRole("log").locator("[data-mood]");
const historyRow = (page: Page, title: string) => page.getByRole("region", { name: "Recent changes" }).getByRole("listitem").filter({ hasText: title }).first();
const title = (to: string) => ({ do: "title", to });
async function renameByChat(page: Page, form: { title: string }, to: string) {
  await say(page, `call it ${to}`, change([form.title, title(to)]));
  await button(page, "Apply").click();
  await expect(status(page)).toHaveText("Applied");
}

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

test("say it, see old next to new, Apply and Undo, with the keyboard alone", async ({ page }) => {
  const form = await newForm(page);
  await expect(panel(page).getByRole("combobox")).toHaveCount(0);
  await say(page, `60 spots and add new to the name of ${form.title}`, change([form.title, title(`${form.title} new`), { do: "spots", how: "set", number: 60 }]));
  await expect(says(page, "Here's what will change.")).toBeAttached();
  const rows = card(page).getByRole("listitem");
  await expect(rows.filter({ hasText: "Title" })).toContainText(`Now: ${form.title}After: ${form.title} new`);
  await expect(rows.filter({ hasText: "Spots" })).toContainText("Now: 40 spotsAfter: 60 spots");
  await expect(status(page)).toHaveText("Not applied");
  expect((await read(page, form.id)).draft.title).toBe(form.title);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await expect(box(page)).toBeFocused();
  await button(page, "Apply").focus();
  await page.keyboard.press("Enter");
  await expect(status(page)).toHaveText("Applied");
  await expect(mascot(page)).toHaveAttribute("data-mood", "happy");
  expect((await read(page, form.id)).draft).toMatchObject({ title: `${form.title} new`, capacity: 60 });

  // The button is gone, and the next stop is this card's Undo. Nothing reopens, so it asks nothing.
  await page.keyboard.press("Tab");
  await expect(button(page, "Undo")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(status(page)).toHaveText("Undone");
  expect((await read(page, form.id)).draft).toMatchObject({ title: form.title, capacity: 40 });

  await button(page, "Start over").click();
  await expect(box(page)).toBeFocused();
  await expect(page.locator("[data-assistant-card]")).toHaveCount(0);
});

test("asks when it isn't sure, and a tapped answer names the real thing", async ({ page }) => {
  const [one, two] = [await newForm(page), await newForm(page)];
  await say(page, "close it", (name) => ({ kind: "question", about: "form", options: [name(one.title), name(two.title)], text: "Which form?" }));
  const choice = page.getByRole("group", { name: "Answers" }).getByRole("button", { name: two.title });
  await expect(choice).toContainText(`/signup/${two.title.toLowerCase().replace(" ", "-")} · Open`);
  answer = change([two.title, { do: "close" }]);
  await choice.click();
  await expect(card(page).getByRole("heading")).toHaveText(two.title);
  const last = asked.at(-1)!;
  expect(last.split("<earlier>")[1]).toContain("close it");
  expect(last.split("<message>")[1]).toMatch(new RegExp(`${two.title} \\(f\\d+\\)`));
});

test("several forms come one at a time: Apply, Skip, and Stop here says what was not done", async ({ page }) => {
  const forms = [await newForm(page), await newForm(page), await newForm(page), await newForm(page)];
  const calls = asked.length;
  await say(page, "50 spots on all of them", change(...forms.map((form) => [form.title, { do: "spots", how: "set", number: 50 }] as [string, Json])));
  await expect(says(page, "I'll take these one at a time. 1 of 4.")).toBeAttached();
  await button(page, "Apply").click();
  await expect(page.getByText("2 of 4.", { exact: true })).toBeVisible();
  await button(page, "Skip").click();
  await expect(page.getByText("3 of 4.", { exact: true })).toBeVisible();
  await button(page, "Stop here").click();
  await expect(panel(page).getByText("Not done")).toBeVisible();
  await expect(panel(page).getByRole("status").filter({ hasText: "Not done" }).getByRole("listitem")).toHaveText([forms[2].title, `${forms[3].title}: Spots: 50`]);
  expect(await Promise.all(forms.map(async (form) => (await read(page, form.id)).draft.capacity))).toEqual([50, 40, 40, 40]);
  // One message is one call to the AI, however many cards it makes.
  expect(asked.length).toBe(calls + 1);
});

test("a later message takes the place of a card that was waiting", async ({ page }) => {
  const form = await newForm(page);
  await say(page, "50 spots", change([form.title, { do: "spots", how: "set", number: 50 }]));
  await expect(button(page, "Apply")).toBeVisible();
  await say(page, "no, 55", change([form.title, { do: "spots", how: "set", number: 55 }]));
  await expect(page.locator('[data-assistant-card="replaced"]')).toHaveCount(1);
  await expect(button(page, "Apply")).toHaveCount(1);
  expect(asked.at(-1)!.split("<earlier>")[1]).toContain("50");
  await button(page, "Apply").click();
  await expect(status(page)).toHaveText("Applied");
  expect((await read(page, form.id)).draft.capacity).toBe(55);
});

test("says what it can't do, with a way there", async ({ page }) => {
  await newForm(page);
  await say(page, "refund them", () => ({ kind: "cannot", cannot_do: [{ topic: "refund", part: "refund them" }] }));
  await expect(says(page, "I can't refund or charge anyone. You can do that from the family's sign-up.")).toBeAttached();
  await expect(panel(page).getByRole("link", { name: "Go to Sign-ups" })).toHaveAttribute("href", "/admin/signups/responses");
});

test("a card number is refused and goes back to the box, not to the AI. A name, email or phone number is fine", async ({ page }) => {
  const form = await newForm(page);
  const calls = asked.length;
  await say(page, "card 4242 4242 4242 4242", change());
  await expect(box(page)).toHaveValue("card 4242 4242 4242 4242");
  expect(asked.length).toBe(calls);
  await say(page, "Sam Lopez, sam@example.com, 555-123-4567, says to close it", change([form.title, { do: "close" }]));
  await expect(button(page, "Apply")).toBeVisible();
  expect(asked.at(-1)).toContain("sam@example.com");
  expect(asked.at(-1)).not.toContain("4242");
});

test("when the AI is down it says so, and the same message can be sent again", async ({ page }) => {
  const form = await newForm(page);
  await say(page, "close it", "down");
  await expect(panel(page).getByRole("link", { name: "Open the form builder" })).toBeVisible();
  await expect(panel(page).getByRole("combobox")).toHaveCount(0);
  answer = change([form.title, { do: "close" }]);
  await button(page, "Send again").click();
  await expect(button(page, "Apply")).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(1);
});

test("a form that changed since gives a fresh card and keeps the other edit", async ({ page }) => {
  const form = await newForm(page);
  await say(page, "10 more spots", change([form.title, { do: "spots", how: "raise_by", number: 10 }]));
  await expect(card(page)).toContainText("After: 50 spots");
  const now = await read(page, form.id);
  await call(page, "PUT", `/forms/${form.id}`, { operationId: crypto.randomUUID(), expectedRevision: now.revision, form: { ...now.draft, title: `${form.title} edited`, capacity: 60 } });
  await button(page, "Apply").click();
  await expect(page.getByText("nothing was applied")).toBeVisible();
  await expect(card(page).getByRole("heading")).toHaveText(`${form.title} edited`);
  await expect(card(page)).toContainText("Now: 60 spotsAfter: 70 spots");
  expect((await read(page, form.id)).draft.capacity).toBe(60);
  await button(page, "Apply").click();
  await expect(status(page)).toHaveText("Applied");
  expect((await read(page, form.id)).draft).toMatchObject({ title: `${form.title} edited`, capacity: 70 });

  // An edit after Apply is never undone, and a refused Undo leaves it applied.
  await rename(page, form.id, `${form.title} later`);
  await button(page, "Undo").click();
  await expect(button(page, "Undo")).toHaveCount(0);
  await expect(status(page)).toHaveText("Applied");
  await expect(mascot(page)).toHaveAttribute("data-mood", "unsure");
  expect((await read(page, form.id)).draft.title).toBe(`${form.title} later`);
});

test("a waiver another admin attaches meanwhile is kept", async ({ page }) => {
  const form = await newForm(page);
  const waiver = async (name: string) => {
    const waiverTitle = `${name} ${crypto.randomUUID().slice(0, 8)}`;
    const id = await page.evaluate(async (body) => {
      const response = await fetch("/api/admin/waivers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return (await response.json()).version.waiverId as string;
    }, { action: "publish", operationId: crypto.randomUUID(), title: waiverTitle, body: "I agree to the rules of play for this season." });
    return { id, title: waiverTitle };
  };
  const [photo, medical] = [await waiver("Photo"), await waiver("Medical")];
  const named = (waiverTitle: string) => {
    const { waivers } = JSON.parse(asked.at(-1)!.match(/<club>\s*([\s\S]*?)\s*<\/club>/)![1]);
    return waivers.find((item: Json) => item.name === waiverTitle).waiver as string;
  };
  await say(page, "add the photo waiver", (name) => change([form.title, { do: "waiver_add", item: named(photo.title) }])(name));
  await expect(card(page)).toContainText(`After: ${photo.title}`);
  const now = await read(page, form.id);
  await call(page, "PUT", `/forms/${form.id}`, { operationId: crypto.randomUUID(), expectedRevision: now.revision, form: { ...now.draft, waiver_ids: [medical.id] } });
  await button(page, "Apply").click();
  await expect(card(page)).toContainText(`After: ${medical.title}, ${photo.title}`);
  await button(page, "Apply").click();
  await expect(status(page)).toHaveText("Applied");
  expect((await read(page, form.id)).draft.waiver_ids).toEqual([medical.id, photo.id]);
});

test("an answer that never came is checked again, and applied once", async ({ page }) => {
  const form = await newForm(page);
  await say(page, "rename it", change([form.title, title(`${form.title} once`)]));
  const lose = await hold(page, "apply", true);
  await button(page, "Apply").click();
  await expect(status(page)).toHaveText("Working…");
  lose();
  await expect(status(page)).toHaveText("Not sure yet");
  await expect(mascot(page)).toHaveAttribute("data-mood", "unsure");
  await expect(button(page, "Cancel")).toHaveCount(0);
  const { revision } = await read(page, form.id);
  await button(page, "Check again").click();
  await expect(status(page)).toHaveText("Applied");
  expect(await read(page, form.id)).toMatchObject({ revision, draft: { title: `${form.title} once` } });
});

test("an undo that was never answered reads as neither applied nor undone", async ({ page }) => {
  const form = await newForm(page);
  await renameByChat(page, form, `${form.title} new`);
  const row = historyRow(page, form.title).locator("small");
  await expect(row).toContainText("Applied");
  const lose = await hold(page, "undo", true);
  await button(page, "Undo").click();
  await expect(status(page)).toHaveText("Working…");
  await expect(row).toContainText("Working…");
  lose();
  await expect(status(page)).toHaveText("Not sure yet");
  await expect(row).toContainText("Not sure yet");

  // Moving on without checking: the history asks the server, which knows the undo went through, and claims nothing before.
  let release = () => {};
  const released = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/assistant/actions", async (route) => {
    await released;
    await route.continue();
  });
  await say(page, "hm", () => ({ kind: "question", about: "meaning", options: [], text: "What should change?" }));
  await expect(says(page, "What should change?")).toBeAttached();
  await expect(row).toContainText("Not sure yet");
  await expect(status(page)).toHaveText("Not sure yet");
  release();
  await expect(row).toContainText("Undone");
  await expect(status(page)).toHaveText("Undone");
  expect((await read(page, form.id)).draft.title).toBe(form.title);
});

test("an expired session while checking again never says the change was not applied", async ({ page }) => {
  const form = await newForm(page);
  await say(page, "rename it", change([form.title, title(`${form.title} once`)]));
  const expired = { status: 401, json: { error: { code: "SESSION_EXPIRED", message: "Your session expired. Sign in again." } } };
  const answers = ["expired", "lost", "expired", "live", "lost", "expired", "live"];
  await page.route(/\/(apply|undo)$/, async (route) => {
    const next = answers.shift();
    if (next === "expired") return route.fulfill(expired);
    if (next === "live") return route.continue();
    await route.fetch();
    return route.abort();
  });
  // Turned away the first time, so nothing can have happened yet.
  await button(page, "Apply").click();
  await expect(page.getByText("Nothing was applied. Your session expired.")).toBeVisible();
  await button(page, "Apply").click();
  await button(page, "Check again").click();
  await expect(page.getByText("We still can't tell if this went through. Your session expired.")).toBeVisible();
  await expect(status(page)).toHaveText("Not sure yet");
  await button(page, "Check again").click();
  await expect(status(page)).toHaveText("Applied");
  await button(page, "Undo").click();
  await button(page, "Check again").click();
  await expect(panel(page).getByText("We still can't tell if this was undone.")).toBeVisible();
  await expect(status(page)).toHaveText("Not sure yet");
  await button(page, "Check again").click();
  await expect(status(page)).toHaveText("Undone");
  expect((await read(page, form.id)).draft.title).toBe(form.title);
});

test("undoing a close asks before families can sign up again", async ({ page }) => {
  const form = await newForm(page);
  await say(page, "close it", change([form.title, { do: "close" }]));
  await button(page, "Apply").click();
  await expect(status(page)).toHaveText("Applied");
  await button(page, "Undo").click();
  const dialog = page.getByRole("dialog", { name: "Let families sign up again?" });
  await expect(dialog).toContainText("Families can sign up right away, with no last day");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  expect((await read(page, form.id)).status).toBe("closed");

  // From the history this time. The card in the chat follows.
  await page.getByRole("button", { name: `Undo the change to ${form.title}` }).click();
  await dialog.getByRole("button", { name: "Yes, undo it" }).click();
  await expect(status(page)).toHaveText("Undone");
  expect((await read(page, form.id)).status).toBe("open");
});

test("what staff type goes to our own server alone, and only when they send it", async ({ page }) => {
  const form = await newForm(page);
  const sent: { url: string; text: string }[] = [];
  page.on("request", (request) => sent.push({ url: request.url(), text: request.url() + (request.postData() ?? "") }));
  await box(page).pressSequentially("zebra");
  await say(page, "zebra stripes", change([form.title, { do: "close" }]));
  await expect(button(page, "Apply")).toBeVisible();
  const holding = sent.filter(({ text }) => /zebra/i.test(text)).map(({ url }) => new URL(url).pathname);
  expect(holding).toEqual(["/api/admin/signups/assistant/chat"]);
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain("zebra");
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

test("the page and its API are gone with the switch off", async ({ page }) => {
  await setFlags((flags) => ({ ...flags, signups_assistant: false }));
  try {
    await page.goto(SCREEN);
    await expect(page.getByRole("region", { name: "Onzio Assistant" })).toHaveCount(0);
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
