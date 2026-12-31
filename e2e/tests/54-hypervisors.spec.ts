// VMware vCenter and Proxmox VE (#308), read through the lab's fakes. Nothing leaves the machine. This file adds its own
// credentials and networks, and deletes them and their devices at the end.
import type { Page } from "@playwright/test";
import { addCredential, api, ensureNetwork, ensureV2c, expect, joins, scan, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

// The lab's placeholders (server/test/fakeHypervisors.ts). Not real secrets.
const VCENTER_PASSWORD = "placeholder-vcenter-password-0001";
const PROXMOX_SECRET = "00000000-0000-4000-8000-0000000000d1";

const networks: Record<string, number> = {};

test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  for (const id of Object.values(networks)) {
    for (const device of (await client.get(`/devices?networkId=${id}&pageSize=200`)).body.items) expect((await client.del(`/devices/${device.id}`)).status).toBeLessThan(300);
    expect((await client.del(`/networks/${id}`)).status).toBeLessThan(300);
  }
  for (const item of (await client.get("/credentials")).body.items) if (["vcenter", "proxmox"].includes(item.kind)) expect((await client.del(`/credentials/${item.id}`)).status).toBeLessThan(300);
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

test("D54 Add vCenter and Add Proxmox VE take a user and an API token, never show the secret again, and Run test lists what each can read", async ({ page }) => {
  await page.goto("/credentials?size=100");
  const modal = page.locator(".modal");
  const row = (name: string) => page.locator("tr", { hasText: name });
  await addCredential(page, "Add vCenter");
  expect(await unlabeled(page)).toBe(0);
  await modal.getByLabel("Name", { exact: true }).fill("Lab vCenter");
  await modal.getByLabel(/^vCenter address/).fill("https://vcenter.example.com");
  await modal.getByLabel(/^User name/).fill("nerdpoll@vsphere.local");
  await modal.getByLabel(/^Password/).fill("placeholder-wrong-password");
  await modal.getByRole("button", { name: "Save credential" }).click();
  await expect(modal).toHaveCount(0);
  await expect(row("Lab vCenter")).toContainText("User nerdpoll@vsphere.local · vcenter.example.com · password stored");
  await runTest(page, "Lab vCenter", "vCenter: vcenter.example.com refused the user (HTTP 401).");
  await row("Lab vCenter").getByRole("button", { name: "Edit" }).click();
  await modal.getByLabel(/^Password/).fill(VCENTER_PASSWORD);
  await modal.getByRole("button", { name: "Save credential" }).click();
  await expect(modal).toHaveCount(0);

  await addCredential(page, "Add Proxmox VE");
  expect(await unlabeled(page)).toBe(0);
  await modal.getByLabel("Name", { exact: true }).fill("Lab Proxmox");
  await modal.getByLabel(/^Proxmox VE address/).fill("https://pve.example.com:8006");
  await modal.getByLabel(/^Token ID/).fill("nerdpoll@pve");
  await modal.getByLabel(/^Token secret/).fill(PROXMOX_SECRET);
  await modal.getByRole("button", { name: "Save credential" }).click();
  await expect(modal.locator(".banner-error")).toContainText("Enter the whole token ID");
  await modal.getByLabel(/^Token ID/).fill("nerdpoll@pve!discovery");
  await modal.getByRole("button", { name: "Save credential" }).click();
  await expect(modal).toHaveCount(0);
  await expect(row("Lab Proxmox")).toContainText("Token nerdpoll@pve!discovery · pve.example.com:8006 · token secret stored");

  const listed = JSON.stringify((await api(page.request).get("/credentials")).body);
  for (const secret of [VCENTER_PASSWORD, PROXMOX_SECRET]) expect(listed).not.toContain(secret);
  await runTest(page, "Lab vCenter", "Signed in to vCenter at vcenter.example.com. The user can read 2 datacenters: Example East, Example West.");
  await runTest(page, "Lab Proxmox", "Signed in to Proxmox VE at pve.example.com:8006. The token can read 2 nodes: pve1, pve2.");
});

test("D55 a vCenter network reads the hosts, and a host's page lists its virtual machines", async ({ page }) => {
  await page.goto("/networks?size=100");
  await page.getByRole("button", { name: "Add network" }).click();
  const modal = page.locator(".modal");
  await modal.getByLabel("Name", { exact: true }).fill("vCenter lab");
  await modal.getByLabel("Kind").selectOption({ label: "VMware vCenter" });
  await expect(modal.getByLabel("Targets")).toHaveCount(0);
  await expect(modal.getByLabel(/^Collect endpoints/)).toHaveCount(0);
  await expect(modal.getByLabel("vCenter credential").locator("option")).toHaveText(["Choose…", "Lab vCenter"]);
  await modal.getByLabel("vCenter credential").selectOption({ label: "Lab vCenter" });
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal).toHaveCount(0);
  networks.vcenter = (await api(page.request).get("/networks")).body.items.find((item: { name: string }) => item.name === "vCenter lab").id;
  await page.locator("tr", { hasText: "vCenter lab" }).getByRole("button", { name: "Scan now" }).click();
  await page.waitForURL(/\/scans\/\d+$/);
  await expect(page.locator("pre")).toContainText("Example East: 2 devices (2 hosts), 4 virtual machines, 1 offline.", { timeout: 30_000 });
  await expect(page.locator(".stats .stat").nth(0)).toHaveText(/2\/2\s*Datacenters read/);

  await open(page, networks.vcenter!, "esx1.example.com");
  for (const text of ["vCenter", "Datacenter", "Example East"]) await expect(card(page, /^Polling/)).toContainText(text);
  const machines = card(page, /^Virtual machines \(3\)/);
  await expect(machines).toContainText("1 of them is off.");
  const web = machines.getByRole("row").filter({ hasText: "web-01" });
  for (const text of ["Ubuntu Linux (64-bit)", "198.51.100.45", "02:00:5e:00:97:21", "VM Network · VLAN 210", "dv-servers · VLAN 30"]) await expect(web).toContainText(text);
  await machines.getByLabel("Filter virtual machines").fill("02-00-5e-00-97-21");
  await expect(machines.locator("tbody tr")).toHaveCount(1);
  await machines.getByLabel("Filter virtual machines").fill("no-such-machine");
  await expect(machines).toContainText("No virtual machine matches the filter.");
  const [download] = await Promise.all([page.waitForEvent("download"), machines.getByRole("link", { name: "Export the virtual machines as CSV" }).click()]);
  expect(download.suggestedFilename()).toBe("nerdpoll-esx1.example.com-virtual-machines.csv");
});

