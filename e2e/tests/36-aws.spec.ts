// An AWS account, read through the lab's fake AWS seam: one account whose
// us-east-1 reads and whose eu-west-1 refuses. Nothing leaves the machine.
import { api, expect, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

// The lab's placeholder key (server/test/fakeAws.ts). Not a real key.
const KEY_ID = "AKIAPLACEHOLDER00001";
const SECRET = "placeholder-aws-secret-access-key-0001";
const PSK = "placeholder-psk-never-stored-0001";
const ACCOUNT = "111122223333";
const PROD_VPC = "vpc-0a1b2c3d4e5f60001";
const PROD_SUBNET_A = "subnet-0a1b2c3d4e5f60011";
const TGW = "tgw-0a1b2c3d4e5f60001";
const TGW_PROD = "tgw-attach-0a1b2c3d4e5f60001";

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

test("A1 Add AWS saves an access key with a label on every field, shows only the key ID, and Run test signs in without asking for a host", async ({ page }) => {
  await page.goto("/credentials");
  await page.getByRole("button", { name: "Add AWS" }).click();
  const modal = page.locator(".modal");
  expect(await unlabeled(page)).toEqual([]);
  await modal.getByLabel("Name", { exact: true }).fill("Lab AWS");
  await modal.getByLabel("Access key ID").fill("akia-lowercase-key");
  await modal.getByLabel("Secret access key").fill(SECRET);
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal.locator(".banner-error")).toContainText("The access key ID is 16 to 128 capital letters and digits");

  await modal.getByLabel("Access key ID").fill(KEY_ID);
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".banner-ok")).toHaveText("Saved Lab AWS.");
  const row = page.locator("tr", { hasText: "Lab AWS" });
  await expect(row).toContainText("AWS");
  await expect(row).toContainText(`Key ${KEY_ID}`);
  await expect(page.locator("body")).not.toContainText(SECRET);

  await row.getByRole("button", { name: "Test" }).click();
  await expect(modal.getByLabel("Device address or host name")).toHaveCount(0);
  await modal.getByRole("button", { name: "Run test" }).click();
  await expect(modal.locator(".banner").first()).toHaveText(`Signed in to AWS account ${ACCOUNT}.`);
  await expect(modal.locator("dl")).toContainText(`arn:aws:iam::${ACCOUNT}:user/nerdpoll`);
  await modal.locator(".form-actions").getByRole("button", { name: "Close" }).click();

  await row.getByRole("button", { name: "Edit" }).click();
  await expect(modal.getByLabel("Secret access key")).toHaveAttribute("placeholder", "Stored. Leave empty to keep it.");
  await expect(modal.getByLabel("Secret access key")).toHaveValue("");
  await page.keyboard.press("Escape");
});

test("A2 an AWS network asks for an AWS credential and regions instead of targets, refuses a bad region name, and its kind is fixed once saved", async ({ page }) => {
  await page.goto("/networks?size=100");
  await page.getByRole("button", { name: "Add network" }).click();
  const modal = page.locator(".modal");
  await modal.getByLabel("Name", { exact: true }).fill("AWS prod");
  await modal.getByLabel("Kind").selectOption("aws");
  await expect(modal.getByLabel("Targets")).toHaveCount(0);
  await expect(modal.locator("legend", { hasText: "SNMP" })).toHaveCount(0);
  expect(await unlabeled(page)).toEqual([]);
  await modal.getByLabel("AWS credential").selectOption({ label: "Lab AWS" });
  await modal.getByLabel("Regions").fill("us-east-1\neu-west");
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal.locator(".banner-error")).toContainText('"eu-west" is not an AWS region name such as us-east-1.');
  await modal.getByLabel("Regions").fill("us-east-1\neu-west-1");
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".banner-ok")).toHaveText("Saved AWS prod.");

  const row = page.locator("tr", { hasText: "AWS prod" });
  await expect(row).toContainText("us-east-1, eu-west-1");
  await expect(row.locator(".pill", { hasText: "AWS" })).toBeVisible();
  const network = (await api(page.request).get("/networks")).body.items.find((item: { name: string }) => item.name === "AWS prod");
  expect(network).toMatchObject({ kind: "aws", cloudScope: "us-east-1\neu-west-1", includeInstances: false, targets: "" });

  await row.getByRole("button", { name: "Edit" }).click();
  await expect(modal.getByLabel("Kind")).toBeDisabled();
  await page.keyboard.press("Escape");
});

