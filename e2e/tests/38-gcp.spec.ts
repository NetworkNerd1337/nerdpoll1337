// GCP projects, read through the lab's fake GCP seam: one service account with
// a project that reads and one whose reads are refused. The key is made here,
// at run time; the lab's fake signs in with any RSA key for its service
// account. Nothing leaves the machine.
import { generateKeyPairSync } from "node:crypto";
import { api, expect, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

// The lab's placeholders (server/test/fakeGcp.ts). Not real projects or keys.
const PROJECT = "lab-network-01";
const LOCKED = "lab-locked-01";
const EMAIL = `nerdpoll-reader@${PROJECT}.iam.gserviceaccount.com`;
const PSK = "placeholder-gcp-psk-never-stored-0001";
const PAIRING_KEY = "placeholder-gcp-pairing-key-never-stored";
const PRIVATE_KEY = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
/** A line of the private key's body: it must never appear on a page or in an API answer. */
const KEY_LINE = PRIVATE_KEY.split("\n")[2] ?? "";
const KEY_FILE = JSON.stringify({
  type: "service_account",
  project_id: PROJECT,
  private_key_id: "0000000000000000000000000000000000000001",
  private_key: PRIVATE_KEY,
  client_email: EMAIL,
  client_id: "100000000000000000001",
  token_uri: "https://oauth2.googleapis.com/token",
});

/** Form controls in the open dialog that no label names. */
async function unlabeled(page: import("@playwright/test").Page): Promise<string[]> {
  return page.locator(".modal").evaluate((modal) =>
    [...modal.querySelectorAll<HTMLInputElement>("input:not([type=hidden]), select, textarea")]
      .filter((element) => !(element.labels && element.labels.length > 0) && !element.getAttribute("aria-label"))
      .map((element) => element.outerHTML.slice(0, 80)),
  );
}

async function deviceId(client: Api, name: string): Promise<number> {
  const found = (await client.get(`/devices?search=${encodeURIComponent(name)}`)).body.items.find((item: { name: string }) => item.name === name);
  expect(found, `${name} is in the inventory`).toBeTruthy();
  return found.id;
}

const section = (page: import("@playwright/test").Page, heading: string) => page.locator("section", { has: page.locator("h2", { hasText: heading }) });

test("Q1 Add GCP takes a pasted service account key with a label on every field, refuses what is not one, shows the service account and project but never the key, and Run test lists the project's networks", async ({ page }) => {
  await page.goto("/credentials");
  await page.getByRole("button", { name: "Add GCP" }).click();
  const modal = page.locator(".modal");
  expect(await unlabeled(page)).toEqual([]);
  await modal.getByLabel("Name", { exact: true }).fill("Lab GCP");
  await modal.getByLabel("Service account key (JSON)").fill('{"type": "authorized_user"}');
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal.locator(".banner-error")).toContainText('This is not a service account key: its "type" must be "service_account".');

  await modal.getByLabel("Service account key (JSON)").fill(KEY_FILE);
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".banner-ok")).toHaveText("Saved Lab GCP.");
  const row = page.locator("tr", { hasText: "Lab GCP" });
  await expect(row.locator(".pill")).toHaveText("GCP");
  await expect(row).toContainText(`Service account ${EMAIL} · project ${PROJECT} · key stored`);
  await expect(page.locator("body")).not.toContainText(KEY_LINE);
  const listed = (await api(page.request).get("/credentials")).body.items.find((item: { name: string }) => item.name === "Lab GCP");
  expect(listed).toMatchObject({ kind: "gcp", username: EMAIL, projectId: PROJECT, has: { secret: true } });
  expect(JSON.stringify(listed)).not.toContain(KEY_LINE);

  await row.getByRole("button", { name: "Test" }).click();
  await expect(modal.getByLabel("Device address or host name")).toHaveCount(0);
  await expect(modal).toContainText("lists the VPC networks in its key's project");
  await modal.getByRole("button", { name: "Run test" }).click();
  await expect(modal.locator(".banner").first()).toHaveText(`Signed in to GCP as ${EMAIL}. Project ${PROJECT} has 2 VPC networks.`);
  await expect(modal.locator("dl")).toContainText(PROJECT);
  await modal.locator(".form-actions").getByRole("button", { name: "Close" }).click();

  await row.getByRole("button", { name: "Edit" }).click();
  await expect(modal.getByLabel("Service account key (JSON)")).toHaveAttribute("placeholder", "Stored. Leave empty to keep it.");
  await expect(modal).toContainText(`Service account ${EMAIL} in project ${PROJECT}.`);
  await page.keyboard.press("Escape");
});

