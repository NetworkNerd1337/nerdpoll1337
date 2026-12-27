// HTTPS (#218). These rows run a NerdPoll of their own (ownServer.ts), because turning HTTPS on moves the whole
// port. The certificate is made by running the commands the guide shows for Linux, as an administrator would.
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { X509Certificate } from "node:crypto";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { makeCertificate, type CertificateOptions } from "../../server/test/certs.js";
import { makePfx } from "../../server/test/pfx.js";
import { expect, test, type Watch } from "./lab.js";
import { OwnServer } from "./ownServer.js";
import { HTTPS_PORT } from "./ports.js";

test.describe.configure({ mode: "serial" });
test.setTimeout(150_000);

const HTTP = `http://127.0.0.1:${HTTPS_PORT}`;
const HTTPS = `https://127.0.0.1:${HTTPS_PORT}`;
const server = new OwnServer(undefined, { port: HTTPS_PORT });
const home = mkdtempSync(join(tmpdir(), "nerdpoll-https-"));
const made = (file: string) => join(home, "nerdpoll-https", file);
let current: { context: BrowserContext; page: Page; watched: Watch };

const card = () => current.page.locator("#https");
const dialog = () => current.page.locator(".modal").last();
const slot = (name: string) => dialog().getByRole("group", { name });
const choose = (name: string, files: string | { name: string; mimeType: string; buffer: Buffer }) => dialog().locator(`input[type="file"][aria-label="${name}"]`).setInputFiles(files);
const upload = (name: string, text: string | Buffer) => ({ name, mimeType: "application/octet-stream", buffer: Buffer.from(text) });
const fits = async (within: Page) => expect(await within.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
/** No part of a dialog is cut off at its side; only commands scroll. */
const fitsIn = async (box: Locator) => expect(await box.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);

/** Says yes to the question asked, and gives it back. What comes next can be a dialog as well. */
async function answer(): Promise<string> {
  const question = current.page.locator(".confirm-question");
  const text = await question.innerText();
  await dialog().locator(".form-actions .btn").last().click();
  await expect(question).toHaveCount(0);
  return text;
}

async function signIn(browser: Parameters<OwnServer["signIn"]>[0], code: string) {
  await current?.context.close();
  current = await server.signIn(browser, code);
  await current.page.goto("/settings");
  await expect(card().getByRole("group", { name: "Connection" })).toBeVisible();
}

/** What a script gets that trusts one CA and nothing else. */
const trusting = (ca: string) =>
  new Promise<number>((resolve, reject) => {
    const send = httpsRequest(`${HTTPS}/api/health`, { ca, agent: false }, (answer) => {
      answer.resume();
      resolve(answer.statusCode!);
    });
    send.on("error", reject);
    send.end();
  });

test.beforeAll(async ({ browser, playwright }) => {
  await server.start();
  await server.firstRun(playwright);
  await signIn(browser, await server.nextCode());
});
test.afterEach(() => {
  expect(current.watched.problems, "problems seen in the browser").toEqual([]);
});
test.afterAll(async () => {
  await current?.context.close();
  await server.remove();
  rmSync(home, { recursive: true, force: true });
});

test("G24 the card says plain HTTP; the guide shows the commands for macOS, Windows, and Linux with the names typed, and copies them", async () => {
  const { page, context } = current;
  await expect(card()).toContainText("Plain HTTP");
  await expect(card()).toContainText(HTTP);
  await card().getByRole("button", { name: "How to make a certificate" }).click();
  // The browser says it runs on Windows (Playwright's Desktop Chrome).
  await expect(dialog().getByRole("tab", { selected: true })).toHaveText("Windows");
  await expect(dialog().getByRole("combobox")).toHaveValue("rsa-4096");
  const names = dialog().getByLabel("Names and addresses people open NerdPoll at");
  await expect(names).toHaveValue("127.0.0.1, localhost");
  await names.fill('nerdpoll.example.com, 192.0.2.10, bad"name, localhost, 127.0.0.1');
  await expect(dialog().getByRole("alert")).toHaveText('Not a host name or an address, so it is left out: bad"name');

  await dialog().getByRole("tab", { name: "Windows" }).click();
  await expect(dialog().getByLabel("Commands: Make NerdPoll's certificate", { exact: true })).toContainText('"2.5.29.17={text}DNS=nerdpoll.example.com&IPAddress=192.0.2.10&DNS=localhost&IPAddress=127.0.0.1"');
  await expect(dialog().getByLabel("Commands: Make your own CA", { exact: true })).toContainText("-KeyLength 4096");
  await expect(dialog().getByRole("list", { name: "Which file goes where" }).getByRole("listitem")).toHaveText([/nerdpoll\.pfx.*Identity certificate/, /ca\.cer.*CA certificate/]);
  await dialog().getByRole("tab", { name: "macOS" }).click();
  await expect(dialog().getByLabel("Commands: Find the files", { exact: true })).toHaveText("open ~/nerdpoll-https");
  await expect(dialog().getByLabel("Commands: Trust the CA on this Mac", { exact: true })).toContainText("security add-trusted-cert");
  await expect(dialog().getByRole("list", { name: "Which file goes where" }).getByRole("listitem")).toHaveText([/nerdpoll\.crt.*Identity certificate/, /nerdpoll\.key.*Private key/, /ca\.crt.*CA certificate/]);
  await dialog().getByRole("tab", { name: "Linux" }).click();

  // Each step's commands, copied with its button and run one after another, as the reader does.
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: HTTP });
  const commands: string[] = [];
  for (const step of ["Make a folder", "Make your own CA", "Make NerdPoll's certificate"]) {
    await dialog().getByRole("button", { name: `Copy the commands: ${step}` }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(await dialog().getByLabel(`Commands: ${step}`, { exact: true }).textContent());
    commands.push(await page.evaluate(() => navigator.clipboard.readText()));
  }
  const run = spawnSync("bash", ["-e", "-c", commands.join("\n")], { env: { PATH: process.env.PATH, HOME: home }, encoding: "utf8" });
  expect(run.status, run.stderr).toBe(0);
  const leaf = new X509Certificate(readFileSync(made("nerdpoll.crt")));
  expect(leaf.subject).toBe("CN=nerdpoll.example.com");
  expect(leaf.subjectAltName).toBe("DNS:nerdpoll.example.com, IP Address:192.0.2.10, DNS:localhost, IP Address:127.0.0.1");
  expect(leaf.publicKey.asymmetricKeyDetails?.modulusLength).toBe(4096);

  await page.setViewportSize({ width: 390, height: 844 });
  for (const system of ["macOS", "Windows", "Linux"]) {
    await dialog().getByRole("tab", { name: system }).click();
    await fitsIn(dialog());
  }
  await dialog().getByRole("button", { name: "Done" }).click();
  await fits(page);
  await card().getByRole("button", { name: "Upload a certificate" }).click();
  await fitsIn(dialog());
  await dialog().getByRole("button", { name: "Cancel" }).click();
  await page.setViewportSize({ width: 1280, height: 800 });
});

