// What SNMP reads, read over SSH and gNMI too (#301 to #304): hosts on access ports, access points, an Arista MLAG
// pair, the VLANs and VRFs of Comware, FortiOS, and RouterOS, and a VRRP group and an IS-IS neighbor over gNMI. This
// file adds its own network and deletes it at the end.
import type { Page } from "@playwright/test";
import { NERDGRAM_URL, api, ensureNetwork, expect, scan, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

let networkId = 0;

async function ensureCredential(client: Api, name: string, body: Record<string, unknown>): Promise<number> {
  const found = (await client.get("/credentials")).body.items.find((item: { name: string }) => item.name === name);
  if (found) return found.id;
  const created = await client.post("/credentials", { name, ...body });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.credential.id;
}

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  const caCertificate = await (await context.request.get(`${NERDGRAM_URL}/lab/gnmi/ca`)).text();
  networkId = await ensureNetwork(client, "SSH and gNMI depth", {
    targets: "203.0.113.80-87",
    sshDiscovery: true,
    sshCredentialIds: [await ensureCredential(client, "Lab SSH depth", { kind: "ssh", username: "netops", secrets: { secret: "placeholder-ssh-pass" } })],
    gnmiMode: "fallback",
    gnmiCredentialIds: [await ensureCredential(client, "Lab gNMI depth", { kind: "gnmi", username: "lab-gnmi", caCertificate, secrets: { secret: "placeholder-lab-gnmi" } })],
    collectEndpoints: true,
  });
  expect(await scan(client, networkId)).toMatchObject({ status: "completed", devicesFound: 8 });
  await context.close();
});

test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  if (networkId) expect((await api(context.request).del(`/networks/${networkId}`)).status).toBeLessThan(300);
  await context.close();
});

async function open(page: Page, name: string) {
  await page.goto(`/devices?networkId=${networkId}`);
  await page.getByRole("link", { name, exact: true }).click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
}
const card = (page: Page, heading: RegExp) => page.locator("section", { has: page.getByRole("heading", { name: heading }) });
const port = (page: Page, name: string) => card(page, /^Interfaces/).getByRole("row").filter({ has: page.getByRole("cell", { name, exact: true }) });

test("D41 a switch read over SSH alone has the hosts on its access ports, with their addresses, and the search finds one", async ({ page }) => {
  await open(page, "sd-cat1");
  const hosts = card(page, /^Endpoints/);
  await expect(hosts.locator("tbody tr")).toHaveCount(2);
  await expect(hosts.locator("tr", { hasText: "02:00:5e:00:80:50" })).toContainText("GigabitEthernet1/0/5");
  await expect(hosts.locator("tr", { hasText: "02:00:5e:00:80:50" })).toContainText("203.0.113.93");
  await expect(hosts.locator("tr", { hasText: "02:00:5e:00:80:51" })).toContainText("2001:db8:80::51");
  await page.goto("/devices?search=0200.5e00.8650");
  await expect(page.getByRole("link", { name: "sd-mt1", exact: true })).toBeVisible();
});

test("D60 a Cisco IOS switch read over SSH alone has its BGP session inside a VRF, on the interface in that VRF", async ({ page }) => {
  await open(page, "sd-cat1");
  await expect(port(page, "Vlan30")).toContainText("CUST-A");
  const peer = card(page, /^Routing peers/).locator("tbody tr");
  await expect(peer).toHaveCount(1);
  for (const text of ["BGP", "192.0.2.234", "Vlan30", "CUST-A", "64999", "Established"]) await expect(peer).toContainText(text);
});

test("D42 a wireless controller read over SSH alone lists its access points", async ({ page }) => {
  await open(page, "sd-wlc1");
  const points = card(page, /^Access points/);
  await expect(points.getByRole("heading").first()).toContainText("(2)");
  const hall = points.locator("tr", { hasText: "sd-ap-hall" });
  for (const text of ["C9120AXI-B", "203.0.113.88", "First floor"]) await expect(hall).toContainText(text);
  await expect(points.locator("tr", { hasText: "sd ap roof" })).toContainText(/down/i);
});

test("D43 an Arista MLAG switch's page has its pair, with the domain's name and the other switch", async ({ page }) => {
  await open(page, "sd-ar1.example.com");
  const row = page.getByRole("table", { name: "Redundancy" }).locator("tbody tr");
  await expect(row).toHaveCount(1);
  for (const text of ["MLAG", "domain rack1", "Port-Channel999", "peer link", "Primary", "shares Port-Channel20", "Secondary"]) await expect(row).toContainText(text);
  await row.getByRole("link", { name: "sd-ar2.example.com" }).click();
  await expect(page.getByRole("heading", { name: "sd-ar2.example.com", level: 1 })).toBeVisible();
  await expect(row).toContainText("Primary");
});

test("D44 Comware, FortiOS, and RouterOS devices have their VLANs, VRFs, and port-channels over SSH", async ({ page }) => {
  await open(page, "sd-hc1");
  await expect(card(page, /^VLANs/)).toContainText("USERS");
  await expect(port(page, "GE1/0/5")).toContainText("Access 10 (USERS)");
  await expect(port(page, "BAGG1")).toContainText("2 members");
  await expect(port(page, "Vlan30")).toContainText("CUST-A");
  await open(page, "sd-fg1");
  await expect(card(page, /^VLANs/)).toContainText("voice");
  await expect(port(page, "cust-a")).toContainText("10");
  await expect(port(page, "port3")).toContainText("Member of agg1");
  await open(page, "sd-mt1");
  await expect(port(page, "ether5")).toContainText("Access 10 (users)");
  await expect(port(page, "cust-a")).toContainText("CUST-A");
  await expect(port(page, "bond1")).toContainText("2 members");
});

test("D45 a switch read over gNMI has its hosts, its VRRP group, and its IS-IS neighbor", async ({ page }) => {
  await open(page, "sd-gn1.example.com");
  await expect(page.locator("dl.facts").nth(1)).toContainText("gNMI (OpenConfig)");
  await expect(card(page, /^Endpoints/).locator("tr", { hasText: "02:00:5e:00:87:50" })).toContainText("203.0.113.89");
  const group = page.getByRole("table", { name: "Redundancy" }).locator("tbody tr");
  for (const text of ["VRRP group 10", "Vlan10", "203.0.113.92", "120", "Unknown"]) await expect(group).toContainText(text);
  const peer = card(page, /^Routing peers/).locator("tbody tr");
  await expect(peer).toHaveCount(1);
  for (const text of ["IS-IS", "192.0.2.229", "Up"]) await expect(peer).toContainText(text);
});