test("Q2 a GCP network asks for a GCP credential and project IDs instead of targets, refuses one that is not a project ID, and keeps its kind", async ({ page }) => {
  await page.goto("/networks?size=100");
  await page.getByRole("button", { name: "Add network" }).click();
  const modal = page.locator(".modal");
  await modal.getByLabel("Name", { exact: true }).fill("GCP lab");
  await modal.getByLabel("Kind").selectOption("gcp");
  await expect(modal.getByLabel("Targets")).toHaveCount(0);
  await expect(modal.getByLabel("Regions")).toHaveCount(0);
  await expect(modal.locator("legend", { hasText: "SNMP" })).toHaveCount(0);
  await expect(modal.locator("legend", { hasText: "GCP" })).toBeVisible();
  expect(await unlabeled(page)).toEqual([]);
  // Only GCP credentials are offered.
  await expect(modal.getByLabel("GCP credential").locator("option", { hasText: "Lab Azure" })).toHaveCount(0);
  await modal.getByLabel("GCP credential").selectOption({ label: "Lab GCP" });
  const projects = modal.getByRole("textbox", { name: /^Projects/ });
  await projects.fill(`${PROJECT}\nprod`);
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal.locator(".banner-error")).toContainText('"prod" is not a project ID, which is 6 to 30 lowercase letters, digits, and hyphens, such as example-project.');
  await projects.fill(`${PROJECT}\n${LOCKED}`);
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".banner-ok")).toHaveText("Saved GCP lab.");

  const row = page.locator("tr", { hasText: "GCP lab" });
  await expect(row.locator(".pill", { hasText: "GCP" })).toBeVisible();
  await expect(row).toContainText(`${PROJECT}, ${LOCKED}`);
  const network = (await api(page.request).get("/networks")).body.items.find((item: { name: string }) => item.name === "GCP lab");
  expect(network).toMatchObject({ kind: "gcp", cloudScope: `${PROJECT}\n${LOCKED}`, includeInstances: false, targets: "" });

  await row.getByRole("button", { name: "Edit" }).click();
  await expect(modal.getByLabel("Kind")).toBeDisabled();
  await expect(modal.getByText("Include VM instances")).toBeVisible();
  await page.keyboard.press("Escape");
});

test("Q3 a GCP scan signs in as the service account, reads each project, logs the one it could not read, and counts projects and resources", async ({ page }) => {
  await page.goto("/networks?size=100");
  await page.locator("tr", { hasText: "GCP lab" }).getByRole("button", { name: "Scan now" }).click();
  await page.waitForURL(/\/scans\/\d+$/);
  const runId = Number(page.url().split("/").pop());
  const log = page.locator("pre");
  await expect(log).toContainText("Done: 1 project of 2 read, 8 resources, 8 new.", { timeout: 30_000 });
  await expect(log).toContainText(`Signing in to GCP as ${EMAIL} with Lab GCP.`);
  await expect(log).toContainText(`${PROJECT}: 8 resources (2 VPC networks, 3 subnets, 1 Cloud Router, 2 VPN gateways, 3 VPN tunnels, 1 VLAN attachment, 2 forwarding rules).`);
  await expect(log).toContainText(`${LOCKED}: could not be read: PERMISSION_DENIED: Required 'compute.networks.list' permission for 'projects/${LOCKED}'. NerdPoll keeps what it found there before.`);
  const stats = page.locator(".stats");
  await expect(stats).toContainText("Projects read");
  await expect(stats).toContainText("Resources found");
  for (const key of [KEY_LINE, PSK, PAIRING_KEY]) await expect(page.locator("body")).not.toContainText(key);
  const run = (await api(page.request).get(`/scans/${runId}`)).body;
  expect(run.run).toMatchObject({ status: "completed", networkKind: "gcp", hostsTotal: 2, hostsDone: 2, devicesFound: 8 });
  for (const key of [KEY_LINE, PSK, PAIRING_KEY]) expect(JSON.stringify(run)).not.toContain(key);
});