test("G31 the restart help opens on the way NerdPoll runs, shows each way's commands, what they keep, and the way back in", async () => {
  const { page, context } = current;
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: HTTP });
  await card().getByRole("button", { name: "When and how to restart" }).click();
  await expect(dialog().getByRole("heading", { name: "Restart NerdPoll" })).toBeVisible();
  await expect(dialog().getByRole("region", { name: "No restart needed" })).toContainText("Turning HTTPS on or off");
  await expect(dialog().getByRole("region", { name: "Restart needed", exact: true })).toContainText("An environment variable, such as NERDPOLL_HTTPS");
  // This one runs from node, not in a container.
  await expect(dialog().getByRole("tab", { selected: true })).toHaveText("Node.js in a terminal");
  const commands = (step: string) => dialog().getByLabel(`Commands: ${step}`, { exact: true });
  await expect(commands("Start NerdPoll on plain HTTP")).toHaveText("NERDPOLL_HTTPS=off npm start");
  await expect(commands("Start NerdPoll on plain HTTP, in Windows PowerShell")).toContainText('$env:NERDPOLL_HTTPS = "off"');

  await dialog().getByRole("tab", { name: "Docker Compose" }).click();
  await expect(commands("Restart the container")).toHaveText("docker compose restart");
  await expect(commands("Start it with the new setting")).toHaveText("docker compose up -d");
  await dialog().getByRole("button", { name: "Copy the commands: Start it with the new setting" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("docker compose up -d");
  const keeps = (command: string) => dialog().getByRole("row").filter({ has: page.getByRole("rowheader", { name: command, exact: true }) }).getByRole("cell");
  await expect(keeps("docker compose restart")).toHaveText(["Kept", "Kept"]);
  await expect(keeps("docker compose down")).toHaveText([/Deleted/, /Kept in the volume/]);
  await expect(keeps("docker compose down -v")).toHaveText(["Deleted", "Deleted for good"]);
  await dialog().getByRole("tab", { name: "Docker", exact: true }).click();
  await expect(commands("Restart the container")).toHaveText("docker restart nerdpoll1337");
  await dialog().getByRole("tab", { name: "Linux service" }).click();
  await expect(commands("Start NerdPoll on plain HTTP")).toContainText("sudo systemctl daemon-reload");

  await page.setViewportSize({ width: 390, height: 844 });
  for (const way of ["Docker Compose", "Docker", "Linux service", "Node.js in a terminal"]) {
    await dialog().getByRole("tab", { name: way, exact: true }).click();
    await fitsIn(dialog());
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await dialog().getByRole("button", { name: "Done" }).click();

  // From the dialog that turns HTTPS on, the way back in comes first. The dialog below stays open.
  await card().getByRole("button", { name: "Upload a certificate" }).click();
  await dialog().getByRole("button", { name: "How to do that" }).click();
  await expect(dialog().getByRole("tabpanel").getByRole("heading", { level: 3 }).first()).toHaveText("Locked out? Go back to plain HTTP");
  await page.keyboard.press("Escape");
  await expect(dialog().getByRole("heading", { name: "Turn on HTTPS" })).toBeVisible();
  await dialog().getByRole("button", { name: "Cancel" }).click();
});

test("G32 the words of HTTPS explain themselves by pointer, by touch, and by keyboard, and Escape closes only the explanation", async () => {
  const { page } = current;
  const tip = page.getByRole("tooltip");
  const store = card().getByRole("button", { name: "What is this: Trusted CA certificates" });
  await store.hover();
  await expect(tip).toContainText("The trust store of NerdPoll itself");
  // It stays while the pointer is on it.
  await tip.hover();
  await page.waitForTimeout(300);
  await expect(tip).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(tip).toHaveCount(0);

  await card().getByRole("button", { name: "Upload a certificate" }).click();
  const key = dialog().getByRole("button", { name: "What is this: Private key" });
  await key.click();
  await expect(tip).toContainText("The secret half of the certificate");
  await expect(key).toHaveAccessibleDescription(/The secret half of the certificate/);
  await page.keyboard.press("Escape");
  await expect(tip).toHaveCount(0);
  await expect(dialog().getByRole("heading", { name: "Turn on HTTPS" })).toBeVisible();
  await page.mouse.move(0, 0);
  await dialog().getByRole("button", { name: "How to make a certificate" }).focus();
  await page.keyboard.press("Tab");
  await expect(dialog().getByRole("button", { name: "What is this: Identity certificate" })).toBeFocused();
  await expect(tip).toContainText("which names and addresses NerdPoll has");

  // On a phone, no part of it is off the screen.
  await page.setViewportSize({ width: 390, height: 844 });
  await dialog().getByRole("button", { name: "What is this: CA certificate" }).click();
  await expect(tip).toContainText("certificate authority");
  const box = (await tip.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await page.keyboard.press("Escape");
  await dialog().getByRole("button", { name: "Cancel" }).click();
  await page.setViewportSize({ width: 1280, height: 800 });
});

test("G25 the files are checked before anything changes; with the certificate, its key, and its CA, HTTPS turns on", async () => {
  await card().getByRole("button", { name: "Upload a certificate" }).click();
  const turnOn = dialog().getByRole("button", { name: "Turn on HTTPS" });
  await expect(turnOn).toBeDisabled();
  await choose("Identity certificate", made("nerdpoll.crt"));
  await expect(slot("Private key")).toContainText("Upload the private key that was made with this certificate too.");
  await expect(turnOn).toBeDisabled();
  await choose("Private key", made("ca.key"));
  await expect(slot("Private key")).toHaveClass(/bad/);
  await expect(slot("Private key")).toContainText("does not belong to");
  await expect(turnOn).toBeDisabled();
  await choose("Private key", made("nerdpoll.key"));
  await choose("CA certificate", made("ca.crt"));
  const preview = dialog().locator(".https-preview");
  await expect(preview.getByRole("heading", { name: "The files fit together" })).toBeVisible();
  await expect(preview).toContainText("RSA 4096");
  await expect(preview).toContainText("192.0.2.10");
  await expect(preview.getByRole("list", { name: "Chain of trust, from the top" }).getByRole("listitem")).toHaveText([/NerdPoll CA/, /nerdpoll\.example\.com/]);
  for (const name of ["Identity certificate", "Private key", "CA certificate"]) await expect(slot(name)).toHaveClass(/ok/);
  await turnOn.click();
  await expect(current.page.getByRole("heading", { name: "HTTPS is on" })).toBeVisible();
  await expect(dialog()).toContainText(`NerdPoll is now at ${HTTPS}/.`);
  await expect(dialog().getByRole("button", { name: "Open NerdPoll over HTTPS" })).toBeVisible();
});

test("G26 plain HTTP is refused, an open page and the old address move to HTTPS, and the card shows the certificate after signing in again", async ({ browser }) => {
  const refused = await fetch(`${HTTP}/api/devices`);
  expect(refused.status).toBe(403);
  expect((await refused.json()).code).toBe("https_required");
  const page = await fetch(`${HTTP}/devices?q=x`, { redirect: "manual" });
  expect([page.status, page.headers.get("location")]).toEqual([307, `${HTTPS}/devices?q=x`]);
  const ca = readFileSync(made("ca.crt"), "utf8");
  expect(await trusting(ca)).toBe(200);
  await expect(trusting(makeCertificate({ commonName: "Another CA", isCa: true }).cert)).rejects.toThrow();

  // A page that was open before: the application is in the browser, and its next request is refused.
  const old = await browser.newContext({ ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });
  const tab = await old.newPage();
  const app = await tab.request.get(`${HTTPS}/`);
  await tab.route(`${HTTP}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/api/")) return route.continue();
    return route.fulfill({ response: path === "/" ? app : await tab.request.get(`${HTTPS}${path}`) });
  });
  await tab.goto(`${HTTP}/`);
  await tab.waitForURL(`${HTTPS}/**`);
  await expect(tab.getByLabel("Username")).toBeVisible();
  await old.close();

  server.base = HTTPS;
  await signIn(browser, await server.nextCode());
  await expect(card()).toContainText("HTTPS is on");
  await expect(card()).toContainText(HTTPS);
  await expect(card().locator(".https-identity")).toContainText("nerdpoll.example.com");
  await expect(card().locator(".https-identity .pill-ok")).toContainText("days left");
  await expect(card().getByRole("list", { name: "Chain of trust, from the top" }).getByRole("listitem")).toHaveText([/NerdPoll CA/, /nerdpoll\.example\.com/]);
  const cookies = await current.context.cookies();
  expect(cookies.find((cookie) => cookie.name === "__Host-nerdpoll_session")).toMatchObject({ secure: true, httpOnly: true });
  const download = current.page.waitForEvent("download");
  await card().getByRole("link", { name: "Download CA certificate" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.crt$/);
  expect(new X509Certificate(readFileSync(await file.path())).fingerprint256).toBe(new X509Certificate(ca).fingerprint256);
  await current.page.setViewportSize({ width: 390, height: 844 });
  await fits(current.page);
  await current.page.setViewportSize({ width: 1280, height: 800 });
});

const root = makeCertificate({ commonName: "Example Root CA", isCa: true });
const identity = (options: Partial<CertificateOptions> = {}) => makeCertificate({ commonName: "nerdpoll.example.com", dnsNames: ["nerdpoll.example.com"], ipAddresses: ["127.0.0.1"], issuer: root, ...options });

test("G27 a PFX file asks for its password; replacing signs nobody out; the dashboard warns before the certificate expires", async () => {
  const { page } = current;
  const soon = identity({ notAfter: new Date(Date.now() + 10.5 * 86_400_000) });
  await card().getByRole("button", { name: "Replace certificate" }).click();
  await choose("Identity certificate", upload("nerdpoll.pfx", makePfx({ identity: soon, also: [root], password: "placeholder" })));
  const password = dialog().getByLabel("Password of the file");
  await password.fill("wrong");
  await expect(dialog().locator(".https-password")).toContainText("does not open");
  const replace = dialog().getByRole("button", { name: "Replace certificate" });
  await expect(replace).toBeDisabled();
  await password.fill("placeholder");
  await expect(dialog().getByRole("heading", { name: "The files fit together" })).toBeVisible();
  await replace.click();
  await expect(card().locator(".banner-ok")).toHaveText("The new certificate is in use. Nobody was signed out.");
  await expect(card().locator(".https-identity .pill-warn")).toContainText("10 days left");
  await page.goto("/dashboard");
  await expect(page.locator("h1")).toHaveText("Hello, admin");
  const notice = page.getByRole("status").filter({ hasText: "The HTTPS certificate expires in 10 days" });
  await notice.getByRole("link", { name: "Replace certificate" }).click();
  await page.waitForURL("**/settings#https");

  const later = identity();
  await card().getByRole("button", { name: "Replace certificate" }).click();
  await choose("Identity certificate", upload("nerdpoll.crt", later.cert));
  await choose("Private key", upload("nerdpoll.key", later.key));
  // Example Root CA came with the last one, so NerdPoll has it.
  await expect(dialog().getByRole("heading", { name: "The files fit together" })).toBeVisible();
  await replace.click();
  await expect(card().locator(".banner-ok")).toBeVisible();
  await page.goto("/dashboard");
  await expect(page.locator("h1")).toHaveText("Hello, admin");
  await page.waitForLoadState("networkidle");
  await expect(notice).toHaveCount(0);
  await page.goto("/settings");
});

test("G28 a certificate that browsers turn down says why, and wants a confirmation", async () => {
  const small = identity({ key: { type: "rsa", bits: 1024 } });
  await card().getByRole("button", { name: "Replace certificate" }).click();
  await choose("Identity certificate", upload("small.crt", small.cert));
  await choose("Private key", upload("small.key", small.key));
  await expect(dialog().getByRole("heading", { name: "It works, but browsers turn it down" })).toBeVisible();
  await expect(dialog().locator(".https-preview")).toContainText("1024");
  const replace = dialog().getByRole("button", { name: "Replace certificate" });
  await expect(replace).toBeDisabled();
  await dialog().getByLabel(/^Use it anyway/).check();
  await expect(replace).toBeEnabled();
  await dialog().getByRole("button", { name: "Cancel" }).click();
});

test("G29 a CA certificate can be trusted and removed; a server's certificate and the CA in use cannot", async () => {
  const other = makeCertificate({ commonName: "Lab CA", isCa: true });
  await card().getByRole("button", { name: "Add CA certificate" }).click();
  await choose("CA certificate", upload("server.crt", identity().cert));
  await dialog().getByRole("button", { name: "Trust it" }).click();
  await expect(slot("CA certificate")).toHaveClass(/bad/);
  await expect(slot("CA certificate").locator(".https-slot-note")).toContainText("CA");
  await dialog().getByRole("button", { name: "Remove server.crt" }).click();
  await choose("CA certificate", upload("lab-ca.crt", other.cert));
  await dialog().getByRole("button", { name: "Trust it" }).click();
  await expect(card().locator(".banner-ok")).toHaveText("NerdPoll now trusts Lab CA.");
  const row = (name: string) => card().locator(".https-authorities > li", { hasText: name });
  await expect(row("Example Root CA")).toContainText("Signed NerdPoll's certificate");
  await expect(row("Example Root CA").getByRole("button", { name: "Remove" })).toHaveCount(0);
  await row("Lab CA").getByRole("button", { name: "Remove" }).click();
  expect(await answer()).toContain("Stop trusting Lab CA?");
  await expect(card().locator(".banner-ok")).toHaveText("NerdPoll no longer trusts Lab CA.");
  await expect(row("Lab CA")).toHaveCount(0);
});

test("G30 HTTPS turns off and on again with the stored certificate; NERDPOLL_HTTPS=off is the way back in, and the certificate can be deleted", async ({ browser }) => {
  await card().getByRole("button", { name: "Turn off HTTPS" }).click();
  expect(await answer()).toContain("Turn off HTTPS?");
  await expect(current.page.getByRole("heading", { name: "HTTPS is off" })).toBeVisible();
  await expect(dialog()).toContainText(`NerdPoll is now at ${HTTP}/.`);
  expect((await fetch(`${HTTP}/api/health`)).status).toBe(200);
  server.base = HTTP;
  await signIn(browser, server.recoveryCodes.pop()!);
  await expect(card()).toContainText("The stored certificate");
  await card().getByRole("button", { name: "Turn on HTTPS" }).click();
  expect(await answer()).toContain("Turn on HTTPS with the stored certificate nerdpoll.example.com?");
  await expect(current.page.getByRole("heading", { name: "HTTPS is on" })).toBeVisible();
  expect(await trusting(root.cert)).toBe(200);

  await server.stop();
  server.base = HTTPS;
  await server.start();
  expect(await trusting(root.cert)).toBe(200);
  await server.stop();

  const rescued = new OwnServer(server.dataDir, { port: HTTPS_PORT, env: { NERDPOLL_HTTPS: "off" } });
  rescued.inherit(server);
  await rescued.start();
  try {
    await current.context.close();
    current = await rescued.signIn(browser, server.recoveryCodes.pop()!);
    await current.page.goto("/settings");
    await expect(card().locator(".banner-warn")).toContainText("NERDPOLL_HTTPS=off keeps NerdPoll on plain HTTP");
    await card().getByRole("button", { name: "Turn off HTTPS" }).click();
    expect(await answer()).toContain("Turn off HTTPS?");
    await expect(card().locator(".banner-ok")).toHaveText("HTTPS is turned off.");
    await card().getByRole("button", { name: "Delete certificate" }).click();
    expect(await answer()).toContain("Delete the certificate nerdpoll.example.com and its private key");
    await expect(card().locator(".banner-ok")).toHaveText("Deleted the certificate and its private key.");
    await expect(card().locator(".https-identity")).toHaveCount(0);
  } finally {
    await rescued.stop();
  }
});

test("G33 NerdPoll generates its own certificate: one dialog turns HTTPS on, Chromium opens it after the warning, and it renews", async ({ browser, playwright }) => {
  server.base = HTTP;
  await server.start();
  await signIn(browser, await server.nextCode());
  await card().getByRole("button", { name: "Generate my own certificate" }).click();
  const names = dialog().getByLabel("Names and addresses people open NerdPoll at");
  await expect(names).toHaveValue(/^127\.0\.0\.1, .*localhost/);
  await expect(dialog().getByRole("combobox")).toHaveValue("rsa-4096");
  const make = dialog().getByRole("button", { name: "Generate and turn on HTTPS" });
  await names.fill('nerdpoll.example.com, bad"name');
  await expect(dialog().getByRole("alert")).toHaveText('Not a host name or an address: bad"name');
  await expect(make).toBeDisabled();
  await names.fill("nerdpoll.example.com, 192.0.2.10");
  await expect(dialog().getByRole("status")).toContainText("You opened NerdPoll at 127.0.0.1, which is not in the list.");
  await names.fill("nerdpoll.example.com, 192.0.2.10, localhost, 127.0.0.1");
  await expect(dialog()).toContainText("Browsers warn the first time");
  await current.page.setViewportSize({ width: 390, height: 844 });
  await fitsIn(dialog());
  await current.page.setViewportSize({ width: 1280, height: 800 });
  await make.click();
  await expect(current.page.getByRole("heading", { name: "HTTPS is on" })).toBeVisible({ timeout: 60_000 });
  await expect(dialog()).toContainText("The browser warns first, because NerdPoll signed its certificate itself.");
  await dialog().getByRole("button", { name: "About the warning" }).click();
  await expect(dialog().getByRole("heading", { name: "Accept the warning once" })).toBeVisible();
  await dialog().getByRole("button", { name: "Done" }).click();

  // The lab's browser takes any certificate. This one asks, as a visitor's does. Its headless shell has no warning page, so the full browser is used.
  const strict = await playwright.chromium.launch({ channel: "chromium" });
  try {
    const visitor = await strict.newPage({ ignoreHTTPSErrors: false });
    await expect(visitor.goto(HTTPS)).rejects.toThrow("ERR_CERT_AUTHORITY_INVALID");
    await visitor.locator("#details-button").click();
    await visitor.locator("#proceed-link").click();
    await expect(visitor.getByLabel("Username")).toBeVisible();
  } finally {
    await strict.close();
  }

  server.base = HTTPS;
  await signIn(browser, server.recoveryCodes.pop()!);
  const facts = card().locator(".https-identity");
  await expect(facts).toContainText("RSA 4096");
  await expect(facts).toContainText("192.0.2.10");
  await expect(facts).toContainText("NerdPoll made and signed it itself");
  const download = async () => {
    const file = current.page.waitForEvent("download");
    await card().getByRole("link", { name: "Download certificate" }).click();
    expect((await file).suggestedFilename()).toBe("nerdpoll.example.com.crt");
    return readFileSync(await (await file).path(), "utf8");
  };
  const old = await download();
  expect(await trusting(old)).toBe(200);
  await card().getByRole("button", { name: "How to trust it" }).click();
  await dialog().getByRole("tab", { name: "macOS" }).click();
  await expect(dialog().getByLabel("Commands: Trust it on this Mac", { exact: true })).toContainText("~/Downloads/nerdpoll.example.com.crt");
  await current.page.setViewportSize({ width: 390, height: 844 });
  await fitsIn(dialog());
  await dialog().getByRole("button", { name: "Done" }).click();
  await fits(current.page);
  await current.page.setViewportSize({ width: 1280, height: 800 });

  await card().getByRole("button", { name: "Renew", exact: true }).click();
  expect(await answer()).toContain("Make a new certificate for the same names, with the same kind of key?");
  await expect(card().locator(".banner-ok")).toContainText("Renewed. The new certificate is good until", { timeout: 60_000 });
  const renewed = await download();
  expect(new X509Certificate(renewed).subjectAltName).toBe(new X509Certificate(old).subjectAltName);
  expect(await trusting(renewed)).toBe(200);
  await expect(trusting(old)).rejects.toThrow();
  const auto = card().getByLabel(/^Renew automatically/);
  await expect(auto).not.toBeChecked();
  await auto.click();
  await expect(card().locator(".banner-ok")).toHaveText("NerdPoll renews this certificate by itself.");
  await current.page.reload();
  await expect(auto).toBeChecked();
});

test("G34 the dashboard warns from 60 days before the expiry; dismissed, it stays away until the next daily look, and a new certificate ends it", async () => {
  const { page } = current;
  const soon = identity({ notAfter: new Date(Date.now() + 40.5 * 86_400_000) });
  await card().getByRole("button", { name: "Replace certificate" }).click();
  await choose("Identity certificate", upload("nerdpoll.crt", soon.cert));
  await choose("Private key", upload("nerdpoll.key", soon.key));
  await choose("CA certificate", upload("ca.crt", root.cert));
  await dialog().getByRole("button", { name: "Replace certificate" }).click();
  await expect(card().locator(".banner-ok")).toHaveText("The new certificate is in use. Nobody was signed out.");
  const toast = () => current.page.locator(".toast");
  await page.goto("/dashboard");
  await expect(toast()).toContainText("The HTTPS certificate expires in 40 days");
  await expect(page.getByRole("status").filter({ has: toast() })).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await fits(page);
  const box = (await toast().boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1280, height: 800 });
  // Only the dashboard has it.
  await page.goto("/devices");
  await expect(page.locator("h1")).toHaveText("Devices");
  await expect(toast()).toHaveCount(0);

  await page.goto("/dashboard");
  const asked = () => page.waitForResponse((response) => response.url().endsWith("/api/https/expiry"));
  const first = await (await asked()).json();
  await toast().getByRole("button", { name: "Dismiss" }).click();
  await expect(toast()).toHaveCount(0);
  for (let load = 0; load < 2; load++) {
    const [response] = await Promise.all([asked(), page.reload()]);
    // The same look at the expiry: a page load makes no new one.
    expect(await response.json()).toEqual(first);
    await expect(page.locator("h1")).toHaveText("Hello, admin");
    await expect(toast()).toHaveCount(0);
  }

  // A day later. NerdPoll looks again by itself, two seconds after it starts.
  await server.stop();
  const watching = new OwnServer(server.dataDir, { port: HTTPS_PORT, env: { NERDPOLL_SCHEDULER: "on" } });
  watching.inherit(server);
  watching.base = HTTPS;
  const db = new DatabaseSync(join(server.dataDir, "nerdpoll.db"));
  db.prepare("UPDATE https_identity SET checked_at = ?").run(new Date(Date.now() - 25 * 3_600_000).toISOString());
  db.close();
  await watching.start();
  try {
    await expect(async () => {
      await page.reload();
      await expect(toast()).toContainText("expires in 40 days", { timeout: 1_500 });
    }).toPass({ timeout: 20_000 });

    await toast().getByRole("link", { name: "Replace certificate" }).click();
    await page.waitForURL("**/settings#https");
    await card().getByRole("button", { name: "Generate my own certificate" }).click();
    await dialog().getByRole("combobox").selectOption("ec-256");
    await dialog().getByRole("button", { name: "Generate certificate" }).click();
    await expect(card().locator(".banner-ok")).toHaveText("The new certificate is in use. Nobody was signed out.");
    await Promise.all([asked(), page.goto("/dashboard")]);
    await expect(page.locator("h1")).toHaveText("Hello, admin");
    await expect(toast()).toHaveCount(0);
  } finally {
    await watching.stop();
  }
});
