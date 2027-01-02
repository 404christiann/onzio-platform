import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import SignupsLayout from "@/app/admin/(protected)/signups/layout";
import { isTokenPagePath, redactUrlSecrets } from "@/lib/analytics-redaction";
import { FAKE_TOKEN } from "@/tests/helpers/fake-secrets";

// Family data and private tokens must not reach an analytics vendor. This file fails when an analytics
// client appears outside its wrapper, a wrapper stops redacting, replay masking is weakened, or a
// screen with family data moves out of the blocked section. tests/unit/posthog-privacy.test.ts proves
// the masking against the real SDK.

const ROOT = process.cwd();
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"];

const POSTHOG = "lib/admin-analytics.ts";
const SPEED_INSIGHTS = "components/sites/ClubSpeedInsights.tsx";
const WEB_ANALYTICS = "components/VercelWebAnalytics.tsx";

// The only analytics clients, and the one file that may import each.
const WRAPPERS: Record<string, string> = {
  "posthog-js": POSTHOG,
  "@vercel/speed-insights": SPEED_INSIGHTS,
  "@vercel/analytics": WEB_ANALYTICS,
};
const ANALYTICS_SDK =
  /^(?:posthog|@posthog\/|@vercel\/(?:analytics|speed-insights)|@segment\/|analytics\.js|mixpanel|@amplitude\/|amplitude-js|react-ga|react-gtm|@next\/third-parties|@sentry\/|logrocket|@logrocket\/|@fullstory\/|@hotjar\/|react-hotjar|@datadog\/browser|@microsoft\/clarity|react-microsoft-clarity|@highlight-run\/|highlight\.run|@openreplay\/|plausible|next-plausible|@heap\/|@rudderstack\/|rudder-sdk|fathom-client|@umami\/|@bugsnag\/|newrelic)/;
// A vendor loaded by a script tag or a direct request, with no package to import.
const VENDOR_URL =
  /_vercel\/(?:insights|speed-insights)|va\.vercel-scripts\.com|\.posthog\.com|googletagmanager\.com|google-analytics\.com|clarity\.ms|connect\.facebook\.net|static\.hotjar\.com|cdn\.segment\.com/;
