/**
 * Local browser-test login. Run with .env.test exported; never prints credentials.
 * `node scripts/homepage-local-auth.mjs` signs in the synthetic Alpha owner
 * (local-auth.json); `... admin` signs in the synthetic Alpha administrator
 * (local-admin-auth.json) for ADMIN_GUIDED_ADMIN_STORAGE_STATE.
 *
 * Optional overrides (used by the e2e CI workflow; defaults keep the Alpha behaviour above):
 *   E2E_AUTH_BASE_URL  loopback tenant origin to sign in on (default http://alpha.localhost:3110)
 *   E2E_AUTH_USER_ID   synthetic user to sign in instead of the Alpha owner/administrator
 *   E2E_AUTH_DIR       directory for the state file (default /private/tmp/onzio-homepage-tests)
 *   E2E_AUTH_FILE      state file name (default local-auth.json / local-admin-auth.json)
 *   E2E_AUTH_ALSO_HOSTS comma-separated extra *.localhost tenant hosts the same user owns (session copied to each)
 */
import { chromium } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import WebSocket from "ws";
import { chmod, mkdir } from "node:fs/promises";

const role = process.argv[2] === "admin" ? "admin" : "owner";
const userId = process.env.E2E_AUTH_USER_ID || (role === "admin"
  ? "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3"
  : "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1");
const origin = new URL(process.env.E2E_AUTH_BASE_URL || "http://alpha.localhost:3110").origin;
const originHost = new URL(origin).hostname;
if (!(originHost === "localhost" || originHost === "127.0.0.1" || originHost.endsWith(".localhost"))) {
  throw new Error("This login helper requires a loopback tenant.");
}

if (new URL(process.env.SUPABASE_TEST_URL).hostname !== "127.0.0.1") {
  throw new Error("This login helper requires local Supabase.");
}
const client = createClient(process.env.SUPABASE_TEST_URL, process.env.SUPABASE_TEST_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false }, realtime: { transport: WebSocket },
});
const { data, error } = await client.auth.admin.getUserById(userId);
if (error) throw error;
const directory = process.env.E2E_AUTH_DIR || "/private/tmp/onzio-homepage-tests";
await mkdir(directory, { recursive: true, mode: 0o700 });

/** The code email can land in Mailpit a moment after the code form appears; poll for a message newer than the request. */
async function signInCode(email, requestedAt) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const messages = await (await fetch("http://127.0.0.1:54324/api/v1/messages")).json();
    const message = messages.messages.find(item =>
      item.To.some(recipient => recipient.Address.toLowerCase() === email.toLowerCase()) && !(Date.parse(item.Created) < requestedAt - 5_000));
    const code = message?.Subject.match(/^(\d{6})\b/)?.[1];
    if (code) return code;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error("Local sign-in code not found.");
}

const browser = await chromium.launch();
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${origin}/admin/login`);
  await page.getByLabel("Email address", { exact: true }).fill(data.user.email);
  const requestedAt = Date.now();
  await page.getByRole("button", { name: "Send sign-in code" }).click();
  await page.getByRole("heading", { name: "Enter your code" }).waitFor();
  const code = await signInCode(data.user.email, requestedAt);
  await page.getByLabel("Sign-in code", { exact: true }).fill(code);
  await page.waitForURL(`${origin}/admin`);
  // Let the first-visit requests (e.g. the time-zone confirmation) finish before the state is captured.
  await page.waitForLoadState("networkidle").catch(() => {});
  // E2E_AUTH_ALSO_HOSTS: comma-separated loopback tenant hosts (e.g. diverse-city.localhost) the same user owns.
  // The session cookies are host-only, so copy them to each host (a second code email within auth.email.max_frequency
  // would be refused), then confirm that host's admin opens without a sign-in redirect.
  const port = new URL(origin).port;
  for (const host of (process.env.E2E_AUTH_ALSO_HOSTS || "").split(",").map(value => value.trim()).filter(Boolean)) {
    if (!host.endsWith(".localhost")) throw new Error("E2E_AUTH_ALSO_HOSTS only accepts *.localhost hosts.");
    const cookies = await context.cookies(origin);
    await context.addCookies(cookies.map(({ name, value, path, expires, httpOnly, secure, sameSite }) =>
      ({ name, value, domain: host, path, expires, httpOnly, secure, sameSite })));
    const extra = `http://${host}${port ? `:${port}` : ""}`;
    await page.goto(`${extra}/admin`);
    await page.waitForLoadState("networkidle").catch(() => {});
    if (new URL(page.url()).pathname.startsWith("/admin/login")) throw new Error(`Copied session was not accepted on ${host}.`);
  }
  const file = process.env.E2E_AUTH_FILE || (role === "admin" ? "local-admin-auth.json" : "local-auth.json");
  const path = `${directory}/${file}`;
  await context.storageState({ path });
  await chmod(path, 0o600);
} finally { await browser.close(); }
