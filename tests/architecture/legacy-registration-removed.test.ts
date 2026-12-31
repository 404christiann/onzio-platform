import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

// SIGNUPS P10-2 removed the old registration system's code and P10-3 dropped its tables and database functions.
// This test stops a table, function, route or module of the old system from coming back into app code.
// Not legacy, and allowed: programs/tryouts registration_form_id and registration_* copy columns, and
// REGISTRATION_EMAIL_FROM. Migrations and tests are not scanned.

const ROOT = resolve(import.meta.dirname, "../..");
const ROOTS = ["app", "components", "hooks", "lib", "packages", "scripts", "middleware.ts", "next.config.mjs", "package.json", "vercel.json"];
const SOURCE = /\.(?:[cm]?[jt]sx?|json|sql|sh)$/;
const TEST = /(?:^|\/)__tests__\/|\.test\.[jt]sx?$/;

/** The document icon is named "registrations"; these are the only lines that may use the bare word. */
const ICON_LINES: Record<string, string[]> = {
  "components/admin/adminRouteIcons.ts": ['"registrations": IconRegistrations,'],
  "components/admin/icons/approved-selection.json": ['"registrations": "files/file-text",'],
  "lib/admin-route-manifest.ts": ['| "registrations"', 'iconKey: "registrations",'],
};

