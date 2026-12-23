import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// SIGNUPS P10-1: the old registration system (lib/registration-*) is on its way out. Stripe, waiver,
// Sign-ups, Programs and Tryouts code must not depend on it, so P10-2 can delete those files.

const ROOT = resolve(import.meta.dirname, "../..");
const CODE_ROOTS = ["app", "components", "lib", "scripts", "tests"];

/** Shared code: files, or folders with everything in them. */
const SHARED = [
  "app/api/stripe",
  "app/api/signups",
  "app/api/waivers",
  "app/api/admin/signups",
  "app/api/admin/waivers",
  "app/api/admin/programs-preview-forms",
  "app/api/admin/tryouts-page",
  "app/admin/(protected)/signups",
  "app/%5Fclubs/[slug]/signup",
  "app/%5Fclubs/[slug]/programs",
  "app/%5Fclubs/[slug]/tryouts",
  "components/admin/programs",
  "components/admin/signups",
  "components/admin/tryouts",
  "components/signups",
  "components/waivers",
  "lib/signups",
  "lib/club-admin-route-auth.ts",
  "lib/infrastructure-error.ts",
  "lib/queries.ts",
  "lib/sign-up-state.ts",
  "lib/signup-public-service.ts",
  "lib/stripe-checkout-idempotency.ts",
  "lib/stripe-client.ts",
  "lib/stripe-config.ts",
  "lib/stripe-connect-accounts.ts",
  "lib/stripe-connect-verification.ts",
  "lib/stripe-connect.ts",
  "lib/stripe-event-routing.ts",
  "lib/waiver-admin-queries.ts",
  "lib/waiver-admin.ts",
  "lib/waiver-contracts.ts",
  "lib/waiver-service.ts",
  "lib/waiver-template.ts",
  "lib/waiver-tokens.ts",
];

/** Old checkout and refund handling in the Connect webhook. P10-2 removes it, and this list with it. */
const EXCEPTIONS = [
  "app/api/stripe/connect-webhook/route.ts -> lib/email/send-registration-notifications",
  "app/api/stripe/connect-webhook/route.ts -> lib/registration-service",
];

const MOVED = {
  modules: ["registration-infrastructure-error", "registration-route-auth", "registration-waiver"],
  names: [
    "getClubConnectRecord", "saveClubConnectRecord", "getClubConnectRecordByAccount", "stripeEventExists",
    "ClubConnectRecord", "recordRegistrationStripeRejection", "recordStripeEventRejection",
    "applyRegistrationConnectEvent", "applyConnectAccountEvent",
  ],
};

function sources(path: string): string[] {
  const absolute = resolve(ROOT, path);
  if (/\.(?:ts|tsx|mjs)$/.test(path)) return [path];
  return readdirSync(absolute, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(?:ts|tsx|mjs)$/.test(entry.name))
    .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)));
}

const read = (path: string) => readFileSync(resolve(ROOT, path), "utf8");

/** Repo-relative lib modules of the old system that a file imports (static, dynamic, mock or type). */
function registrationImports(contents: string): string[] {
  const pattern = /["'](?:@\/lib\/|(?:\.{1,2}\/)+(?:lib\/)?)((?:email\/)?(?:send-)?registration-[\w-]+)["']/g;
  return [...new Set([...contents.matchAll(pattern)].map((match) => `lib/${match[1]}`))].sort();
}

describe("shared code does not depend on the old registration system", () => {
  it("imports nothing from lib/registration-*, apart from the listed exceptions", () => {
    const found = SHARED.flatMap(sources)
      .filter((path) => !/\.test\.tsx?$/.test(path))
      .flatMap((path) => registrationImports(read(path)).map((name) => `${path} -> ${name}`));
    // Equal, not a subset: an exception that is no longer needed has to go too.
    expect(found.sort()).toEqual(EXCEPTIONS);
  });

  it("left no old module, and no import of one, behind", () => {
    for (const name of MOVED.modules) expect(existsSync(resolve(ROOT, `lib/${name}.ts`)), name).toBe(false);
    const stale = CODE_ROOTS.flatMap(sources).flatMap((path) =>
      registrationImports(read(path))
        .filter((name) => MOVED.modules.includes(name.replace("lib/", "")))
        .map((name) => `${path} -> ${name}`));
    expect(stale).toEqual([]);
  });

  it("neither exports nor imports a moved name through lib/registration-service", () => {
    const service = read("lib/registration-service.ts");
    expect(service).not.toMatch(/export\s*(?:\*|(?:type\s*)?\{)/);
    for (const name of MOVED.names) {
      expect(service, name).not.toMatch(new RegExp(`export\\s+(?:async\\s+)?(?:function|type|const)\\s+${name}\\b`));
    }
    const importsMovedName = new RegExp(
      `import\\s+(?:type\\s+)?\\{[^}]*\\b(?:${MOVED.names.join("|")})\\b[^}]*\\}\\s+from\\s+["']@/lib/registration-service["']`,
    );
    expect(CODE_ROOTS.flatMap(sources).filter((path) => importsMovedName.test(read(path)))).toEqual([]);
  });
});
