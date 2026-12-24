// gNMI (#155, #156), through the lab's fake gNMI devices (server/test/gnmiLab.ts): 198.51.100.231:9339 over TLS with
// a certificate from a CA the lab makes at start, and 198.51.100.232:57400 in plain text. 198.51.100.231 serves an
// Arista switch in OpenConfig, gnmi1.example.com, whose LLDP neighbor is br-rtr1 (198.51.100.1, an SNMP router).
// 198.51.100.233 is leaf2.example.com, a Nokia SR Linux leaf that answers SNMP and gNMI (TLS on 57400) both.
// Nothing leaves the machine.
import { api, ensureNetwork, ensureV2c, expect, NERDGRAM_URL, scan, waitForRun, type Api, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

const USER = "lab-gnmi";
const PASSWORD = "placeholder-lab-gnmi";

/** Form controls in the open dialog that no label names. */
async function unlabeled(page: import("@playwright/test").Page): Promise<string[]> {
  return page.locator(".modal").evaluate((modal) =>
    [...modal.querySelectorAll<HTMLInputElement>("input:not([type=hidden]), select, textarea")]
      .filter((element) => !(element.labels && element.labels.length > 0) && !element.getAttribute("aria-label"))
      .map((element) => element.outerHTML.slice(0, 80)),
  );
}

async function pem(path: string): Promise<string> {
  const response = await fetch(`${NERDGRAM_URL}${path}`);
  expect(response.status).toBe(200);
  return response.text();
}

test("K66 Add gNMI checks the device's certificate against the lab's CA, tests by reading Capabilities, and asks plainly before plain text", async ({ page }) => {
  const ca = await pem("/lab/gnmi/ca");
  const otherCa = await pem("/lab/gnmi/other-ca");
  await page.goto("/credentials");
  await page.getByRole("button", { name: "Add gNMI" }).click();
  const modal = page.locator(".modal");
  await expect(modal.locator(".modal-head")).toContainText("Add gNMI credential");
  expect(await unlabeled(page)).toEqual([]);
  for (const label of ["gNMI user name", "Password", "CA certificate", "TLS name", "Client certificate", "Client key", "Key passphrase"]) {
    await expect(modal.getByLabel(new RegExp(`^${label}`))).toBeVisible();
  }
  await modal.getByLabel("Name", { exact: true }).fill("Lab gNMI");
  await modal.getByLabel("gNMI user name").fill(USER);
  await modal.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await modal.getByLabel("CA certificate").fill("not a certificate");
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal.locator(".banner-error")).toContainText("The CA certificate must be one or more PEM certificates");
  await modal.getByLabel("CA certificate").fill(ca);
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".banner-ok")).toHaveText("Saved Lab gNMI.");
  const row = page.locator("tr", { hasText: "Lab gNMI" });
  await expect(row.locator(".pill")).toHaveText("gNMI");
  await expect(row).toContainText(`user ${USER} · TLS, own CA`);
  await expect(page.locator("body")).not.toContainText(PASSWORD);
  const listed = (await api(page.request).get("/credentials")).body.items.find((item: { name: string }) => item.name === "Lab gNMI");
  expect(listed).toMatchObject({ kind: "gnmi", username: USER, gnmi: { plaintext: false, tlsServerName: "" }, has: { secret: true, privateKey: false } });
  expect(JSON.stringify(listed)).not.toContain(PASSWORD);

  // Run test reads Capabilities, and only that.
  await row.getByRole("button", { name: "Test" }).click();
  await expect(modal).toContainText("It reads nothing else and changes nothing.");
  expect(await unlabeled(page)).toEqual([]);
  await modal.getByLabel("Device address or host name").fill("198.51.100.231");
  await expect(modal.getByLabel("gNMI port")).toHaveValue("9339");
  await modal.getByRole("button", { name: "Run test" }).click();
  await expect(modal.locator(".banner").first()).toHaveText("gNMI answered: version 0.10.0, 6 models (5 OpenConfig).");
  await expect(modal.locator("dl")).toContainText("TLS, the certificate checked against the credential's CA");
  await expect(modal.locator("dl")).toContainText("openconfig-interfaces 3.7.1");
  await modal.getByLabel("gNMI port").fill("57400");
  await modal.getByRole("button", { name: "Run test" }).click();
  await expect(modal.locator(".banner").first()).toContainText("Nothing answers gNMI at 198.51.100.231:57400: the connection was refused.");
  await modal.locator(".form-actions").getByRole("button", { name: "Close" }).click();

  // A CA that did not sign the device's certificate: the handshake fails, and says so.
  await row.getByRole("button", { name: "Edit" }).click();
  await expect(modal.getByLabel("Password", { exact: true })).toHaveAttribute("placeholder", "Stored. Leave empty to keep it.");
  await modal.getByLabel("CA certificate").fill(otherCa);
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal).toHaveCount(0);
  await row.getByRole("button", { name: "Test" }).click();
  await modal.getByLabel("Device address or host name").fill("198.51.100.231");
  await modal.getByRole("button", { name: "Run test" }).click();
  await expect(modal.locator(".banner").first()).toContainText("The TLS handshake with 198.51.100.231:9339 failed:");
  await expect(modal.locator(".banner").first()).toContainText("Check the CA certificate and the TLS name on the credential");
  await modal.locator(".form-actions").getByRole("button", { name: "Close" }).click();
  // The lab's own CA again, for the scans below.
  await row.getByRole("button", { name: "Edit" }).click();
  await modal.getByLabel("CA certificate").fill(ca);
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal).toHaveCount(0);

  // Plain text: asked for in so many words, with a warning, and without the certificate fields.
  await page.getByRole("button", { name: "Add gNMI" }).click();
  await modal.getByLabel("Name", { exact: true }).fill("Lab gNMI plain");
  await modal.getByLabel("gNMI user name").fill(USER);
  await modal.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await modal.getByLabel("Connect without TLS (plain text)").check();
  await expect(modal.locator(".banner-warn")).toContainText("cross the network unencrypted");
  await expect(modal.getByLabel("CA certificate")).toHaveCount(0);
  await expect(modal.getByLabel("Client key")).toHaveCount(0);
  expect(await unlabeled(page)).toEqual([]);
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal).toHaveCount(0);
  const plain = page.locator("tr", { hasText: "Lab gNMI plain" });
  await expect(plain).toContainText(`user ${USER} · plain text, no TLS`);
  await plain.getByRole("button", { name: "Test" }).click();
  await modal.getByLabel("Device address or host name").fill("198.51.100.232");
  await modal.getByLabel("gNMI port").fill("57400");
  await modal.getByRole("button", { name: "Run test" }).click();
  await expect(modal.locator(".banner").first()).toHaveText("gNMI answered: version 0.10.0, 6 models (5 OpenConfig).");
  await expect(modal.locator("dl")).toContainText("Plain text, without TLS");
  await modal.locator(".form-actions").getByRole("button", { name: "Close" }).click();
});

