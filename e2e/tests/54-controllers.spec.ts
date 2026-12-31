// UniFi and Meraki (#305, #306), read through the lab's fake console and dashboard: two sites that share their addresses,
// one the key may not read, a switch NerdPoll also polls itself, and a warm spare pair. Nothing leaves the machine. This
// file adds its own networks, and deletes them and their devices at the end.
import type { Page } from "@playwright/test";
import { addCredential, api, ensureNetwork, ensureV2c, expect, scan, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

// The lab's placeholders (server/test/fakeControllers.ts). Not real keys.
const UNIFI_KEY = "placeholder-unifi-api-key-0001";
const MERAKI_KEY = "placeholder-meraki-api-key-0001";

const networks: Record<string, number> = {};

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  networks.snmp = await ensureNetwork(client, "UniFi SNMP", { targets: "203.0.113.177", snmpCredentialIds: [await ensureV2c(client)] });
  expect(await scan(client, networks.snmp)).toMatchObject({ status: "completed", devicesFound: 1 });
  await context.close();
});

test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  for (const id of Object.values(networks)) {
    for (const device of (await client.get(`/devices?networkId=${id}&pageSize=200`)).body.items) expect((await client.del(`/devices/${device.id}`)).status).toBeLessThan(300);
    expect((await client.del(`/networks/${id}`)).status).toBeLessThan(300);
  }
  for (const item of (await client.get("/credentials")).body.items) if (["unifi", "meraki"].includes(item.kind)) expect((await client.del(`/credentials/${item.id}`)).status).toBeLessThan(300);
  await context.close();
});

/** Form controls in the open dialog that no label names. */
const unlabeled = (page: Page): Promise<string[]> =>
  page.locator(".modal").evaluate((modal) =>
    [...modal.querySelectorAll<HTMLInputElement>("input:not([type=hidden]), select, textarea")]
      .filter((element) => !(element.labels && element.labels.length > 0) && !element.getAttribute("aria-label"))
      .map((element) => element.outerHTML.slice(0, 80)),
  );
const card = (page: Page, heading: RegExp) => page.locator("section", { has: page.getByRole("heading", { name: heading }) });
const port = (page: Page, name: string) => card(page, /^Interfaces/).getByRole("row").filter({ has: page.getByRole("cell", { name, exact: true }) });

async function open(page: Page, networkId: number, name: string) {
  await page.goto(`/devices?networkId=${networkId}`);
  await page.getByRole("link", { name, exact: true }).click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
}
const networkNamed = async (client: Api, name: string) => (await client.get("/networks")).body.items.find((item: { name: string }) => item.name === name);

