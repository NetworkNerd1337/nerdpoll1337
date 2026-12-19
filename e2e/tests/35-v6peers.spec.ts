// IPv6 routing peers, in the lab's WAN, scanned by 35-reach before this file.
// wan-rtr2 has an IPv6 BGP session to wan-rtr3 in CISCO-BGP4-MIB, which the
// crawl follows; wan-rtr3 lists it in ARISTA-BGP4V2-MIB. wan-rtr1 and wan-rtr3
// are OSPFv3 neighbors over link-local addresses only, in OSPFV3-MIB: they know
// each other by router ID.
import { api, expect, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

async function deviceId(client: Api, name: string): Promise<number> {
  const found = (await client.get(`/devices?search=${encodeURIComponent(name)}`)).body.items.find((item: { name: string }) => item.name === name);
  expect(found, `${name} is in the inventory`).toBeTruthy();
  return found.id;
}

const section = (page: import("@playwright/test").Page, heading: string) => page.locator("section", { has: page.locator("h2", { hasText: heading }) });

test("I1 an IPv6 BGP session from a vendor's BGP MIB is listed, crawled, and drawn as a link to the router it reaches", async ({ page }) => {
  const client = api(page.request);
  const wan = ((await client.get("/scans")).body.items as { id: number; networkName: string }[]).find((item) => item.networkName === "WAN");
  expect(wan, "the WAN scan ran").toBeTruthy();
  await page.goto(`/scans/${wan!.id}`);
  const main = page.locator("main");
  await expect(main).toContainText("following BGP peer 2001:db8:66::a1.");
  await expect(main).not.toContainText("fe80::");

  await page.goto(`/devices/${await deviceId(client, "wan-rtr2.example.com")}`);
  await expect(page.locator("h1")).toHaveText("wan-rtr2.example.com");
  const peers = section(page, "Routing peers (");
  await expect(peers.locator("thead")).toContainText("Own router ID");
  const peer = peers.locator("tbody tr", { hasText: "2001:db8:66::a1" });
  await expect(peer).toHaveCount(1);
  await expect(peer.locator("td").first()).toHaveText("BGP");
  await expect(peer).toContainText("GigabitEthernet0/0/4");
  await expect(peer).toContainText("198.51.100.67");
  await expect(peer).toContainText("198.51.100.66");
  await expect(peer).toContainText("65003");
  await expect(peer).toContainText("Established");

  const link = section(page, "Links (").locator("tbody tr", { hasText: "wan-rtr3.example.com" });
  await expect(link).toHaveCount(1);
  await expect(link).toContainText("BGP AS 65003");
  await expect(link).toContainText("inferred");
  await expect(link.locator("td").nth(1)).toHaveText("GigabitEthernet0/0/4");

  await peer.getByRole("link", { name: "2001:db8:66::a1" }).click();
  await expect(page.locator("h1")).toHaveText("wan-rtr3.example.com");
  await expect(page.locator("dl.facts").first()).toContainText("LAB0000G009");
});

test("I2 two routers that are OSPFv3 neighbors over link-local addresses are linked by router ID", async ({ page }) => {
  const client = api(page.request);
  await page.goto(`/devices/${await deviceId(client, "wan-rtr1.example.com")}`);
  await expect(page.locator("h1")).toHaveText("wan-rtr1.example.com");
  const peers = section(page, "Routing peers (");
  const peer = peers.locator("tbody tr", { hasText: "fe80::67" });
  await expect(peer).toHaveCount(1);
  await expect(peer.locator("td").first()).toHaveText("OSPFv3");
  await expect(peer).toContainText("link-local");
  await expect(peer).toContainText("GigabitEthernet0/0/5");
  await expect(peer).toContainText("198.51.100.67");
  await expect(peer).toContainText("Full");
  // The OSPFv2 neighbor stays OSPF.
  await expect(peers.locator("tbody tr", { hasText: "198.51.100.70" }).locator("td").first()).toHaveText("OSPF");

  const link = section(page, "Links (").locator("tbody tr", { hasText: "wan-rtr3.example.com" });
  await expect(link).toHaveCount(1);
  await expect(link).toContainText("OSPFv3");
  await expect(link).toContainText("inferred");
  await expect(link.locator("td").nth(1)).toHaveText("GigabitEthernet0/0/5");
  await expect(link).toContainText("Ethernet2");

  await peer.getByRole("link", { name: "fe80::67" }).click();
  await expect(page.locator("h1")).toHaveText("wan-rtr3.example.com");
});

test("I3 a router read from ARISTA-BGP4V2-MIB and OSPFV3-MIB lists its IPv6 BGP peer and OSPFv3 neighbor with its own router ID, and links back to both", async ({ page }) => {
  const client = api(page.request);
  await page.goto(`/devices/${await deviceId(client, "wan-rtr3.example.com")}`);
  await expect(page.locator("h1")).toHaveText("wan-rtr3.example.com");
  const peers = section(page, "Routing peers (");
  await expect(peers.locator("h2")).toHaveText("Routing peers (2)");
  const bgp = peers.locator("tbody tr", { hasText: "2001:db8:66::a0" });
  await expect(bgp).toContainText("BGP");
  await expect(bgp).toContainText("Ethernet1");
  await expect(bgp).toContainText("65002");
  await expect(bgp).toContainText("198.51.100.67");
  const ospf = peers.locator("tbody tr", { hasText: "fe80::65" });
  await expect(ospf.locator("td").first()).toHaveText("OSPFv3");
  await expect(ospf).toContainText("Ethernet2");
  await expect(ospf).toContainText("198.51.100.65");
  await expect(peers.locator("tbody tr").locator("td", { hasText: /^SNMP$/ })).toHaveCount(2);

  const links = section(page, "Links (");
  await expect(links.locator("tbody tr", { hasText: "wan-rtr2.example.com" })).toContainText("BGP");
  await expect(links.locator("tbody tr", { hasText: "wan-rtr1.example.com" })).toContainText("OSPFv3");
  await links.getByRole("link", { name: "wan-rtr1.example.com" }).click();
  await expect(page.locator("h1")).toHaveText("wan-rtr1.example.com");
});
