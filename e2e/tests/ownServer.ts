// A NerdPoll of a test file's own, for rows that must stop, restart, or
// restore a server, which the shared lab cannot do mid-suite: key rotation
// (95-rotate-key), backups (96-backup), and upgrades (97-upgrade). It runs server/dist (built by
// `npm run build --prefix server`) on OWN_PORT with a temporary data folder
// and a key file, and runs its operator commands as `node index.js <command>`.
// Its NerdGram and webhook endpoint are the lab's fake NerdGram on loopback.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { APIRequestContext, Browser, BrowserContext, Page, PlaywrightWorkerArgs } from "@playwright/test";
import { ADMIN, ADMIN_FIRST_PASSWORD, ADMIN_PASSWORD, NERDGRAM_TOKEN, NERDGRAM_URL, expect, totp, watch, type Watch, openSettings } from "./lab.js";
import { OWN_PORT } from "./ports.js";

export const OWN_BASE = `http://127.0.0.1:${OWN_PORT}`;
const HEALTH = fileURLToPath(new URL("../../server/dist/cli/health.js", import.meta.url));
const SERVER = fileURLToPath(new URL("../../server/dist/index.js", import.meta.url));

export type Answer = { status: number; body: Record<string, any> };

export class OwnServer {
  readonly dataDir: string;
  private process: ChildProcess | undefined;
  /** The last 30-second step whose code the server accepted: each code works once. */
  private lastStep = -Infinity;
  mfaSecret = "";
  recoveryCodes: string[] = [];

  /** Where this one answers: OWN_BASE, unless it runs beside another (98-cluster). Its https:// address once it takes HTTPS only (77-https). */
  base: string;

  constructor(
    dataDir?: string,
    private readonly options: { port?: number; env?: NodeJS.ProcessEnv } = {},
  ) {
    this.base = `http://127.0.0.1:${options.port ?? OWN_PORT}`;
    if (!existsSync(SERVER)) throw new Error("Build the server first: npm run build --prefix server");
    this.dataDir = dataDir ?? mkdtempSync(join(tmpdir(), "nerdpoll-own-"));
  }

  /** This NerdPoll's environment only: nothing is inherited but PATH, so no key from the shell is used. */
  env(): NodeJS.ProcessEnv {
    return {
      PATH: process.env.PATH,
      HOST: "127.0.0.1",
      PORT: String(this.options.port ?? OWN_PORT),
      NERDPOLL_DATA_DIR: this.dataDir,
      NERDPOLL_ADMIN_PASSWORD: ADMIN_FIRST_PASSWORD,
      NERDPOLL_SCHEDULER: "off",
      NERDPOLL_LOG_LEVEL: "warn",
      ...this.options.env,
    };
  }

  async start(): Promise<void> {
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", SERVER], { env: this.env(), stdio: ["ignore", "ignore", "inherit"] });
    this.process = child;
    for (let tries = 0; tries < 100; tries++) {
      if (child.exitCode !== null) throw new Error(`NerdPoll exited with code ${child.exitCode}`);
      // Over HTTPS as the container's own health check asks: its certificate is one this computer does not trust.
      const up = this.base.startsWith("https:")
        ? spawnSync(process.execPath, [HEALTH], { env: this.env() }).status === 0
        : await fetch(`${this.base}/api/health`).then((answer) => answer.ok, () => false);
      if (up) return;
      await new Promise((done) => setTimeout(done, 200));
    }
    throw new Error("NerdPoll did not start");
  }

  /** Start a NerdPoll that is expected to refuse to start: its exit code and what it printed. Stopped after 30 seconds if it does start. */
  startFails(): { code: number | null; out: string } {
    const run = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", SERVER], { env: this.env(), encoding: "utf8", timeout: 30_000 });
    return { code: run.status, out: `${run.stdout}${run.stderr}` };
  }

  async stop(): Promise<void> {
    const running = this.process;
    this.process = undefined;
    if (!running || running.exitCode !== null) return;
    const exited = new Promise((done) => running.once("exit", done));
    running.kill("SIGTERM");
    await exited;
  }

  /** `node index.js <command> [...args]`, as `npm run <command> --prefix server` runs it. */
  command(args: string[], input?: Buffer): { code: number | null; out: string } {
    const run = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", SERVER, ...args], { env: this.env(), encoding: "utf8", ...(input ? { input } : {}) });
    return { code: run.status, out: `${run.stdout}${run.stderr}` };
  }

  async remove(): Promise<void> {
    await this.stop();
    rmSync(this.dataDir, { recursive: true, force: true });
  }

  /** Take over another server's admin, as a restore of its backup does: its authenticator, recovery codes, and last code used. */
  inherit(from: OwnServer): void {
    this.mfaSecret = from.mfaSecret;
    this.recoveryCodes = [...from.recoveryCodes];
    this.lastStep = from.lastStep;
  }

