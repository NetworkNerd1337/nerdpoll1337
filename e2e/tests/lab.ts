// Shared helpers for the browser acceptance suite. Every value here is a
// placeholder from the lab (server/test/lab.ts): synthetic devices on
// documentation ranges, and a fake NerdGram on loopback.
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { test as base, expect, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { BASE_URL, LAB_NERDGRAM_PORT } from "./ports.js";

export { expect };

export const ADMIN = "admin";
export const ADMIN_FIRST_PASSWORD = "Placeholder-Lab-Pass-1";
export const ADMIN_PASSWORD = "Placeholder-Lab-Pass-2";
export const COMMUNITY = "placeholder-lab";
export const NERDGRAM_URL = `http://127.0.0.1:${LAB_NERDGRAM_PORT}`;
export const NERDGRAM_TOKEN = "placeholder-lab-token";
export const NERDGRAM_READONLY_TOKEN = "placeholder-lab-readonly";
export const USER_PASSWORD = "Placeholder-User-Pass-1";

/** HQ's devices by address, without the /24's silent addresses, for a scan that takes seconds. */
export const HQ_DEVICES = "192.0.2.1\n192.0.2.11\n192.0.2.12\n192.0.2.21\n192.0.2.22\n192.0.2.250\n192.0.2.254";

/** What a page did wrong while a test ran: script errors, console errors, calls to routes that do not exist. */
export type Watch = { problems: string[] };

/**
 * Watch a page. A request the server refused on purpose (a 4xx with a JSON
 * error) is logged by the browser as "Failed to load resource"; that is not a
 * problem. A script error, any other console error or warning, or a request to
 * a route the server does not have, is.
 */
export function watch(page: Page): Watch {
  const result: Watch = { problems: [] };
  const where = () => new URL(page.url()).pathname;
  page.on("pageerror", (error) => result.problems.push(`script error on ${where()}: ${error.message}`));
  // NerdPoll asks in its own dialog (ConfirmDialog), never with the browser's
  // confirm, alert, or prompt. Dismiss one if it appears, and fail the row.
  page.on("dialog", (dialog) => {
    result.problems.push(`browser ${dialog.type()} dialog on ${where()}: ${dialog.message()}`);
    void dialog.dismiss();
  });
  page.on("console", (message) => {
    if (message.type() !== "error" && message.type() !== "warning") return;
    if (/^Failed to load resource: the server responded with a status of 4\d\d/.test(message.text())) return;
    // Chromium itself reads the 3-D picture back when the computer has no graphics card, and says that this is slow.
    if (/^\[\.WebGL-\w+\]GL Driver Message \(OpenGL, Performance, [^)]*\): GPU stall due to ReadPixels/.test(message.text())) return;
    result.problems.push(`console.${message.type()} on ${where()}: ${message.text()}`);
  });
  page.on("response", async (response) => {
    if (!response.url().includes("/api/")) return;
    if (response.status() >= 500) result.problems.push(`${response.status()} from ${response.request().method()} ${new URL(response.url()).pathname}`);
    if (response.status() === 404) {
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (body.error === "No such API route.") result.problems.push(`no such route: ${response.request().method()} ${new URL(response.url()).pathname}`);
    }
  });
  return result;
}

/** `test` with every page watched; a test fails if its page had a problem. */
export const test = base.extend<{ watched: Watch }>({
  watched: [
    async ({ page }, use) => {
      const watched = watch(page);
      await use(watched);
      expect(watched.problems, "problems seen in the browser").toEqual([]);
    },
    { auto: true },
  ],
});

/** The Settings page with every card open: each is folded to its heading until someone opens it (#231). */
export async function openSettings(page: Page): Promise<void> {
  await page.goto("/settings");
  await page.getByRole("button", { name: "Expand all" }).click();
}

/** Open a page as a test that uses all of it does: Settings with its cards open. */
export const visit = (page: Page, path: string): Promise<unknown> => (path === "/settings" ? openSettings(page) : page.goto(path));

/** On Credentials: the form of one kind, from the Add credential menu. `kind` as in "Add SSH". */
export async function addCredential(page: Page, kind: string): Promise<void> {
  await page.getByRole("button", { name: "Add credential" }).click();
  await page.getByRole("list", { name: "Add credential" }).getByRole("button", { name: new RegExp(`^${kind}(?! v3 )`) }).click();
}

