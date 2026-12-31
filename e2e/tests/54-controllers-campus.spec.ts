// Juniper Mist, Aruba Central, and Catalyst Center (#307), read through the lab's fakes. Nothing leaves the machine. This
// file adds its own credentials and networks, and deletes them and their devices at the end.
import type { Page } from "@playwright/test";
import { addCredential, api, ensureNetwork, expect, scan, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

// The lab's placeholders (server/test/fakeCampusControllers.ts). Not real secrets.
const MIST_TOKEN = "placeholder-mist-api-token-0001";
const ARUBA_CLIENT = "00000000-0000-4000-8000-0000000000a1";
const ARUBA_SECRET = "placeholder-aruba-client-secret-0001";
const CATALYST_PASSWORD = "placeholder-catalyst-password-0001";

const networks: Record<string, number> = {};

test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  for (const id of Object.values(networks)) {
    for (const device of (await client.get(`/devices?networkId=${id}&pageSize=200`)).body.items) expect((await client.del(`/devices/${device.id}`)).status).toBeLessThan(300);
    expect((await client.del(`/networks/${id}`)).status).toBeLessThan(300);
  }
  for (const item of (await client.get("/credentials")).body.items) if (["mist", "aruba_central", "catalyst_center"].includes(item.kind)) expect((await client.del(`/credentials/${item.id}`)).status).toBeLessThan(300);
  await context.close();
});

const unlabeled = (page: Page): Promise<number> =>
  page.locator(".modal").evaluate((modal) => [...modal.querySelectorAll<HTMLInputElement>("input:not([type=hidden]), select, textarea")].filter((element) => !(element.labels && element.labels.length > 0) && !element.getAttribute("aria-label")).length);
const card = (page: Page, heading: RegExp) => page.locator("section", { has: page.getByRole("heading", { name: heading }) });
const credentialNamed = async (client: Api, name: string): Promise<number> => (await client.get("/credentials")).body.items.find((item: { name: string }) => item.name === name).id;

async function open(page: Page, networkId: number, name: string) {
  await page.goto(`/devices?networkId=${networkId}`);
  await page.getByRole("link", { name, exact: true }).click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
}

async function runTest(page: Page, name: string, expected: string) {
  const modal = page.locator(".modal");
  await page.locator("tr", { hasText: name }).getByRole("button", { name: "Test" }).click();
  await modal.getByRole("button", { name: "Run test" }).click();
  await expect(modal.locator(".banner").first()).toHaveText(expected);
  await modal.locator(".form-actions").getByRole("button", { name: "Close" }).click();
}

test("D50 Add Juniper Mist, Aruba Central, and Catalyst Center take a token, a client, and a user, never show the secret again, and Run test lists what each can read", async ({ page }) => {
  await page.goto("/credentials?size=100");
  const modal = page.locator(".modal");
  const row = (name: string) => page.locator("tr", { hasText: name });
  await addCredential(page, "Add Juniper Mist");
  expect(await unlabeled(page)).toBe(0);
  await expect(modal.getByLabel("Region").locator("option")).toHaveCount(12);
  await modal.getByLabel("Name", { exact: true }).fill("Lab Mist");
  await modal.getByLabel(/^API token/).fill(MIST_TOKEN);
  await modal.getByRole("button", { name: "Save credential" }).click();
  await expect(modal).toHaveCount(0);
  await expect(row("Lab Mist")).toContainText("api.mist.com · API token stored");

  await addCredential(page, "Add Aruba Central");
  expect(await unlabeled(page)).toBe(0);
  await expect(modal.getByLabel("Region").locator("option")).toHaveCount(15);
  await modal.getByLabel("Name", { exact: true }).fill("Lab Aruba");
  await modal.getByLabel("Region").selectOption({ label: "United States 5 (us5)" });
  await modal.getByLabel(/^Client ID/).fill(ARUBA_CLIENT);
  await modal.getByLabel(/^Client secret/).fill(ARUBA_SECRET);
  await modal.getByRole("button", { name: "Save credential" }).click();
  await expect(modal).toHaveCount(0);
  await expect(row("Lab Aruba")).toContainText(`Client ${ARUBA_CLIENT} · us5.api.central.arubanetworks.com · client secret stored`);

  await addCredential(page, "Add Catalyst Center");
  expect(await unlabeled(page)).toBe(0);
  await modal.getByLabel("Name", { exact: true }).fill("Lab Catalyst");
  await modal.getByLabel(/^Catalyst Center address/).fill("https://catalyst.example.com");
  await modal.getByLabel(/^User name/).fill("nerdpoll-observer");
  await modal.getByLabel(/^Password/).fill("placeholder-wrong-password");
  await modal.getByRole("button", { name: "Save credential" }).click();
  await expect(modal).toHaveCount(0);
  await expect(row("Lab Catalyst")).toContainText("User nerdpoll-observer · catalyst.example.com · password stored");
  await runTest(page, "Lab Catalyst", "Catalyst Center: catalyst.example.com refused the user (HTTP 401).");
  await row("Lab Catalyst").getByRole("button", { name: "Edit" }).click();
  await modal.getByLabel(/^Catalyst Center address/).fill("https://elsewhere.example.com");
  await expect(modal).toContainText("Enter the password again");
  await modal.getByRole("button", { name: "Save credential" }).click();
  await expect(modal.locator(".banner-error")).toContainText("Enter the password again");
  await modal.getByLabel(/^Catalyst Center address/).fill("https://catalyst.example.com");
  await modal.getByLabel(/^Password/).fill(CATALYST_PASSWORD);
  await modal.getByRole("button", { name: "Save credential" }).click();
  await expect(modal).toHaveCount(0);

  const listed = JSON.stringify((await api(page.request).get("/credentials")).body);
  for (const secret of [MIST_TOKEN, ARUBA_SECRET, CATALYST_PASSWORD]) expect(listed).not.toContain(secret);
  await runTest(page, "Lab Mist", "Signed in to Juniper Mist at api.mist.com. The token can read 2 organizations: Example Campus, Example Partner.");
  await runTest(page, "Lab Aruba", "Signed in to Aruba Central at us5.api.central.arubanetworks.com. The client can read 3 sites: Plant 1, Plant 2, No site.");
  await runTest(page, "Lab Catalyst", "Signed in to Catalyst Center at catalyst.example.com. The user can read 3 sites: Campus East/Building A, Campus East/Building A/Floor 2, No site.");
});

