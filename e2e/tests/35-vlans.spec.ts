// VLANs. HQ, scanned by the files before this: dist1 and dist2 report theirs
// in Q-BRIDGE-MIB, and access1 and access2, as Catalysts do, in CISCO-VTP-MIB
// and CISCO-VLAN-MEMBERSHIP-MIB. WAN, scanned by 35-reach: wan-sw3, read over
// SSH as Junos, lists its VLANs in show vlans extensive.
import { api, expect, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

async function deviceId(client: Api, name: string): Promise<number> {
  const found = (await client.get(`/devices?search=${encodeURIComponent(name)}`)).body.items.find((item: { name: string }) => item.name === name);
  expect(found, `${name} is in the inventory`).toBeTruthy();
  return found.id;
}

const section = (page: import("@playwright/test").Page, heading: string) => page.locator("section", { has: page.locator("h2", { hasText: heading }) });
const row = (page: import("@playwright/test").Page, table: import("@playwright/test").Locator, first: string, column = 1) =>
  table.locator("tbody tr").filter({ has: page.locator(`td:nth-child(${column})`, { hasText: new RegExp(`^${first.replace(/[/.]/g, "\\$&")}$`) }) });

test("T1 a switch that reports Q-BRIDGE-MIB lists its VLANs with their trunks, and each switch port's VLANs", async ({ page }) => {
  const client = api(page.request);
  await page.goto(`/devices/${await deviceId(client, "dist1.example.com")}`);
  const vlans = section(page, "VLANs (");
  await expect(vlans.locator("h2")).toHaveText("VLANs (4)");
  await expect(vlans.locator("tbody tr td:nth-child(1)")).toHaveText(["1", "10", "20", "100"]);
  await expect(vlans.locator("tbody tr td:nth-child(2)")).toHaveText(["default", "USERS", "VOICE", "MGMT"]);
  // Each trunk once: the port-channel, not its members.
  await expect(row(page, vlans, "10").locator("td").nth(3)).toHaveText("Ethernet1, Port-Channel2000");
  await expect(row(page, vlans, "10").locator("td").nth(2)).toHaveText("—");

  const interfaces = section(page, "Interfaces (");
  await expect(interfaces.locator("thead")).toContainText("VLANs");
  await expect(row(page, interfaces, "Ethernet1", 2)).toContainText("Trunk 1,10,20,100 · native 1 (default)");
  await expect(row(page, interfaces, "Port-Channel2000", 2)).toContainText("Trunk 1,10,20,100");
  await expect(row(page, interfaces, "Port-Channel2000", 2)).not.toContainText("native");
  await expect(row(page, interfaces, "Management1", 2)).not.toContainText("Trunk");
});

test("T2 a Cisco switch without Q-BRIDGE-MIB lists its VLANs from the VTP and membership MIBs, without the FDDI and Token Ring VLANs", async ({ page }) => {
  const client = api(page.request);
  await page.goto(`/devices/${await deviceId(client, "access1.example.com")}`);
  const vlans = section(page, "VLANs (");
  await expect(vlans.locator("tbody tr td:nth-child(1)")).toHaveText(["1", "10", "20", "100"]);
  await expect(vlans).not.toContainText("fddi-default");
  await expect(row(page, vlans, "10").locator("td").nth(2)).toHaveText("GigabitEthernet1/0/5");
  await expect(row(page, vlans, "10").locator("td").nth(3)).toHaveText("GigabitEthernet1/1/1");
  await expect(row(page, vlans, "1").locator("td").nth(3)).toHaveText("GigabitEthernet1/1/1");

  const interfaces = section(page, "Interfaces (");
  await expect(row(page, interfaces, "GigabitEthernet1/0/5", 2)).toContainText("Access 10 (USERS)");
  await expect(row(page, interfaces, "GigabitEthernet1/1/1", 2)).toContainText("Trunk 10,20,100 · native 1 (default)");
  await expect(row(page, interfaces, "Vlan100", 2)).not.toContainText("Access");
});

test("T3 a Junos switch read over SSH lists its VLANs and ports, and a router shows no VLANs", async ({ page }) => {
  const client = api(page.request);
  await page.goto(`/devices/${await deviceId(client, "wan-sw3")}`);
  await expect(page.locator("h1")).toHaveText("wan-sw3");
  const vlans = section(page, "VLANs (");
  await expect(vlans.locator("tbody tr td:nth-child(1)")).toHaveText(["1", "80"]);
  await expect(vlans.locator("tbody tr td:nth-child(2)")).toHaveText(["default", "SERVERS"]);
  await expect(row(page, vlans, "80").locator("td").nth(2)).toHaveText("ge-0/0/1");
  await expect(row(page, vlans, "80").locator("td").nth(3)).toHaveText("ge-0/0/47");

  const interfaces = section(page, "Interfaces (");
  await expect(row(page, interfaces, "ge-0/0/1", 2)).toContainText("Access 80 (SERVERS)");
  await expect(row(page, interfaces, "ge-0/0/47", 2)).toContainText("Trunk 1,80 · native 1 (default)");

  await page.goto(`/devices/${await deviceId(client, "wan-rtr2.example.com")}`);
  await expect(page.locator("h1")).toHaveText("wan-rtr2.example.com");
  await expect(section(page, "Interfaces (").locator("thead")).not.toContainText("VLANs");
  await expect(section(page, "VLANs (")).toHaveCount(0);
});
