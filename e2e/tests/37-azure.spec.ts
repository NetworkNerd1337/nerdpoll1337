// Azure subscriptions, read through the lab's fake Azure seam: one tenant with
// a subscription that reads and one whose reads are refused. Nothing leaves
// the machine.
import { api, expect, test, type Api, addCredential } from "./lab.js";

test.describe.configure({ mode: "serial" });

// The lab's placeholders (server/test/fakeAzure.ts). Not real IDs or keys.
const TENANT = "aaaaaaaa-0000-4000-8000-000000000001";
const GOV_TENANT = "aaaaaaaa-0000-4000-8000-000000000002";
const CLIENT = "bbbbbbbb-0000-4000-8000-000000000001";
const SECRET = "placeholder-azure-client-secret-0001";
const PSK = "placeholder-azure-psk-never-stored-0001";
const ER_KEY = "placeholder-er-md5-key-never-stored";
const SERVICE_KEY = "placeholder-er-service-key-never-stored";
const SUB = "00000000-0000-0000-0000-000000000000";
const LOCKED = "00000000-0000-0000-0000-000000000002";

let runId = 0;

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

test("Z1 Add Azure saves a service principal with a label on every field, shows the tenant and application IDs but not the secret, and Run test lists the subscriptions", async ({ page }) => {
  await page.goto("/credentials");
  await addCredential(page, "Add Azure");
  const modal = page.locator(".modal");
  expect(await unlabeled(page)).toEqual([]);
  await modal.getByLabel("Name", { exact: true }).fill("Lab Azure");
  await modal.getByLabel("Directory (tenant) ID").fill("contoso.example.com");
  await modal.getByLabel("Application (client) ID").fill(CLIENT);
  await modal.getByLabel("Client secret").fill(SECRET);
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal.locator(".banner-error")).toContainText("The directory (tenant) ID is a GUID");

  await modal.getByLabel("Directory (tenant) ID").fill(TENANT);
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".banner-ok")).toHaveText("Saved Lab Azure.");
  const row = page.locator("tr", { hasText: "Lab Azure" });
  await expect(row.locator(".pill")).toHaveText("Azure");
  await expect(row).toContainText(`Tenant ${TENANT} · app ${CLIENT} · client secret stored`);
  await expect(page.locator("body")).not.toContainText(SECRET);

  await row.getByRole("button", { name: "Test" }).click();
  await expect(modal.getByLabel("Device address or host name")).toHaveCount(0);
  await expect(modal).toContainText("lists the subscriptions it can read");
  await modal.getByRole("button", { name: "Run test" }).click();
  await expect(modal.locator(".banner").first()).toHaveText(`Signed in to Azure tenant ${TENANT}. The credential can read 2 subscriptions.`);
  await expect(modal.locator("dl")).toContainText("lab-connectivity");
  await expect(modal.locator("dl")).toContainText(SUB);
  await expect(modal.locator("dl")).toContainText(LOCKED);
  await modal.locator(".form-actions").getByRole("button", { name: "Close" }).click();

  await row.getByRole("button", { name: "Edit" }).click();
  await expect(modal.getByLabel("Client secret")).toHaveAttribute("placeholder", "Stored. Leave empty to keep it.");
  await expect(modal.getByLabel("Directory (tenant) ID")).toHaveValue(TENANT);
  await page.keyboard.press("Escape");
});

test("Z6 an Azure credential for Azure Government signs in there, and another cloud needs the client secret again", async ({ page }) => {
  await page.goto("/credentials");
  await addCredential(page, "Add Azure");
  const modal = page.locator(".modal");
  await expect(modal.getByLabel("Cloud")).toHaveValue("public");
  await modal.getByLabel("Name", { exact: true }).fill("Lab Azure Gov");
  await modal.getByLabel("Cloud").selectOption({ label: "Azure Government (US)" });
  await modal.getByLabel("Directory (tenant) ID").fill(GOV_TENANT);
  await modal.getByLabel("Application (client) ID").fill(CLIENT);
  await modal.getByLabel("Client secret").fill(SECRET);
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal).toHaveCount(0);
  const row = page.locator("tr", { hasText: "Lab Azure Gov" });
  await expect(row).toContainText(`Azure Government · tenant ${GOV_TENANT}`);

  await row.getByRole("button", { name: "Test" }).click();
  await expect(modal).toContainText("NerdPoll signs in to Azure Government now");
  await modal.getByRole("button", { name: "Run test" }).click();
  await expect(modal.locator(".banner").first()).toHaveText(`Signed in to Azure Government tenant ${GOV_TENANT}. The credential can read 1 subscription.`);
  await modal.locator(".form-actions").getByRole("button", { name: "Close" }).click();

  await row.getByRole("button", { name: "Edit" }).click();
  await expect(modal.getByLabel("Cloud")).toHaveValue("usgovernment");
  await modal.getByLabel("Cloud").selectOption("china");
  await expect(modal).toContainText("Enter the client secret again");
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal.locator(".banner-error")).toContainText("NerdPoll does not send a stored one to another cloud.");
  await page.keyboard.press("Escape");

  // The rows after this one choose from the Azure credentials there are.
  const client = api(page.request);
  const saved = (await client.get("/credentials")).body.items.find((item: { name: string }) => item.name === "Lab Azure Gov");
  expect((await client.del(`/credentials/${saved.id}`)).status).toBe(200);
});