test("D46 Add UniFi and Add Meraki take an API key that is never shown again, ask for it again when the address changes, and Run test lists what the key can read", async ({ page }) => {
  await page.goto("/credentials?size=100");
  await addCredential(page, "Add UniFi");
  const modal = page.locator(".modal");
  expect(await unlabeled(page)).toEqual([]);
  await modal.getByLabel("Name", { exact: true }).fill("Lab UniFi");
  await modal.getByLabel("Console address").fill("http://unifi.example.com");
  await modal.getByLabel("API key").fill(UNIFI_KEY);
  await modal.getByRole("button", { name: "Save credential" }).click();
  await expect(modal.locator(".banner-error")).toContainText("https://");
  await modal.getByLabel("Console address").fill("https://unifi.example.com");
  await modal.getByRole("button", { name: "Save credential" }).click();
  await expect(modal).toHaveCount(0);
  const row = page.locator("tr", { hasText: "Lab UniFi" });
  await expect(row.locator(".pill").first()).toHaveText("UniFi");
  await expect(row).toContainText("unifi.example.com · API key stored");
  expect(JSON.stringify((await api(page.request).get("/credentials")).body)).not.toContain(UNIFI_KEY);

  await row.getByRole("button", { name: "Edit" }).click();
  await expect(modal.getByLabel("API key")).toHaveAttribute("placeholder", "Stored. Leave empty to keep it.");
  await modal.getByLabel("Console address").fill("https://elsewhere.example.com");
  await expect(modal).toContainText("Enter the API key again: NerdPoll sends a stored one only to the address it was saved for.");
  await modal.getByRole("button", { name: "Save credential" }).click();
  await expect(modal.locator(".banner-error")).toContainText("Enter the API key again");
  await page.keyboard.press("Escape");

  await row.getByRole("button", { name: "Test" }).click();
  await expect(modal.getByLabel("Device address or host name")).toHaveCount(0);
  await modal.getByRole("button", { name: "Run test" }).click();
  await expect(modal.locator(".banner").first()).toHaveText("Signed in to UniFi at unifi.example.com. The key can read 3 sites: Campus, Branch 12, Warehouse.");
  await modal.locator(".form-actions").getByRole("button", { name: "Close" }).click();

  await addCredential(page, "Add Meraki");
  expect(await unlabeled(page)).toEqual([]);
  await modal.getByLabel("Name", { exact: true }).fill("Lab Meraki");
  await expect(modal.getByLabel("Region").locator("option")).toHaveCount(5);
  await modal.getByLabel("API key").fill(MERAKI_KEY);
  await modal.getByRole("button", { name: "Save credential" }).click();
  await expect(modal).toHaveCount(0);
  await page.locator("tr", { hasText: "Lab Meraki" }).getByRole("button", { name: "Test" }).click();
  await modal.getByRole("button", { name: "Run test" }).click();
  await expect(modal.locator(".banner").first()).toHaveText("Signed in to Meraki at api.meraki.com. The key can read 2 organizations: Example Retail, Example Labs.");
});

test("D47 a UniFi network asks for a UniFi credential and optional sites instead of targets and SNMP", async ({ page }) => {
  await page.goto("/networks?size=100");
  await page.getByRole("button", { name: "Add network" }).click();
  const modal = page.locator(".modal");
  await modal.getByLabel("Name", { exact: true }).fill("UniFi lab");
  await modal.getByLabel("Kind").selectOption({ label: "UniFi console" });
  await expect(modal.getByLabel("Targets")).toHaveCount(0);
  await expect(modal.locator("legend", { hasText: "SNMP" })).toHaveCount(0);
  await expect(modal.getByText("Include EC2 instances")).toHaveCount(0);
  expect(await unlabeled(page)).toEqual([]);
  await expect(modal.getByLabel("UniFi credential").locator("option")).toHaveText(["Choose…", "Lab UniFi"]);
  await modal.getByLabel("UniFi credential").selectOption({ label: "Lab UniFi" });
  await modal.getByLabel(/^Collect endpoints/).check();
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal).toHaveCount(0);
  const row = page.locator("tr", { hasText: "UniFi lab" });
  await expect(row.locator(".pill", { hasText: "UniFi" })).toBeVisible();
  await expect(row).toContainText("Every site");
  const network = await networkNamed(api(page.request), "UniFi lab");
  expect(network).toMatchObject({ kind: "unifi", cloudScope: "", collectEndpoints: true, targets: "" });
  networks.unifi = network.id;
});