test("Q4 a Cloud Router's page shows its project, region, and BGP AS, its BGP sessions as routing peers learned by GCP, and cloud links to its VPN gateway, VLAN attachment, and VPC network", async ({ page }) => {
  const client = api(page.request);
  await page.goto(`/devices/${await deviceId(client, "cr-central")}`);
  await expect(page.locator("h1")).toHaveText("cr-central");
  const cloud = section(page, "Cloud");
  await expect(cloud.locator("dt", { hasText: "Project" })).toBeVisible();
  await expect(cloud).toContainText(PROJECT);
  await expect(cloud.locator("dt", { hasText: "Region or zone" })).toBeVisible();
  await expect(cloud).toContainText("us-central1");
  await expect(cloud).toContainText("64512");
  await expect(cloud.locator("tr", { hasText: "192.0.2.0/24" })).toContainText("169.254.10.2");
  await expect(section(page, "Polling")).toContainText("GCP");

  const peers = section(page, "Routing peers");
  await expect(peers.locator("h2")).toHaveText("Routing peers (3)");
  const up = peers.locator("tr", { hasText: "169.254.10.2" });
  await expect(up).toContainText("if-tunnel-0");
  await expect(up).toContainText("65010");
  await expect(up).toContainText("Established");
  await expect(up.locator(".pill", { hasText: /^GCP$/ })).toBeVisible();
  await expect(peers.locator("tr", { hasText: "169.254.11.2" })).toContainText("Active");

  const links = section(page, "Links");
  await expect(links.locator("tr", { hasText: "VLAN 100" })).toContainText("ic-vlan-100");
  await expect(links.locator("tr", { hasText: "prod-network" })).toContainText("Cloud Router");
  const tunnel = links.locator("tr", { hasText: "BGP over IPsec" }).filter({ hasText: "if-tunnel-0" });
  await expect(tunnel.locator(".pill")).toHaveText("Cloud");
  await tunnel.getByRole("link", { name: "ha-vpn-central" }).click();
  await expect(page.locator("h1")).toHaveText("ha-vpn-central");
  await expect(section(page, "Interfaces").locator("tr", { hasText: "203.0.113.20/32" })).toContainText("interface 0");
  const ipsec = section(page, "Links").locator("tr", { hasText: "IPsec tunnel" });
  await expect(ipsec).toHaveCount(2);
  // tunnel-0's peer, 203.0.113.46, is wan-rtr1 (scanned with the WAN); tunnel-1's, .45, is no polled device.
  await expect(ipsec.filter({ hasText: "tunnel-0" })).toContainText("wan-rtr1");
  await expect(ipsec.filter({ hasText: "tunnel-1" })).toContainText("branch-peer");

  await page.goto(`/devices/${await deviceId(client, "prod-network")}`);
  const app = section(page, "Interfaces").locator("tr", { hasText: "198.51.100.33/28" });
  await expect(app).toContainText("us-central1/app");
  await expect(app).toContainText("2001:db8:c::/64");
  await expect(app).toContainText("prod-network");
  await expect(section(page, "Links").locator("tr", { hasText: "VPC peering" }).filter({ hasText: "partner-network" })).toContainText(`partner-network (partner-shared-01)`);
  await expect(section(page, "Links").locator("tr", { hasText: "VPC peering" }).filter({ hasText: "shared-network" }).getByRole("link", { name: "shared-network" })).toBeVisible();

  await page.goto(`/devices/${await deviceId(client, "ic-vlan-100")}`);
  await expect(section(page, "Cloud")).toContainText("Example Partner");
  await expect(section(page, "Links").locator("tr", { hasText: "Interconnect VLAN 100" })).toContainText("169.254.20.2");
  for (const key of [KEY_LINE, PSK, PAIRING_KEY]) await expect(page.locator("body")).not.toContainText(key);
});

test("Q5 Include VM instances adds the project's VMs at the next scan, and turning it off removes them", async ({ page }) => {
  const client = api(page.request);
  await page.goto("/networks?size=100");
  const row = page.locator("tr", { hasText: "GCP lab" });
  const modal = page.locator(".modal");
  const rescan = async () => {
    await row.getByRole("button", { name: "Scan now" }).click();
    await page.waitForURL(/\/scans\/\d+$/);
    await expect(page.locator("pre")).toContainText("Done:", { timeout: 30_000 });
    await page.goto("/networks?size=100");
  };
  const names = async () => {
    const networkId = (await client.get("/networks")).body.items.find((item: { name: string }) => item.name === "GCP lab").id;
    return ((await client.get(`/devices?networkId=${networkId}&pageSize=200`)).body.items as { name: string }[]).map((item) => item.name);
  };

  await row.getByRole("button", { name: "Edit" }).click();
  await modal.getByText("Include VM instances").click();
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal).toHaveCount(0);
  await rescan();
  expect(await names()).toEqual(expect.arrayContaining(["app-gce-1", "app-gce-2"]));
  const vm = (await client.get(`/devices/${await deviceId(client, "app-gce-1")}`)).body;
  expect(vm.device).toMatchObject({ platform: "GCP VM instance", model: "e2-medium", role: "server", managementIp: "198.51.100.34" });

  await row.getByRole("button", { name: "Edit" }).click();
  await modal.getByText("Include VM instances").click();
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal).toHaveCount(0);
  await rescan();
  const after = await names();
  expect(after).not.toContain("app-gce-1");
  expect(after).toContain("cr-central");
});
