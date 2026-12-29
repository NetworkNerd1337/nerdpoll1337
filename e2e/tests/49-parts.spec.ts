// Interfaces and endpoints across the inventory (#261), and the filters every page shares (#262). floor-sw1 has access
// ports with a printer and a phone on them (server/test/lab.ts); HQ devices has switches with trunks. This file adds its
// own network and a site on two devices, and takes both away at the end.
import type { Page } from "@playwright/test";
import { api, ensureCryptoScanned, ensureHqDevices, ensureNetwork, ensureUser, ensureV2c, expect, scan, signedIn, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

const NETWORK = "Parts floor";
const SWITCH = "floor-sw1.example.com";
const PRINTER = "00:00:5e:00:53:58";
/** The unknown NAS of 49-ai: it speaks TLS, and nothing polls it. */
const UNHELD = "198.51.100.52";
const SITE = "Lab east";

let networkId = 0;
let core = 0;
let before: { site: string } = { site: "" };

const panel = (page: Page) => page.getByRole("tabpanel");
const rows = (page: Page) => panel(page).locator("tbody tr");
const tab = (page: Page, name: string) => page.getByRole("tab", { name }).click();
async function csv(page: Page, name: string | RegExp = "Export CSV"): Promise<string[]> {
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name }).click();
  const stream = await (await download).createReadStream();
  let text = "";
  for await (const part of stream) text += String(part);
  return text.trimEnd().split("\r\n").slice(1);
}
const collecting = async (client: Api) => ((await client.get("/networks")).body.items as { id: number; collectEndpoints: boolean }[]).filter((item) => item.collectEndpoints);

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  await ensureUser(client, "vera");
  const hq = await ensureHqDevices(client);
  await ensureCryptoScanned(client);
  networkId = await ensureNetwork(client, NETWORK, { targets: `198.51.100.56\n${UNHELD}`, snmpCredentialIds: [await ensureV2c(client)], collectEndpoints: true, cryptoAllowed: true });
  expect((await scan(client, networkId)).status).toBe("completed");
  // An endpoint at an address no device holds, for what a site leaves out.
  const started = await client.post(`/networks/${networkId}/crypto-scan`, { scope: "all" });
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  await expect.poll(async () => (await client.get(`/crypto/scans/${started.body.scan.id}`)).body.scan.status, { timeout: 60_000 }).toBe("completed");
  const device = (await client.get(`/devices?networkId=${hq}&search=core1`)).body.items[0] as { id: number; site: string };
  core = device.id;
  before = { site: device.site };
  expect((await client.patch(`/devices/${core}`, { site: SITE })).status).toBe(200);
  await context.close();
});

test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  if (core) await client.patch(`/devices/${core}`, before);
  await client.del(`/networks/${networkId}`);
  await context.close();
});