test("Z2 an Azure network asks for an Azure credential and optional subscription IDs instead of targets, refuses one that is not a GUID, and reads every subscription when none is listed", async ({ page }) => {
  await page.goto("/networks?size=100");
  await page.getByRole("button", { name: "Add network" }).click();
  const modal = page.locator(".modal");
  await modal.getByLabel("Name", { exact: true }).fill("Azure lab");
  await modal.getByLabel("Kind").selectOption("azure");
  await expect(modal.getByLabel("Targets")).toHaveCount(0);
  await expect(modal.getByLabel("Regions")).toHaveCount(0);
  await expect(modal.locator("legend", { hasText: "SNMP" })).toHaveCount(0);
  await expect(modal.locator("legend", { hasText: "Azure" })).toBeVisible();
  expect(await unlabeled(page)).toEqual([]);
  // Only Azure credentials are offered.
  await expect(modal.getByLabel("Azure credential").locator("option", { hasText: "Lab AWS" })).toHaveCount(0);
  await modal.getByLabel("Azure credential").selectOption({ label: "Lab Azure" });
  await modal.getByRole("textbox", { name: /^Subscriptions/ }).fill("prod-subscription");
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal.locator(".banner-error")).toContainText('"prod-subscription" is not a subscription ID, which is a GUID such as 00000000-0000-0000-0000-000000000000.');
  await modal.getByRole("textbox", { name: /^Subscriptions/ }).fill("");
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".banner-ok")).toHaveText("Saved Azure lab.");

  const row = page.locator("tr", { hasText: "Azure lab" });
  await expect(row.locator(".pill", { hasText: "Azure" })).toBeVisible();
  await expect(row).toContainText("Every subscription");
  const network = (await api(page.request).get("/networks")).body.items.find((item: { name: string }) => item.name === "Azure lab");
  expect(network).toMatchObject({ kind: "azure", cloudScope: "", includeInstances: false, targets: "" });

  await row.getByRole("button", { name: "Edit" }).click();
  await expect(modal.getByLabel("Kind")).toBeDisabled();
  await expect(modal.getByText("Include virtual machines")).toBeVisible();
  await page.keyboard.press("Escape");
});

test("Z3 an Azure scan reads each subscription, logs the one it could not read, and counts subscriptions and resources", async ({ page }) => {
  await page.goto("/networks?size=100");
  await page.locator("tr", { hasText: "Azure lab" }).getByRole("button", { name: "Scan now" }).click();
  await page.waitForURL(/\/scans\/\d+$/);
  runId = Number(page.url().split("/").pop());
  const log = page.locator("pre");
  await expect(log).toContainText("Done: 1 subscription of 2 read, 12 resources, 12 new.", { timeout: 30_000 });
  await expect(log).toContainText(`Signing in to Azure tenant ${TENANT} with Lab Azure.`);
  await expect(log).toContainText(`lab-connectivity (${SUB}): 12 resources (2 VNets, 6 subnets, 4 gateways, 1 ExpressRoute circuit, 1 VPN connection).`);
  await expect(log).toContainText(
    `lab-locked (${LOCKED}): could not be read: AuthorizationFailed: The client does not have authorization to perform action 'Microsoft.ResourceGraph/resources/read'. NerdPoll keeps what it found there before.`,
  );
  const stats = page.locator(".stats");
  await expect(stats).toContainText("Subscriptions read");
  await expect(stats).toContainText("Resources found");
  for (const key of [SECRET, PSK, ER_KEY, SERVICE_KEY]) await expect(page.locator("body")).not.toContainText(key);
  const run = (await api(page.request).get(`/scans/${runId}`)).body;
  expect(run.run).toMatchObject({ status: "completed", networkKind: "azure", hostsTotal: 2, hostsDone: 2, devicesFound: 12 });
  for (const key of [SECRET, PSK, ER_KEY, SERVICE_KEY]) expect(JSON.stringify(run)).not.toContain(key);
});

