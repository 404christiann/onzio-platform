import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { LINK_DESTINATION_ERROR } from "@/lib/link-destination";
import { emptyTicketsContent, loadedTicketsDraft, ticketsSaveSchema } from "@/lib/tickets-content";
import {
  emptyTicketPageContent, loadedTicketPageDraft, ticketPageDraftSchemas, ticketPageSaveSchema, type TicketPageContent, type TicketPageKey,
} from "@/lib/cinematic-ticket-pages-content";
import { LinkTextField } from "@/components/admin/ticket-pages/editor-parts";

/** A value the old rules allowed and the new one refuses. The migration does not re-check these JSON rows. */
const LEGACY = "https://club.com/a|b";
const request = <T>(content: T) => ({ operationId: randomUUID(), expectedRevision: "1", designRevision: "design", content, retiredMediaAssetIds: [] });
const source = (path: string) => readFileSync(path, "utf8");

describe("admin editors load a link saved under an older rule and keep it", () => {
  it("Tickets: the loaded purchase link stays as saved, and Save still refuses it", () => {
    const draft = loadedTicketsDraft({ ...emptyTicketsContent(), purchaseUrl: LEGACY });
    expect(draft.purchaseUrl).toBe(LEGACY);
    const saved = ticketsSaveSchema.safeParse(request(draft));
    expect(saved.success).toBe(false);
    expect(saved.error?.issues.map(issue => issue.path.join("."))).toContain("content.purchaseUrl");
  });

  it("Season Membership: the loaded button link stays as saved, and Save still refuses it", () => {
    const stored = emptyTicketPageContent("season-membership");
    const draft = loadedTicketPageDraft("season-membership", { ...stored, button: { ...stored.button, href: LEGACY } });
    expect(draft.button.href).toBe(LEGACY);
    expect(ticketPageSaveSchema("season-membership").safeParse(request(draft)).success).toBe(false);
  });

  it("Know Before You Go: the loaded live-stream and donor links stay as saved, and Save still refuses them", () => {
    const stored = emptyTicketPageContent("know-before-you-go");
    const draft = loadedTicketPageDraft("know-before-you-go", { ...stored, match: { ...stored.match, watchHref: LEGACY }, donor: { ...stored.donor, buttonHref: LEGACY } });
    expect([draft.match.watchHref, draft.donor.buttonHref]).toEqual([LEGACY, LEGACY]);
    expect(ticketPageSaveSchema("know-before-you-go").safeParse(request(draft)).success).toBe(false);
  });

  it("a never-saved page still loads as the empty page", () => {
    for (const key of ["season-membership", "know-before-you-go"] as const) {
      expect(loadedTicketPageDraft(key, null)).toEqual(emptyTicketPageContent(key));
    }
    expect(loadedTicketsDraft(null)).toEqual(emptyTicketsContent());
  });

  it("an unsaved draft holding an old link is restored, not thrown away", () => {
    const stored = emptyTicketPageContent("season-membership");
    const draft: TicketPageContent<TicketPageKey> = { ...stored, button: { ...stored.button, href: LEGACY } };
    expect(ticketPageDraftSchemas["season-membership"].safeParse(draft).success).toBe(true);
  });

  it("the link field shows the old value with the shared error, so the owner fixes it before saving", () => {
    const html = renderToStaticMarkup(createElement(LinkTextField, { label: "Button link", value: LEGACY, max: 2000, disabled: false, onChange: () => {} })).replaceAll("&#x27;", "'");
    expect(html).toContain(`value="${LEGACY}"`);
    expect(html).toContain(LINK_DESTINATION_ERROR);
  });

  it("both editors validate a reloaded page and a restored draft with the draft rule, not the save rule", () => {
    const tickets = source("components/admin/tickets/TicketsEditor.tsx");
    expect(tickets).toContain("loadedTicketsDraft(loaded.content)");
    expect(tickets).not.toContain("ticketsContentSchema.parse(");
    const pages = source("components/admin/ticket-pages/TicketPageEditor.tsx");
    expect(pages).toContain("loadedTicketPageDraft(pageKey, loaded.content)");
    expect(pages).toContain("content: ticketPageDraftSchemas[pageKey]");
    expect(pages).not.toContain("ticketPageSchemas[pageKey].parse(");
  });
});
