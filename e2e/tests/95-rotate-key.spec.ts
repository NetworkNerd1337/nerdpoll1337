// Encryption key rotation (#46). The lab cannot be stopped mid-suite, so these
// rows run a NerdPoll of their own from server/dist (built by
// `npm run build --prefix server`), on ROTATE_PORT with a temporary data
// folder and a key file: they store secrets in it, stop it, run
// `index.js rotate-key` as an operator does, start it again, and check in the
// browser that every secret still works. Its NerdGram and webhook endpoint are
// the lab's fake NerdGram on loopback.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { APIRequestContext, Browser, BrowserContext, Page } from "@playwright/test";
import { ADMIN, ADMIN_FIRST_PASSWORD, ADMIN_PASSWORD, NERDGRAM_TOKEN, NERDGRAM_URL, expect, test, totp, watch, type Watch } from "./lab.js";
import { ROTATE_PORT } from "./ports.js";

test.describe.configure({ mode: "serial" });

const BASE = `http://127.0.0.1:${ROTATE_PORT}`;
const SERVER = fileURLToPath(new URL("../../server/dist/index.js", import.meta.url));
const HOOK_PATH = "/hook/ok/rotation";
const SIGNING_SECRET = "placeholder-rotation-signing-secret";

let dataDir: string;
let server: ChildProcess | undefined;
let mfaSecret: string;
let recoveryCodes: string[];
/** The last 30-second step whose code the server accepted: each code works once. */
let lastStep = -Infinity;

/** The environment of this NerdPoll only: nothing is inherited but PATH, so no key from the shell is used. */
function env(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOST: "127.0.0.1",
    PORT: String(ROTATE_PORT),
    NERDPOLL_DATA_DIR: dataDir,
    NERDPOLL_ADMIN_PASSWORD: ADMIN_FIRST_PASSWORD,
    NERDPOLL_SCHEDULER: "off",
    NERDPOLL_LOG_LEVEL: "warn",
  };
}

async function startServer(): Promise<void> {
  server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", SERVER], { env: env(), stdio: ["ignore", "ignore", "inherit"] });
  for (let tries = 0; tries < 100; tries++) {
    if (server.exitCode !== null) throw new Error(`NerdPoll exited with code ${server.exitCode}`);
    const up = await fetch(`${BASE}/api/health`).then((answer) => answer.ok, () => false);
    if (up) return;
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error("NerdPoll did not start");
}

async function stopServer(): Promise<void> {
  const running = server;
  server = undefined;
  if (!running || running.exitCode !== null) return;
  const exited = new Promise((done) => running.once("exit", done));
  running.kill("SIGTERM");
  await exited;
}

/** `node index.js rotate-key`, as `npm run rotate-key --prefix server` runs it. */
function rotateKey(): { code: number | null; out: string } {
  const run = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", SERVER, "rotate-key"], { env: env(), encoding: "utf8" });
  return { code: run.status, out: `${run.stdout}${run.stderr}` };
}

/** JSON calls to this NerdPoll, as the web app makes them. */
function rotateApi(request: APIRequestContext) {
  return async (method: string, path: string, data?: unknown) => {
    const answer = await request.fetch(`${BASE}/api${path}`, { method, headers: { Origin: BASE, "Content-Type": "application/json" }, ...(data === undefined ? {} : { data }) });
    return { status: answer.status(), body: (await answer.json().catch(() => ({}))) as Record<string, any> };
  };
}

/** A code for the next 30-second step the server has not seen, waiting for it when needed. */
async function nextCode(): Promise<string> {
  const now = () => Math.floor(Date.now() / 30_000);
  const step = Math.max(now() - 1, lastStep + 1);
  while (step > now() + 1) await new Promise((done) => setTimeout(done, 1_000));
  lastStep = step;
  return totp(mfaSecret, step * 30_000);
}

/** Sign in to this NerdPoll in a fresh browser context, with the code given for the second step. */
async function signIn(browser: Browser, code: string): Promise<{ context: BrowserContext; page: Page; watched: Watch }> {
  const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1280, height: 800 }, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  const watched = watch(page);
  await page.goto("/");
  await page.getByLabel("Username").fill(ADMIN);
  await page.getByLabel("Password", { exact: true }).fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByLabel("Authentication code")).toBeFocused();
  await page.getByLabel("Authentication code").fill(code);
  await page.getByRole("button", { name: "Verify" }).click();
  await page.waitForURL("**/dashboard");
  await expect(page.locator("h1")).toHaveText("Hello, admin");
  return { context, page, watched };
}

type Received = { path: string; signed: boolean };

