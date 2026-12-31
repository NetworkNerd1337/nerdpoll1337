// What SNMP says beyond a device itself (#294 to #297): Cisco's products beside the switches and routers, the access
// points of two wireless controllers, an HSRP group and a FortiGate pair before and after a failover, and EIGRP, IS-IS,
// and a BGP session in a VRF, and OSPF inside a VRF over SNMPv3 (#335). This file adds its own network and deletes it at
// the end.
import type { Page } from "@playwright/test";
import { NERDGRAM_URL, api, ensureNetwork, ensureV2c, expect, joins, scan, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

let networkId = 0;

const set = async (page: Pick<Page, "request">, state: { failover?: boolean; gone?: boolean }) => expect((await page.request.post(`${NERDGRAM_URL}/lab/depth`, { data: state })).ok()).toBe(true);

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  await set(context, {});
  const client = api(context.request);
  networkId = await ensureNetwork(client, "SNMP depth", { targets: "203.0.113.65-66, 203.0.113.68-75", snmpCredentialIds: [await ensureV2c(client)] });
  expect(await scan(client, networkId)).toMatchObject({ status: "completed", devicesFound: 10 });
  await context.close();
});

test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  await set(context, {});
  if (networkId) expect((await api(context.request).del(`/networks/${networkId}`)).status).toBeLessThan(300);
  await context.close();
});

async function open(page: Page, name: string) {
  await page.goto(`/devices?networkId=${networkId}`);
  await page.getByRole("link", { name: `${name}.example.com` }).click();
  await expect(page.getByRole("heading", { name: `${name}.example.com`, level: 1 })).toBeVisible();
}

test("D32 Firepower Threat Defense, SAN-OS, and ISE are named as what they are, with their version and role", async ({ page }) => {
  await page.goto(`/devices?networkId=${networkId}`);
  const row = (name: string) => page.locator("tbody tr", { hasText: name });
  for (const [name, platform, version, role] of [["dp-ftd1", "Cisco FTD", "7.4.1.1", "firewall"], ["dp-mds1", "Cisco SAN-OS", "3.3(2)", "switch"], ["dp-ise1", "Cisco ISE", "", "server"]] as const) {
    await expect(row(name)).toContainText(platform);
    await expect(row(name)).toContainText(version);
    await expect(row(name)).toContainText(role);
  }
});

test("D33 a wireless controller's page lists its access points, filters them, and exports them, and the search finds the controller by one", async ({ page }) => {
  await open(page, "dp-wlc1");
  const card = page.locator("section", { has: page.locator("#device-access-points") });
  await expect(card.getByRole("heading", { name: "Access points (2)" })).toBeVisible();
  await expect(card).toContainText("1 of them is down");
  const rows = card.locator("tbody tr");
  await expect(rows).toHaveCount(2);
  const lobby = rows.filter({ hasText: "ap-lobby" });
  for (const text of ["C9120AXI-B", "LAB0000P011", "203.0.113.90", "17.9.4.27", "Lobby", "up"]) await expect(lobby).toContainText(text);
  await card.getByLabel("Filter access points").fill("attic");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("down");
  const [download] = await Promise.all([page.waitForEvent("download"), card.getByRole("link", { name: "Export the access points as CSV" }).click()]);
  expect(download.suggestedFilename()).toMatch(/-access-points\.csv$/);

  await page.goto("/devices");
  await page.getByLabel("Search devices").fill("LAB0000P021");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody tr")).toContainText("dp-mc1.example.com");
  await expect(page.locator("tbody tr")).toContainText("Access point ap-yard");

  // The switch heard only a MAC address: the controller knows whose it is.
  await open(page, "dp-gw1");
  const neighbor = page.locator("tr", { hasText: "Access point of" });
  await expect(neighbor).toContainText("ap-lobby");
  await expect(neighbor).toContainText("C9120AXI-B");
  await expect(neighbor.getByRole("link", { name: "dp-wlc1.example.com" })).toBeVisible();
  // A device that manages none has no such card.
  await expect(page.locator("#device-access-points")).toHaveCount(0);
});

