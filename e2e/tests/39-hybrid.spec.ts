// Hybrid links: where the lab's clouds meet its polled routers. wan-rtr1 has the
// fake AWS customer gateway's address (203.0.113.46) and two IPsec tunnels with
// BGP inside; br-rtr1 has the fake Azure local network gateway's address. The
// WAN, branch, AWS, Azure, and GCP networks were scanned by the files before this.
import { api, expect, scan, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

const VPN = "vpn-0a1b2c3d4e5f60001";

async function deviceId(client: Api, name: string): Promise<number> {
  const found = (await client.get(`/devices?search=${encodeURIComponent(name)}`)).body.items.find((item: { name: string }) => item.name === name);
  expect(found, `${name} is in the inventory`).toBeTruthy();
  return found.id;
}

async function networkId(client: Api, name: string): Promise<number> {
  const found = (await client.get("/networks")).body.items.find((item: { name: string }) => item.name === name);
  expect(found, `the network ${name}`).toBeTruthy();
  return found.id;
}

const section = (page: import("@playwright/test").Page, heading: string) => page.locator("section", { has: page.locator("h2", { hasText: heading }) });

test("H1 a cloud gateway's page shows its VPN tunnels ending on the polled router with the customer gateway's address, and the BGP session inside one", async ({ page }) => {
  const client = api(page.request);
  await page.goto(`/devices/${await deviceId(client, "core-tgw")}`);
  const links = section(page, "Links");
  const tunnels = links.locator("tr", { hasText: "IPsec tunnel" });
  await expect(tunnels).toHaveCount(2);
  for (const n of [1, 2]) {
    const row = tunnels.filter({ hasText: `${VPN} tunnel ${n}` });
    await expect(row.locator(".pill")).toHaveText("Cloud");
    await expect(row).toContainText("wan-rtr1");
    await expect(row).toContainText("GigabitEthernet0/0/1");
  }
  await expect(links).not.toContainText("hq-wan-rtr1");
  const bgp = links.locator("tr", { hasText: "BGP AS 65010" });
  await expect(bgp).toHaveCount(1);
  await expect(bgp).toContainText(`${VPN} tunnel 1`);
  await expect(bgp).toContainText("Tunnel1");
  await expect(bgp.locator(".pill")).toHaveText("BGP · inferred");
  await bgp.getByRole("link", { name: "wan-rtr1" }).click();
  await expect(page.locator("h1")).toHaveText("wan-rtr1.example.com");
});

test("H2 the polled router's page shows the cloud gateways at its edge, and its tunnel's BGP peer links to the cloud gateway", async ({ page }) => {
  const client = api(page.request);
  await page.goto(`/devices/${await deviceId(client, "wan-rtr1.example.com")}`);
  const links = section(page, "Links");
  const tunnels = links.locator("tr", { hasText: "IPsec tunnel" });
  await expect(tunnels.filter({ hasText: "core-tgw" })).toHaveCount(2);
  await expect(tunnels.filter({ hasText: "ha-vpn-central" })).toHaveCount(1);
  for (const row of await tunnels.all()) await expect(row).toContainText("GigabitEthernet0/0/1");
  const bgp = links.locator("tr", { hasText: "BGP AS 64512" }).filter({ hasText: "Tunnel1" });
  await expect(bgp).toContainText("core-tgw");
  await expect(bgp).toContainText(`${VPN} tunnel 1`);

  const peers = section(page, "Routing peers (");
  await peers.getByRole("link", { name: "169.254.11.1" }).click();
  await expect(page.locator("h1")).toHaveText("core-tgw");

  // The Azure side: the local network gateway's address is br-rtr1's, and so is its BGP peer.
  await page.goto(`/devices/${await deviceId(client, "br-rtr1.example.com")}`);
  const branch = section(page, "Links").locator("tr", { hasText: "IPsec tunnel" });
  await expect(branch).toContainText("hub-vpngw");
  await expect(branch).toContainText("ge-0/0/1");
  await section(page, "Routing peers (").getByRole("link", { name: "203.0.113.142" }).click();
  await expect(page.locator("h1")).toHaveText("hub-vpngw");
});

test("H3 an inside address that fits two clouds' BGP sessions is logged by the scan, and not drawn", async ({ page }) => {
  const client = api(page.request);
  const run = await scan(client, await networkId(client, "WAN"));
  expect(run.status).toBe("completed");
  const runs = (await client.get(`/scans?networkId=${await networkId(client, "WAN")}`)).body.items as { id: number }[];
  await page.goto(`/scans/${runs[0]!.id}`);
  const main = page.locator("main");
  await expect(main).toContainText("Hybrid links: joined to core-tgw (AWS), ha-vpn-central (GCP) in other networks.");
  await expect(main).toContainText(
    `Hybrid links: wan-rtr1's BGP peer 169.254.10.1 (AS 64512) matches 2 cloud BGP sessions: core-tgw (${VPN} tunnel 2, AS 64512), cr-central (if-tunnel-0, AS 64512). Not drawn.`,
  );

  // On wan-rtr1, the peer stays a plain address: no link to either cloud.
  await page.goto(`/devices/${await deviceId(client, "wan-rtr1.example.com")}`);
  const peer = section(page, "Routing peers (").locator("tr", { hasText: "169.254.10.1" });
  await expect(peer).toContainText("64512");
  await expect(peer.getByRole("link")).toHaveCount(0);
  const tunnel2 = section(page, "Links").locator("tr", { hasText: "Tunnel2" });
  await expect(tunnel2).toContainText("169.254.10.1");
  await expect(tunnel2).not.toContainText("core-tgw");
  await expect(tunnel2).not.toContainText("cr-central");

  // And the Cloud Router draws no BGP link to wan-rtr1.
  await page.goto(`/devices/${await deviceId(client, "cr-central")}`);
  await expect(section(page, "Links").locator("tr", { hasText: "wan-rtr1" })).toHaveCount(0);
});