/** The lab's TLS gNMI credential, as K66 saves it; made here when this file runs on its own. */
async function ensureGnmiCredential(client: Api): Promise<number> {
  const found = (await client.get("/credentials")).body.items.find((item: { name: string }) => item.name === "Lab gNMI");
  if (found) return found.id;
  const created = await client.post("/credentials", { kind: "gnmi", name: "Lab gNMI", username: USER, caCertificate: await pem("/lab/gnmi/ca"), secrets: { secret: PASSWORD } });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.credential.id;
}

test("K67 a network's gNMI section: off by default, a mode, a port, and gNMI credentials; a scan reads gnmi1 over gNMI and br-rtr1 over SNMP", async ({ page }) => {
  const client = api(page.request);
  await ensureV2c(client);
  await ensureGnmiCredential(client);
  await page.goto("/networks?size=100");
  await page.getByRole("button", { name: "Add network" }).click();
  const modal = page.locator(".modal");
  expect(await unlabeled(page)).toEqual([]);
  const gnmi = modal.locator("fieldset", { has: page.locator("legend", { hasText: /^gNMI$/ }) });
  await expect(gnmi).toContainText("Capabilities and Get only, never Set or Subscribe");
  await expect(gnmi.getByLabel("Use gNMI")).toHaveValue("off");
  await expect(gnmi.getByLabel(/^gNMI port/)).toHaveCount(0);
  await modal.getByLabel("Name", { exact: true }).fill("gNMI fabric");
  await modal.getByLabel("Site").fill("Lab");
  await modal.getByLabel("Targets").fill("198.51.100.1\n198.51.100.231");
  await modal.getByLabel("Lab v2c").check();
  await gnmi.getByLabel("Use gNMI").selectOption("fallback");
  await expect(gnmi.getByLabel(/^gNMI port/)).toHaveValue("9339");
  expect(await unlabeled(page)).toEqual([]);
  // A mode without a credential is refused, and says what to do.
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal.locator(".banner-error")).toContainText("Choose a gNMI credential, or turn gNMI off.");
  await gnmi.getByRole("checkbox", { name: "Lab gNMI (gNMI)", exact: true }).check();
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".banner-ok")).toHaveText("Saved gNMI fabric.");
  const network = (await client.get("/networks")).body.items.find((item: { name: string }) => item.name === "gNMI fabric");
  expect(network).toMatchObject({ gnmiMode: "fallback", gnmiPort: 9339, gnmiCredentialIds: [expect.any(Number)] });

  // Edit shows what was saved.
  await page.locator("tr", { hasText: "gNMI fabric" }).getByRole("button", { name: "Edit" }).click();
  await expect(gnmi.getByLabel("Use gNMI")).toHaveValue("fallback");
  await expect(gnmi.getByRole("checkbox", { name: "1. Lab gNMI (gNMI)", exact: true })).toBeChecked();
  await modal.getByRole("button", { name: "Cancel" }).click();

  const started = await client.post(`/networks/${network.id}/scan`);
  expect(started.status).toBe(202);
  const run = await waitForRun(client, started.body.run.id);
  const log = await (await page.request.get(`/api/scans/${run.id}/log.txt`)).text();
  expect(run, log).toMatchObject({ status: "completed", devicesFound: 2 });
  await page.goto(`/scans/${run.id}`);
  await expect(page.locator("body")).toContainText("gNMI on port 9339 when SNMP does not answer (1 gNMI credential)");
  await expect(page.locator("body")).toContainText("198.51.100.231: gnmi1.example.com, Arista EOS, over gNMI, 7 interfaces, 1 neighbor, 2 routing neighbors");
  await expect(page.locator("body")).not.toContainText(PASSWORD);
});

