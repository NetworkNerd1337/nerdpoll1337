import { readFileSync } from "node:fs";
import { api, answerYes, ensureHqDevices, ensureNetwork, ensureV2c, expect, scan, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

const EDGE_KEY = "SHA256:LabEdge1HostKeyPlaceholder0000000000000000000";

/** The Edge network: edge1 answers SNMP without neighbors, so SSH fallback adds its upstream neighbor and pins a host key. */
async function ensureEdge(client: Api): Promise<number> {
  const credentials = (await client.get("/credentials")).body.items as { id: number; name: string }[];
  let sshId = credentials.find((item) => item.name === "Lab SSH")?.id;
  if (!sshId) {
    const created = await client.post("/credentials", { kind: "ssh", name: "Lab SSH", username: "nerdpoll", secrets: { secret: "placeholder-ssh-1" } });
    expect(created.status).toBe(201);
    sshId = created.body.credential.id as number;
  }
  const networkId = await ensureNetwork(client, "Edge", {
    site: "Edge",
    targets: "203.0.113.10",
    snmpCredentialIds: [await ensureV2c(client)],
    sshCredentialIds: [sshId],
    sshMode: "fallback",
  });
  expect((await scan(client, networkId)).status).toBe("completed");
  return networkId;
}

let hqNetwork = 0;
let edgeNetwork = 0;

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  hqNetwork = await ensureHqDevices(client);
  edgeNetwork = await ensureEdge(client);
  // Paging needs more devices than one page of 10: add the branch if this file runs alone.
  if ((await client.get("/devices")).body.total < 11) {
    const branch = await ensureNetwork(client, "Branch devices", { site: "Branch", targets: "198.51.100.1\n198.51.100.2\n198.51.100.20", snmpTimeoutMs: 500, snmpCredentialIds: [await ensureV2c(client)] });
    await scan(client, branch);
  }
  expect((await client.get("/devices")).body.total).toBeGreaterThanOrEqual(11);
  await context.close();
});

test("D2 the seven dashboard tiles sit on one row at 1280 pixels", async ({ page }) => {
  await page.goto("/dashboard");
  const tiles = page.locator(".stats .stat");
  await expect(tiles).toHaveCount(7);
  await expect(tiles.first().locator("strong")).not.toHaveText("—");
  const labels = (await tiles.locator("span").allInnerTexts()).map((text) => text.trim());
  expect(labels).toEqual(["Devices discovered", "Answering", "No management access", "Unreachable", "New in 24 hours", expect.stringMatching(/^Networks \(\d+ scheduled\)$/), "Scans running"]);
  const tops = await tiles.evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().top)));
  expect(new Set(tops).size, `tile tops ${tops.join(", ")}`).toBe(1);
  const total = (await api(page.request).get("/devices")).body.total;
  await expect(tiles.first().locator("strong")).toHaveText(String(total));
});

