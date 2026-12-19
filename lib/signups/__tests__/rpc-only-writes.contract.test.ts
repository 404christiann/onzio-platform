import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// SIGNUPS P3: every sign-ups write goes through the M1b RPCs (save_form, publish_form, close_form,
// archive_form, restore_form_snapshot, save_club_payment_method), which hold the capped-form
// Stripe-only rule, revision locking, receipts and snapshots. No sign-ups module or route may write
// the M1a tables directly, nor read the snapshot store with the service role outside the one
// approved, authorization-first read.

const ROOT = resolve(process.cwd());
const SCANNED = ["lib/signups", "app/api/admin/signups", "components/admin/signups", "app/admin/(protected)/signups"];
const M1A_TABLES = [
  "forms", "form_fields", "form_prices", "form_payment_methods", "form_waivers", "club_payment_methods",
  "waivers", "waiver_versions", "waiver_requests", "waiver_signatures", "signups", "signup_payments",
  "signup_payment_attempts", "signup_payment_events", "form_snapshots",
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
// The forms and ways-to-pay files; waiver modules and routes (a separate package) keep their own RPCs.
const formFiles = files.filter((path) => !/\/waivers?[-/]/.test(path));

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
    for (const path of ["lib/signups/forms-service.ts", "lib/signups/payment-methods-service.ts"]) {
      const text = code(path);
      expect(text).toContain('import { createClient } from "@/lib/supabase-server";');
      expect(text).toMatch(/const rpcClient = await createClient\(\);\s*const \{ data, error \} = await rpcClient\.schema\("onzio"\)\.rpc\(/);
      expect(text.match(/\.rpc\(/g)).toHaveLength(1);
    }
  });

  it("never calls a waiver RPC from the forms and ways-to-pay code", () => {
    for (const path of formFiles) {
      expect(code(path)).not.toMatch(/publish_waiver_version|create_waiver_request|sign_waiver/);
    }
  });

  it("keeps the service role inside forms-service, for the snapshot read only", () => {
    const users = formFiles.filter((path) => /supabase-service-r[o]le|createServiceRoleClient/.test(code(path)));
    expect(users).toEqual(["lib/signups/forms-service.ts"]);
    const service = code("lib/signups/forms-service.ts");
    expect(service.match(/createServiceRoleClient\(\)/g)).toHaveLength(1);
    const read = service.slice(service.indexOf("createServiceRoleClient()"));
    expect(read).toMatch(/^createServiceRoleClient\(\)\s*\.schema\("onzio_private"\)\s*\.from\("form_snapshots"\)\s*\.select\(/);
  });

  it("keeps club ids out of the admin pages", () => {
    for (const path of files.filter((file) => file.startsWith("app/admin/"))) {
      expect(code(path)).not.toMatch(/club_id\s*[:=]/);
    }
  });
});
