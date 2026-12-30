// A certificate signing request (#278), on a NerdPoll of its own: turning HTTPS on moves the whole port. The CA is
// OpenSSL, run on the downloaded request as a company's administrator would.
import { spawnSync } from "node:child_process";
import { createPublicKey, X509Certificate } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import { makeCertificate } from "../../server/test/certs.js";
import { expect, openSettings, test, type Watch } from "./lab.js";
import { OwnServer } from "./ownServer.js";
import { HTTPS_PORT } from "./ports.js";

test.describe.configure({ mode: "serial" });
test.setTimeout(150_000);

const HTTP = `http://127.0.0.1:${HTTPS_PORT}`;
const HTTPS = `https://127.0.0.1:${HTTPS_PORT}`;
const server = new OwnServer(undefined, { port: HTTPS_PORT });
const home = mkdtempSync(join(tmpdir(), "nerdpoll-ca-"));
const file = (name: string) => join(home, name);
let current: { context: BrowserContext; page: Page; watched: Watch };

const card = () => current.page.locator("#https");
const dialog = () => current.page.locator(".modal").last();
const panel = () => card().getByRole("region", { name: /^Signing request/ });
const slot = (name: string) => dialog().getByRole("group", { name });
const choose = (name: string, path: string) => dialog().locator(`input[type="file"][aria-label="${name}"]`).setInputFiles(path);
const create = () => card().getByRole("button", { name: "Create a signing request" });

function openssl(...args: string[]): string {
  const run = spawnSync("openssl", args, { cwd: home, encoding: "utf8" });
  expect(run.status, run.stderr).toBe(0);
  return `${run.stdout}${run.stderr}`;
}