test("D3 the device table searches, filters, sorts by each column, and pages", async ({ page }) => {
  await page.goto("/devices");
  const rows = page.locator("tbody tr");
  const total = (await api(page.request).get("/devices")).body.total as number;
  await expect(page.locator(".pager")).toContainText(`${total}`);

  await page.getByLabel("Search devices").fill("core1");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("core1.example.com");
  await page.getByLabel("Search devices").fill("no-such-device");
  await expect(page.locator(".empty")).toHaveText("No devices match these filters.");
  await page.getByLabel("Search devices").fill("");
  await expect(rows).toHaveCount(Math.min(total, 10));

  await page.getByLabel("Status").selectOption("up");
  await expect(rows.first()).toBeVisible();
  for (const status of await rows.locator("td:nth-child(3)").allInnerTexts()) expect(status.trim()).toBe("up");
  await page.getByLabel("Status").selectOption("");

  const vendors = (await page.getByLabel("Vendor").locator("option").allInnerTexts()).slice(1);
  expect(vendors.length).toBeGreaterThan(1);
  await page.getByLabel("Vendor").selectOption({ label: vendors[0]! });
  await expect(rows.first()).toBeVisible();
  await expect.poll(async () => new Set((await rows.locator("td:nth-child(4)").allInnerTexts()).map((text) => text.trim()))).toEqual(new Set([vendors[0]]));
  await page.getByLabel("Vendor").selectOption("");

  await page.getByLabel("Network").selectOption({ label: "Edge" });
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("edge1.example.com");
  await page.getByLabel("Network").selectOption("");
  await expect(rows).toHaveCount(Math.min(total, 10));

  // Every column sorts, ascending then descending.
  const headers = ["Device", "Management IP", "Status", "Vendor", "Platform", "Model", "Network", "Last seen"];
  for (const label of headers) {
    const header = page.locator("th", { hasText: label });
    await header.getByRole("button").click();
    const first = label === "Last seen" ? "descending" : label === "Device" ? "descending" : "ascending";
    await expect(header, label).toHaveAttribute("aria-sort", first);
  }
  const ips = page.locator("tbody tr td:nth-child(2)");
  const ipHeader = page.locator("th", { hasText: "Management IP" });
  const key = (ip: string) => ip.split(".").map((part) => part.padStart(3, "0")).join(".");
  await ipHeader.getByRole("button").click();
  await expect(ipHeader).toHaveAttribute("aria-sort", "ascending");
  // The page shows the lowest addresses, in order: the first is the lowest of every device.
  const lowest = ((await api(page.request).get("/devices?pageSize=200")).body.items as { managementIp: string }[]).map((item) => key(item.managementIp)).sort()[0];
  await expect.poll(async () => (await ips.allInnerTexts()).map(key)).toEqual(expect.arrayContaining([lowest]));
  await expect.poll(async () => {
    const shown = (await ips.allInnerTexts()).map(key);
    return shown[0] === lowest && shown.join() === [...shown].sort().join();
  }).toBe(true);
  await ipHeader.getByRole("button").click();
  await expect(ipHeader).toHaveAttribute("aria-sort", "descending");
  await expect(ips.first()).toHaveText("203.0.113.10");

  // 10 a page to start; Next; then 20 a page, back on page 1.
  const pager = page.getByRole("navigation", { name: "Device pages" });
  await expect(pager.getByLabel("Per page")).toHaveValue("10");
  await expect(rows).toHaveCount(10);
  await expect(pager.locator(".pager-count")).toHaveText(`1–10 of ${total}`);
  await expect(pager).toContainText(`Page 1 of ${Math.ceil(total / 10)}`);
  await pager.getByRole("button", { name: "Next" }).click();
  await expect(pager).toContainText(`Page 2 of ${Math.ceil(total / 10)}`);
  await expect(pager.getByRole("button", { name: "Page 2", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(rows).toHaveCount(Math.min(10, total - 10));
  await pager.getByLabel("Per page").selectOption("20");
  await expect(rows).toHaveCount(Math.min(20, total));
  await expect(pager.locator(".pager-count")).toHaveText(`1–${Math.min(20, total)} of ${total}`);
});

test("D4 Export, then Devices as CSV, downloads the filtered list", async ({ page }) => {
  await page.goto("/devices");
  await page.getByLabel("Network").selectOption({ label: "Edge" });
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await page.getByRole("button", { name: "Export" }).click();
  const choice = page.getByRole("list", { name: "Export" }).getByRole("link", { name: /^Devices CSV/ });
  const [download] = await Promise.all([page.waitForEvent("download"), choice.click()]);
  expect(download.suggestedFilename()).toMatch(/\.csv$/);
  const lines = readFileSync(await download.path(), "utf8").trim().split(/\r?\n/);
  expect(lines).toHaveLength(2);
  expect(lines[1]).toContain("edge1.example.com");
  expect(lines.join("\n")).not.toContain("core1.example.com");
});

test("D5 a device page shows details, interfaces with status pills, and neighbors that link to known devices", async ({ page }) => {
  await page.goto("/devices");
  await page.getByRole("link", { name: "core1.example.com" }).click();
  await page.waitForURL(/\/devices\/\d+$/);
  await expect(page.locator("h1")).toHaveText("core1.example.com");
  const facts = page.locator("dl.facts").first();
  await expect(facts).toContainText("C9500-48Y4C");
  await expect(facts).toContainText("LAB0000A001");
  const interfaces = page.locator("section", { has: page.locator("h2", { hasText: "Interfaces (" }) });
  await expect(interfaces.locator("tbody tr")).toHaveCount(4);
  await expect(interfaces.locator("tbody tr .pill").first()).toBeVisible();
  await expect(interfaces).toContainText("192.0.2.1/");
  const neighbors = page.locator("section", { has: page.locator("h2", { hasText: "Neighbors (" }) });
  await expect(neighbors.locator("tbody tr")).toHaveCount(3);
  await expect(neighbors).toContainText("isp-edge.example.net");
  await expect(neighbors.getByRole("link", { name: "isp-edge.example.net" })).toHaveCount(0);
  await neighbors.getByRole("link", { name: "dist1.example.com" }).click();
  await expect(page.locator("h1")).toHaveText("dist1.example.com");
});

test("D6 Edit saves role and site, and a later scan keeps them", async ({ page }) => {
  const client = api(page.request);
  const dist2 = (await client.get("/devices?search=dist2")).body.items[0] as { id: number };
  await page.goto(`/devices/${dist2.id}`);
  await page.getByRole("button", { name: "Edit role & site" }).click();
  const modal = page.locator(".modal");
  await expect(modal.getByLabel("Role")).toBeFocused();
  await modal.getByLabel("Role").fill("distribution");
  await modal.getByLabel("Site").fill("HQ East");
  await modal.getByRole("button", { name: "Save device" }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".banner-ok")).toHaveText("Saved.");
  expect((await scan(client, hqNetwork)).status).toBe("completed");
  await page.reload();
  const facts = page.locator("dl.facts").first();
  await expect(facts.locator("dt:text-is('Role') + dd")).toHaveText("distribution");
  await expect(facts.locator("dt:text-is('Site') + dd")).toHaveText("HQ East");
});

test("D7 Delete asks first, returns to Devices, and a device that still answers comes back", async ({ page }) => {
  const client = api(page.request);
  const fw1 = (await client.get("/devices?search=fw1")).body.items[0] as { id: number };
  const asked: string[] = [];
  await page.goto(`/devices/${fw1.id}`);
  await page.getByRole("button", { name: "Delete" }).click();
  asked.push(await answerYes(page));
  await page.waitForURL("**/devices");
  expect(asked).toEqual(["Delete fw1.example.com? It comes back if a later scan finds it again."]);
  await expect(page.locator(".banner-error")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "fw1.example.com" })).toHaveCount(0);
  expect((await client.get("/devices?search=fw1")).body.items).toHaveLength(0);
  expect((await scan(client, hqNetwork)).status).toBe("completed");
  expect((await client.get("/devices?search=fw1")).body.items).toHaveLength(1);
});