  /** A code for the next 30-second step the server has not seen, waiting for it when needed. */
  async nextCode(): Promise<string> {
    const now = () => Math.floor(Date.now() / 30_000);
    // The server accepts one step either side of its own. The current step's code stays
    // good until the end of the next step; the last step's could expire before it is sent.
    const step = Math.max(now(), this.lastStep + 1);
    while (step > now() + 1) await new Promise((done) => setTimeout(done, 1_000));
    this.lastStep = step;
    return totp(this.mfaSecret, step * 30_000);
  }

  /**
   * First run through the API, as an administrator would do it in the browser:
   * the admin's password and two-factor sign-in, and, with a webhook given, a NerdGram connection to the
   * lab's fake NerdGram, and a webhook endpoint with a signing secret.
   */
  async firstRun(playwright: PlaywrightWorkerArgs["playwright"], webhook?: { name: string; path: string; secret: string }): Promise<void> {
    const request = await playwright.request.newContext();
    try {
      const call = ownApi(request, this.base);
      expect((await call("POST", "/auth/login", { username: ADMIN, password: ADMIN_FIRST_PASSWORD })).status).toBe(200);
      expect((await call("POST", "/profile/password", { currentPassword: ADMIN_FIRST_PASSWORD, newPassword: ADMIN_PASSWORD })).status).toBe(200);
      const setup = await call("POST", "/profile/mfa/setup", { password: ADMIN_PASSWORD });
      expect(setup.status, JSON.stringify(setup.body)).toBe(200);
      this.mfaSecret = setup.body.secret as string;
      const enabled = await call("POST", "/profile/mfa/enable", { code: await this.nextCode() });
      expect(enabled.status, JSON.stringify(enabled.body)).toBe(200);
      this.recoveryCodes = enabled.body.recoveryCodes as string[];
      if (!webhook) return;
      const nerdgram = await call("POST", "/nerdgram", { name: "Own NerdGram", baseUrl: NERDGRAM_URL, allowHttp: true, token: NERDGRAM_TOKEN, folder: "NerdPoll" });
      expect(nerdgram.status, JSON.stringify(nerdgram.body)).toBe(201);
      const hook = await call("POST", "/webhooks", { name: webhook.name, url: `${NERDGRAM_URL}${webhook.path}`, events: ["cloud.failing"], secret: webhook.secret, allowHttp: true });
      expect(hook.status, JSON.stringify(hook.body)).toBe(201);
    } finally {
      await request.dispose();
    }
  }

  /** Sign in as the admin in a fresh browser context, with the code given for the second step. */
  async signIn(browser: Browser, code: string, slave = false): Promise<{ context: BrowserContext; page: Page; watched: Watch }> {
    const context = await browser.newContext({ baseURL: this.base, viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: this.base.startsWith("https:"), storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();
    const watched = watch(page);
    await page.goto("/");
    await page.getByLabel("Username").fill(ADMIN);
    await page.getByLabel("Password", { exact: true }).fill(ADMIN_PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByLabel("Authentication code")).toBeFocused();
    await page.getByLabel("Authentication code").fill(code);
    await page.getByRole("button", { name: "Verify" }).click();
    // A slave has no dashboard: it opens on its Cluster page.
    await page.waitForURL(slave ? "**/cluster" : "**/dashboard");
    await expect(page.locator("h1")).toHaveText(slave ? "Cluster" : "Dashboard");
    return { context, page, watched };
  }
}

/** JSON calls to the own NerdPoll, as the web app makes them. */
export function ownApi(request: APIRequestContext, base = OWN_BASE) {
  return async (method: string, path: string, data?: unknown): Promise<Answer> => {
    const answer = await request.fetch(`${base}/api${path}`, { method, headers: { Origin: base, "Content-Type": "application/json" }, ...(data === undefined ? {} : { data }) });
    return { status: answer.status(), body: (await answer.json().catch(() => ({}))) as Record<string, any> };
  };
}

/** On the Settings page: NerdGram **Test** on the own connection, and **Send test** on the named webhook, each as it should answer. */
export async function settingsStillWork(page: Page, webhookName: string): Promise<void> {
  await openSettings(page);
  const nerdgram = page.locator("section", { has: page.locator("h2", { hasText: "NerdGram connections" }) });
  await nerdgram.locator("tbody tr", { hasText: "Own NerdGram" }).getByRole("button", { name: "Test" }).click();
  await expect(nerdgram.locator(".banner-ok")).toHaveText('Connected as token "lab" with read-write scope.');
  const webhooks = page.locator("section", { has: page.locator("h2", { hasText: "Webhooks" }) });
  await webhooks.locator("tbody tr", { hasText: webhookName }).getByRole("button", { name: "Send test" }).click();
  await expect(webhooks.locator(".banner-ok")).toHaveText(`${webhookName}: Delivered: HTTP 204.`);
}

type Received = { path: string; signed: boolean };

/** What the lab's webhook endpoint received at this path. */
export async function receivedAt(page: Page, path: string): Promise<Received[]> {
  const items = (await (await page.request.get(`${NERDGRAM_URL}/hook/received`)).json()).items as Received[];
  return items.filter((item) => item.path === path);
}
