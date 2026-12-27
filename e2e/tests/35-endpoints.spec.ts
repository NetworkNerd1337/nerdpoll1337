// Endpoints at the edge (#34): the "HQ devices" network collects endpoints. access1
// (192.0.2.21) reports its forwarding table per VLAN, as a Catalyst does: two
// hosts on Gi1/0/5 in VLAN 10, and a MAC behind its uplink that is left out.
// core1's ARP table names one of the hosts (server/test/lab.ts). The last test
// turns collection off again, so later files see "HQ devices" as before. (Not
// the HQ network: scanning it would take the devices from "HQ devices".)
import { api, ensureHqDevices, expect, test, waitForRun, type Api, openSettings } from "./lab.js";

test.describe.configure({ mode: "serial" });

const SWITCH = "access1.example.com";
const HOST = "02:00:00:a1:00:01";
const QUIET_HOST = "02:00:00:a1:00:03";
const BEHIND_UPLINK = "02:00:00:a1:00:99";
const HOST_IP = "192.0.2.161";

const NETWORK = "HQ devices";

async function hq(client: Api): Promise<{ id: number; collectEndpoints: boolean }> {
  await ensureHqDevices(client);
  return (await client.get("/networks")).body.items.find((item: { name: string }) => item.name === NETWORK);
}

async function switchId(client: Api): Promise<number> {
  const found = (await client.get(`/devices?search=${encodeURIComponent(SWITCH)}`)).body.items.find((item: { name: string }) => item.name === SWITCH);
  expect(found, `${SWITCH} is in the inventory`).toBeTruthy();
  return found.id;
}

/** The network's row: other networks' names and sites also say HQ. */
const hqRow = (page: import("@playwright/test").Page) => page.locator("tr").filter({ has: page.locator("td > strong", { hasText: /^HQ devices$/ }) });

const endpointsCard = (page: import("@playwright/test").Page) => page.locator("section", { has: page.locator("h2", { hasText: /^Endpoints/ }) });

test("J1 Collect endpoints is off by default, and Edit turns it on for HQ devices; a scan logs what it found", async ({ page }) => {
  const client = api(page.request);
  expect((await hq(client)).collectEndpoints).toBe(false);
  await page.goto("/networks?size=100");
  await hqRow(page).getByRole("button", { name: "Edit" }).click();
  const modal = page.locator(".modal");
  const box = modal.getByRole("checkbox", { name: /Collect endpoints/ });
  await expect(box).not.toBeChecked();
  await expect(modal).toContainText("MAC and IP addresses of people's computers and phones are personal data in some places");
  await box.check();
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(page.locator(".banner-ok")).toHaveText("Saved HQ devices.");
  expect((await hq(client)).collectEndpoints).toBe(true);

  await hqRow(page).getByRole("button", { name: "Scan now" }).click();
  await page.waitForURL(/\/scans\/\d+$/);
  const runId = Number(page.url().split("/").pop());
  expect((await waitForRun(client, runId)).status).toBe("completed");
  await page.reload();
  const main = page.locator("main");
  await expect(main).toContainText("192.0.2.21: 2 endpoints on its access ports.");
  await expect(main).toContainText("Endpoints: 2 endpoints on 1 device, 1 with an IP address from the ARP tables.");
});

test("J2 the switch's page lists its endpoints by port, without the MAC behind its uplink, and the filter narrows them", async ({ page }) => {
  await page.goto(`/devices/${await switchId(api(page.request))}`);
  await expect(page.locator("h1")).toHaveText(SWITCH);
  const card = endpointsCard(page);
  await expect(card.locator("h2")).toHaveText("Endpoints (2)");
  const rows = card.locator("tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).locator("td")).toHaveText(["GigabitEthernet1/0/5", "10", HOST, HOST_IP, /just now|ago/]);
  await expect(rows.nth(1).locator("td").nth(2)).toHaveText(QUIET_HOST);
  await expect(rows.nth(1).locator("td").nth(3)).toHaveText("—");
  await expect(card).not.toContainText(BEHIND_UPLINK);

  const filter = card.getByLabel("Filter endpoints");
  await filter.fill("0200.00a1.0003");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(QUIET_HOST);
  await filter.fill(HOST_IP);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(HOST);
  await filter.fill("no-such-host");
  await expect(rows).toHaveCount(0);
  await expect(card).toContainText("No endpoint matches the filter.");
});

test("J3 Devices search finds the switch by an endpoint's MAC, in any form, or IP address", async ({ page }) => {
  await page.goto("/devices");
  const search = page.getByLabel("Search devices");
  const rows = page.locator("tbody tr");
  for (const term of ["0200.00a1.0001", "02-00-00-A1-00-03", HOST_IP]) {
    await search.fill(term);
    await expect(rows, term).toHaveCount(1);
    await expect(rows.first(), term).toContainText(SWITCH);
  }
  await search.fill(BEHIND_UPLINK);
  await expect(rows).toHaveCount(0);
});

test("J4 Settings saves Endpoints kept per device and Endpoint retention, and refuses values out of range", async ({ page }) => {
  const client = api(page.request);
  const before = (await client.get("/settings")).body.settings;
  await openSettings(page);
  const card = page.locator("section", { has: page.locator("h2", { hasText: "Scanning" }) });
  await expect(card.getByLabel("Endpoints kept per device")).toHaveValue(String(before.endpointsPerDevice));
  await card.getByLabel("Endpoints kept per device").fill("5000");
  await card.getByLabel("Endpoint retention (days)").fill("14");
  await card.getByRole("button", { name: "Save settings" }).click();
  await expect(card.locator(".banner-ok")).toHaveText("Saved settings.");
  expect((await client.get("/settings")).body.settings).toMatchObject({ endpointsPerDevice: 5000, endpointRetentionDays: 14 });
  await page.reload();
  await expect(card.getByLabel("Endpoint retention (days)")).toHaveValue("14");
  // The server refuses what the field's own limits would also stop.
  expect((await client.put("/settings", { endpointRetentionDays: 0 })).status).toBe(400);
  expect((await client.put("/settings", { endpointsPerDevice: before.endpointsPerDevice, endpointRetentionDays: before.endpointRetentionDays })).status).toBe(200);
});

test("J5 turning Collect endpoints off warns, then deletes the network's endpoints", async ({ page }) => {
  const client = api(page.request);
  const id = await switchId(client);
  await page.goto("/networks?size=100");
  await hqRow(page).getByRole("button", { name: "Edit" }).click();
  const modal = page.locator(".modal");
  await modal.getByRole("checkbox", { name: /Collect endpoints/ }).uncheck();
  await expect(modal.locator(".banner-warn")).toHaveText("Saving deletes the endpoints already collected in this network.");
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(page.locator(".banner-ok")).toHaveText("Saved HQ devices.");
  expect((await hq(client)).collectEndpoints).toBe(false);
  expect((await client.get(`/devices/${id}/endpoints`)).body.items).toEqual([]);

  await page.goto(`/devices/${id}`);
  await expect(page.locator("h1")).toHaveText(SWITCH);
  await expect(endpointsCard(page)).toHaveCount(0);
});