test("D56 a Proxmox VE network reads the nodes with their virtual machines and containers, and the search finds one", async ({ page }) => {
  const client = api(page.request);
  networks.proxmox = await ensureNetwork(client, "Proxmox lab", { kind: "proxmox", cloudCredentialId: await credentialNamed(client, "Lab Proxmox") });
  const run = await scan(client, networks.proxmox);
  expect(run).toMatchObject({ status: "completed", devicesFound: 2 });
  await page.goto(`/scans/${run.id}`);
  await expect(page.locator(".stats .stat").nth(0)).toHaveText(/2\/2\s*Nodes read/);
  for (const text of ["198.51.100.56", "02:00:5e:00:98:03", "dns-01"]) {
    await page.goto(`/devices?networkId=${networks.proxmox}&search=${encodeURIComponent(text)}`);
    await expect(page.locator("main tbody tr")).toHaveCount(1);
    await expect(page.locator("main tbody tr")).toContainText("Container dns-01");
  }
  await page.getByRole("link", { name: "pve1", exact: true }).click();
  await expect(card(page, /^Polling/)).toContainText("example-lab");
  await expect(card(page, /^Virtual machines \(4\)/).getByRole("row").filter({ hasText: "dns-01" })).toContainText("Container");
  const devices = (await client.get(`/devices?networkId=${networks.proxmox}&pageSize=100`)).body.items as { name: string; status: string }[];
  expect(devices.find((device) => device.name === "pve2")!.status).toBe("unreachable");
});

test("D57 each host links to the switch port that learned its address, and an endpoint says which virtual machine it is", async ({ page }) => {
  const client = api(page.request);
  networks.switches = await ensureNetwork(client, "Host switches", { targets: "203.0.113.78", snmpCredentialIds: [await ensureV2c(client)], collectEndpoints: true });
  expect(await scan(client, networks.switches)).toMatchObject({ status: "completed", devicesFound: 1 });
  await open(page, networks.switches, "dp-acc1.example.com");
  const links = card(page, /^Links/);
  await expect(links.getByRole("row").filter({ hasText: "esx1" })).toContainText("GigabitEthernet1/0/10");
  await expect(links.getByRole("row").filter({ hasText: "esx1" })).toContainText("vmnic0");
  await expect(links.getByRole("row").filter({ hasText: "pve1" })).toContainText("GigabitEthernet1/0/12");
  const host = card(page, /^Endpoints/).getByRole("row").filter({ hasText: "02:00:5e:00:98:01" });
  await expect(host).toContainText("Virtual machine mail-01 on pve1");
  await page.goto(`/devices?tab=endpoints&networkId=${networks.switches}`);
  await expect(page.locator("tr", { hasText: "02:00:5e:00:98:01" })).toContainText("Virtual machine mail-01 on pve1");

  await page.goto(`/map?networkId=${networks.switches}`);
  await expect(page.locator(".map-node", { hasText: "esx1" }).first()).toBeVisible();
  const titles = await page.locator("main svg g title").allTextContents();
  expect(titles.some((title) => joins(title, "dp-acc1.example.com", "esx1") && title.includes("seen by MAC address"))).toBe(true);

  await open(page, networks.vcenter!, "esx1.example.com");
  await card(page, /^Links/).getByRole("link", { name: /^dp-acc1/ }).click();
  await expect(page.getByRole("heading", { name: "dp-acc1.example.com", level: 1 })).toBeVisible();
});
