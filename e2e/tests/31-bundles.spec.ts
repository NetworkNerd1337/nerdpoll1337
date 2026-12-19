// Port-channels: dist1 and dist2 are joined by Port-Channel2000 (Ethernet47 and
// Ethernet48), with LLDP on each member. dist1 reports the bundle in
// IEEE8023-LAG-MIB, dist2 only in IF-MIB ifStackTable. HQ was scanned by the
// files before this.
import { api, expect, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

async function deviceId(client: Api, name: string): Promise<number> {
  const found = (await client.get(`/devices?search=${encodeURIComponent(name)}`)).body.items.find((item: { name: string }) => item.name === name);
  expect(found, `${name} is in the inventory`).toBeTruthy();
  return found.id;
}

const section = (page: import("@playwright/test").Page, heading: string) => page.locator("section", { has: page.locator("h2", { hasText: heading }) });

test("B1 a port-channel between two switches is one link between the bundles, labeled with its member count and listing its members, on both switches' pages", async ({ page }) => {
  const client = api(page.request);
  await page.goto(`/devices/${await deviceId(client, "dist1.example.com")}`);
  for (const [self, peer] of [
    ["dist1.example.com", "dist2.example.com"],
    ["dist2.example.com", "dist1.example.com"],
  ] as const) {
    await expect(page.locator("h1")).toHaveText(self);
    const links = section(page, "Links");
    // One link to the other switch, not one per member port.
    const toPeer = links.locator("tbody tr", { hasText: peer });
    await expect(toPeer).toHaveCount(1);
    await expect(toPeer.locator(".pill")).toHaveText("LLDP");
    await expect(toPeer.locator("td").nth(1)).toHaveText("Port-Channel2000Ethernet47, Ethernet48");
    await expect(toPeer.locator("td").nth(3)).toHaveText("Port-Channel2000Ethernet47, Ethernet48");
    await expect(toPeer.locator("td").nth(4)).toHaveText("LAG, 2 members");
    await toPeer.getByRole("link", { name: peer }).click();
  }
  await expect(page.locator("h1")).toHaveText("dist1.example.com");
});

test("B2 a switch's interfaces show each member's port-channel and each port-channel's member count, whichever MIB reported it", async ({ page }) => {
  const client = api(page.request);
  for (const name of ["dist1.example.com", "dist2.example.com"]) {
    await page.goto(`/devices/${await deviceId(client, name)}`);
    const interfaces = section(page, "Interfaces (");
    await expect(interfaces.locator("thead")).toContainText("Port-channel");
    const row = (port: string) => interfaces.locator("tbody tr").filter({ has: page.locator("td:nth-child(2)", { hasText: new RegExp(`^${port}$`) }) });
    await expect(row("Ethernet47")).toContainText("Member of Port-Channel2000");
    await expect(row("Ethernet48")).toContainText("Member of Port-Channel2000");
    await expect(row("Port-Channel2000")).toContainText("2 members");
    await expect(row("Ethernet1")).not.toContainText("Member of");
  }
  // A switch with no port-channels shows no such column.
  await page.goto(`/devices/${await deviceId(client, "access1.example.com")}`);
  await expect(section(page, "Interfaces (").locator("thead")).not.toContainText("Port-channel");
});
