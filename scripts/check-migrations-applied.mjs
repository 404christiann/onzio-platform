// Production migration gate (CLAUDE.md): every migration in the branch must already be applied to production.
// Read-only: it only compares lists.
//   node scripts/check-migrations-applied.mjs --changes < `git diff --no-renames --name-status -z <base> HEAD -- supabase/migrations`
//     fails when the pull request edits or deletes an existing migration; prints changed=true|false.
//   node scripts/check-migrations-applied.mjs --applied supabase/migrations < the applied list, [{ version, name }]
//     fails when the branch has a migration production does not, or two migrations share a version.
import { readdirSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const NOT_APPLIED_MESSAGE = "apply to prod first (needs christian's go), then re-run";
export const DUPLICATE_MESSAGE =
  "two migrations share a version, so one of them can look applied when it is not; give the new one its own version";
export const EDITED_MESSAGE =
  "an existing migration was edited or deleted; migrations are immutable once merged, add a new migration instead";

/** @typedef {{ version: string, name?: string }} Migration */

/**
 * The migrations in a directory listing. A .sql name without a 14-digit version throws, so it cannot be left out
 * of the comparison.
 * @param {string[]} files
 * @returns {Migration[]}
 */
export function branchMigrations(files) {
  return files
    .filter((file) => file.endsWith(".sql"))
    .map((file) => {
      const match = /^(\d{14})_(.+)\.sql$/.exec(file);
      if (!match) throw new Error(`migration file name has no version: ${JSON.stringify(file)}`);
      return { version: match[1], name: match[2] };
    });
}

/**
 * Reads the Management API's applied migration list. An empty or unexpected list throws: production always has
 * migrations, so either means the read failed.
 * @param {string} text
 * @returns {Migration[]}
 */
export function parseApplied(text) {
  const list = JSON.parse(text);
  if (!Array.isArray(list)) throw new Error("production migration list is not an array");
  if (list.length === 0) throw new Error("production migration list is empty");
  return list.map((entry) => {
    if (typeof entry?.version !== "string" || !/^\d+$/.test(entry.version)) {
      throw new Error("production migration list has an entry without a version");
    }
    return { version: entry.version, name: entry.name || undefined };
  });
}

/**
 * Two files can share a version, in one branch or across two pull requests, and only one of them is ever applied.
 * So repeated versions are reported, and a version counts as applied only under the same name. Production entries
 * without a recorded name are matched on version alone.
 * @param {Migration[]} branch
 * @param {Migration[]} applied
 */
export function compareMigrations(branch, applied) {
  const inProduction = new Map(applied.map(({ version, name }) => [version, name]));
  const inBranch = new Set(branch.map(({ version }) => version));
  const label = (/** @type {Migration} */ { version, name }) => `${version}_${name}`;
  return {
    duplicates: [...inBranch].filter((version) => branch.filter((m) => m.version === version).length > 1).sort(),
    localOnly: branch.filter(({ version }) => !inProduction.has(version)).map(label).sort(),
    renamed: branch
      .filter(({ version, name }) => inProduction.get(version) !== undefined && inProduction.get(version) !== name)
      .map((m) => `${label(m)} (production has ${m.version}_${inProduction.get(m.version)})`)
      .sort(),
    remoteOnly: [...inProduction.keys()].filter((version) => !inBranch.has(version)).sort(),
  };
}

/**
 * Classifies `git diff --no-renames --name-status -z` output (status NUL path NUL, paths never quoted) for
 * supabase/migrations. Anything else (a quoted or tab-joined line, a path outside the directory, a missing
 * path) throws, so a name git rendered differently can never slip past as "no change".
 * @param {string} nameStatus
 */
export function classifyMigrationChanges(nameStatus) {
  const added = [];
  const edited = [];
  const fields = nameStatus.split("\0");
  if (fields.at(-1) === "") fields.pop();
  if (fields.length % 2 !== 0) throw new Error(`unparseable diff output: ${JSON.stringify(nameStatus)}`);
  for (let index = 0; index < fields.length; index += 2) {
    const [status, path] = [fields[index], fields[index + 1]];
    if (!/^[ACDMTUXB]$/.test(status) || !path.startsWith("supabase/migrations/")) {
      throw new Error(`unparseable diff entry: ${JSON.stringify(`${status}\0${path}`)}`);
    }
    if (status === "A") added.push(path);
    else edited.push(`${status} ${path}`);
  }
  return { added, edited };
}

function checkChanges() {
  const { added, edited } = classifyMigrationChanges(readFileSync(0, "utf8"));
  for (const path of added) console.log(`Added: ${path}`);
  if (edited.length > 0) {
    for (const entry of edited) console.log(`Edited or deleted: ${entry}`);
    console.log(`::error title=Existing migration changed::${EDITED_MESSAGE}`);
    console.error(EDITED_MESSAGE);
    process.exit(1);
  }
  console.log(`changed=${added.length > 0}`);
}

/** @param {string} directory */
function checkApplied(directory) {
  const { duplicates, localOnly, renamed, remoteOnly } = compareMigrations(
    branchMigrations(readdirSync(directory)),
    parseApplied(readFileSync(0, "utf8")),
  );
  for (const version of remoteOnly) {
    console.log(`::warning title=Branch is behind production::${version} is applied to production but not in this branch; rebase onto main.`);
  }
  if (duplicates.length > 0 || renamed.length > 0) {
    if (duplicates.length > 0) console.log(`Used by more than one file: ${duplicates.join(", ")}`);
    if (renamed.length > 0) console.log(`Applied under another name: ${renamed.join(", ")}`);
    console.log(`::error title=Migration version used twice::${DUPLICATE_MESSAGE}`);
    console.error(DUPLICATE_MESSAGE);
    process.exit(1);
  }
  if (localOnly.length > 0) {
    console.log(`Not applied to production: ${localOnly.join(", ")}`);
    console.log(`::error title=Migration not applied to production::${NOT_APPLIED_MESSAGE}`);
    console.error(NOT_APPLIED_MESSAGE);
    process.exit(1);
  }
  console.log("Every migration in this branch is applied to production.");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [mode, directory] = process.argv.slice(2);
  if (mode === "--changes") checkChanges();
  else if (mode === "--applied" && directory) checkApplied(directory);
  else throw new Error("usage: check-migrations-applied.mjs --changes | --applied <migrations directory>");
}
