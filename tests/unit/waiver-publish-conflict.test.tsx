/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { WaiversManagerClient } from "@/components/admin/waivers/WaiversManagerClient";
import type { WaiverListItem } from "@/lib/waiver-contracts";

const ID = "11111111-1111-4111-8111-111111111111";
const at = "2026-12-01T00:00:00.000Z";

function waiver(revision: number): WaiverListItem {
  const version = { id: `version-${revision}`, versionNumber: revision, contentSha256: "a".repeat(64), publishedAt: at };
  return {
    id: ID, title, revision, archivedAt, createdAt: at, updatedAt: at,
    currentVersion: version, versionCount: revision, signatureCount: 0,
  } as unknown as WaiverListItem;
}

let root: Root;
let latest: number;
let title: string;
let archivedAt: string | null;
let afterList: () => void;
let posts: Array<{ expectedRevision?: number; operationId: string; title: string; body: string }>;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const button = (label: string | RegExp) =>
  [...document.querySelectorAll("button")].find((item) => (typeof label === "string" ? item.textContent === label : label.test(item.textContent ?? "")))!;

async function click(label: string | RegExp) {
  await act(async () => button(label).click());
  await settle();
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  latest = 2; // someone published v2 after this page loaded at revision 1
  title = "Season waiver";
  archivedAt = null;
  afterList = () => {};
  posts = [];
  // jsdom has neither.
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.getAnimations ??= () => [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      posts.push(body);
      if (body.expectedRevision !== latest) return json(409, { error: { code: "REVISION_CONFLICT", message: "Changed." } });
      latest += 1;
      return json(201, { version: { waiverId: ID, versionId: "v", versionNumber: latest, contentSha256: "a" }, waivers: [waiver(latest)] });
    }
    if (url.endsWith("/versions")) {
      return json(200, { versions: [{ ...waiver(latest).currentVersion, body: `Text v${latest}`, isCurrent: true, signatureCount: 0 }] });
    }
    const list = json(200, { waivers: [waiver(latest)] });
    afterList();
    return list;
  });
  const portal = document.body.appendChild(document.createElement("div"));
  portal.className = "admin-portal"; // dialogs render into it
  root = createRoot(portal.appendChild(document.createElement("div")));
  await act(async () => root.render(
    <WaiversManagerClient clubName="Alpha FC" initialWaivers={[waiver(1)]} starterBody="" legalHint="" />,
  ));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("publishes over the version it showed, even when the page's list was older", async () => {
  await click("Publish new version");
  expect(document.querySelector("textarea")!.value).toBe("Text v2");
  await click("Publish v3");
  expect(posts.map((post) => post.expectedRevision)).toEqual([2]);
});

it("keeps the typed text on a conflict and lets the admin publish again on top of the latest version", async () => {
  await click("Publish new version");
  const textarea = document.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "My edited text");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  latest = 3;
  title = "2027 Season waiver";
  await click("Publish v3");
  expect(document.querySelector('[role="alert"]')!.textContent).toContain("The latest version is now v3. Your text is still here.");
  expect(document.querySelector("textarea")!.value).toBe("My edited text");

  await click("Publish v4");
  expect(posts.map((post) => [post.expectedRevision, post.body])).toEqual([[2, "My edited text"], [3, "My edited text"]]);
  expect(posts.map((post) => post.title)).toEqual(["Season waiver", "2027 Season waiver"]);
  expect(posts[0].operationId).not.toBe(posts[1].operationId);
  expect(document.querySelector("textarea")).toBeNull();
});

it("never pairs a new revision with older text: a change between the two reads is refused, not overwritten", async () => {
  afterList = () => { latest = 3; afterList = () => {}; };
  await click("Publish new version");
  await click("Publish v4");
  expect(posts.map((post) => post.expectedRevision)).toEqual([2]);
  expect(document.querySelector('[role="alert"]')!.textContent).toContain("Someone else changed this waiver");
});

it("does not open the editor for a waiver someone just archived", async () => {
  archivedAt = at;
  await click("Publish new version");
  expect(document.querySelector("textarea")).toBeNull();
  expect(document.body.textContent).toContain("was archived by someone else");
});

it("reloads the list when an archive is refused, so trying again works", async () => {
  await click("Archive");
  const confirm = [...document.querySelectorAll("button")].filter((item) => /^Archive/.test(item.textContent ?? "")).at(-1)!;
  await act(async () => confirm.click());
  await settle();
  expect(posts.map((post) => post.expectedRevision)).toEqual([1]);
  expect(document.body.textContent).toContain("so it was not archived");
  expect(document.body.textContent).toContain("v2");
});
