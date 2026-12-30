// The Checks page and the Map's Plans overlay (#257): every difference from NerdGram's cable maps and IP plans in one
// list, each once however many diagrams report it, for administrators and viewers, and counted the same on the Map.
// This file adds its own network and connection, and deletes both at the end.
import type { Page } from "@playwright/test";
import { NERDGRAM_TOKEN, NERDGRAM_URL, api, answerYes, ensureNetwork, ensureUser, ensureV2c, expect, scan, signedIn, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

const CONNECTION = "Checks NerdGram 2";
const NETWORK = "Difference site";
const MAP = "Differences/Wiring.cablemap.json";
const PLAN = "Differences/Addresses.ipplan.json";

let networkId = 0;
let consumerId = 0;
let sw1 = 0;
let sw2 = 0;

const table = (page: Page) => page.getByRole("table", { name: "Differences from the plans" });
const node = (page: Page, id: number) => page.locator(`svg.map .map-node[data-device-id="${id}"]`);

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  const lab = async (what: string, data: object) => expect((await context.request.post(`${NERDGRAM_URL}/lab/nerdgram/${what}`, { data })).ok()).toBe(true);
  await lab("cablemap", {
    path: MAP,
    cables: [
      { id: "D-101", a: { device: "df-sw1", port: "Gi1/0/1" }, b: { device: "df-sw2", port: "Gi1/0/9" } },
      { id: "D-104", a: { device: "df-sw1", port: "Gi1/0/4" }, b: { device: "df-fw1", port: "port1" } },
    ],
  });
  await lab("ipplan", { path: PLAN, plan: { name: "Difference addressing", subnets: [{ id: "mgmt", prefix: "203.0.113.48/28", name: "Management", vlan: "100", vrf: "", gateway: "", status: "Active" }], vlans: [], hosts: [] } });
  networkId = await ensureNetwork(client, NETWORK, { targets: "203.0.113.59, 203.0.113.60", snmpCredentialIds: [await ensureV2c(client)] });
  expect((await scan(client, networkId)).status).toBe("completed");
  const created = await client.post("/nerdgram", {
    name: CONNECTION,
    baseUrl: NERDGRAM_URL,
    allowHttp: true,
    token: NERDGRAM_TOKEN,
    folder: "Differences",
    allNetworks: false,
    networkIds: [networkId],
    combined: { name: "Differences together", networkIds: [networkId, await ensureNetwork(client, "Not scanned yet", { targets: "192.0.2.241", snmpCredentialIds: [await ensureV2c(client)] })] },
    autoSync: false,
    baselineKeep: 0,
    tagFacts: [],
    cableMaps: [MAP],
    ipPlans: [PLAN],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  consumerId = created.body.consumer.id;
  expect((await client.post(`/nerdgram/${consumerId}/sync`, {})).status).toBe(200);
  const devices = (await client.get(`/devices?networkId=${networkId}`)).body.items as { id: number; name: string }[];
  sw1 = devices.find((item) => item.name.startsWith("df-sw1"))!.id;
  sw2 = devices.find((item) => item.name.startsWith("df-sw2"))!.id;
  await ensureUser(client, "vera");
  await context.close();
});

test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  await client.del(`/nerdgram/${consumerId}`);
  await client.del(`/networks/${networkId}`);
  await context.close();
});