test("Z4 a VNet's page shows its Cloud card with subscription, location, and routes, its subnets with their VRF, and cloud links for peering, the VPN tunnel, and ExpressRoute", async ({ page }) => {
  const client = api(page.request);
  const id = await deviceId(client, "spoke-app");
  await page.goto(`/devices/${id}`);
  await expect(page.locator("h1")).toHaveText("spoke-app");
  const cloud = section(page, "Cloud");
  await expect(cloud.locator("dt", { hasText: "Subscription" })).toBeVisible();
  await expect(cloud).toContainText(SUB);
  await expect(cloud.locator("dt", { hasText: "Location" })).toBeVisible();
  await expect(cloud).toContainText("eastus");
  await expect(cloud).toContainText("203.0.113.192/27, 2001:db8:b::/56");
  await expect(cloud.locator("tr", { hasText: "0.0.0.0/0" })).toContainText("VirtualAppliance 203.0.113.148");
  await expect(section(page, "Polling")).toContainText("Azure");

  const interfaces = section(page, "Interfaces");
  const app = interfaces.locator("tr", { hasText: "203.0.113.193/28" });
  await expect(app).toContainText("app");
  await expect(app).toContainText("2001:db8:b:1::/64");
  await expect(app).toContainText("spoke-app");

  const links = section(page, "Links");
  await expect(links.locator("tr", { hasText: "hub connection" })).toContainText("core-hub");
  const peering = links.locator("tr", { hasText: "VNet peering" });
  await expect(peering.locator(".pill")).toHaveText("Cloud");
  await peering.getByRole("link", { name: "hub-vnet" }).click();
  await expect(page.locator("h1")).toHaveText("hub-vnet");
  const hubLinks = section(page, "Links");
  await expect(hubLinks.locator("tr", { hasText: "VNet peering" }).filter({ hasText: "partner-vnet" })).toContainText("peering hub-vnet");
  await hubLinks.locator("tr", { hasText: "GatewaySubnet" }).getByRole("link", { name: "hub-vpngw" }).click();
  await expect(page.locator("h1")).toHaveText("hub-vpngw");
  // The local network gateway's address, 198.51.100.1, is br-rtr1's (scanned with the branch): the tunnel ends there.
  await expect(section(page, "Links").locator("tr", { hasText: "IPsec tunnel" })).toContainText("br-rtr1");

  await page.goto(`/devices/${await deviceId(client, "corp-er")}`);
  await expect(section(page, "Cloud")).toContainText("Example Carrier");
  const vlan = section(page, "Links").locator("tr", { hasText: "ExpressRoute VLAN 200" });
  await expect(vlan).toHaveCount(2);
  await expect(vlan.first()).toContainText("198.51.100.245");
  await expect(section(page, "Links").locator("tr", { hasText: "hub-ergw" })).toContainText("ExpressRoute");
  for (const key of [PSK, ER_KEY, SERVICE_KEY]) await expect(page.locator("body")).not.toContainText(key);
});

test("Z5 Include virtual machines adds the subscription's VMs at the next scan, and turning it off removes them", async ({ page }) => {
  const client = api(page.request);
  await page.goto("/networks?size=100");
  const row = page.locator("tr", { hasText: "Azure lab" });
  const modal = page.locator(".modal");
  const rescan = async () => {
    await row.getByRole("button", { name: "Scan now" }).click();
    await page.waitForURL(/\/scans\/\d+$/);
    await expect(page.locator("pre")).toContainText("Done:", { timeout: 30_000 });
    await page.goto("/networks?size=100");
  };
  const names = async () => {
    const networkId = (await client.get("/networks")).body.items.find((item: { name: string }) => item.name === "Azure lab").id;
    return ((await client.get(`/devices?networkId=${networkId}&pageSize=200`)).body.items as { name: string }[]).map((item) => item.name);
  };

  await row.getByRole("button", { name: "Edit" }).click();
  await modal.getByText("Include virtual machines").click();
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal).toHaveCount(0);
  await rescan();
  expect(await names()).toEqual(expect.arrayContaining(["app-vm-1", "app-vm-2"]));
  const vm = (await client.get(`/devices/${await deviceId(client, "app-vm-1")}`)).body;
  expect(vm.device).toMatchObject({ platform: "Azure virtual machine", role: "server", managementIp: "203.0.113.196" });
  expect(JSON.stringify(vm)).not.toContain(PSK);

  await row.getByRole("button", { name: "Edit" }).click();
  await modal.getByText("Include virtual machines").click();
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal).toHaveCount(0);
  await rescan();
  const after = await names();
  expect(after).not.toContain("app-vm-1");
  expect(after).toContain("spoke-app");
});