test("A3 an AWS scan reads each region, logs the region it could not read, and counts regions and resources", async ({ page }) => {
  await page.goto("/networks?size=100");
  await page.locator("tr", { hasText: "AWS prod" }).getByRole("button", { name: "Scan now" }).click();
  await page.waitForURL(/\/scans\/\d+$/);
  runId = Number(page.url().split("/").pop());
  const log = page.locator("pre");
  await expect(log).toContainText("Done: 1 region of 2 read, 8 resources, 8 new.", { timeout: 30_000 });
  await expect(log).toContainText(`Signed in to AWS account ${ACCOUNT}.`);
  await expect(log).toContainText("us-east-1: 8 resources (2 VPCs, 3 subnets, 1 transit gateway, 3 gateways, 2 VPN tunnels).");
  await expect(log).toContainText("eu-west-1: could not be read: UnauthorizedOperation: You are not authorized to perform this operation. NerdPoll keeps what it found there before.");
  const stats = page.locator(".stats");
  await expect(stats).toContainText("Regions read");
  await expect(stats).toContainText("Resources found");
  await expect(stats).toContainText("New resources");
  await expect(page.locator("body")).not.toContainText(SECRET);
  await expect(page.locator("body")).not.toContainText(PSK);
  const run = (await api(page.request).get(`/scans/${runId}`)).body;
  expect(run.run).toMatchObject({ status: "completed", networkKind: "aws", hostsTotal: 2, hostsDone: 2, devicesFound: 8 });
  expect(JSON.stringify(run)).not.toContain(PSK);
});

test("A4 a VPC's page shows its Cloud card with routes, its subnets with their VRF, and cloud links to the transit gateway", async ({ page }) => {
  const id = await deviceId(api(page.request), "prod-vpc");
  await page.goto(`/devices/${id}`);
  await expect(page.locator("h1")).toHaveText("prod-vpc");
  const cloud = section(page, "Cloud");
  await expect(cloud).toContainText(PROD_VPC);
  await expect(cloud).toContainText(ACCOUNT);
  await expect(cloud).toContainText("us-east-1");
  await expect(cloud).toContainText("198.51.100.128/26, 2001:db8:a::/56");
  await expect(cloud.locator("tr", { hasText: "192.0.2.0/24" })).toContainText(TGW);
  await expect(cloud.locator("tr", { hasText: "192.0.2.0/24" })).toContainText("prod-main (main)");
  await expect(section(page, "Polling")).not.toContainText("SNMP");

  const interfaces = section(page, "Interfaces");
  await expect(interfaces.locator("th", { hasText: "VRF" })).toBeVisible();
  const subnet = interfaces.locator("tr", { hasText: PROD_SUBNET_A });
  await expect(subnet).toContainText("prod-app-a, us-east-1a");
  await expect(subnet).toContainText("198.51.100.129/27");
  await expect(subnet).toContainText("prod-vpc");

  const links = section(page, "Links");
  const toTgw = links.locator("tr", { hasText: "core-tgw" });
  await expect(toTgw.locator(".pill")).toHaveText("Cloud");
  await expect(toTgw).toContainText(TGW_PROD);
  await toTgw.getByRole("link", { name: "core-tgw" }).click();
  await expect(page.locator("h1")).toHaveText("core-tgw");
  const tunnels = section(page, "Links").locator("tr", { hasText: "IPsec tunnel" });
  await expect(tunnels).toHaveCount(2);
  // The customer gateway's address, 203.0.113.46, is wan-rtr1's (scanned with the WAN): the tunnels end there.
  await expect(tunnels.first()).toContainText("wan-rtr1");
  await expect(tunnels.first()).toContainText("GigabitEthernet0/0/1");
});

test("A5 Include EC2 instances adds the account's instances at the next scan, and turning it off removes them", async ({ page }) => {
  const client = api(page.request);
  await page.goto("/networks?size=100");
  const row = page.locator("tr", { hasText: "AWS prod" });
  const modal = page.locator(".modal");
  const rescan = async () => {
    await row.getByRole("button", { name: "Scan now" }).click();
    await page.waitForURL(/\/scans\/\d+$/);
    await expect(page.locator("pre")).toContainText("Done:", { timeout: 30_000 });
    await page.goto("/networks?size=100");
  };
  const names = async () => {
    const networkId = (await client.get("/networks")).body.items.find((item: { name: string }) => item.name === "AWS prod").id;
    return ((await client.get(`/devices?networkId=${networkId}&pageSize=200`)).body.items as { name: string }[]).map((item) => item.name);
  };

  await row.getByRole("button", { name: "Edit" }).click();
  await modal.getByText("Include EC2 instances").click();
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal).toHaveCount(0);
  await rescan();
  expect(await names()).toEqual(expect.arrayContaining(["web-1", "web-2"]));
  const web = (await client.get(`/devices/${await deviceId(client, "web-1")}`)).body.device;
  expect(web).toMatchObject({ platform: "AWS EC2 instance", role: "server", managementIp: "198.51.100.150" });

  await row.getByRole("button", { name: "Edit" }).click();
  await modal.getByText("Include EC2 instances").click();
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal).toHaveCount(0);
  await rescan();
  const after = await names();
  expect(after).not.toContain("web-1");
  expect(after).toContain("prod-vpc");
});