test("G35 Checks lists every difference from NerdGram's cable maps and IP plans once, filtered and exported, with when each plan was last checked", async ({ page }) => {
  await page.goto("/dashboard");
  await page.getByRole("group", { name: "Workspace" }).getByRole("link", { name: "Checks" }).click();
  await expect(page.locator("h1")).toHaveText("Checks");
  await page.getByLabel("Network").selectOption({ label: NETWORK });
  const rows = table(page).locator("tbody tr");
  await expect(page.locator(".change-summary")).toHaveText("3 differences with these filters.");
  await expect(rows.locator(".pill")).toHaveText(["Not planned", "Other port", "Not in map"]);
  const port = rows.filter({ hasText: "Other port" });
  await expect(port.locator("td").nth(0)).toContainText("df-sw1.example.com");
  await expect(port.locator("td").nth(1)).toHaveText("GigabitEthernet1/0/1");
  await expect(port.locator("td").nth(2)).toHaveText("D-101 records df-sw1 Gi1/0/1 to df-sw2 Gi1/0/9");
  await expect(port.locator("td").nth(3)).toHaveText("df-sw2.example.com GigabitEthernet1/0/1 (CDP)");
  // One row that names both diagrams.
  await expect(port.locator("td").nth(5)).toContainText(`${CONNECTION}: Differences/${NETWORK}.mmd`);
  await expect(port.locator("td").nth(5)).toContainText(`${CONNECTION}: Differences/Differences together.mmd`);
  await expect(port.getByRole("link", { name: "df-sw1.example.com" })).toHaveAttribute("href", `/devices/${sw1}`);
  await expect(rows.filter({ hasText: "Not planned" }).locator("td").nth(1)).toHaveText("GigabitEthernet1/0/48 198.51.100.253/30");

  // What is planned but not seen is a filter, kept in the address with the others.
  await page.getByLabel("Kind").selectOption("unseen");
  await expect(page.locator(".change-summary")).toHaveText("1 planned, but not seen with these filters.");
  await expect(rows).toContainText(["D-104"]);
  await page.reload();
  await expect(page.getByLabel("Kind")).toHaveValue("unseen");
  await expect(rows).toHaveCount(1);
  await page.getByLabel("Kind").selectOption("cabling");
  await expect(rows).toHaveCount(2);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Export CSV" }).click()]);
  expect(download.suggestedFilename()).toBe("nerdpoll-checks.csv");
  const csv = await (await download.createReadStream()).toArray().then((parts) => Buffer.concat(parts).toString("utf8"));
  expect(csv.trim().split("\r\n")).toHaveLength(3);

  // When each was checked; and once the plan is gone in NerdGram, why it could not be, with the last result kept.
  const plans = page.getByRole("table", { name: "Plans and cable maps" });
  await expect(plans.locator("tbody tr", { hasText: "Differences/" })).toHaveCount(4);
  const planRow = plans.locator("tbody tr", { hasText: PLAN }).first();
  await expect(planRow).toContainText("Difference addressing");
  await expect(planRow).toContainText("1 difference");
  expect((await page.request.post(`${NERDGRAM_URL}/lab/nerdgram/ipplan`, { data: { path: PLAN } })).ok()).toBe(true);
  expect((await api(page.request).post(`/nerdgram/${consumerId}/ipplans/check`, {})).status).toBe(200);
  await page.goto(`/checks?networkId=${networkId}`);
  await expect(page.locator(".banner-warn")).toContainText(/2 of \d+ checks failed the last time/);
  await expect(planRow).toContainText(`could not check`);
  await expect(planRow).toContainText(`NerdGram has no IP and VLAN plan ${PLAN}.`);
  await expect(rows).toHaveCount(3);
  await planRow.getByRole("button", { name: "Show the differences from Difference addressing" }).click();
  await expect(rows).toHaveCount(1);
  await expect(page).toHaveURL(/plan=/);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/checks");
  await expect(rows.first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

test("G36 a viewer lists, filters, and exports the differences, and sees no address of NerdGram", async ({ browser }) => {
  const viewer = await signedIn(browser, "vera");
  const { page } = viewer;
  await page.goto("/dashboard");
  await page.getByRole("group", { name: "Workspace" }).getByRole("link", { name: "Checks" }).click();
  await page.goto(`/checks?deviceId=${sw1}`);
  await expect(table(page).locator("tbody tr")).toHaveCount(3);
  await expect(page.locator(".pill", { hasText: "Device:" })).toContainText("df-sw1.example.com");
  expect(await page.locator("main").innerHTML()).not.toContain(NERDGRAM_URL);
  await expect(page.locator("main").getByRole("link", { name: "Settings & outputs" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /check/i })).toHaveCount(0);
  const csv = await page.request.get(`/api/checks/export.csv?deviceId=${sw1}`);
  expect(csv.status()).toBe(200);
  expect(await csv.text()).not.toContain(NERDGRAM_URL);
  expect(viewer.watched.problems).toEqual([]);
  await viewer.context.close();
});

test("G37 an accepted difference leaves Checks and its counts until someone stops accepting it", async ({ page }) => {
  await page.goto(`/checks?networkId=${networkId}`);
  const rows = table(page).locator("tbody tr");
  await expect(rows).toHaveCount(3);
  await rows.filter({ hasText: "Other port" }).getByRole("button", { name: "Accept" }).click();
  const dialog = page.getByRole("dialog", { name: "Accept this finding" });
  await expect(dialog).toContainText("df-sw1.example.com");
  await dialog.getByLabel("Reason").fill("Moved for the audit");
  await dialog.getByRole("button", { name: "Accept" }).click();
  await expect(rows.locator(".pill")).toHaveText(["Not planned", "Not in map"]);
  const map = page.getByRole("table", { name: "Plans and cable maps" }).locator("tbody tr", { hasText: MAP }).first();
  await expect(map).toContainText("1 difference");
  await expect(map).toContainText("1 accepted");
  await page.getByLabel("Accepted", { exact: true }).selectOption("true");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Moved for the audit");
  await rows.getByRole("button", { name: "Stop accepting" }).click();
  await answerYes(page);
  await expect(rows).toHaveCount(0);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.getByLabel("Network").selectOption({ label: NETWORK });
  await expect(rows).toHaveCount(3);
});

test("M18 the Plans overlay marks each device by its differences and the link that is cabled otherwise, as Checks counts them", async ({ page }) => {
  const listed = (await api(page.request).get(`/checks?deviceId=${sw1}`)).body.total as number;
  await page.goto(`/map?networkId=${networkId}`);
  await page.getByRole("group", { name: "Overlay" }).getByRole("button", { name: "Plans" }).click();
  await expect(page).toHaveURL(/overlay=plans/);
  await expect(node(page, sw1)).toHaveAttribute("data-overlay", "differs");
  await expect(node(page, sw1).locator(".map-ov-badge text")).toHaveText(String(listed));
  await expect(node(page, sw2)).toHaveAttribute("data-overlay", "planned");
  await expect(node(page, sw2).locator(".map-ov-badge text")).toHaveText("✓");
  const link = page.locator('svg.map .map-link[data-overlay="differs"]');
  // One goes to another port than its cable, and the other is on no cable map.
  await expect(link).toHaveCount(2);
  await expect(link.locator("title").filter({ hasText: "D-101 records df-sw1 Gi1/0/1 to df-sw2 Gi1/0/9." })).toHaveCount(1);
  expect(await link.first().locator(".map-link-line").evaluate((line) => getComputedStyle(line).strokeDasharray)).not.toBe("none");
  await expect(page.getByRole("list", { name: "Plans legend" }).locator("li")).toHaveCount(4);
  await expect(page.locator("main")).toContainText("Plans: 3 differences on 1 device, 2 links cabled otherwise; 1 as planned, 0 not checked.");

  await node(page, sw1).click();
  const detail = page.getByRole("region", { name: "Differences of df-sw1.example.com from the plans" });
  await expect(detail.locator("li")).toHaveCount(listed);
  await expect(detail.getByRole("link", { name: "Open in Checks" })).toHaveAttribute("href", `/checks?deviceId=${sw1}`);

  await page.getByRole("button", { name: "Tables" }).click();
  await expect(page.getByRole("table", { name: "Devices on the map" }).locator("thead th").last()).toHaveText("Plans");
  await expect(page.getByRole("table", { name: "Links on the map" })).toContainText("D-101 records");

  // No diagram draws this network, so there is nothing to compare.
  const wan = ((await api(page.request).get("/networks")).body.items as { id: number; name: string }[]).find((item) => item.name === "Changes")!;
  await page.goto(`/map?networkId=${wan.id}`);
  await expect(page.getByRole("group", { name: "Overlay" }).getByRole("button", { name: "Crypto" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Overlay" }).getByRole("button", { name: "Plans" })).toHaveCount(0);
});