/** JSON API calls with the context's session, as the web app makes them. */
/** A pattern for exactly this text, whatever characters it has. */
export const exactly = (text: string): RegExp => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

/** Whether a link's title on the Map, "a port to b port (how)", names these two devices as its ends. */
export function joins(title: string, a: string, b: string): boolean {
  const ends = title.split(" (", 1)[0]!.split(" to ").map((end) => end.split(" ", 1)[0]);
  return ends.length === 2 && ends.includes(a) && ends.includes(b);
}

export function api(request: APIRequestContext) {
  const call = async (method: string, path: string, data?: unknown) => {
    const response = await request.fetch(`${BASE_URL}/api${path}`, {
      method,
      headers: { Origin: BASE_URL, "Content-Type": "application/json" },
      ...(data === undefined ? {} : { data }),
    });
    const body = (await response.json().catch(() => ({}))) as Record<string, any>;
    return { status: response.status(), body };
  };
  return {
    get: (path: string) => call("GET", path),
    post: (path: string, data: unknown = {}) => call("POST", path, data),
    put: (path: string, data: unknown) => call("PUT", path, data),
    patch: (path: string, data: unknown) => call("PATCH", path, data),
    del: (path: string) => call("DELETE", path),
  };
}
export type Api = ReturnType<typeof api>;

/** The id of the credential with this name, creating an SNMPv2c one with the lab community if missing. */
export async function ensureV2c(client: Api, name = "Lab v2c"): Promise<number> {
  const found = (await client.get("/credentials")).body.items.find((item: { name: string }) => item.name === name);
  if (found) return found.id;
  const created = await client.post("/credentials", { kind: "snmp_v2c", name, secrets: { secret: COMMUNITY } });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.credential.id;
}

/** The id of the network with this name, creating it if missing. */
export async function ensureNetwork(client: Api, name: string, fields: Record<string, unknown>): Promise<number> {
  const found = (await client.get("/networks")).body.items.find((item: { name: string }) => item.name === name);
  if (found) return found.id;
  const created = await client.post("/networks", { name, ...fields });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.network.id;
}

/** Wait until a scan run is no longer queued or running, and return it. */
export async function waitForRun(client: Api, runId: number, timeoutMs = 60_000): Promise<{ id: number; status: string; devicesFound: number }> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const { body } = await client.get(`/scans/${runId}`);
    if (!["queued", "running"].includes(body.run.status)) return body.run;
    if (Date.now() > end) throw new Error(`scan ${runId} still ${body.run.status}`);
    await new Promise((done) => setTimeout(done, 300));
  }
}

/** Scan a network and wait for it to finish. */
export async function scan(client: Api, networkId: number) {
  const started = await client.post(`/networks/${networkId}/scan`);
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  return waitForRun(client, started.body.run.id);
}

/** The HQ devices, discovered: a network over HQ_DEVICES, scanned once. */
export async function ensureHqDevices(client: Api): Promise<number> {
  const credentialId = await ensureV2c(client);
  const networkId = await ensureNetwork(client, "HQ devices", { site: "HQ", targets: HQ_DEVICES, snmpCredentialIds: [credentialId] });
  const runs = (await client.get(`/scans?networkId=${networkId}`)).body.items as { status: string }[];
  if (!runs.some((run) => run.status === "completed")) expect((await scan(client, networkId)).status).toBe("completed");
  return networkId;
}

/** The fields `PUT /api/networks/:id` takes, from a network as the API returns it. */
export function networkBody(network: object): Record<string, unknown> {
  const keys = [
    "name", "kind", "cloudCredentialId", "cloudScope", "includeInstances", "description", "site", "targets", "exclusions", "snmpCredentialIds",
    "sshCredentialIds", "sshMode", "sshDiscovery", "collectEndpoints", "configBackups", "staleAfterDays", "removeAfterDays", "omitStale", "snmpPort", "snmpTimeoutMs",
    "snmpRetries", "concurrency", "crawlNeighbors", "crawlScope", "crawlDepth", "scheduleEnabled", "scheduleMinutes",
  ];
  return Object.fromEntries(keys.map((key) => [key, (network as Record<string, unknown>)[key]]));
}

/**
 * HQ devices with a crypto scan's inventory. 42-crypto makes it first; a file
 * run on its own makes its own here, at a fast rate, and puts the limits back.
 */
