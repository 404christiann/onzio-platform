import { access, readFile, readdir } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const IMPLEMENTATION_ROOTS = ["app", "lib", "components"];

// Supabase projects that have been permanently deleted. Nothing that runs may
// reference them: the hostnames no longer resolve, so a reference is a request
// that can only ever fail. Add an entry here whenever a project is
// decommissioned — deleting the infrastructure is not the same as removing the
// code that asks for it, and only this contract checks the second half.
const DECOMMISSIONED_SUPABASE_HOSTS = [
  // Legacy "Rose City Website" project, deleted during the Phase 8 closeout.
  "nsgtkwqkbyxkiwrhzsje.supabase.co",
];

// Files that record a decommissioned host as historical provenance rather than
// fetching from it. These document where already-migrated data came from.
const DECOMMISSIONED_HOST_PROVENANCE_ALLOWLIST = new Set([
  "lib/migration/rose-city-plan.ts",
]);

async function requireFile(path: string): Promise<string> {
  const absolute = resolve(ROOT, path);
  try {
    await access(absolute);
  } catch {
    throw new Error(`[RED CONTRACT] Missing planned architecture file: ${path}`);
  }
  return readFile(absolute, "utf8");
}

async function sourceFiles(root: string): Promise<string[]> {
  const absolute = resolve(ROOT, root);
  try {
    const entries = await readdir(absolute, { withFileTypes: true });
    const nested = await Promise.all(
      entries.map(async (entry) => {
        const path = join(root, entry.name);
        if (entry.isDirectory()) return sourceFiles(path);
        return [path];
      }),
    );
    return nested.flat().filter((path) =>
      [".ts", ".tsx", ".js", ".mjs", ".sql"].includes(extname(path)),
    );
  } catch {
    throw new Error(`[RED CONTRACT] Missing planned source root: ${root}`);
  }
}

function createFunctionStatements(sql: string): string[] {
  return [
    ...sql.matchAll(
      /create\s+(?:or\s+replace\s+)?function\b[\s\S]*?\bas\s+(\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$)[\s\S]*?\1\s*[^;]*;/gi,
    ),
  ].map((match) => match[0]);
}

function unhardenedSecurityDefinerStatements(sql: string): string[] {
  return createFunctionStatements(sql)
    .filter((statement) => /security\s+definer/i.test(statement))
    .filter((statement) => !/set\s+search_path\s*=\s*''/i.test(statement));
}

