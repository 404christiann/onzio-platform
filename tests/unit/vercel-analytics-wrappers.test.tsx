/** @vitest-environment jsdom */
/** The real Vercel packages, mounted through our wrappers: what reaches the script tag and its queue. */
import {
  PathnameContext,
  PathParamsContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Fake token in the real shape.
const TOKEN = FAKE_TOKEN;

import { ClubSpeedInsights } from "@/components/sites/ClubSpeedInsights";
import { VercelWebAnalytics } from "@/components/VercelWebAnalytics";
import { stripSpeedInsightsUrl } from "@/lib/club-speed-insights";
import { redactWebAnalyticsEvent } from "@/lib/web-analytics";
import { FAKE_TOKEN } from "@/tests/helpers/fake-secrets";

type Queues = { si?: unknown; siq?: unknown[][]; va?: unknown; vaq?: unknown[][]; vam?: unknown };
const queues = window as unknown as Queues;
let root: Root;

async function mount(element: ReactElement) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(element));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubEnv("NODE_ENV", "production");
});

afterEach(() => {
  act(() => root.unmount());
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  delete queues.si;
  delete queues.siq;
  delete queues.va;
  delete queues.vaq;
  delete queues.vam;
  vi.unstubAllEnvs();
});

describe("ClubSpeedInsights", () => {
  const script = () => document.head.querySelector<HTMLScriptElement>('script[src="/_vercel/speed-insights/script.js"]');

  it.each([
    ["a matched token page", `/waiver/${TOKEN}`, { slug: "alpha", token: TOKEN }, "/waiver/[token]"],
    // Next can only name the segments it has params for; the rest of the path is copied as is.
    ["a token page Next cannot name", `/signup/status/${TOKEN}/x`, { slug: "alpha" }, "/signup/status/[token]/[token]"],
    ["an ordinary page", "/news/a-story", { slug: "alpha", articleSlug: "a-story" }, "/news/[articleSlug]"],
  ])("gives the script a route with no token on %s", async (_label, pathname, params, route) => {
    // The router state both our wrapper and the package read.
    await mount(
      <PathnameContext.Provider value={pathname}>
        <PathParamsContext.Provider value={params}>
          <SearchParamsContext.Provider value={new URLSearchParams()}>
            <ClubSpeedInsights />
          </SearchParamsContext.Provider>
        </PathParamsContext.Provider>
      </PathnameContext.Provider>,
    );

    expect(script()?.dataset.route).toBe(route);
    expect(document.head.innerHTML).not.toContain(TOKEN);
    expect(queues.siq).toContainEqual(["beforeSend", stripSpeedInsightsUrl]);
  });
});

describe("VercelWebAnalytics", () => {
  it("queues the redaction before the script that sends page views", async () => {
    await mount(<VercelWebAnalytics />);

    expect(queues.vaq?.[0]).toEqual(["beforeSend", redactWebAnalyticsEvent]);
    expect(document.head.querySelectorAll('script[src="/_vercel/insights/script.js"]')).toHaveLength(1);
  });
});