test("D48 a UniFi scan stores each site's devices with their links and hosts, says which site it could not read, and links to a switch NerdPoll polls itself", async ({ page }) => {
  await page.goto("/networks?size=100");
  await page.locator("tr", { hasText: "UniFi lab" }).getByRole("button", { name: "Scan now" }).click();
  await page.waitForURL(/\/scans\/\d+$/);
  const log = page.locator("pre");
  await expect(log).toContainText("Done: 2 sites of 3 read, 6 devices", { timeout: 30_000 });
  await expect(log).toContainText("Warehouse: could not be read: unifi.example.com does not let the API key read this (HTTP 403). NerdPoll keeps what it found there before.");
  await expect(log).toContainText("UniFi SNMP already has mk-usw1.example.com. NerdPoll leaves it there, and links to it.");
  await expect(page.locator(".stats .stat").nth(0)).toHaveText(/3\/3\s*Sites read/);
  await expect(page.locator(".stats .stat").nth(1)).toHaveText(/6\s*Devices found/);

  await open(page, networks.unifi!, "ug-sw1");
  const polling = card(page, /^Polling/);
  for (const text of ["UniFi controller", "UniFi site", "Campus", "02:00:5e:00:90:02"]) await expect(polling).toContainText(text);
  await expect(polling).not.toContainText("SNMP");
  await expect(card(page, /^Endpoints \(2\)/)).toContainText("198.51.100.80");
  await expect(port(page, "LAG 5")).toContainText("2 members");
  const links = card(page, /^Links/);
  await expect(links.getByRole("link", { name: "ug-gw1", exact: true })).toBeVisible();
  await expect(links.getByRole("link", { name: "ug-ap1", exact: true })).toBeVisible();
  await expect(links).not.toContainText("ub-");
  await links.getByRole("link", { name: /^mk-usw1/ }).click();
  await expect(page.getByRole("heading", { name: "mk-usw1.example.com", level: 1 })).toBeVisible();
  await expect(card(page, /^Polling/)).toContainText("UniFi SNMP");

  const devices = (await api(page.request).get(`/devices?networkId=${networks.unifi}&pageSize=100`)).body.items as { name: string; managementIp: string; site: string; status: string }[];
  expect(devices.filter((device) => device.managementIp === "198.51.100.65").map((device) => `${device.name} ${device.site}`).sort()).toEqual(["ub-gw1 Branch 12", "ug-gw1 Campus"]);
  expect(devices.find((device) => device.name === "ug-sw2")!.status).toBe("unreachable");
});

test("D49 a Meraki network can be one network of an organization, with its warm spare pair, its trunks, and a map that draws each device once", async ({ page }) => {
  const client = api(page.request);
  const credential = (await client.get("/credentials")).body.items.find((item: { name: string }) => item.name === "Lab Meraki");
  networks.meraki = await ensureNetwork(client, "Meraki lab", { kind: "meraki", cloudCredentialId: credential.id, cloudScope: "Example Retail / Store 1" });
  const run = await scan(client, networks.meraki);
  expect(run).toMatchObject({ status: "completed", devicesFound: 4 });
  await page.goto(`/scans/${run.id}`);
  await expect(page.locator("pre")).toContainText("1 camera, sensors, or other devices that are no network devices were left out.");
  await expect(page.locator(".stats")).toContainText("Organizations read");

  await open(page, networks.meraki, "st1-mx1");
  await expect(card(page, /^Polling/)).toContainText("Meraki dashboard");
  const pair = page.getByRole("table", { name: "Redundancy" }).locator("tbody tr");
  await expect(pair).toHaveCount(1);
  for (const text of ["warm spare", "st1-mx2"]) await expect(pair).toContainText(text);
  await open(page, networks.meraki, "st1-sw1");
  await expect(port(page, "Port 1")).toContainText("Trunk 1,30-32");
  await expect(card(page, /^Links/).getByRole("link", { name: "st1-ap1", exact: true })).toBeVisible();

  const topology = (await client.get(`/networks/${networks.meraki}/topology`)).body;
  expect(topology.devices.map((device: { name: string; polledVia: string }) => `${device.name} ${device.polledVia}`).sort()).toEqual(["st1-ap1 meraki", "st1-mx1 meraki", "st1-mx2 meraki", "st1-sw1 meraki"]);
  await page.goto(`/map?networkId=${networks.meraki}`);
  for (const name of ["st1-ap1", "st1-mx1", "st1-mx2", "st1-sw1"]) await expect(page.locator("main svg").getByText(name, { exact: true })).toHaveCount(1);
});