test("K68 a device read over gNMI says so on its page and in the Devices list, with its interfaces, VLANs, hardware, and a link to an SNMP device", async ({ page }) => {
  await page.goto("/devices?search=gnmi1");
  const row = page.locator("tr", { hasText: "gnmi1.example.com" });
  await expect(row.locator(".read-by-pill")).toHaveText("gNMI");
  await expect(row).toContainText("Arista EOS");
  await expect(page.locator("tr", { hasText: "br-rtr1.example.com" }).locator(".read-by-pill")).toHaveCount(0);
  await row.getByRole("link", { name: "gnmi1.example.com" }).click();
  await expect(page.locator("h1")).toHaveText("gnmi1.example.com");
  const facts = page.locator("dl.facts");
  await expect(facts.first()).toContainText("Arista");
  await expect(facts.first()).toContainText("4.32.1F");
  await expect(facts.first()).toContainText("DCS-7050SX3-48YC8");
  await expect(facts.nth(1)).toContainText("gNMI (OpenConfig)");
  await expect(facts.nth(1)).toContainText("with Lab gNMI");
  await expect(page.locator("section", { has: page.locator("h2", { hasText: /^Hardware/ }) })).toContainText("From OpenConfig /components over gNMI at each scan.");
  const interfaces = page.locator("section", { has: page.locator("h2", { hasText: /^Interfaces/ }) });
  await expect(interfaces.locator("h2")).toHaveText("Interfaces (7)");
  const port = (name: string) => interfaces.getByRole("row").filter({ has: page.getByRole("cell", { name, exact: true }) });
  await expect(port("Port-Channel10")).toContainText("Trunk 10,20,30-32 · native 1");
  await expect(port("Port-Channel10")).toContainText("2 members");
  await expect(port("Ethernet3")).toContainText("Member of Port-Channel10");
  await expect(port("Ethernet2")).toContainText("Access 10 (USERS)");
  await expect(port("Management1")).toContainText("MGMT");
  await expect(page.locator("section", { has: page.locator("h2", { hasText: /^VLANs/ }) })).toContainText("USERS");
  const links = page.locator("section", { has: page.locator("h2", { hasText: /^Links/ }) });
  await expect(links.locator("tr", { hasText: "br-rtr1.example.com" })).toContainText("LLDP");
  await expect(links.locator("tr", { hasText: "br-rtr1.example.com" })).toContainText("Ethernet1");
  await expect(links.locator("tr", { hasText: "br-rtr1.example.com" })).toContainText("ge-0/0/2");
  const peers = page.locator("section", { has: page.locator("h2", { hasText: /^Routing peers/ }) });
  await expect(peers.locator("h2")).toHaveText("Routing peers (2)");
  await expect(peers).toContainText("Established");
  await expect(page.locator("body")).toContainText("LAB0000G231");
});

/** A scan's whole log, as its text download gives it. */
async function logOf(page: import("@playwright/test").Page, runId: number): Promise<string> {
  const answer = await page.request.get(`/api/scans/${runId}/log.txt`);
  expect(answer.status()).toBe(200);
  return answer.text();
}

