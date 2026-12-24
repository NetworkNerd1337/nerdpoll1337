// gNMI (#155), through the lab's fake gNMI devices (server/test/gnmiLab.ts): 198.51.100.231:9339 over TLS with a
// certificate from a CA the lab makes at start, and 198.51.100.232:57400 in plain text. Nothing leaves the machine.
import { api, expect, NERDGRAM_URL, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

const USER = "lab-gnmi";
const PASSWORD = "placeholder-lab-gnmi";

/** Form controls in the open dialog that no label names. */
async function unlabeled(page: import("@playwright/test").Page): Promise<string[]> {
  return page.locator(".modal").evaluate((modal) =>
    [...modal.querySelectorAll<HTMLInputElement>("input:not([type=hidden]), select, textarea")]
      .filter((element) => !(element.labels && element.labels.length > 0) && !element.getAttribute("aria-label"))
      .map((element) => element.outerHTML.slice(0, 80)),
  );
}

async function pem(path: string): Promise<string> {
  const response = await fetch(`${NERDGRAM_URL}${path}`);
  expect(response.status).toBe(200);
  return response.text();
}

test("K66 Add gNMI checks the device's certificate against the lab's CA, tests by reading Capabilities, and asks plainly before plain text", async ({ page }) => {
  const ca = await pem("/lab/gnmi/ca");
  const otherCa = await pem("/lab/gnmi/other-ca");
  await page.goto("/credentials");
  await page.getByRole("button", { name: "Add gNMI" }).click();
  const modal = page.locator(".modal");
  await expect(modal.locator(".modal-head")).toContainText("Add gNMI credential");
  expect(await unlabeled(page)).toEqual([]);
  for (const label of ["gNMI user name", "Password", "CA certificate", "TLS name", "Client certificate", "Client key", "Key passphrase"]) {
    await expect(modal.getByLabel(new RegExp(`^${label}`))).toBeVisible();
  }
  await modal.getByLabel("Name", { exact: true }).fill("Lab gNMI");
  await modal.getByLabel("gNMI user name").fill(USER);
  await modal.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await modal.getByLabel("CA certificate").fill("not a certificate");
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal.locator(".banner-error")).toContainText("The CA certificate must be one or more PEM certificates");
  await modal.getByLabel("CA certificate").fill(ca);
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".banner-ok")).toHaveText("Saved Lab gNMI.");
  const row = page.locator("tr", { hasText: "Lab gNMI" });
  await expect(row.locator(".pill")).toHaveText("gNMI");
  await expect(row).toContainText(`user ${USER} · TLS, own CA`);
  await expect(page.locator("body")).not.toContainText(PASSWORD);
  const listed = (await api(page.request).get("/credentials")).body.items.find((item: { name: string }) => item.name === "Lab gNMI");
  expect(listed).toMatchObject({ kind: "gnmi", username: USER, gnmi: { plaintext: false, tlsServerName: "" }, has: { secret: true, privateKey: false } });
  expect(JSON.stringify(listed)).not.toContain(PASSWORD);

  // Run test reads Capabilities, and only that.
  await row.getByRole("button", { name: "Test" }).click();
  await expect(modal).toContainText("It reads nothing else and changes nothing.");
  expect(await unlabeled(page)).toEqual([]);
  await modal.getByLabel("Device address or host name").fill("198.51.100.231");
  await expect(modal.getByLabel("gNMI port")).toHaveValue("9339");
  await modal.getByRole("button", { name: "Run test" }).click();
  await expect(modal.locator(".banner").first()).toHaveText("gNMI answered: version 0.10.0, 6 models (5 OpenConfig).");
  await expect(modal.locator("dl")).toContainText("TLS, the certificate checked against the credential's CA");
  await expect(modal.locator("dl")).toContainText("openconfig-interfaces 3.7.1");
  await modal.getByLabel("gNMI port").fill("57400");
  await modal.getByRole("button", { name: "Run test" }).click();
  await expect(modal.locator(".banner").first()).toContainText("Nothing answers gNMI at 198.51.100.231:57400: the connection was refused.");
  await modal.locator(".form-actions").getByRole("button", { name: "Close" }).click();

  // A CA that did not sign the device's certificate: the handshake fails, and says so.
  await row.getByRole("button", { name: "Edit" }).click();
  await expect(modal.getByLabel("Password", { exact: true })).toHaveAttribute("placeholder", "Stored. Leave empty to keep it.");
  await modal.getByLabel("CA certificate").fill(otherCa);
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal).toHaveCount(0);
  await row.getByRole("button", { name: "Test" }).click();
  await modal.getByLabel("Device address or host name").fill("198.51.100.231");
  await modal.getByRole("button", { name: "Run test" }).click();
  await expect(modal.locator(".banner").first()).toContainText("The TLS handshake with 198.51.100.231:9339 failed:");
  await expect(modal.locator(".banner").first()).toContainText("Check the CA certificate and the TLS name on the credential");
  await modal.locator(".form-actions").getByRole("button", { name: "Close" }).click();

  // Plain text: asked for in so many words, with a warning, and without the certificate fields.
  await page.getByRole("button", { name: "Add gNMI" }).click();
  await modal.getByLabel("Name", { exact: true }).fill("Lab gNMI plain");
  await modal.getByLabel("gNMI user name").fill(USER);
  await modal.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await modal.getByLabel("Connect without TLS (plain text)").check();
  await expect(modal.locator(".banner-warn")).toContainText("cross the network unencrypted");
  await expect(modal.getByLabel("CA certificate")).toHaveCount(0);
  await expect(modal.getByLabel("Client key")).toHaveCount(0);
  expect(await unlabeled(page)).toEqual([]);
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal).toHaveCount(0);
  const plain = page.locator("tr", { hasText: "Lab gNMI plain" });
  await expect(plain).toContainText(`user ${USER} · plain text, no TLS`);
  await plain.getByRole("button", { name: "Test" }).click();
  await modal.getByLabel("Device address or host name").fill("198.51.100.232");
  await modal.getByLabel("gNMI port").fill("57400");
  await modal.getByRole("button", { name: "Run test" }).click();
  await expect(modal.locator(".banner").first()).toHaveText("gNMI answered: version 0.10.0, 6 models (5 OpenConfig).");
  await expect(modal.locator("dl")).toContainText("Plain text, without TLS");
  await modal.locator(".form-actions").getByRole("button", { name: "Close" }).click();
});