test("D8 Forget host key clears the pinned SSH key", async ({ page }) => {
  const client = api(page.request);
  const edge1 = (await client.get("/devices?search=edge1")).body.items[0] as { id: number };
  const asked: string[] = [];
  await page.goto(`/devices/${edge1.id}`);
  const neighbors = page.locator("section", { has: page.locator("h2", { hasText: "Neighbors (" }) });
  await expect(neighbors).toContainText("upstream.example.net");
  await expect(neighbors).toContainText("CDP · SSH");
  const key = page.locator("dt:text-is('SSH host key') + dd");
  await expect(key).toContainText(EDGE_KEY);
  await key.getByRole("button", { name: "Forget host key" }).click();
  asked.push(await answerYes(page));
  await expect(page.locator(".banner-ok")).toHaveText("The host key was cleared.");
  expect(asked).toEqual(["Forget the stored SSH host key? The next SSH connection will trust whatever key the device presents."]);
  await expect(key).toHaveText("—");
  expect((await client.get(`/devices/${edge1.id}`)).body.device.sshHostKey).toBe("");
  // The next scan trusts and pins the key again.
  expect((await scan(client, edgeNetwork)).status).toBe("completed");
  expect((await client.get(`/devices/${edge1.id}`)).body.device.sshHostKey).toBe(EDGE_KEY);
});