describe("Next image architecture contract", () => {
  it("globally bypasses runtime optimization and has no Supabase loader file", async () => {
    const config = await requireFile("next.config.mjs");
    expect(config).not.toMatch(/\bloader\s*:/);
    expect(config).toMatch(/\bunoptimized\s*:\s*true/);
    await expect(
      access(resolve(ROOT, "supabase-image-loader.js")),
    ).rejects.toThrow();
  });

  it("constrains the exact Supabase media origin", async () => {
    const config = await requireFile("next.config.mjs");
    expect(config).toContain("remotePatterns");
    expect(config).toContain("/storage/v1/object/public/onzio-media/**");
    expect(config).not.toMatch(/hostname:\s*["']\*["']/);
  });

  it("retains the approved source allowlist and image metadata settings", async () => {
    const config = await requireFile("next.config.mjs");
    expect(config).toMatch(
      /deviceSizes\s*:\s*\[\s*640,\s*828,\s*1080,\s*1440,\s*1920\s*\]/,
    );
    expect(config).toMatch(
      /imageSizes\s*:\s*\[\s*32,\s*48,\s*64,\s*96,\s*128,\s*256,\s*384\s*\]/,
    );
    expect(config).toMatch(/qualities\s*:\s*\[\s*70,\s*80\s*\]/);
    expect(config).toMatch(/minimumCacheTTL\s*:\s*2678400/);
  });

  it("contains no Supabase Image Transformation endpoint", async () => {
    await requireFile("next.config.mjs");
    const files = (
      await Promise.all(
        IMPLEMENTATION_ROOTS.map((root) => sourceFiles(root)),
      )
    ).flat();
    files.push("next.config.mjs");

    const violations: string[] = [];
    for (const path of files) {
      const contents = await readFile(resolve(ROOT, path), "utf8");
      if (contents.includes("/storage/v1/render/image/")) {
        violations.push(relative(ROOT, resolve(ROOT, path)));
      }
    }
    expect(violations).toEqual([]);
  });

  it("references no permanently deleted Supabase project", async () => {
    const files = (
      await Promise.all(
        IMPLEMENTATION_ROOTS.map((root) => sourceFiles(root)),
      )
    ).flat();
    files.push("next.config.mjs");

    const violations: string[] = [];
    for (const path of files) {
      const relativePath = relative(ROOT, resolve(ROOT, path));
      if (DECOMMISSIONED_HOST_PROVENANCE_ALLOWLIST.has(relativePath)) continue;
      const contents = await readFile(resolve(ROOT, path), "utf8");
      for (const host of DECOMMISSIONED_SUPABASE_HOSTS) {
        if (contents.includes(host)) {
          violations.push(`${relativePath} references ${host}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("marks every small-graphic surface unoptimized", async () => {
    const registry = await requireFile("lib/image-delivery.ts");
    for (const kind of [
      "club-logo",
      "flag",
      "sponsor-logo",
      "opponent-crest",
    ]) {
      expect(registry).toContain(kind);
    }
    expect(registry).toContain("unoptimized");
  });

  it("routes application images through resilient components", async () => {
    const files = (
      await Promise.all(
        ["app", "components"].map((root) => sourceFiles(root)),
      )
    ).flat();
    const directNextImageAllowlist = new Set([
      "components/NationalityFlag.tsx",
      "components/ResilientImage.tsx",
    ]);
    const directNativeImageAllowlist = new Set([
      "components/ResilientNativeImage.tsx",
    ]);
    const directNextImages: string[] = [];
    const directNativeImages: string[] = [];

    for (const path of files.filter((file) => file.endsWith(".tsx"))) {
      const contents = await readFile(resolve(ROOT, path), "utf8");
      if (
        /from\s+["']next\/image["']/.test(contents) &&
        !directNextImageAllowlist.has(path)
      ) {
        directNextImages.push(path);
      }
      if (
        /<img\b/.test(contents) &&
        !directNativeImageAllowlist.has(path)
      ) {
        directNativeImages.push(path);
      }
    }

    expect(directNextImages).toEqual([]);
    expect(directNativeImages).toEqual([]);
  });

  it("keeps automatic upload normalization in the secure media boundary", async () => {
    const adminClient = await requireFile("lib/admin-client.ts");
    const processor = await requireFile("lib/media-processing.ts");
    expect(adminClient).toContain("/api/admin/media/authorize");
    expect(adminClient).toContain("/api/admin/media/finalize");
    expect(processor).toContain("validateMediaUpload");
    expect(processor).toContain("normalizePhoto");
    expect(processor).toContain("normalizeGraphic");
  });
});

describe("tenant and privileged-boundary architecture contract", () => {
  it("contains every planned security boundary module", async () => {
    const required = [
      "lib/tenant.ts",
      "lib/tenant-routing.ts",
      "lib/club-context.ts",
      "lib/authorization.ts",
      "lib/club-access.ts",
      "lib/club-admin-route-auth.ts",
      "lib/stripe-connect.ts",
      "lib/stripe-connect-accounts.ts",
      "lib/stripe-event-routing.ts",
      "lib/stripe-portal.ts",
      "lib/billing-lifecycle.ts",
      "lib/resend-webhook.ts",
      "lib/media-cleanup.ts",
      "lib/media-processing.ts",
    ];
    for (const path of required) {
      await requireFile(path);
    }
  });

  it("keeps service-role imports inside the approved privileged boundary", async () => {
    const files = (
      await Promise.all(
        IMPLEMENTATION_ROOTS.map((root) => sourceFiles(root)),
      )
    ).flat();
    const approved = [
      /^app\/api\/stripe\/webhook\//,
      /^app\/api\/webhooks\/resend\//,
      /^lib\/operator\//,
      /^lib\/owner-admin-membership\.ts$/,
      /^lib\/migration\//,
      /^lib\/media-cleanup\.ts$/,
      // Sharp-free token boundary split out of media-processing.ts; it reads
      // SUPABASE_SERVICE_ROLE_KEY only as the HMAC signing secret and never
      // constructs a service-role client.
      /^lib\/media-authorization-token\.ts$/,
      /^lib\/media-processing\.ts$/,
      // RC-ADMIN-10b: sharp-free quota and reservation calls, used by the
      // authorize route and by media-processing.ts.
      /^lib\/media-quota\.ts$/,
      // RC-ADMIN-10d: the orphan-media sweep (dry-run by default).
      /^lib\/media-orphan-sweep\.ts$/,
      // RC-HERO-VIDEO-SWAP: counter and swap RPCs for the hero video replace flow.
      /^lib\/hero-video-swap\.ts$/,
      // TELEMETRY-01: the daily telemetry retention sweep. Never part of the public beacon's import graph
      // (tests/contracts/page-telemetry-service-role-boundary.test.ts).
      /^lib\/telemetry\/retention\.ts$/,
      // TELEMETRY-02: the daily rollup, same boundary as retention.
      /^lib\/telemetry\/rollup\.ts$/,
      // RC-HERO-VIDEO-COMPLETION: Bunny encode webhook and the daily backstop.
      // Both call lib/hero-video-swap.ts, which is the service-role boundary.
      /^app\/api\/webhooks\/bunny-stream\//,
      /^app\/api\/cron\/hero-video\//,
      /^lib\/billing-lifecycle\.ts$/,
      // Daily operator drift alert: read-only comparison of customer clubs against their subscriptions.
      /^lib\/billing-drift\.ts$/,
      // P10-1: connected Stripe accounts and the stripe_events ledger; the table writes and
      // onzio.apply_connect_account_event are granted to service_role only.
      /^lib\/stripe-connect-accounts\.ts$/,
      // SIGNUPS P3: reads onzio_private.form_snapshots (granted to service_role only) for one form,
      // after user-scoped authorization and a user-scoped check that the form belongs to the club.
      /^lib\/signups\/forms-service\.ts$/,
      // P4: public waiver signing; onzio.sign_waiver is granted to service_role only.
      /^lib\/waiver-service\.ts$/,
      // P5: public sign-up submit; onzio.submit_signup is granted to service_role only.
      /^lib\/signup-public-service\.ts$/,
      // P6: sign-ups Stripe payments. The eight M1b payment RPCs (create_payment_attempt through
      // apply_provider_refund_event) are granted to service_role only.
      // Checkout creation: create_payment_attempt.
      /^lib\/signups\/stripe-payment-provider\.ts$/,
      // Connect webhook transitions and the payment-provider event inbox.
      /^lib\/signups\/stripe-payment-service\.ts$/,
      // Reconcile cron: reads stuck attempts, settles them through the same RPCs.
      /^lib\/signups\/stripe-reconcile\.ts$/,
      // Daily cron: onzio.close_due_forms is granted to service_role only.
      /^lib\/signups\/close-due-forms\.ts$/,
      // SIGNUPS A2, the same cron: onzio.reconcile_assistant_actions is granted to service_role only.
      /^lib\/signups\/reconcile-assistant-actions\.ts$/,
      /^lib\/supabase-service-role\.ts$/,
    ];
    const violations: string[] = [];

    for (const path of files) {
      const contents = await readFile(resolve(ROOT, path), "utf8");
      if (
        /supabase-service-role|SUPABASE_SERVICE_ROLE_KEY/.test(contents) &&
        !approved.some((pattern) => pattern.test(path))
      ) {
        violations.push(path);
      }
    }

    expect(violations).toEqual([]);
  });

  it("does not accept club_id in public admin action schemas", async () => {
    const files = await sourceFiles("app/admin");
    const violations: string[] = [];
    for (const path of files) {
      const contents = await readFile(resolve(ROOT, path), "utf8");
      if (/club_id\s*[:=]/.test(contents)) violations.push(path);
    }
    expect(violations).toEqual([]);
  });
});

describe("migration SQL security contract", () => {
  it("keeps authorization functions in the private schema", async () => {
    const files = await sourceFiles("supabase/migrations");
    const sql = (
      await Promise.all(
        files.filter((file) => file.endsWith(".sql")).map((file) =>
          readFile(resolve(ROOT, file), "utf8"),
        ),
      )
    ).join("\n");

    expect(sql).toMatch(/create schema(?: if not exists)? onzio_private/i);
    expect(sql).toMatch(
      /create (?:or replace )?function onzio_private\.is_club_member/i,
    );
    expect(sql).not.toMatch(
      /create (?:or replace )?function onzio\.is_club_member/i,
    );
  });

  it("hardens every security-definer function", async () => {
    const files = await sourceFiles("supabase/migrations");
    const sql = (
      await Promise.all(
        files.filter((file) => file.endsWith(".sql")).map((file) =>
          readFile(resolve(ROOT, file), "utf8"),
        ),
      )
    ).join("\n");

    const declarations = [
      ...sql.matchAll(
        /create\s+(?:or\s+replace\s+)?function\s+([^\s(]+)/gi,
      ),
    ];
    const definerFunctions: string[] = [];
    const missingEmptySearchPath: string[] = [];

    for (const [index, declaration] of declarations.entries()) {
      const start = declaration.index ?? 0;
      const end = declarations[index + 1]?.index ?? sql.length;
      const functionSql = sql.slice(start, end);
      const bodyStart = functionSql.search(/\bas\s+\$[a-z0-9_]*\$/i);
      const header =
        bodyStart === -1 ? functionSql.split(";")[0] : functionSql.slice(0, bodyStart);

      if (!/security\s+definer/i.test(header)) continue;

      const functionName = declaration[1];
      definerFunctions.push(functionName);
      if (!/set\s+search_path\s*(?:=|to)\s*''/i.test(header)) {
        missingEmptySearchPath.push(functionName);
      }
    }

    expect(definerFunctions.length).toBeGreaterThan(0);
    expect(missingEmptySearchPath).toEqual([]);

    // Independently parse complete dollar-quoted function statements so
    // tagged bodies and SECURITY DEFINER clauses after the body cannot evade
    // the header-oriented check above.
    const definers = createFunctionStatements(sql).filter((statement) =>
      /security\s+definer/i.test(statement),
    );
    const unhardened = unhardenedSecurityDefinerStatements(sql);
    expect(definers.length).toBeGreaterThan(0);
    expect(unhardened).toEqual([]);
    expect(sql).toMatch(/revoke execute on function .* from public/i);
  });

  it("detects trailing security-definer clauses after tagged dollar-quoted bodies", () => {
    const hardened = `
      create function onzio_private.trailing_hardened()
      returns void
      as $registration$
      begin
        perform 1;
      end;
      $registration$
      language plpgsql
      security definer
      set search_path = '';
    `;
    const unhardened = hardened.replace("set search_path = '';", ";");

    expect(createFunctionStatements(hardened)).toHaveLength(1);
    expect(unhardenedSecurityDefinerStatements(hardened)).toEqual([]);
    expect(unhardenedSecurityDefinerStatements(unhardened)).toHaveLength(1);
  });
});

describe("test-suite integrity", () => {
  it("contains no skipped, todo, or focused tests", async () => {
    const files = await sourceFiles("tests");
    const violations: string[] = [];
    const forbidden = /\.(?:skip|todo|only)\s*\(/;

    for (const path of files.filter((file) => file.endsWith(".test.ts"))) {
      const contents = await readFile(resolve(ROOT, path), "utf8");
      if (forbidden.test(contents)) violations.push(path);
    }
    expect(violations).toEqual([]);
  });
});
