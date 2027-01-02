/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { WaysToPay } from "@/components/admin/signups/payment-methods/WaysToPay";
import type { ClubPaymentMethod } from "@/lib/signups/payment-methods-schema";

const method = (revision: number, label: string): ClubPaymentMethod => ({
  id: "66666666-6666-4666-8666-666666666666", revision, kind: "manual", provider: null, label,
  instructions: null, link_url: null, enabled: true, position: 0,
});
const stripe = { connected: false, chargesEnabled: false, detailsSubmitted: false, payoutsEnabled: false };

let root: Root;
let saves: Array<{ expected_revision: number; label: string }>;

async function click(label: RegExp) {
  await act(async () => {
    [...document.querySelectorAll("button")].find((item) => label.test(item.textContent ?? ""))!.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  saves = [];
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.getAnimations ??= () => [];
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return new Response(JSON.stringify({ paymentMethods: [method(2, "Theirs")], stripeConnect: stripe }));
    const { method: draft } = JSON.parse(String(init.body));
    saves.push(draft);
    return draft.expected_revision === 2
      ? new Response(JSON.stringify({ paymentMethod: method(3, draft.label) }))
      : new Response(JSON.stringify({ error: { code: "REVISION_CONFLICT", message: "Changed." } }), { status: 409 });
  });
  const portal = document.body.appendChild(document.createElement("div"));
  portal.className = "admin-portal"; // dialogs render into it
  root = createRoot(portal.appendChild(document.createElement("div")));
  await act(async () => root.render(<WaysToPay initialMethods={[method(1, "Zelle")]} initialStripeConnect={stripe} canEdit />));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("keeps what was typed on a conflict, and saving again replaces the latest version", async () => {
  await click(/^Edit/);
  const input = document.querySelector<HTMLInputElement>('input[maxlength="160"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Mine");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(/^Save$/);
  expect(document.body.textContent).toContain("Your changes are still here. Save again to replace theirs.");
  await click(/^Save$/);
  expect(saves.map((save) => [save.expected_revision, save.label])).toEqual([[1, "Mine"], [2, "Mine"]]);
  expect(document.querySelector('input[maxlength="160"]')).toBeNull();
});