/** On a phone and in both themes: nothing is cut off at the side, of the page or of the dialog that is open. */
async function fitsPhone() {
  const { page } = current;
  await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of ["dark", "light"]) {
    await page.evaluate((name) => (document.documentElement.dataset.theme = name), theme);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    if (await page.locator(".modal").count()) expect(await dialog().evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

test.beforeAll(async ({ browser, playwright }) => {
  await server.start();
  await server.firstRun(playwright);
  current = await server.signIn(browser, await server.nextCode());
  await openSettings(current.page);
  await expect(create()).toBeVisible();
});
test.afterEach(() => {
  expect(current.watched.problems, "problems seen in the browser").toEqual([]);
});
test.afterAll(async () => {
  await current?.context.close();
  await server.remove();
  rmSync(home, { recursive: true, force: true });
});

test("G38 NerdPoll makes a signing request: the dialog says what a public CA does not sign, the request can be copied, downloaded, and discarded, and the key never shows", async () => {
  const { page, context } = current;
  // From the upload dialog and from the guide, for who has no certificate yet.
  await card().getByRole("button", { name: "Upload a certificate" }).click();
  await dialog().getByRole("button", { name: "Create a signing request" }).click();
  await expect(dialog().getByRole("heading", { name: "Create a signing request" })).toBeVisible();
  await dialog().getByRole("button", { name: "Cancel" }).click();
  await card().getByRole("button", { name: "How to make a certificate" }).click();
  await dialog().getByRole("button", { name: "Create a signing request" }).click();

  const names = dialog().getByLabel("Names and addresses people open NerdPoll at");
  await expect(names).toHaveValue(/^127\.0\.0\.1, .*localhost/);
  await names.fill("nerdpoll.example.com, 198.51.100.10, poller, 192.168.1.10");
  await expect(dialog().locator(".banner-warn")).toContainText("A public CA does not sign private addresses or internal names: poller, 192.168.1.10.");
  await dialog().getByRole("button", { name: "Leave them out" }).click();
  await expect(names).toHaveValue("nerdpoll.example.com, 198.51.100.10");
  await expect(dialog().locator(".banner-warn")).toHaveCount(0);
  const make = dialog().getByRole("button", { name: "Create signing request" });
  await names.fill('nerdpoll.example.com, bad"name');
  await expect(dialog().getByRole("alert")).toHaveText('Not a host name or an address: bad"name');
  await expect(make).toBeDisabled();
  await names.fill("nerdpoll.example.com, 198.51.100.10, 127.0.0.1");
  await expect(dialog().getByRole("combobox")).toHaveValue("rsa-4096");
  await dialog().getByRole("combobox").selectOption("ec-256");
  await dialog().getByLabel("Organization", { exact: true }).fill("Example Networks");
  await dialog().getByLabel("Country, two letters").fill("u");
  await fitsPhone();
  await make.click();
  await expect(dialog().getByRole("alert")).toContainText("two letters");
  await dialog().getByLabel("Country, two letters").fill("us");
  await make.click();

  await expect(card().locator(".banner-ok")).toHaveText("The signing request is ready. Send it to your CA.");
  await expect(card()).toContainText("Plain HTTP");
  await expect(create()).toHaveCount(0);
  await expect(panel()).toContainText("EC P-256");
  await expect(panel()).toContainText("Example Networks, US");
  await expect(panel().locator(".https-names li")).toHaveText(["nerdpoll.example.com", "198.51.100.10", "127.0.0.1"]);
  await fitsPhone();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: HTTP });
  await panel().getByRole("button", { name: "Copy the signing request" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/^-----BEGIN CERTIFICATE REQUEST-----/);
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  const download = page.waitForEvent("download");
  await panel().getByRole("link", { name: "Download the signing request" }).click();
  expect((await download).suggestedFilename()).toBe("nerdpoll.example.com.csr");
  copyFileSync(await (await download).path(), file("nerdpoll.csr"));
  expect(readFileSync(file("nerdpoll.csr"), "utf8")).toBe(copied);
  expect(await page.content()).not.toContain("PRIVATE KEY");

  // OpenSSL takes it.
  const text = openssl("req", "-in", "nerdpoll.csr", "-noout", "-verify", "-text");
  expect(text).toMatch(/verify OK/i);
  expect(text).toContain("DNS:nerdpoll.example.com, IP Address:198.51.100.10, IP Address:127.0.0.1");
  expect(text).toMatch(/Subject: C ?= ?US, O ?= ?Example Networks, CN ?= ?nerdpoll\.example\.com/);

  // It is there after a restart, and the guide no longer offers another.
  await server.stop();
  await server.start();
  await openSettings(page);
  await expect(panel().getByLabel("The signing request", { exact: true })).toHaveText(copied.trim());
  await card().getByRole("button", { name: "How to make a certificate" }).click();
  await expect(dialog().getByRole("button", { name: "Create a signing request" })).toHaveCount(0);
  await dialog().getByRole("button", { name: "Done" }).click();

  await panel().getByRole("button", { name: "Discard" }).click();
  await expect(page.locator(".confirm-question")).toContainText("can then no longer be used");
  await dialog().getByRole("button", { name: "Discard" }).click();
  await expect(card().locator(".banner-ok")).toHaveText("Discarded the signing request and its private key.");
  await expect(panel()).toHaveCount(0);
  await expect(create()).toBeVisible();
});

test("G39 the signed certificate turns HTTPS on without a key: one that belongs to another key is refused and the request waits, and a name the CA left out is a warning", async ({ browser }) => {
  const { page } = current;
  // By keyboard alone.
  await create().focus();
  await page.keyboard.press("Enter");
  const names = dialog().getByLabel("Names and addresses people open NerdPoll at");
  await names.fill("nerdpoll.example.com, poller.example.com, 127.0.0.1");
  await names.press("Tab");
  await expect(dialog().getByRole("button", { name: "Leave them out" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog().getByRole("combobox")).toBeFocused();
  await dialog().getByRole("combobox").selectOption("rsa-2048");
  await dialog().getByLabel("Organization", { exact: true }).press("Enter");
  await expect(panel()).toBeVisible();
  const download = page.waitForEvent("download");
  await panel().getByRole("link", { name: "Download the signing request" }).click();
  copyFileSync(await (await download).path(), file("nerdpoll.csr"));

  const ca = makeCertificate({ commonName: "Example Company CA", isCa: true });
  const other = makeCertificate({ commonName: "nerdpoll.example.com", dnsNames: ["nerdpoll.example.com"], ipAddresses: ["127.0.0.1"], issuer: ca });
  writeFileSync(file("ca.crt"), ca.cert);
  writeFileSync(file("ca.key"), ca.key);
  writeFileSync(file("other.crt"), other.cert);
  // This CA gives fewer names than it was asked for.
  writeFileSync(file("ca.cnf"), "extendedKeyUsage = serverAuth\nsubjectAltName = DNS:nerdpoll.example.com,IP:127.0.0.1\n");
  openssl("x509", "-req", "-in", "nerdpoll.csr", "-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-days", "365", "-sha256", "-extfile", "ca.cnf", "-out", "nerdpoll.crt");

  // The dialog for a certificate with a key of its own leads here too.
  await card().getByRole("button", { name: "Upload a certificate" }).click();
  await dialog().getByRole("button", { name: "Upload the signed certificate" }).click();
  await expect(slot("Private key")).toHaveCount(0);
  const turnOn = dialog().getByRole("button", { name: "Turn on HTTPS" });
  await choose("Identity certificate", file("other.crt"));
  await expect(slot("Identity certificate")).toHaveClass(/bad/);
  await expect(slot("Identity certificate")).toContainText("belongs to another key, not to the one of your signing request");
  await expect(turnOn).toBeDisabled();
  await fitsPhone();
  await dialog().getByRole("button", { name: "Cancel" }).click();
  await expect(panel()).toBeVisible();

  await panel().getByRole("button", { name: "Upload the signed certificate" }).click();
  await choose("Identity certificate", file("nerdpoll.crt"));
  await expect(slot("CA certificate")).toBeVisible();
  await choose("CA certificate", file("ca.crt"));
  await expect(dialog().getByRole("heading", { name: "The files fit together" })).toBeVisible();
  await expect(dialog().getByRole("list", { name: "Worth knowing" })).toContainText("Your CA left out names that the request asked for: poller.example.com.");
  await fitsPhone();
  await turnOn.click();
  await expect(page.getByRole("heading", { name: "HTTPS is on" })).toBeVisible();

  // It serves with the key that was made for the request.
  const served = await new Promise<X509Certificate>((resolve, reject) => {
    const send = httpsRequest(`${HTTPS}/api/health`, { ca: ca.cert, agent: false }, (answer) => {
      const { raw } = (answer.socket as unknown as { getPeerCertificate(): { raw: Buffer } }).getPeerCertificate();
      answer.resume();
      resolve(new X509Certificate(raw));
    });
    send.on("error", reject);
    send.end();
  });
  expect(served.publicKey.equals(createPublicKey(openssl("req", "-in", "nerdpoll.csr", "-noout", "-pubkey")))).toBe(true);

  server.base = HTTPS;
  await current.context.close();
  current = await server.signIn(browser, server.recoveryCodes.pop()!);
  await openSettings(current.page);
  await expect(card().locator(".https-identity")).toContainText("Example Company CA");
  await expect(panel()).toHaveCount(0);
  // The next one starts with the names of the certificate in use.
  await create().click();
  await expect(dialog().getByLabel("Names and addresses people open NerdPoll at")).toHaveValue("nerdpoll.example.com, 127.0.0.1");
  await dialog().getByRole("button", { name: "Cancel" }).click();
});