export async function ensureCryptoScanned(client: Api): Promise<number> {
  const networkId = await ensureHqDevices(client);
  if ((await client.get(`/crypto/summary?networkId=${networkId}`)).body.summary.certificates > 0) return networkId;
  const { settings } = (await client.get("/settings")).body;
  const limits = { cryptoConnectionsPerSecond: settings.cryptoConnectionsPerSecond, cryptoMaxInFlight: settings.cryptoMaxInFlight, cryptoPerHost: settings.cryptoPerHost, cryptoTimeoutMs: settings.cryptoTimeoutMs };
  expect((await client.put("/settings", { cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 64, cryptoPerHost: 4, cryptoTimeoutMs: 2000 })).status).toBe(200);
  const network = ((await client.get("/networks")).body.items as { id: number; cryptoAllowed: boolean }[]).find((item) => item.id === networkId)!;
  if (!network.cryptoAllowed) expect((await client.put(`/networks/${networkId}`, { ...networkBody(network), cryptoAllowed: true })).status).toBe(200);
  const started = await client.post(`/networks/${networkId}/crypto-scan`, { scope: "devices" });
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  const end = Date.now() + 90_000;
  for (;;) {
    const { scan: run } = (await client.get(`/crypto/scans/${started.body.scan.id}`)).body;
    if (run.status !== "queued" && run.status !== "running") break;
    if (Date.now() > end) throw new Error(`crypto scan ${run.id} still ${run.status}`);
    await new Promise((done) => setTimeout(done, 500));
  }
  expect((await client.put("/settings", limits)).status).toBe(200);
  return networkId;
}

/** Create a user who does not have to change their password, if missing. */
export async function ensureUser(client: Api, username: string, role: "user" | "operator" | "admin" = "user"): Promise<number> {
  const found = (await client.get("/users")).body.items.find((item: { username: string }) => item.username === username);
  if (found) return found.id;
  const created = await client.post("/users", { username, firstName: username[0]!.toUpperCase() + username.slice(1), email: `${username}@example.com`, role, password: USER_PASSWORD, mustChangePassword: false });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.user.id;
}

/**
 * POST /auth/login, waiting out the sign-in rate limit (20 a minute from one
 * address) instead of failing: every test signs in from 127.0.0.1.
 */
export async function signIn(client: Api, username: string, password: string) {
  for (;;) {
    const answer = await client.post("/auth/login", { username, password });
    if (answer.status !== 429) return answer;
    await new Promise((done) => setTimeout(done, 5_000));
  }
}

/** Turn on two-factor sign-in for the signed-in user of this client. Returns the secret and the recovery codes. */
export async function enableMfa(client: Api, password = USER_PASSWORD): Promise<{ secret: string; recoveryCodes: string[] }> {
  const setup = await client.post("/profile/mfa/setup", { password });
  expect(setup.status, JSON.stringify(setup.body)).toBe(200);
  const secret = setup.body.secret as string;
  const enabled = await client.post("/profile/mfa/enable", { code: totp(secret) });
  expect(enabled.status, JSON.stringify(enabled.body)).toBe(200);
  return { secret, recoveryCodes: enabled.body.recoveryCodes };
}

/** A new browser context signed in as this user, with its page watched. */
export async function signedIn(browser: Browser, username: string, password = USER_PASSWORD): Promise<{ context: BrowserContext; page: Page; watched: Watch; client: Api }> {
  const context = await browser.newContext({ baseURL: BASE_URL, viewport: { width: 1280, height: 800 }, storageState: { cookies: [], origins: [] } });
  const client = api(context.request);
  const login = await signIn(client, username, password);
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  const page = await context.newPage();
  return { context, page, watched: watch(page), client };
}

/** RFC 6238 TOTP (SHA-1, 30 seconds, 6 digits), as authenticator apps compute it. */
export function totp(base32Secret: string, at = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of base32Secret.replace(/[\s=]/g, "").toUpperCase()) bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const hmac = createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** NerdPoll's own question dialog (ConfirmDialog). */
export function confirmDialog(page: Page) {
  return page.getByRole("alertdialog");
}

/**
 * Answer yes to the question NerdPoll asks in its own dialog: wait for it,
 * read it, press its confirm button (the last one), and wait for it to close.
 * Returns the question.
 */