test.beforeAll(async ({ playwright }) => {
  if (!existsSync(SERVER)) throw new Error("Build the server first: npm run build --prefix server");
  dataDir = mkdtempSync(join(tmpdir(), "nerdpoll-rotate-"));
  await startServer();
  // First run through the API: the admin's password, two-factor sign-in, and a secret of each kind the web app stores.
  const request = await playwright.request.newContext();
  const call = rotateApi(request);
  expect((await call("POST", "/auth/login", { username: ADMIN, password: ADMIN_FIRST_PASSWORD })).status).toBe(200);
  expect((await call("POST", "/profile/password", { currentPassword: ADMIN_FIRST_PASSWORD, newPassword: ADMIN_PASSWORD })).status).toBe(200);
  const setup = await call("POST", "/profile/mfa/setup", { password: ADMIN_PASSWORD });
  expect(setup.status, JSON.stringify(setup.body)).toBe(200);
  mfaSecret = setup.body.secret as string;
  const enabled = await call("POST", "/profile/mfa/enable", { code: await nextCode() });
  expect(enabled.status, JSON.stringify(enabled.body)).toBe(200);
  recoveryCodes = enabled.body.recoveryCodes as string[];
  const nerdgram = await call("POST", "/nerdgram", { name: "Rotation NerdGram", baseUrl: NERDGRAM_URL, token: NERDGRAM_TOKEN, folder: "NerdPoll" });
  expect(nerdgram.status, JSON.stringify(nerdgram.body)).toBe(201);
  const hook = await call("POST", "/webhooks", { name: "Rotation alerts", url: `${NERDGRAM_URL}${HOOK_PATH}`, events: ["cloud.failing"], secret: SIGNING_SECRET, allowHttp: true });
  expect(hook.status, JSON.stringify(hook.body)).toBe(201);
  await request.dispose();
});

test.afterAll(async () => {
  await stopServer();
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

test("K9 rotate-key refuses while NerdPoll runs; once it is stopped, the key changes, and after a restart sign-in, NerdGram Test, and Send test still work", async ({ browser }) => {
  const refused = rotateKey();
  expect(refused.code).toBe(1);
  expect(refused.out).toMatch(/^NerdPoll is running on this data folder \(it was last seen \d+ seconds? ago\), so nothing was changed\. Stop it, then run rotate-key again\./);

  await stopServer();
  const keyFile = join(dataDir, "secret.key");
  const oldKey = readFileSync(keyFile, "utf8").trim();
  const rotated = rotateKey();
  expect(rotated.code, rotated.out).toBe(0);
  // The admin's authenticator secret, the NerdGram token, and the webhook's address and signing secret.
  expect(rotated.out).toBe(
    [
      "Re-encrypted 4 stored secrets under the new key and checked that each decrypts. Recovery codes keep working.",
      "secret.key now holds the new key. Start NerdPoll. The old key no longer opens this database.",
      "Backups made before now still need the old key. Make a new backup now.",
      "",
    ].join("\n"),
  );
  const newKey = readFileSync(keyFile, "utf8").trim();
  expect(newKey).toMatch(/^[0-9a-f]{64}$/);
  expect(newKey).not.toBe(oldKey);
  expect(rotated.out).not.toContain(newKey);
  expect(statSync(keyFile).mode & 0o777).toBe(0o600);
  expect(existsSync(join(dataDir, "secret.key.new"))).toBe(false);

  await startServer();
  const { context, page, watched } = await signIn(browser, await nextCode());
  await page.goto("/settings");
  const nerdgram = page.locator("section", { has: page.locator("h2", { hasText: "NerdGram connections" }) });
  await nerdgram.locator("tbody tr", { hasText: "Rotation NerdGram" }).getByRole("button", { name: "Test" }).click();
  await expect(nerdgram.locator(".banner-ok")).toHaveText('Connected as token "lab" with read-write scope.');
  const webhooks = page.locator("section", { has: page.locator("h2", { hasText: "Webhooks" }) });
  await webhooks.locator("tbody tr", { hasText: "Rotation alerts" }).getByRole("button", { name: "Send test" }).click();
  await expect(webhooks.locator(".banner-ok")).toHaveText("Rotation alerts: Delivered: HTTP 204.");
  const received = (await (await page.request.get(`${NERDGRAM_URL}/hook/received`)).json()).items as Received[];
  expect(received.filter((item) => item.path === HOOK_PATH)).toEqual([expect.objectContaining({ path: HOOK_PATH, signed: true })]);

  await page.goto("/audit");
  const entry = page.locator("tbody tr", { hasText: "key.rotate" });
  await expect(entry).toContainText("4 stored secrets re-encrypted under a new key");
  await expect(entry.locator("td").nth(1)).toHaveText("—");
  expect(await page.content()).not.toContain(newKey);
  expect(watched.problems).toEqual([]);
  await context.close();
});

test("K10 a recovery code saved before the rotation still signs in after it", async ({ browser }) => {
  const { context, page, watched } = await signIn(browser, recoveryCodes[0]!);
  await page.goto("/profile");
  await expect(page.locator("main")).toContainText(`${recoveryCodes.length - 1} unused recovery codes remain.`);
  expect(watched.problems).toEqual([]);
  await context.close();
});
