import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// SIGNUPS P3: every sign-ups write goes through the M1b RPCs (save_form, publish_form, close_form,
// archive_form, restore_form_snapshot, save_club_payment_method), which hold the capped-form
// Stripe-only rule, revision locking, receipts and snapshots. No sign-ups module or route may write
// the M1a tables directly, nor read the snapshot store with the service role outside the one
// approved, authorization-first read.

const ROOT = resolve(process.cwd());
const SCANNED = ["lib/signups", "lib/assistant", "app/api/admin/signups", "components/admin/signups", "app/admin/(protected)/signups"];
const M1A_TABLES = [
  "forms", "form_fields", "form_prices", "form_payment_methods", "form_waivers", "club_payment_methods",
  "waivers", "waiver_versions", "waiver_requests", "waiver_signatures", "signups", "signup_payments",
  "signup_payment_attempts", "signup_payment_events", "form_snapshots",
];
const SETTINGS_TABLES = [
  "forms", "form_fields", "form_prices", "form_payment_methods", "form_waivers", "waivers", "club_payment_methods",
];
const WRITE_CALL = /\.(?:insert|update|upsert|delete)\s*\(/;

function sources(dir: string): string[] {
  const absolute = resolve(ROOT, dir);
  if (!existsSync(absolute)) return [];
  return readdirSync(absolute).flatMap((entry) => {
    const path = join(absolute, entry);
    if (statSync(path).isDirectory()) return entry === "__tests__" ? [] : sources(relative(ROOT, path));
    return /\.(ts|tsx)$/.test(entry) ? [relative(ROOT, path).split("\\").join("/")] : [];
  });
}

/** Source without comments, so prose never counts as a call. */
function code(path: string): string {
  return readFileSync(resolve(ROOT, path), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const files = SCANNED.flatMap(sources);
// SIGNUPS P6: the Stripe payment modules write only through the eight M1b payment RPCs, granted to
// service_role only. They are checked by their own block below.
const PAYMENT_FILES = [
  "lib/signups/stripe-payment-provider.ts",
  "lib/signups/stripe-payment-service.ts",
  "lib/signups/stripe-reconcile.ts",
];
const PAYMENT_RPCS = [
  "apply_provider_refund_event",
  "confirm_payment_attempt_captured",
  "create_payment_attempt",
  "finish_payment_provider_event",
  "mark_payment_attempt_capturing",
  "record_payment_attempt_authorized",
  "record_payment_provider_event",
  "release_payment_attempt",
];
// SIGNUPS A1 and A2: the daily cron. Nobody is signed in, so each calls its one RPC as the service role. Checked below.
const CRON_FILES: Record<string, string> = {
  "lib/signups/close-due-forms.ts": "close_due_forms",
  "lib/signups/reconcile-assistant-actions.ts": "reconcile_assistant_actions",
};
// SIGNUPS C2: what the assistant's AI may spend. Staff must not be able to lower their own count, so it is the server's.
const SPEND_FILE = "lib/signups/assistant-spend-service.ts";
// The forms and ways-to-pay files; waiver modules and routes (a separate package) keep their own RPCs.
const formFiles = files.filter((path) => !/\/waivers?[-/]/.test(path) && !PAYMENT_FILES.includes(path) && !(path in CRON_FILES) && path !== SPEND_FILE);

describe("sign-ups writes go through the M1b RPCs only", () => {
  it("finds the sign-ups modules and routes", () => {
    expect(files).toEqual(expect.arrayContaining([
      "lib/signups/forms-service.ts",
      "lib/signups/payment-methods-service.ts",
      "app/api/admin/signups/forms/route.ts",
      "app/api/admin/signups/payment-methods/route.ts",
    ]));
  });

  it("never calls .insert(, .update(, .upsert( or .delete(", () => {
    expect(files.filter((path) => WRITE_CALL.test(code(path)))).toEqual([]);
  });

  // The database refuses these writes to staff (signups-expand-schema.test.ts). This catches one anywhere in
  // the app, service-role code included, before it ships.
  it("writes no settings table directly anywhere in the app", () => {
    const offenders: string[] = [];
    for (const path of ["app", "lib", "components"].flatMap(sources)) {
      for (const match of code(path).matchAll(/\.from\(\s*["'`]([a-z_]+)["'`]\s*\)\s*\.\s*(insert|update|upsert|delete)\s*\(/g)) {
        if (SETTINGS_TABLES.includes(match[1])) offenders.push(`${path}: ${match[1]}.${match[2]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("reads the M1a tables only with select", () => {
    const offenders: string[] = [];
    for (const path of files) {
      const text = code(path);
      for (const match of text.matchAll(/\.from\(\s*["'`]([a-z_]+)["'`]\s*\)\s*\.\s*([a-zA-Z]+)\s*\(/g)) {
        if (M1A_TABLES.includes(match[1]) && match[2] !== "select") offenders.push(`${path}: ${match[1]}.${match[2]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("calls the exact M1b RPC names for every write", () => {
    const rpcNames = new Set(
      formFiles.flatMap((path) => Array.from(code(path).matchAll(/\.rpc\(\s*["'`]([a-z_]+)["'`]/g), (match) => match[1])),
    );
    const lifecycle = code("lib/signups/forms-service.ts");
    for (const name of ["publish_form", "close_form", "archive_form"]) expect(lifecycle).toContain(`"${name}"`);
    expect([...rpcNames].sort()).toEqual(["save_club_payment_method"]);
    expect(lifecycle).toContain('callRpc<SaveFormResult>("save_form"');
    expect(lifecycle).toContain('"restore_form_snapshot"');
  });

  it("runs every RPC on a user-scoped client created from the request (lib/supabase-server)", () => {
    for (const path of ["lib/signups/forms-service.ts", "lib/signups/payment-methods-service.ts", "lib/signups/assistant-log-service.ts"]) {
      const text = code(path);
      expect(text).toContain('import { createClient } from "@/lib/supabase-server";');
      expect(text).toMatch(/const rpcClient = await createClient\(\);\s*const \{ data, error \} = \(?await rpcClient\.schema\("onzio"\)\.rpc\(/);
      expect(text.match(/\.rpc\(/g)).toHaveLength(1);
    }
  });

  it("never calls a waiver RPC from the forms and ways-to-pay code", () => {
    for (const path of formFiles) {
      expect(code(path)).not.toMatch(/publish_waiver_version|archive_waiver|create_waiver_request|sign_waiver/);
    }
  });

  it("never uses the service role from the forms and ways-to-pay code", () => {
    expect(formFiles.filter((path) => /supabase-service-r[o]le|createServiceRoleClient/.test(code(path)))).toEqual([]);
  });

  it("lets the assistant's log call its own three RPCs and no form RPC", () => {
    const log = code("lib/signups/assistant-log-service.ts");
    expect(Array.from(log.matchAll(/callLogRpc<[^(]*>\("([a-z_]+)"/g), (match) => match[1]).sort()).toEqual([
      "create_assistant_action", "record_assistant_outcome", "sync_assistant_actions",
    ]);
  });

  it.each(Object.entries(CRON_FILES))("lets %s call %s and nothing else, from the cron route only", (path, rpc) => {
    expect(files).toContain(path);
    const text = code(path);
    expect(Array.from(text.matchAll(/\.(rpc|from)\(([^)]*)\)/g), (match) => `${match[1]}:${match[2]}`)).toEqual([`rpc:"${rpc}"`]);
    const moduleEnd = `${path.split("/").at(-1)!.replace(".ts", "")}"`;
    const importers = ["app", "lib", "components"].flatMap(sources).filter((file) => code(file).includes(moduleEnd));
    expect(importers).toEqual(["app/api/cron/signup-forms-close/route.ts"]);
  });

  it("lets the assistant's spending count call its own two functions and nothing else, from the chat only", () => {
    expect(Array.from(code(SPEND_FILE).matchAll(/\.(rpc|from)\(\s*"([a-z_]+)"/g), (match) => `${match[1]}:${match[2]}`))
      .toEqual(["rpc:begin_assistant_ai_call", "rpc:settle_assistant_ai_call"]);
    expect(code(SPEND_FILE).match(/\.(?:rpc|from)\(/g)).toHaveLength(2);
    expect(["app", "lib", "components"].flatMap(sources).filter((file) => /assistant-spend-service"/.test(code(file)))).toEqual(["lib/assistant/converse.ts"]);
  });

  it("finds the P6 Stripe payment modules", () => {
    expect(files).toEqual(expect.arrayContaining(PAYMENT_FILES));
  });

  it("writes payments only through the eight M1b payment RPCs, from one store", () => {
    const service = code("lib/signups/stripe-payment-service.ts");
    // One RPC call site, and every name it is called with is a payment RPC.
    expect(service.match(/\.rpc\(/g)).toHaveLength(1);
    const names = Array.from(service.matchAll(/\bcall\(\s*["'`]([a-z_]+)["'`]/g), (match) => match[1]);
    expect([...new Set(names)].sort()).toEqual(PAYMENT_RPCS);
    for (const path of PAYMENT_FILES.filter((file) => file !== "lib/signups/stripe-payment-service.ts")) {
      expect(code(path), path).not.toMatch(/\.rpc\(/);
    }
  });

  it("keeps the payment modules off every non-payment sign-ups RPC", () => {
    for (const path of PAYMENT_FILES) {
      expect(code(path), path).not.toMatch(
        /submit_signup|save_form|publish_form|save_club_payment_method|mark_signup_payment_paid|waive_signup_payment|mark_signup_payment_refunded|sign_waiver/,
      );
    }
  });

  it("creates the service-role client for payments in the store only", () => {
    const users = PAYMENT_FILES.filter((path) => /supabase-service-r[o]le|createServiceRoleClient/.test(code(path)));
    expect(users).toEqual(["lib/signups/stripe-payment-service.ts"]);
  });

  it("keeps club ids out of the admin pages", () => {
    for (const path of files.filter((file) => file.startsWith("app/admin/"))) {
      expect(code(path)).not.toMatch(/club_id\s*[:=]/);
    }
  });
});