test("D34 a gateway's and a firewall's page say which is active and who the other one is, and so does the Map", async ({ page }) => {
  await open(page, "dp-gw1");
  const row = page.getByRole("table", { name: "Redundancy" }).locator("tbody tr");
  await expect(row).toHaveCount(1);
  for (const text of ["HSRP group 10", "Vlan10", "203.0.113.67", "Active", "110", "dp-gw2.example.com", "Standby"]) await expect(row).toContainText(text);
  await row.getByRole("link", { name: "dp-gw2.example.com" }).click();
  await expect(page.getByRole("heading", { name: "dp-gw2.example.com", level: 1 })).toBeVisible();
  await expect(row).toContainText("Standby");
  await open(page, "dp-fw1");
  await expect(row).toContainText("Firewall pair");
  await expect(row).toContainText("Active");
  await expect(row.getByRole("link", { name: "dp-fw2.example.com" })).toBeVisible();

  await page.goto(`/map?networkId=${networkId}`);
  const node = (name: string) => page.locator(".map-node", { hasText: name });
  await expect(node("dp-gw1.example.com")).toContainText("HSRP active");
  await expect(node("dp-gw2.example.com")).toContainText("HSRP standby");
  await expect(node("dp-fw2.example.com")).toContainText("HA standby");
});

test("D35 a router's page lists its EIGRP and IS-IS neighbors and a BGP peer in its VRF, and links the routers they join", async ({ page }) => {
  await open(page, "dp-gw1");
  const peers = page.locator("section", { has: page.getByRole("heading", { name: /^Routing peers/ }) }).locator("tbody tr");
  await expect(peers).toHaveCount(3);
  await expect(peers.filter({ hasText: "EIGRP" }).getByRole("link", { name: "203.0.113.66" })).toBeVisible();
  await expect(peers.filter({ hasText: "IS-IS" }).getByRole("link", { name: "2030.0113.0068" })).toBeVisible();
  const bgp = peers.filter({ hasText: "198.51.100.106" });
  for (const text of ["GUEST", "64510", "GigabitEthernet1/0/2"]) await expect(bgp).toContainText(text);
  const links = page.locator("section", { has: page.getByRole("heading", { name: /^Links/ }) });
  await expect(links.locator("tr", { hasText: "dp-gw2.example.com" })).toContainText("EIGRP AS 100");
  await expect(links.locator("tr", { hasText: "dp-rtr1.example.com" })).toContainText("IS-IS · inferred");

  await page.goto(`/map?networkId=${networkId}`);
  await expect(page.locator(".map-legend")).toContainText("Inferred: routing neighbors");
  const titles = await page.locator(".map-link > title").allTextContents();
  expect(titles.filter((title) => joins(title, "dp-gw1.example.com", "dp-rtr1.example.com"))).toHaveLength(1);
});

test("D36 a failover is one change for each device, and an access point that left its controller leaves the list", async ({ page }) => {
  await set(page, { failover: true, gone: true });
  expect((await scan(api(page.request), networkId)).status).toBe("completed");
  await page.goto(`/changes?networkId=${networkId}&kind=redundancy`);
  const rows = page.locator("main tbody tr");
  await expect(rows).toHaveCount(4);
  await expect(rows.filter({ hasText: "dp-gw1.example.com" })).toContainText("HSRP group 10 on Vlan10 (203.0.113.67)");
  await expect(rows.filter({ hasText: "dp-fw2.example.com" })).toContainText("standby → active");
  await open(page, "dp-gw2");
  await expect(page.getByRole("table", { name: "Redundancy" }).locator("tbody tr")).toContainText("Active");
  await open(page, "dp-wlc1");
  await expect(page.getByRole("heading", { name: "Access points (1)" })).toBeVisible();
  await expect(page.locator("section", { has: page.locator("#device-access-points") }).locator("tbody tr")).toContainText("ap-lobby");
});

test("D63 with an SNMPv3 credential, a Cisco router's page has the OSPF neighbor inside its VRF", async ({ page }) => {
  const client = api(page.request);
  const created = await client.post("/credentials", { kind: "snmp_v3", name: "Lab v3 contexts", username: "poller", snmpLevel: "authPriv", authProtocol: "sha256", privProtocol: "aes", secrets: { authKey: "placeholder-auth-pass", privKey: "placeholder-priv-pass" } });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const credentialId = created.body.credential.id as number;
  const id = await ensureNetwork(client, "SNMPv3 contexts", { targets: "203.0.113.65", snmpCredentialIds: [credentialId] });
  try {
    await client.del(`/networks/${networkId}`);
    networkId = 0;
    expect(await scan(client, id)).toMatchObject({ status: "completed", devicesFound: 1 });
    await page.goto(`/devices?networkId=${id}`);
    await page.getByRole("link", { name: "dp-gw1.example.com" }).click();
    const peer = page.locator("section", { has: page.getByRole("heading", { name: /^Routing peers/ }) }).locator("tbody tr", { hasText: "OSPF" });
    await expect(peer).toHaveCount(1);
    for (const text of ["198.51.100.106", "192.0.2.106", "GUEST", "GigabitEthernet1/0/2", "Full"]) await expect(peer).toContainText(text);
  } finally {
    await client.del(`/networks/${id}`);
    await client.del(`/credentials/${credentialId}`);
  }
});