test("K69 a switch that answers both SNMP and gNMI is read by whichever the network's gNMI mode puts first, and stays one device", async ({ page }) => {
  const client = api(page.request);
  const snmpId = await ensureV2c(client);
  const gnmiId = await ensureGnmiCredential(client);
  const networkId = await ensureNetwork(client, "SNMP and gNMI", {
    site: "Lab", targets: "198.51.100.233", snmpCredentialIds: [snmpId], gnmiMode: "fallback", gnmiPort: 57400, gnmiCredentialIds: [gnmiId],
  });

  // gNMI only when SNMP does not answer: leaf2 answers SNMP, so SNMP reads it and gNMI is not tried.
  const first = await scan(client, networkId);
  const before = await logOf(page, first.id);
  expect(first, before).toMatchObject({ status: "completed", devicesFound: 1 });
  expect(before).toContain("198.51.100.233: leaf2.example.com, ");
  expect(before).not.toContain("over gNMI");
  await page.goto("/devices?search=leaf2");
  const row = page.locator("tr", { hasText: "leaf2.example.com" });
  await expect(row).toHaveCount(1);
  await expect(row.locator(".read-by-pill")).toHaveCount(0);
  const id = Number((await row.getByRole("link", { name: "leaf2.example.com" }).getAttribute("href"))?.split("/").pop());
  await page.goto(`/devices/${id}`);
  await expect(page.locator("dl.facts").nth(1)).toContainText("SNMP");
  await expect(page.locator("dl.facts").nth(1)).toContainText("with Lab v2c");

  // gNMI first, chosen on the form: the next scan reads the same switch over gNMI.
  await page.goto("/networks?size=100");
  await page.locator("tr", { hasText: "SNMP and gNMI" }).getByRole("button", { name: "Edit" }).click();
  const modal = page.locator(".modal");
  await expect(modal.getByLabel(/^gNMI port/)).toHaveValue("57400");
  await modal.getByLabel("Use gNMI").selectOption("prefer");
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".banner-ok")).toHaveText("Saved SNMP and gNMI.");
  const second = await scan(client, networkId);
  const after = await logOf(page, second.id);
  expect(second, after).toMatchObject({ status: "completed", devicesFound: 1 });
  expect(after).toContain("gNMI on port 57400 first (1 gNMI credential)");
  expect(after).toContain("198.51.100.233: leaf2.example.com, Nokia SR Linux, over gNMI, 2 interfaces, 1 neighbor.");

  // Still one device, the same one, now read by gNMI with what OpenConfig says.
  await page.goto("/devices?search=leaf2");
  await expect(row).toHaveCount(1);
  await expect(row.locator(".read-by-pill")).toHaveText("gNMI");
  await row.getByRole("link", { name: "leaf2.example.com" }).click();
  await expect(page).toHaveURL(new RegExp(`/devices/${id}$`));
  const facts = page.locator("dl.facts");
  await expect(facts.first()).toContainText("Nokia SR Linux");
  await expect(facts.first()).toContainText("v24.10.1");
  await expect(facts.first()).toContainText("LAB0000N233");
  await expect(facts.nth(1)).toContainText("gNMI (OpenConfig)");
  await expect(facts.nth(1)).toContainText("with Lab gNMI");
  const neighbors = page.locator("section", { has: page.locator("h2", { hasText: /^Neighbors/ }) });
  await expect(neighbors.locator("tr", { hasText: "br-sw1.example.com" })).toContainText("ge-0/0/46");
});

test("K70 the Map draws a network read over gNMI and SNMP as one: gnmi1 and br-rtr1 joined by their LLDP link, and a click opens gnmi1", async ({ page }) => {
  const client = api(page.request);
  const found = (await client.get("/networks")).body.items.find((item: { name: string }) => item.name === "gNMI fabric");
  expect(found, "K67 makes the network gNMI fabric").toBeDefined();
  const answer = await client.get(`/topology?networkIds=${found.id}`);
  expect(answer.status).toBe(200);
  const topology = answer.body as { devices: { id: number; name: string; polledVia: string }[]; links: { kind: string }[] };
  const gnmi1 = topology.devices.find((device) => device.name === "gnmi1.example.com")!;
  expect(gnmi1.polledVia).toBe("gnmi");
  expect(topology.devices.find((device) => device.name === "br-rtr1.example.com")?.polledVia).toBe("snmp");

  await page.goto(`/map?networkId=${found.id}`);
  const map = page.locator("svg.map");
  await expect(map).toBeVisible();
  await expect(map.locator(".map-node[data-device-id]:not(.map-neighbor)")).toHaveCount(topology.devices.length);
  await expect(map.locator(".map-link")).toHaveCount(topology.links.length);
  const lldp = await map.locator(".map-link[data-kind=lldp] > title").allTextContents();
  expect(lldp.filter((title) => title.includes("gnmi1.example.com") && title.includes("br-rtr1.example.com"))).toHaveLength(1);
  const node = map.locator(`.map-node[data-device-id="${gnmi1.id}"]`);
  await expect(node.locator("> title")).toContainText("gnmi1.example.com: ");
  await node.click();
  await expect(page).toHaveURL(new RegExp(`/devices/${gnmi1.id}$`));
  await expect(page.locator("h1")).toHaveText("gnmi1.example.com");
});
