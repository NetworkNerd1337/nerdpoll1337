// CLI parity (#30): a FortiGate, a PAN-OS firewall, a MikroTik RouterOS router,
// and a Huawei VRP switch that answer only SSH, in the lab's "Edge platforms"
// network (server/test/platformLab.ts). Each refuses the other platforms'
// version commands in its own words until NerdPoll asks its own.
import { api, ensureNetwork, expect, test, waitForRun, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

const TARGETS = "198.51.100.161-162\n198.51.100.166\n198.51.100.177";

async function deviceId(client: Api, name: string): Promise<number> {
  const found = (await client.get(`/devices?search=${encodeURIComponent(name)}`)).body.items.find((item: { name: string }) => item.name === name);
  expect(found, `${name} is in the inventory`).toBeTruthy();
  return found.id;
}

async function sshCredential(client: Api): Promise<number> {
  const found = (await client.get("/credentials")).body.items.find((item: { name: string }) => item.name === "Platforms SSH");
  if (found) return found.id;
  const created = await client.post("/credentials", { kind: "ssh", name: "Platforms SSH", username: "netops", secrets: { secret: "placeholder-ssh-pass" } });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.credential.id;
}

const section = (page: import("@playwright/test").Page, heading: string) => page.locator("section", { has: page.locator("h2", { hasText: heading }) });
const facts = (page: import("@playwright/test").Page) => page.locator("dl.facts");

test("F1 scanning finds FortiOS, PAN-OS, RouterOS, and VRP devices by their own version commands and reads each with its command set", async ({ page }) => {
  const client = api(page.request);
  await ensureNetwork(client, "Edge platforms", { targets: TARGETS, sshDiscovery: true, sshCredentialIds: [await sshCredential(client)] });
  await page.goto("/networks?size=100");
  await page.locator("tr", { hasText: "Edge platforms" }).getByRole("button", { name: "Scan now" }).click();
  await page.waitForURL(/\/scans\/\d+$/);
  const run = await waitForRun(client, Number(page.url().split("/").pop()), 60_000);
  expect(run).toMatchObject({ status: "completed", devicesFound: 4 });
  await page.reload();
  const main = page.locator("main");
  await expect(main).toContainText("198.51.100.162: no SNMP answer; signed in over SSH with Platforms SSH and read it with the Fortinet FortiOS commands.");
  await expect(main).toContainText("198.51.100.166: no SNMP answer; signed in over SSH with Platforms SSH and read it with the Palo Alto Networks PAN-OS commands.");
  await expect(main).toContainText("198.51.100.161: no SNMP answer; signed in over SSH with Platforms SSH and read it with the MikroTik RouterOS commands.");
  await expect(main).toContainText("198.51.100.177: no SNMP answer; signed in over SSH with Platforms SSH and read it with the Huawei VRP commands.");

  // The network form names the platforms that have a command set.
  await page.goto("/networks?size=100");
  await page.locator("tr", { hasText: "Edge platforms" }).getByRole("button", { name: "Edit" }).click();
  const ssh = page.locator(".modal").locator("fieldset", { has: page.locator("legend", { hasText: "SSH" }) });
  await expect(ssh).toContainText("Read-only show, display, get, and print commands");
  await expect(ssh).toContainText("Fortinet FortiOS; Palo Alto Networks PAN-OS; and MikroTik RouterOS");
});

test("F2 a FortiGate read over SSH shows its model, build, serial, firewall role, ports, and OSPF and BGP links", async ({ page }) => {
  const client = api(page.request);
  await page.goto(`/devices/${await deviceId(client, "edge-fw9")}`);
  await expect(page.locator("h1")).toHaveText("edge-fw9");
  const identity = facts(page).first();
  for (const text of ["Fortinet", "FortiOS", "7.4.3 build 2573", "FortiGate-60F", "LAB0000H001", "firewall"]) await expect(identity).toContainText(text);
  await expect(facts(page).nth(1)).toContainText("SSH only (no SNMP answer)");

  const interfaces = section(page, "Interfaces (");
  await expect(interfaces.locator("tbody tr", { hasText: "port1" })).toContainText("198.51.100.162/30");
  await expect(interfaces.locator("tbody tr", { hasText: "port2" })).toContainText("2001:db8:a1::1/64");

  const peers = section(page, "Routing peers (");
  const ospf = peers.locator("tbody tr", { hasText: "198.51.100.161" });
  await expect(ospf.locator("td").first()).toHaveText("OSPF");
  await expect(ospf).toContainText("198.51.100.190");
  await expect(ospf).toContainText("Full");
  const down = peers.locator("tbody tr", { hasText: "203.0.113.229" });
  await expect(down).toContainText("65030");
  await expect(down).toContainText("Active");

  const links = section(page, "Links (");
  const toRouter = links.locator("tbody tr", { hasText: "core-rtr9" });
  await expect(toRouter).toHaveCount(1);
  await expect(toRouter.locator("td").nth(1)).toHaveText("port1");
  await expect(toRouter).toContainText("ether1");
  const toFirewall = links.locator("tbody tr", { hasText: "pa-fw9" });
  await expect(toFirewall).toHaveCount(1);
  await expect(toFirewall.locator("td").nth(1)).toHaveText("port2");
  await expect(toFirewall).toContainText("ethernet1/1");
  // The label is the AS of the far end, as whichever side's session the link was drawn from reports it.
  await expect(toFirewall).toContainText(/BGP AS 650[12]0/);
});

test("F3 a PAN-OS firewall shows its aggregate group, a subinterface in a virtual router with its BGP peer, its OSPF neighbor, and its LLDP neighbor", async ({ page }) => {
  const client = api(page.request);
  await page.goto(`/devices/${await deviceId(client, "pa-fw9")}`);
  await expect(page.locator("h1")).toHaveText("pa-fw9");
  const identity = facts(page).first();
  for (const text of ["Palo Alto Networks", "PAN-OS", "11.1.2", "PA-440", "LAB0000P001", "firewall"]) await expect(identity).toContainText(text);

  const interfaces = section(page, "Interfaces (");
  await expect(interfaces.locator("thead")).toContainText("Port-channel");
  for (const member of ["ethernet1/3", "ethernet1/4"]) await expect(interfaces.locator("tbody tr", { hasText: member }).first()).toContainText("ae1");
  const sub = interfaces.locator("tbody tr", { hasText: "ae1.20" });
  await expect(sub).toContainText("dmz-vr");
  await expect(sub).toContainText("203.0.113.225/28");
  await expect(sub).toContainText("203.0.113.241/28");

  const peer = section(page, "Routing peers (").locator("tbody tr", { hasText: "203.0.113.230" });
  await expect(peer).toContainText("ae1.20");
  await expect(peer).toContainText("dmz-vr");
  await expect(peer).toContainText("65021");
  await expect(peer).toContainText("Active");

  const ospf = section(page, "Routing peers (").locator("tbody tr", { hasText: "198.51.100.169" });
  for (const text of ["OSPF", "ethernet1/2", "198.51.100.161", "Full"]) await expect(ospf).toContainText(text);

  const neighbor = section(page, "Neighbors (").locator("tbody tr", { hasText: "core-rtr9" });
  await expect(neighbor).toContainText("ethernet1/2");
  await expect(neighbor).toContainText("ether2");
  await expect(neighbor).toContainText("LLDP · SSH");
  await neighbor.getByRole("link", { name: "core-rtr9" }).click();
  await expect(page.locator("h1")).toHaveText("core-rtr9");
});

test("F4 a MikroTik router shows its identity, routerboard serial, every discovery neighbor, and its OSPF and BGP sessions", async ({ page }) => {
  const client = api(page.request);
  await page.goto(`/devices/${await deviceId(client, "core-rtr9")}`);
  await expect(page.locator("h1")).toHaveText("core-rtr9");
  const identity = facts(page).first();
  for (const text of ["MikroTik", "MikroTik RouterOS", "7.15.3", "RB5009UG+S+IN", "LAB0000M001", "router"]) await expect(identity).toContainText(text);

  const neighbors = section(page, "Neighbors (");
  await expect(neighbors.locator("tbody tr", { hasText: "pa-fw9" }).getByRole("link", { name: "pa-fw9" })).toBeVisible();
  // The bridge a port belongs to is not the local interface: ether3 is.
  const ap = neighbors.locator("tbody tr", { hasText: "ap9" });
  await expect(ap.locator("td").first()).toHaveText("ether3");
  await expect(ap).toContainText("LLDP · SSH");
  await expect(neighbors.locator("tbody tr", { hasText: "sw9.example.com" })).toContainText("CDP · SSH");

  const peers = section(page, "Routing peers (");
  const ospf = peers.locator("tbody tr", { hasText: "198.51.100.162" });
  await expect(ospf.locator("td").first()).toHaveText("OSPF");
  await expect(ospf).toContainText("ether1");
  await expect(ospf).toContainText("198.51.100.189");
  const bgp = peers.locator("tbody tr", { hasText: "203.0.113.233" });
  await expect(bgp).toContainText("65050");
  await expect(bgp).toContainText("Established");
  await expect(bgp).toContainText("198.51.100.190");
});

test("F5 a Huawei VRP switch lists its OSPF peers with their interfaces and its BGP peers with 4-byte AS numbers as plain numbers", async ({ page }) => {
  const client = api(page.request);
  await page.goto(`/devices/${await deviceId(client, "agg41")}`);
  await expect(page.locator("h1")).toHaveText("agg41");
  await expect(facts(page).first()).toContainText("Huawei VRP");
  await expect(facts(page).first()).toContainText("router");

  const peers = section(page, "Routing peers (");
  await expect(peers.locator("thead")).toContainText("Own router ID");
  const ospf = peers.locator("tbody tr", { hasText: "Vlanif10" }).filter({ hasText: "OSPF" });
  await expect(ospf).toContainText("198.51.100.178");
  await expect(ospf).toContainText("198.51.100.142");
  await expect(ospf).toContainText("198.51.100.141");
  await expect(ospf).toContainText("Full");
  const starting = peers.locator("tbody tr", { hasText: "203.0.113.130" }).filter({ hasText: "OSPF" });
  await expect(starting).toContainText("GigabitEthernet0/0/2");
  await expect(starting).toContainText("Exstart");
  // AS 65000.20 in asdot is 4259840020.
  const bgp = peers.locator("tbody tr", { hasText: "4259840020" });
  await expect(bgp).toContainText("198.51.100.178");
  await expect(bgp).toContainText("Established");
  await expect(peers.locator("tbody tr", { hasText: "64512" })).toContainText("Idle");
});