test("D20 Interfaces lists the ports of every device: a VLAN's access ports and trunks, sorted, exported, and opened from a search", async ({ page }) => {
  await page.goto("/devices");
  await tab(page, "Interfaces");
  await panel(page).getByLabel("VLAN").fill("10");
  await panel(page).getByLabel("VLAN").press("Enter");
  await expect(panel(page)).toContainText("Access ports in VLAN 10, and every trunk that carries it.");
  await expect(rows(page).filter({ hasText: "Access 10" }).first()).toBeVisible();
  await page.goto(`${page.url()}&size=100`);
  await expect(rows(page).filter({ hasText: /Trunk 10,20/ }).first()).toBeVisible();
  for (const text of await rows(page).locator("td:nth-child(8)").allInnerTexts()) expect(text).toMatch(/^Access 10$|^Trunk (?:all VLANs|(?:.*,)?10\b)/);

  await panel(page).getByRole("button", { name: "Clear filters" }).click();
  await expect(panel(page).getByLabel("VLAN")).toHaveValue("");
  const device = panel(page).getByRole("combobox", { name: "Device" });
  await device.fill("floor-sw");
  await expect(panel(page).locator("datalist option")).toHaveCount(1);
  await device.press("Enter");
  await expect(panel(page)).toContainText(`Device: ${SWITCH}`);
  await expect(rows(page)).toHaveCount(4);

  // Sorted by name, and again the other way. The address holds it all.
  const name = panel(page).getByRole("columnheader", { name: "Name" });
  await name.getByRole("button").click();
  await expect(name).toHaveAttribute("aria-sort", "ascending");
  await expect(rows(page).first()).toContainText("Ethernet1");
  await name.getByRole("button").click();
  await expect(rows(page).first()).toContainText("Vlan100");
  await panel(page).getByLabel("Search interfaces").fill("ethernet");
  await expect(rows(page)).toHaveCount(3);
  await page.reload();
  await expect(page.getByRole("tab", { name: "Interfaces" })).toHaveAttribute("aria-selected", "true");
  await expect(panel(page).getByLabel("Search interfaces")).toHaveValue("ethernet");
  await expect(rows(page).locator("td:nth-child(2)")).toHaveText(["Ethernet3", "Ethernet2", "Ethernet1"]);
  expect((await csv(page)).map((line) => line.split(",")[4])).toEqual(["Ethernet3", "Ethernet2", "Ethernet1"]);
  await rows(page).first().getByRole("link", { name: SWITCH }).click();
  await expect(page.locator("h1")).toHaveText(SWITCH);

  // A search for devices leads to the ports and hosts it found.
  await page.goto("/devices?search=lobby");
  await expect(page.locator(".found-elsewhere")).toHaveText("Also found: 1 interface");
  await page.getByRole("link", { name: "1 interface" }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("Lobby printer");
  await page.goto(`/devices?search=${PRINTER}`);
  await page.getByRole("link", { name: "1 endpoint" }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText(PRINTER);
});

test("D21 Endpoints finds a host's port by its MAC address in any form, and says when no network collects endpoints", async ({ page, browser }) => {
  await page.goto("/devices?tab=endpoints");
  const search = panel(page).getByLabel("Search endpoints");
  for (const mac of ["00-00-5E-00-53-58", "0000.5e00.5358", "00005e005358"]) {
    await search.fill(mac);
    await expect(rows(page), mac).toHaveCount(1);
    await expect(rows(page).first().locator("td").first()).toHaveText(SWITCH);
    await expect(rows(page).first().locator("td").nth(1)).toHaveText("Ethernet2");
  }
  await search.fill("");
  await panel(page).getByRole("combobox", { name: "Network" }).selectOption({ label: NETWORK });
  await panel(page).getByLabel("Last seen").selectOption({ label: "Seen in 24 hours" });
  await expect(rows(page)).toHaveCount(2);
  await panel(page).getByLabel("VLAN").fill("20");
  await panel(page).getByLabel("VLAN").press("Enter");
  await expect(rows(page)).toHaveCount(1);
  await page.reload();
  await expect(rows(page)).toHaveCount(1);
  expect(await csv(page)).toEqual([expect.stringContaining(`${SWITCH},198.51.100.56,${NETWORK},Ethernet3,20,02:00:00:00:56:59`)]);

  // No network collects them: the answer of /api/networks without the setting.
  expect((await collecting(api(page.request))).length).toBeGreaterThan(0);
  const vera = await signedIn(browser, "vera");
  for (const viewed of [page, vera.page]) {
    await viewed.route("**/api/networks", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({ response, json: { ...body, items: body.items.map((item: object) => ({ ...item, collectEndpoints: false })) } });
    });
    await viewed.goto("/devices?tab=endpoints");
    await expect(panel(viewed)).toContainText("No network collects endpoints");
  }
  await expect(panel(page).getByRole("link", { name: "Networks" })).toHaveAttribute("href", "/networks");
  await expect(panel(vera.page).getByRole("link", { name: "Networks" })).toHaveCount(0);
  await expect(panel(vera.page)).toContainText("An administrator turns it on for a network.");
  await page.unrouteAll({ behavior: "wait" });
  await vera.page.unrouteAll({ behavior: "wait" });
  await vera.context.close();
});

test("D22 Devices filters by site, vendor, platform, OS version, and role, and the dashboard's platforms open it", async ({ page }) => {
  const client = api(page.request);
  await page.goto("/devices");
  const site = page.getByLabel("Site");
  await expect(site.locator("option", { hasText: SITE })).toHaveCount(1);
  await expect(site.locator("option").last()).toHaveText("None");
  await expect(page.getByLabel("OS version")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Clear filters" })).toHaveCount(0);
  await site.selectOption(SITE);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("core1.example.com");
  await expect(page).toHaveURL(/[?&]site=Lab(?:\+|%20)east/);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(site).toHaveValue("");

  const { filters } = (await client.get("/devices/filters")).body as { filters: Record<string, { values: string[] }> };
  const platform = filters.platform!.values[0]!;
  const versions = (await client.get(`/devices/filters?platform=${encodeURIComponent(platform)}`)).body.filters.osVersion as { values: string[]; none: boolean };
  await page.getByLabel("Platform").selectOption(platform);
  await expect(page.getByLabel("OS version").locator("option")).toHaveText(["Any version", ...versions.values, ...(versions.none ? ["None"] : [])]);
  const version = versions.values[0] ?? "none";
  await page.getByLabel("OS version").selectOption(version);
  const wanted = (await client.get(`/devices?platform=${encodeURIComponent(platform)}&osVersion=${encodeURIComponent(version)}&pageSize=200`)).body as { total: number; items: { name: string }[] };
  await expect(page).toHaveURL(/osVersion=/);
  await page.reload();
  await expect(page.getByLabel("Platform")).toHaveValue(platform);
  await expect(page.getByLabel("OS version")).toHaveValue(version);
  await expect(rows(page)).toHaveCount(Math.min(10, wanted.total));
  await page.getByRole("button", { name: "Export" }).click();
  const names = (await csv(page, /^Devices.*CSV/)).map((line) => line.split(",")[0]);
  expect(names).toEqual(wanted.items.map((item) => item.name));

  // Many filters on a phone, in both themes: nothing sticks out.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => localStorage.setItem("nerdpoll.appearance", value), theme);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(rows(page).first()).toBeVisible();
    for (const box of await Promise.all((await page.locator(".toolbar.filters > *").all()).map((item) => item.boundingBox()))) {
      if (box) expect(box.x + box.width).toBeLessThanOrEqual(390);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.goto("/dashboard");
  const bar = page.locator("#dashboard-vendors, section").filter({ has: page.getByRole("heading", { name: "Platforms" }) }).last().locator('a[href*="platform="]').first();
  const label = await bar.innerText();
  await bar.click();
  await expect(page.locator("h1")).toHaveText("Devices");
  await expect(page.getByLabel("Platform")).toHaveValue(label === "Unknown" ? "none" : label);
});

test("D23 a site narrows Changes, Crypto inventory, CBOM, and Checks, and each says what no device holds", async ({ page }) => {
  const client = api(page.request);
  const site = page.getByRole("combobox", { name: "Site" });
  await page.goto("/crypto?tab=endpoints");
  await site.selectOption(SITE);
  const { summary } = (await client.get(`/crypto/summary?site=${encodeURIComponent(SITE)}`)).body as { summary: { endpoints: number; withoutDevice: number } };
  expect(summary.endpoints).toBeGreaterThan(0);
  expect(summary.withoutDevice).toBeGreaterThan(0);
  const left = new RegExp(`^${summary.withoutDevice} endpoints? (?:is|are) left out: no one device holds`);
  await expect(page.locator(".crypto-overview")).toContainText(new RegExp(left.source.slice(1)));
  await page.reload();
  await expect(site).toHaveValue(SITE);
  for (const text of await rows(page).allInnerTexts()) expect(text).toContain("core1.example.com");
  expect(await csv(page)).toHaveLength(summary.endpoints);

  await page.goto(`/cbom?site=${encodeURIComponent(SITE)}`);
  await expect(site).toHaveValue(SITE);
  await expect(panel(page).getByText(left)).toBeVisible();
  const assets = (await client.get(`/crypto/cbom/assets?site=${encodeURIComponent(SITE)}`)).body.total as number;
  expect(await csv(page)).toHaveLength(assets);
  await tab(page, "Policies");
  await expect(site).toHaveValue(SITE);
  await expect(panel(page).getByText(left)).toBeVisible();
  await page.getByRole("button", { name: "Clear network and site" }).click();
  await expect(panel(page).getByText(left)).toHaveCount(0);

  await page.goto("/changes?range=all");
  await site.selectOption(SITE);
  const changes = (await client.get(`/changes?site=${encodeURIComponent(SITE)}`)).body as { total: number; withoutDevice: number };
  expect(changes.total).toBeGreaterThan(0);
  await page.reload();
  await expect(page.locator(".change-summary")).toContainText(`${changes.total} change`);
  expect(await csv(page)).toHaveLength(changes.total);
  if (changes.withoutDevice > 0) await expect(page.locator("main")).toContainText(new RegExp(`${changes.withoutDevice.toLocaleString("en-US")} changes? (?:is|are) left out: its device was deleted`));

  await page.goto(`/checks?site=${encodeURIComponent(SITE)}`);
  await expect(site).toHaveValue(SITE);
  await expect(page.getByRole("button", { name: "Clear filters" })).toBeVisible();
});