export async function answerYes(page: Page): Promise<string> {
  const dialog = confirmDialog(page);
  await expect(dialog).toBeVisible();
  const question = (await dialog.locator(".confirm-question").innerText()).trim();
  await dialog.locator(".form-actions .btn").last().click();
  await expect(dialog).toHaveCount(0);
  return question;
}

/**
 * Authenticator codes for one account that the server will accept: each newer
 * than the last one used, waiting for the next 30-second step when needed.
 * The last step used is kept in a file under .auth, so later test files go on
 * from it.
 */
export class CodeClock {
  constructor(
    readonly secret: string,
    private readonly file: string,
    private last = -Infinity,
  ) {}

  static load(file: string): CodeClock | null {
    if (!existsSync(file)) return null;
    const saved = JSON.parse(readFileSync(file, "utf8")) as { secret: string; last: number };
    return new CodeClock(saved.secret, file, saved.last);
  }

  async next(): Promise<string> {
    const now = () => Math.floor(Date.now() / 30_000);
    // The server accepts one step either side of its own. The current step's code stays
    // good until the end of the next step; the last step's could expire before it is sent.
    const step = Math.max(now(), this.last + 1);
    while (step > now() + 1) await new Promise((done) => setTimeout(done, 1_000));
    this.last = step;
    mkdirSync(".auth", { recursive: true });
    writeFileSync(this.file, JSON.stringify({ secret: this.secret, last: this.last }));
    return totp(this.secret, step * 30_000);
  }
}

export const TOKEN_ADMIN = "tara";

/**
 * A browser context signed in as tara, an administrator with two-factor sign-in
 * on, who makes API tokens. The built-in admin's session in .auth/admin.json is
 * left alone.
 */
export async function tokenAdmin(browser: Browser): Promise<{ context: BrowserContext; page: Page; watched: Watch; client: Api; codes: CodeClock }> {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  await ensureUser(api(admin.request), TOKEN_ADMIN, "admin");
  await admin.close();
  const file = ".auth/tara-totp.json";
  const context = await browser.newContext({ baseURL: BASE_URL, viewport: { width: 1280, height: 800 }, storageState: { cookies: [], origins: [] } });
  const client = api(context.request);
  const login = await signIn(client, TOKEN_ADMIN, USER_PASSWORD);
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  let codes = CodeClock.load(file);
  if (login.body.mfaRequired) {
    if (!codes) throw new Error("tara has two-factor sign-in but its secret is not in .auth");
    const mfa = await client.post("/auth/mfa", { code: await codes.next() });
    expect(mfa.status, JSON.stringify(mfa.body)).toBe(200);
  } else {
    const setup = await client.post("/profile/mfa/setup", { password: USER_PASSWORD });
    expect(setup.status, JSON.stringify(setup.body)).toBe(200);
    codes = new CodeClock(setup.body.secret as string, file);
    const enabled = await client.post("/profile/mfa/enable", { code: await codes.next() });
    expect(enabled.status, JSON.stringify(enabled.body)).toBe(200);
  }
  const page = await context.newPage();
  return { context, page, watched: watch(page), client, codes };
}

/** A request with an API token and no session, as a script sends it. */
export function bearer(request: APIRequestContext, token: string) {
  const call = async (method: string, path: string, data?: unknown) => {
    const response = await request.fetch(`${BASE_URL}/api${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(data === undefined ? {} : { data }),
    });
    const body = (await response.json().catch(() => ({}))) as Record<string, any>;
    return { status: response.status(), body };
  };
  return { get: (path: string) => call("GET", path), post: (path: string, data: unknown = {}) => call("POST", path, data) };
}

/** What the line after **Sync now** says when every one of these networks was sent (#213): one with no devices has nothing to draw. */
export async function syncSummary(client: Api, networks: { id: number }[], name: string, combined = false): Promise<string> {
  const count = (value: number) => `${value} network${value === 1 ? "" : "s"}`;
  let sent = 0;
  for (const network of networks) if ((await client.get(`/devices?networkId=${network.id}`)).body.total > 0) sent += 1;
  const left = networks.length - sent;
  return `Sent ${count(sent)}${combined ? " and the combined diagram" : ""} to ${name}.${left > 0 ? ` Skipped ${count(left)} with nothing to draw.` : ""}`;
}
