// VRFs, in the lab's WAN, scanned by 35-reach before this file. wan-rtr2 has
// GigabitEthernet0/0/2 in GUEST (203.0.113.201/30) and GigabitEthernet0/0/3 in
// LAB (203.0.113.205/30). wan-sw1 has Ethernet2 in GUEST (203.0.113.202/30).
// wan-sw2 reuses both subnets the other way round: Ethernet4 in LAB
// (203.0.113.201/30) and Ethernet5 in GUEST (203.0.113.206/30). wan-sw3, read
// over SSH as Junos, has ge-0/0/46 in the routing instance GUEST with a BGP peer.
import { api, expect, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

async function deviceId(client: Api, name: string): Promise<number> {
  const found = (await client.get(`/devices?search=${encodeURIComponent(name)}`)).body.items.find((item: { name: string }) => item.name === name);
  expect(found, `${name} is in the inventory`).toBeTruthy();
  return found.id;
}

const section = (page: import("@playwright/test").Page, heading: string) => page.locator("section", { has: page.locator("h2", { hasText: heading }) });

test("V1 a router's interfaces show their VRF, and a subnet reused in another VRF links only the two interfaces in the same VRF", async ({ page }) => {
  const client = api(page.request);
  await page.goto(`/devices/${await deviceId(client, "wan-rtr2.example.com")}`);
  await expect(page.locator("h1")).toHaveText("wan-rtr2.example.com");

  const interfaces = section(page, "Interfaces (");
  await expect(interfaces.locator("thead")).toContainText("VRF");
  const vrfOf = async (name: string) => {
    const header = await interfaces.locator("thead th").allTextContents();
    return interfaces.locator("tbody tr", { hasText: name }).locator("td").nth(header.indexOf("VRF"));
  };
  await expect(await vrfOf("GigabitEthernet0/0/2")).toHaveText("GUEST");
  await expect(await vrfOf("GigabitEthernet0/0/3")).toHaveText("LAB");
  await expect(await vrfOf("Loopback0")).toHaveText("—");

  const links = section(page, "Links (");
  // GUEST meets wan-sw1's GUEST: one inferred subnet link, labeled with the VRF.
  const toSw1 = links.locator("tbody tr", { hasText: "wan-sw1.example.com" });
  await expect(toSw1).toHaveCount(1);
  await expect(toSw1).toContainText("inferred");
  await expect(toSw1.locator("td").nth(1)).toHaveText("GigabitEthernet0/0/2");
  await expect(toSw1.locator("td").nth(3)).toHaveText("Ethernet2");
  await expect(toSw1.locator("td").nth(4)).toHaveText("subnet 203.0.113.200/30, VRF GUEST");
  // wan-sw2 shares both subnets, but each in the other VRF: no link.
  await expect(links.locator("tbody tr", { hasText: "wan-sw2.example.com" })).toHaveCount(0);

  await toSw1.getByRole("link", { name: "wan-sw1.example.com" }).click();
  await expect(page.locator("h1")).toHaveText("wan-sw1.example.com");
  await expect(section(page, "Links (").locator("tbody tr", { hasText: "wan-rtr2.example.com" })).toContainText("subnet 203.0.113.200/30, VRF GUEST");
});

test("V2 a device read over SSH shows each routing peer's VRF, and its interface's VRF, with the peer drawn from that interface", async ({ page }) => {
  const client = api(page.request);
  await page.goto(`/devices/${await deviceId(client, "wan-sw3")}`);
  await expect(page.locator("h1")).toHaveText("wan-sw3");

  const peers = section(page, "Routing peers (");
  await expect(peers.locator("thead")).toContainText("VRF");
  const peer = peers.locator("tbody tr", { hasText: "203.0.113.210" });
  await expect(peer).toHaveCount(1);
  await expect(peer).toContainText("BGP");
  await expect(peer).toContainText("ge-0/0/46");
  await expect(peer).toContainText("GUEST");
  await expect(peer).toContainText("64999");
  await expect(peer).toContainText("Established");

  const interfaces = section(page, "Interfaces (");
  await expect(interfaces.locator("tbody tr", { hasText: "ge-0/0/46" })).toContainText("GUEST");
  await expect(interfaces.locator("tbody tr", { hasText: "ge-0/0/46" })).toContainText("203.0.113.209/30");

  const link = section(page, "Links (").locator("tbody tr", { hasText: "203.0.113.210" });
  await expect(link).toHaveCount(1);
  await expect(link).toContainText("BGP AS 64999");
  await expect(link).toContainText("inferred");
  await expect(link.locator("td").nth(1)).toHaveText("ge-0/0/46");
});