test("D51 a Juniper Mist network reads an organization's devices, each in its site, with links and hosts", async ({ page }) => {
  await page.goto("/networks?size=100");
  await page.getByRole("button", { name: "Add network" }).click();
  const modal = page.locator(".modal");
  await modal.getByLabel("Name", { exact: true }).fill("Mist lab");
  await modal.getByLabel("Kind").selectOption({ label: "Juniper Mist organizations" });
  await expect(modal.getByLabel("Targets")).toHaveCount(0);
  await expect(modal.getByLabel("Juniper Mist credential").locator("option")).toHaveText(["Choose…", "Lab Mist"]);
  await modal.getByLabel("Juniper Mist credential").selectOption({ label: "Lab Mist" });
  await modal.getByLabel("Organizations and sites").fill("Example Campus");
  await modal.getByLabel(/^Collect endpoints/).check();
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal).toHaveCount(0);
  networks.mist = (await api(page.request).get("/networks")).body.items.find((item: { name: string }) => item.name === "Mist lab").id;
  await page.locator("tr", { hasText: "Mist lab" }).getByRole("button", { name: "Scan now" }).click();
  await page.waitForURL(/\/scans\/\d+$/);
  await expect(page.locator("pre")).toContainText("Example Campus: 4 devices (1 gateway, 2 switches, 1 access point), 1 offline.", { timeout: 30_000 });
  await expect(page.locator(".stats .stat").nth(0)).toHaveText(/1\/1\s*Organizations read/);

  await open(page, networks.mist!, "mi-sw1");
  for (const text of ["Juniper Mist", "Mist site", "Headquarters", "02:00:5e:00:94:02"]) await expect(card(page, /^Polling/)).toContainText(text);
  const links = card(page, /^Links/);
  await expect(links.getByRole("link", { name: "mi-gw1", exact: true })).toBeVisible();
  await expect(links.getByRole("link", { name: "Lobby 2.5G AP", exact: true })).toBeVisible();
  await expect(card(page, /^Endpoints \(2\)/)).toContainText("198.51.100.200");
  const devices = (await api(page.request).get(`/devices?networkId=${networks.mist}&pageSize=100`)).body.items as { name: string; status: string }[];
  expect(devices.find((device) => device.name === "mi-sw2")!.status).toBe("unreachable");
});

test("D52 an Aruba Central network reads every site, a stack as one switch, and the devices in no site", async ({ page }) => {
  const client = api(page.request);
  networks.aruba = await ensureNetwork(client, "Aruba lab", { kind: "aruba_central", cloudCredentialId: await credentialNamed(client, "Lab Aruba") });
  const run = await scan(client, networks.aruba);
  expect(run).toMatchObject({ status: "completed", devicesFound: 6 });
  await page.goto(`/scans/${run.id}`);
  await expect(page.locator(".stats .stat").nth(0)).toHaveText(/3\/3\s*Sites read/);
  await open(page, networks.aruba, "ar-sw1");
  await expect(card(page, /^Polling/)).toContainText("Plant 1");
  const port = (name: string) => card(page, /^Interfaces/).getByRole("row").filter({ has: page.getByRole("cell", { name, exact: true }) });
  await expect(port("1/1/2")).toContainText("10");
  await expect(port("2/1/48")).toBeVisible();
  const links = card(page, /^Links/);
  for (const name of ["ar-ap1", "ar-gw1"]) await expect(links.getByRole("link", { name, exact: true })).toBeVisible();
  const devices = (await client.get(`/devices?networkId=${networks.aruba}&pageSize=100`)).body.items as { name: string; site: string }[];
  expect(devices.map((device) => `${device.name}|${device.site}`).sort()).toEqual(["ar-ap1|Plant 1", "ar-ap2|", "ar-gw1|Plant 1", "ar-mc1|Plant 1", "ar-sw1|Plant 1", "ar-sw2|Plant 2"]);
});

test("D53 a Catalyst Center network limited to an area reads the sites below it, with the topology's links on the map", async ({ page }) => {
  const client = api(page.request);
  networks.catalyst = await ensureNetwork(client, "Catalyst lab", { kind: "catalyst_center", cloudCredentialId: await credentialNamed(client, "Lab Catalyst"), cloudScope: "Campus East" });
  expect(await scan(client, networks.catalyst)).toMatchObject({ status: "completed", devicesFound: 4, hostsTotal: 2 });
  await open(page, networks.catalyst, "cc-acc1");
  const links = card(page, /^Links/);
  await expect(links.getByRole("link", { name: "cc-core1.example.com", exact: true })).toBeVisible();
  await links.getByRole("link", { name: "cc-ap1", exact: true }).click();
  await expect(card(page, /^Polling/)).toContainText("Campus East/Building A/Floor 2");
  await page.goto(`/map?networkId=${networks.catalyst}`);
  for (const name of ["cc-core1.example.com", "cc-acc1", "cc-wlc1", "cc-ap1"]) await expect(page.locator("main svg").getByText(name, { exact: true })).toHaveCount(1);
});
