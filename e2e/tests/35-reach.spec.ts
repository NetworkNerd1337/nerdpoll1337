// How far discovery reaches, in the lab's WAN: a switch that answers only SSH,
// neighbors that report no address, IPv6, a name with two addresses, and
// OSPF, BGP, and shared-subnet links. 35-v6peers reads the IPv6 sessions this scan finds.
import { api, ensureV2c, expect, test, waitForRun, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

const WAN_TARGETS = "198.51.100.65\n198.51.100.74\n198.51.100.83\nwan-dual.example.com";
const WAN_SCOPE = "198.51.100.64/26\n2001:db8:66::/64";

let runId = 0;

async function ensureSsh(client: Api): Promise<number> {
  const found = (await client.get("/credentials")).body.items.find((item: { name: string }) => item.name === "Lab SSH");
  if (found) return found.id;
  const created = await client.post("/credentials", { kind: "ssh", name: "Lab SSH", username: "nerdpoll", secrets: { secret: "placeholder-ssh-1" } });
  expect(created.status).toBe(201);
  return created.body.credential.id;
}

async function devicePage(page: import("@playwright/test").Page, name: string) {
  const found = (await api(page.request).get(`/devices?search=${encodeURIComponent(name)}`)).body.items.find((item: { name: string }) => item.name === name);
  expect(found, `${name} is in the inventory`).toBeTruthy();
  await page.goto(`/devices/${found.id}`);
  await expect(page.locator("h1")).toHaveText(name);
}

const section = (page: import("@playwright/test").Page, heading: string) => page.locator("section", { has: page.locator("h2", { hasText: heading }) });

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  await ensureV2c(client);
  await ensureSsh(client);
  await context.close();
});

test("N5 a network needs an SNMP credential or SSH discovery; with SSH discovery on it saves, and IPv6 blocks are counted", async ({ page }) => {
  await page.goto("/networks?size=100");
  await page.getByRole("button", { name: "Add network" }).click();
  const modal = page.locator(".modal");
  await modal.getByLabel("Name", { exact: true }).fill("WAN");
  await modal.getByLabel("Targets").fill("2001:db8:66::/120");
  await expect(modal).toContainText("255 addresses to probe.");
  await modal.getByLabel("Targets").fill(WAN_TARGETS);
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal.locator(".banner-error")).toContainText("Choose at least one SNMP credential, or turn on SSH discovery or gNMI for devices without SNMP.");

  await modal.getByText("Poll devices that do not answer SNMP over SSH").click();
  await expect(modal).toContainText("a password is sent to any address that answers on port 22");
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal.locator(".banner-error")).toContainText("Choose an SSH credential, or turn SSH discovery off.");

  await modal.getByLabel("Lab SSH").check();
  await modal.getByLabel("Lab v2c").check();
  await modal.getByLabel("Timeout (ms)").fill("500");
  await modal.getByText("Also poll CDP, LLDP, OSPF, and BGP neighbors").click();
  await expect(modal).toContainText("looked up in the device's ARP table by its MAC address, then by name in DNS");
  await modal.getByRole("textbox", { name: "Crawl scope" }).fill(WAN_SCOPE);
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".banner-ok")).toHaveText("Saved WAN.");
  const network = (await api(page.request).get("/networks")).body.items.find((item: { name: string }) => item.name === "WAN");
  expect(network).toMatchObject({ sshDiscovery: true, crawlNeighbors: true, crawlScope: WAN_SCOPE, targets: WAN_TARGETS });
});

test("C8 a switch that answers only SSH is polled with its vendor's commands and listed as read by SSH", async ({ page }) => {
  await page.goto("/networks?size=100");
  await page.locator("tr", { hasText: "WAN" }).getByRole("button", { name: "Scan now" }).click();
  await page.waitForURL(/\/scans\/\d+$/);
  runId = Number(page.url().split("/").pop());
  const run = await waitForRun(api(page.request), runId, 80_000);
  expect(run).toMatchObject({ status: "completed", devicesFound: 9 });
  await page.reload();
  await expect(page.locator("main")).toContainText("198.51.100.83: no SNMP answer; signed in over SSH with Lab SSH and read it with the Juniper Junos commands.");

  await devicePage(page, "wan-sw3");
  const facts = page.locator("dl.facts");
  await expect(facts.first()).toContainText("Junos");
  await expect(facts.first()).toContainText("LAB0000G008");
  await expect(facts.nth(1)).toContainText("SSH only (no SNMP answer)");
  await expect(section(page, "Interfaces (")).toContainText("198.51.100.83/28");
  const neighbors = section(page, "Neighbors (");
  await expect(neighbors).toContainText("ge-0/0/47");
  await expect(neighbors.getByRole("link", { name: "wan-sw2.example.com" })).toBeVisible();
});

