// What SNMP reads, read over SSH and gNMI too (#301 to #304): hosts on access ports, access points, an Arista MLAG
// pair, the VLANs and VRFs of Comware, FortiOS, and RouterOS, and a VRRP group and an IS-IS neighbor over gNMI. Also the
// IPsec tunnels of a router and a firewall (#334), and what FortiOS and RouterOS 6 left out (#336). This file adds its
// own network and deletes it at the end.
import type { Page } from "@playwright/test";
import { NERDGRAM_URL, api, ensureNetwork, expect, joins, scan, test, type Api } from "./lab.js";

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

test("D61 a router's and a firewall's pages list their IPsec tunnels with both ends, state, and algorithms, and the tunnel between them is a link", async ({ page }) => {
  await open(page, "sd-cat1");
  const tunnels = card(page, /^IPsec tunnels/);
  await expect(tunnels.getByRole("heading", { name: "IPsec tunnels (3)" })).toBeVisible();
  const row = (name: string) => tunnels.locator("tbody tr", { hasText: name });
  for (const text of ["Up", "IKEv1", "ESP 3DES, SHA1", "Weak: IKEv1, ESP 3DES, ESP SHA1"]) await expect(row("Tunnel10")).toContainText(text);
  for (const text of ["198.51.100.77", "Not a device here", "Up", "IKEv2 AES-CBC-256, SHA2-512, ECP-256 (19)", "ESP AES-GCM-256"]) await expect(row("Tunnel20")).toContainText(text);
  await expect(row("Tunnel20")).not.toContainText("Weak");
  await expect(row("Tunnel30")).toContainText("Down");
  const [download] = await Promise.all([page.waitForEvent("download"), tunnels.getByRole("link", { name: "Export the IPsec tunnels as CSV" }).click()]);
  expect(download.suggestedFilename()).toBe("nerdpoll-sd-cat1-ipsec-tunnels.csv");
  await expect(card(page, /^Links/).locator("tr", { hasText: "sd-fg1" })).toContainText("IPsec tunnel");

  // The firewall says no algorithm: the router does, for the same tunnel.
  await row("Tunnel10").getByRole("link", { name: "sd-fg1" }).click();
  await expect(page.getByRole("heading", { name: "sd-fg1", level: 1 })).toBeVisible();
  await expect(tunnels.getByRole("heading", { name: "IPsec tunnels (2)" })).toBeVisible();
  await expect(row("to-cat1").getByRole("link", { name: "sd-cat1" })).toBeVisible();
  await expect(row("to-cat1")).toContainText("ESP 3DES, SHA1");
  await expect(row("to-depot")).toContainText("The device does not say");

  await page.goto(`/map?networkId=${networkId}`);
  await expect(page.locator(".map-link > title").first()).toBeAttached();
  const titles = await page.locator(".map-link > title").allTextContents();
  expect(titles.filter((title) => joins(title, "sd-cat1", "sd-fg1"))).toHaveLength(1);
});

test("D62 a FortiGate's page has its LLDP neighbor, and a RouterOS 6 router's its BGP peer", async ({ page }) => {
  await open(page, "sd-fg1");
  const neighbor = card(page, /^Neighbors/).locator("tr", { hasText: "sd-core9.example.com" });
  for (const text of ["port3", "Ethernet1/7", "LLDP"]) await expect(neighbor).toContainText(text);
  await open(page, "sd-mt1");
  const peer = card(page, /^Routing peers/).locator("tbody tr");
  await expect(peer).toHaveCount(1);
  for (const text of ["BGP", "192.0.2.226", "64996", "Established"]) await expect(peer).toContainText(text);
});

test("K98 Device tunnels on the VPN (IKE) tab lists each tunnel between devices once, filters them, and a weak one in use is a finding", async ({ page }) => {
  await page.goto(`/crypto?tab=ike&networkId=${networkId}`);
  await page.getByRole("group", { name: "VPN view" }).getByRole("button", { name: "Device tunnels" }).click();
  await expect(page).toHaveURL(/view=device-tunnels/);
  const rows = page.getByRole("table", { name: "IPsec tunnels" }).locator("tbody tr");
  await expect(rows).toHaveCount(4);
  const both = rows.filter({ hasText: "sd-fg1" }).filter({ hasText: "sd-cat1" });
  await expect(both).toHaveCount(1);
  await expect(both).toContainText("Tunnel10");
  await expect(both).toContainText("to-cat1");
  await page.getByLabel("Tunnel state").selectOption({ label: "Weak algorithm in use (1)" });
  await expect(rows).toHaveCount(1);
  await page.getByLabel("Tunnel state").selectOption("down");
  await expect(rows).toHaveCount(2);
  await page.getByLabel("Tunnel state").selectOption("");
  await page.getByLabel("Search device tunnels").fill("AES-GCM");
  await page.getByLabel("Search device tunnels").press("Enter");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("198.51.100.77");

  await page.goto(`/crypto?tab=findings&networkId=${networkId}`);
  const finding = page.locator("main tbody tr").filter({ hasText: "IPsec tunnel with a weak algorithm in use" });
  await expect(finding).toHaveCount(1);
  for (const text of ["High", "Tunnel10 to 203.0.113.85", "IKEv1, ESP 3DES, ESP SHA1"]) await expect(finding).toContainText(text);
});