const IMPORT_PATTERN =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["'`]([^"'`\n]+)["'`]/g;

function walk(dir: string): string[] {
  return readdirSync(resolve(ROOT, dir)).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(resolve(ROOT, path)).isDirectory()) return name === "node_modules" || name === "__tests__" ? [] : walk(path);
    return SOURCE_EXTENSIONS.includes(extname(path)) ? [path] : [];
  });
}

const read = (file: string) => readFileSync(resolve(ROOT, file), "utf8");
const imports = (file: string) => [...read(file).matchAll(IMPORT_PATTERN)].map((match) => match[1]);

// Everything that ships: the source folders and the root config, middleware and instrumentation files.
const shipped = [
  ...["app", "components", "hooks", "lib", "packages"].flatMap(walk),
  ...readdirSync(ROOT).filter((name) => /^(?:middleware|instrumentation(?:-client)?|next\.config)\.[cm]?[jt]s$/.test(name)),
];

describe("analytics clients stay behind their wrappers", () => {
  it("walks the files that matter", () => {
    expect(shipped).toEqual(expect.arrayContaining([...Object.values(WRAPPERS), "middleware.ts", "app/layout.tsx"]));
  });

  it("imports each analytics SDK, statically or dynamically, only from its own wrapper", () => {
    const found = shipped.flatMap((file) =>
      imports(file).filter((specifier) => ANALYTICS_SDK.test(specifier)).map((specifier) => [file, specifier]),
    );
    const misplaced = found.filter(([file, specifier]) =>
      !Object.entries(WRAPPERS).some(([name, wrapper]) => file === wrapper && (specifier === name || specifier.startsWith(`${name}/`))),
    );
    expect(misplaced).toEqual([]);
    expect(new Set(found.map(([file]) => file))).toEqual(new Set(Object.values(WRAPPERS)));
  });

  it("depends on no analytics package without a wrapper", () => {
    const manifest = JSON.parse(read("package.json")) as Record<string, Record<string, string> | undefined>;
    const dependencies = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies, ...manifest.optionalDependencies });
    expect(dependencies.filter((name) => ANALYTICS_SDK.test(name)).sort()).toEqual(Object.keys(WRAPPERS).sort());
  });

  it("loads no analytics vendor by URL outside the PostHog wrapper's ingest host", () => {
    expect(shipped.filter((file) => VENDOR_URL.test(read(file)))).toEqual([POSTHOG]);
    expect(read(POSTHOG).match(new RegExp(VENDOR_URL, "g"))).toEqual([".posthog.com"]);
  });
});

describe("every wrapper redacts", () => {
  it.each([
    [POSTHOG, /import \{ redactEvent, redactUrlSecrets \} from "@\/lib\/analytics-redaction";/, /before_send: redactOnClassicAdmin,/],
    [POSTHOG, /return masked && redactEvent\(masked\);/, /\} catch \{\n\s+return null;/],
    [SPEED_INSIGHTS, /<SpeedInsights beforeSend=\{stripSpeedInsightsUrl\} /, /isTokenPagePath\(pathname\) \? redactUrlSecrets\(pathname\) : null;/],
    [WEB_ANALYTICS, /<Analytics beforeSend=\{redactWebAnalyticsEvent\} \/>/, /from "@\/lib\/web-analytics";/],
    ["lib/club-speed-insights.ts", /from "@\/lib\/analytics-redaction";/, /redactUrlSecrets\(event\.url/],
    // Onzio's own page counter stores paths itself, and everything it stores goes through this function.
    ["lib/telemetry/classify.ts", /from "@\/lib\/analytics-redaction";/, /const redacted = redactUrlSecrets\(path\);/],
    ["lib/web-analytics.ts", /from "@\/lib\/analytics-redaction";/, /redactUrlSecrets\(event\.url/],
  ])("%s", (file, first, second) => {
    expect(read(file)).toMatch(first);
    expect(read(file)).toMatch(second);
  });

  it("mounts Web Analytics once, from the root layout", () => {
    expect(shipped.filter((file) => /<VercelWebAnalytics\b/.test(read(file)))).toEqual(["app/layout.tsx"]);
  });
});

describe("PostHog masking cannot be weakened quietly", () => {
  const source = read(POSTHOG);

  it.each([
    ["disable_session_recording", "isReplayBlockedPath(window.location.pathname)"],
    ["maskAllInputs", "true"],
    ["maskTextSelector", '"*"'],
    ["maskAllElementAttributes", "false"],
    ["maskAttributeFn", "maskReplayAttribute"],
    ["mask_all_text", "true"],
    ["mask_all_element_attributes", "true"],
    ["capture_copied_text", "false"],
    ["capture_pageview", "false"],
    ["recordHeaders", "false"],
    ["recordBody", "false"],
    ["enable_recording_console_log", "false"],
    ["capture_heatmaps", "false"],
    ["capture_dead_clicks", "false"],
    ["capture_exceptions", "false"],
    ["capture_performance", "false"],
    ["disable_surveys", "true"],
    ["opt_in_site_apps", "false"],
    ["advanced_disable_feature_flags", "true"],
    ["save_referrer", "false"],
    ["save_campaign_params", "false"],
    ["prepare_external_dependency_script", "onlyReplayRecorder"],
  ])("sets %s to %s, once", (option, value) => {
    const settings = [...source.matchAll(new RegExp(`\\b${option}:\\s*([^,\\n}]+)`, "g"))].map((match) => match[1].trim());
    expect(settings).toEqual([value]);
  });

  // The recorder leaves some field values clear in its input events, whatever maskAllInputs says.
  it("masks the value of every replay input event before anything is sent", () => {
    expect(source).toMatch(/const masked = maskReplayInputEvents\(event\);\n\s+return masked && redactEvent\(masked\);/);
    expect(source).toMatch(/text: data\.text \? "\*" : "",/);
    // The one place a recorder input event is rebuilt: nothing from it is spread into the copy.
    expect(source).not.toMatch(/\.\.\.data\b/);
  });

  it("follows the page in the protected admin layout, so replay is off across the sign-ups section", () => {
    expect(read("components/admin/AdminAnalyticsProvider.tsx")).toMatch(/useSessionReplayRoute\(pathname\);/);
    expect(read("hooks/useSessionReplayRoute.ts")).toMatch(/useLayoutEffect\(\(\) => \{\n\s+updateSessionReplay\(pathname\);\n\s+\}, \[pathname\]\);/);
  });

  it("changes no setting after init", () => {
    expect(source).not.toMatch(/\.set_config\(|\bunmask\w+\s*:/);
  });
});

describe("family data screens stay out of replay", () => {
  const SECTION = "app/admin/(protected)/signups/";
  const COMPONENTS = ["components/admin/signups/", "components/admin/waivers/"];

  it("wraps the whole sign-ups section, waivers included, in ph-no-capture without adding a box", () => {
    const html = renderToStaticMarkup(createElement(SignupsLayout, { children: createElement("p", null, "screen") }));
    expect(html).toBe('<div class="ph-no-capture contents"><p>screen</p></div>');
    expect(existsSync(resolve(ROOT, `${SECTION}waivers/page.tsx`))).toBe(true);
  });

  it("renders sign-up and waiver components only inside that section", () => {
    const target = (file: string, specifier: string) =>
      specifier.startsWith("@/") ? specifier.slice(2) : specifier.startsWith(".") ? join(dirname(file), specifier) : "";
    const inside = (path: string) => COMPONENTS.some((folder) => path.startsWith(folder));
    const outside = shipped.filter((file) =>
      !file.startsWith(SECTION) && !inside(file) && imports(file).some((specifier) => inside(target(file, specifier))),
    );
    expect(outside).toEqual([]);
  });
});

describe("token routes", () => {
  // Any route with a secret-looking segment must be known to the redaction and the Referrer-Policy.
  const tokenRoutes = walk("app")
    .filter((file) => /\/page\.tsx$/.test(file) && /\[[^\]]*(?:token|secret|code|key|invite)[^\]]*\]/i.test(file))
    .map((file) => file.replace(/^app\/%5Fclubs\/\[slug\]/, "").replace(/\/page\.tsx$/, ""));

  it("are the two this platform has", () => {
    expect(tokenRoutes.sort()).toEqual(["/signup/status/[token]", "/waiver/[token]"]);
  });

  it.each(tokenRoutes)("%s is redacted, sends no referrer and loads the next page as a new document", (route) => {
    const path = route.replace(/\[[^\]]+\]/, FAKE_TOKEN);
    expect(redactUrlSecrets(path)).toBe(route);
    expect(isTokenPagePath(path)).toBe(true);
    const layout = `app/%5Fclubs/[slug]${route.replace(/\/\[[^\]]+\]$/, "")}/layout.tsx`;
    expect(read(layout)).toContain("<FullPageLinks />");
  });
});