test("C9 neighbors with no management address are found by ARP and by DNS, and the crawl polls them", async ({ page }) => {
  await page.goto(`/scans/${runId}`);
  const main = page.locator("main");
  await expect(main).toContainText("LLDP neighbor wan-sw1.example.com reports no management address; its MAC 02:00:00:00:51:01 is 198.51.100.81 in the ARP table.");
  await expect(main).toContainText("LLDP neighbor wan-sw2.example.com reports no management address; DNS gives 198.51.100.82.");
  await expect(main).toContainText("following LLDP neighbor wan-sw1.example.com at 198.51.100.81.");

  await devicePage(page, "wan-rtr1.example.com");
  const neighbors = section(page, "Neighbors (");
  await expect(neighbors.locator("tr", { hasText: "wan-sw1.example.com" })).toContainText("found by ARP");
  await expect(neighbors.locator("tr", { hasText: "wan-sw2.example.com" })).toContainText("found by DNS");
  await neighbors.getByRole("link", { name: "wan-sw2.example.com" }).click();
  await expect(page.locator("h1")).toHaveText("wan-sw2.example.com");
});

test("C10 a name with two addresses is polled at the one that answers, and the crawl follows an IPv6 neighbor", async ({ page }) => {
  await page.goto(`/scans/${runId}`);
  const main = page.locator("main");
  await expect(main).toContainText("wan-dual.example.com: resolves to 198.51.100.90, 2001:db8:66::20; trying each until one answers.");
  await expect(main).toContainText("following LLDP neighbor v6-sw1.example.com at 2001:db8:66::10.");

  await page.goto("/devices?search=wan-dual");
  await expect(page.locator("tbody tr", { hasText: "wan-dual.example.com" })).toContainText("2001:db8:66::20");
  await devicePage(page, "v6-sw1.example.com");
  await expect(section(page, "Interfaces (")).toContainText("2001:db8:66::10/64");
});

test("D9 a router's page lists its OSPF and BGP peers, and its OSPF, BGP, and shared-subnet links as inferred", async ({ page }) => {
  await devicePage(page, "wan-rtr1.example.com");
  const peers = section(page, "Routing peers (");
  // OSPF to wan-rtr2, BGP to the ISP, BGP inside its two IPsec tunnels, and OSPFv3 to wan-rtr3 (row I2).
  await expect(peers.locator("tbody tr")).toHaveCount(5);
  await expect(peers.locator("tr", { hasText: "203.0.113.45" })).toContainText("64500");
  await expect(peers.locator("tr", { hasText: "203.0.113.45" })).toContainText("Established");
  await expect(peers.locator("tr", { hasText: "198.51.100.70" })).toContainText("OSPF");
  await expect(peers.locator("tr", { hasText: "198.51.100.70" })).toContainText("Full");

  const links = section(page, "Links (");
  await expect(links.locator("tr", { hasText: "wan-rtr2.example.com" })).toContainText("OSPF · inferred");
  await expect(links.locator("tr", { hasText: "203.0.113.45" })).toContainText("BGP AS 64500");
  await expect(links.locator("tr", { hasText: "wan-fw1.example.com" })).toContainText("subnet 198.51.100.72/30");
  await expect(links.locator("tr", { hasText: "wan-sw1.example.com" })).toContainText("LLDP");
  await expect(links.locator("tr", { hasText: "wan-sw1.example.com" })).not.toContainText("inferred");

  await peers.getByRole("link", { name: "198.51.100.70" }).click();
  await expect(page.locator("h1")).toHaveText("wan-rtr2.example.com");
});