const CONTENT: Array<[string, RegExp]> = [
  ["table", /\bregistration_(?:forms|form_fields|price_options)\b/],
  ["table", /["'`]registrations["'`]|\bonzio\.registrations\b|\/rest\/v1\/registrations\b|\bregistrations(?:!\w+)*\s*\((?!\w+ )/],
  ["function", /\b(?:apply_registration_\w+|attach_registration_checkout|create_pending_registration|expire_registration|mark_free_registration_paid|registration_form_accepting)\b/],
  ["route", /\\?\/register(?=[\\/"'`?#$])|\/(?:admin|api\/admin)\/registrations\b|registration-expiry|REGISTRATION_EXPIRY/],
  ["module", /["'`][^"'`\n]*\/(?:send-)?registration(?:s|-[\w-]+)?(?:\/[^"'`\n]*)?["'`]|components\/(?:admin\/)?registrations?\//],
];

const PATHS = /^lib\/(?:email\/)?(?:send-)?registrations?[-/.]|^components\/(?:admin\/)?registrations?\/|^app\/(?:.*\/)?(?:register|registrations|registration-expiry)\//;

/** Unqualified table names. In .sql files any one-line use counts; elsewhere "from registrations" is also ordinary English. */
const SQL_TABLE = /\b(?:from|join|into|update|truncate|table)\s+(?:only\s+)?registrations\b/i;

/**
 * So outside .sql files, only a whole statement counts: its opening keyword, then the table, inside one quoted
 * string. Other forms, such as SQL assembled from pieces or opening with a comment, are not caught, and copy that reads like a query ("Select players from
 * registrations") is; reword it.
 */
const SQL_IN_STRING =
  /(["'`])\s*(?:(?:select|with)\b(?:(?!\1)[\s\S]){0,2000}?\b(?:from|join)|insert\s+into|delete\s+from|truncate(?:\s+table)?|update(?=\s+(?:only\s+)?registrations\b[^"'`]*?\bset\b))\s+(?:only\s+)?registrations\b(?!\s+(?:to|for(?!\s+(?:update|share)\b)|in|and|are|is|before|after|list|page)\b)/gi;

/** A link to another site may well contain /register or /registration; only a path on a club's own site is ours. */
const OUTSIDE_LINK = /https?:\/\/[^\s"'`$]+/g;

function violations(path: string, text: string): string[] {
  const found = PATHS.test(path) ? [`${path}: module or route`] : [];
  text.split("\n").forEach((line, index) => {
    if (ICON_LINES[path]?.includes(line.trim())) return;
    if (path.endsWith(".sql") && SQL_TABLE.test(line)) found.push(`${path}:${index + 1}: table`);
    const ownSite = line.replace(OUTSIDE_LINK, "");
    for (const [kind, pattern] of CONTENT) if (pattern.test(kind === "route" || kind === "module" ? ownSite : line)) found.push(`${path}:${index + 1}: ${kind}`);
  });
  if (!path.endsWith(".sql")) {
    for (const match of text.matchAll(SQL_IN_STRING)) found.push(`${path}:${text.slice(0, match.index).split("\n").length}: table`);
  }
  return found;
}

function files(path: string): string[] {
  if (SOURCE.test(path)) return [path];
  return readdirSync(resolve(ROOT, path), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && SOURCE.test(entry.name))
    .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)).split(sep).join("/"));
}

const scanned = ROOTS.flatMap(files).filter((path) => !TEST.test(path));

describe("the old registration system stays removed", () => {
  it("has no table, function, route or module of it in app code", () => {
    expect(scanned.length).toBeGreaterThan(900);
    expect(scanned.flatMap((path) => violations(path, readFileSync(resolve(ROOT, path), "utf8")))).toEqual([]);
  });

  it("keeps no unused exception", () => {
    for (const [path, lines] of Object.entries(ICON_LINES)) {
      const present = readFileSync(resolve(ROOT, path), "utf8").split("\n").map((line) => line.trim());
      for (const line of lines) expect(present, path).toContain(line);
    }
  });

  it.each([
    ["lib/new.ts", 'supabase.from("registrations").select("id")'],
    ["lib/new.ts", 'table: "registration_forms"'],
    ["lib/new.ts", "from('registration_form_fields')"],
    ["lib/new.ts", 'type Price = Tables<"registration_price_options">;'],
    ["lib/new.ts", '.select("id, registrations(id, status)")'],
    ["lib/new.ts", '.select("id, registrations(id, clubs(name))")'],
    ["lib/new.ts", "  registrations!inner ("],
    ["scripts/new.sql", "SELECT count(*) FROM registrations r"],
    ["lib/new.ts", 'await db.query("select id from registrations where club_id = $1")'],
    ["lib/new.ts", "await db.query(`\n  select r.id\n  from clubs c\n  join registrations r on r.club_id = c.id`)"],
    ["lib/new.ts", "await sql`delete from registrations`"],
    ["lib/new.ts", 'db.query("select id from registrations for update")'],
    ["lib/new.ts", 'db.query("INSERT INTO registrations (id) values ($1)")'],
    ["lib/new.ts", "db.query('update registrations set status = $1')"],
    ["lib/new.ts", String.raw`const PATH = /^\/register\/[a-z0-9]+/;`],
    ["lib/new.ts", "redirect(`https://${host}/register/fall`)"],
    ["lib/new.ts", 'import { x } from "@/lib/registration";'],
    ["lib/new.ts", 'import { x } from "@/lib/registrations/service";'],
    ["lib/registration.ts", ""],
    ["lib/registrations/service.ts", ""],
    ["lib/new.ts", 'fetch(`${url}/rest/v1/registrations?select=id`)'],
    ["scripts/new.sql", "select count(*) from onzio.registrations;"],
    ["lib/new.ts", 'service.rpc("apply_registration_connect_event", {})'],
    ["lib/new.ts", 'service.rpc("expire_registration", {})'],
    ["lib/new.ts", 'service.rpc("create_pending_registration", {})'],
    ["components/new.tsx", '<Link href="/admin/registrations">'],
    ["components/new.tsx", "href={`/register/${form.slug}`}"],
    ["components/new.tsx", 'fetch("/api/register", { method: "POST" })'],
    ["components/new.tsx", 'href="/api/admin/registrations/export"'],
    ["vercel.json", '{ "path": "/api/cron/registration-expiry", "schedule": "0 11 * * *" }'],
    ["lib/new.ts", "process.env.REGISTRATION_EXPIRY_CRON_HEARTBEAT_URL"],
    ["lib/new.ts", 'import { x } from "@/lib/registration-service";'],
    ["lib/new.ts", 'await import("../email/send-registration-notifications")'],
    ["lib/new.ts", 'import { x } from "@/components/registration/SignatureInput";'],
    ["lib/admin-route-manifest.ts", 'routeId: "registrations",'],
    ["lib/registration-fields.ts", ""],
    ["lib/email/registration-templates.ts", ""],
    ["components/admin/registrations/List.tsx", ""],
    ["app/admin/(protected)/registrations/page.tsx", ""],
    ["app/%5Fclubs/[slug]/register/[formSlug]/page.tsx", ""],
    ["app/api/register/route.ts", ""],
    ["app/api/cron/registration-expiry/route.ts", ""],
  ])("catches it coming back: %s %s", (path, text) => {
    expect(violations(path, text)).not.toEqual([]);
  });

  it.each([
    "registration_form_id: string | null;",
    'registration_headline: "", registration_href: "https://register.example.test/form"',
    'process.env.REGISTRATION_EMAIL_FROM ?? "Onzio Registrations <registrations@onzio.app>"',
    "const registrations = useRef(new Map());",
    'import { registerClubExport } from "@/lib/operator/register-club-export";',
    'fetch("/api/signups/submit")',
    'external_cta_href: "https://provider.example/register/abc"',
    'external_cta_href: "https://provider.example/registration"',
    'external_cta_href: "https://provider.example/registration-2027/fall"',
    "// Families move from registrations to sign-ups.",
    "<Button>Update registrations</Button>",
    'title: "Update registrations"',
    'body: "Select families from registrations to message"',
    'label: "Moved from registrations"',
    "// Old registrations (before 2027) stay in the database.",
  ])("leaves what stays alone: %s", (text) => {
    expect(violations("lib/new.ts", text)).toEqual([]);
  });
});
