// The device search across ports (#252), and which device an address belongs to (#253), on the lab's `Loopbacks` network:
// lo-rtr1 with a loopback, and lo-gw1 and lo-gw2 with one gateway address between them (server/test/lab.ts).
import { api, ensureNetwork, ensureV2c, expect, scan, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

const LOOPBACK = "198.51.100.182";
const GATEWAY = "198.51.100.185";
let networkId = 0;
let router = 0;

test.beforeAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  networkId = await ensureNetwork(client, "Loopbacks", { targets: "198.51.100.181-185", snmpTimeoutMs: 250, snmpCredentialIds: [await ensureV2c(client)], cryptoAllowed: true });
  expect((await scan(client, networkId)).status).toBe("completed");
  router = (await client.get(`/devices?networkId=${networkId}&search=lo-rtr1`)).body.items[0].id;
  await admin.close();
});

test.afterAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  for (const device of (await client.get(`/devices?networkId=${networkId}`)).body.items as { id: number }[]) await client.del(`/devices/${device.id}`);
  await client.del(`/networks/${networkId}`);
  await admin.close();
});

test("D17 the device search finds a device by a port's address, description, or MAC, says by which, and lists an exact name first", async ({ page }) => {
  const client = api(page.request);
  await page.goto("/devices");
  const rows = page.locator("main tbody tr");
  const search = page.getByLabel("Search devices");
  for (const [text, match] of [
    [LOOPBACK, `Loopback0 · ${LOOPBACK}`],
    ["ec-4711", "GigabitEthernet0/0/1 · Example Carrier circuit EC-4711"],
    ["example carrier", "GigabitEthernet0/0/1 · Example Carrier circuit EC-4711 and 1 more"],
    ["0200.0000.4101", "GigabitEthernet0/0/0 · 02:00:00:00:41:01"],
  ] as const) {
    await search.fill(text);
    await expect(rows, text).toHaveCount(1);
    await expect(rows.first()).toContainText("lo-rtr1.example.com");
    await expect(rows.first().locator(".device-match")).toHaveText(match);
  }
  // A column that shows the match needs no line of its own.
  await search.fill("lo-gw");
  await expect(rows).toHaveCount(2);
  await expect(page.locator(".device-match")).toHaveCount(0);
  // The link opens the same list, and the export has the same devices.
  await page.goto(`/devices?search=${LOOPBACK}`);
  await expect(rows).toHaveCount(1);
  expect((await client.get(`/devices/export.json?search=${LOOPBACK}`)).body.devices.map((device: { name: string }) => device.name)).toEqual(["lo-rtr1.example.com"]);

  // The exact address first, until a column is chosen.
  await page.goto(`/devices?networkId=${networkId}&search=198.51.100.18`);
  await expect(rows).toHaveCount(3);
  await search.fill("lo-rtr1.example.com");
  await expect(rows.first()).toContainText("lo-rtr1.example.com");
  await expect(page.locator("th[aria-sort=ascending], th[aria-sort=descending]")).toHaveCount(0);
  await search.fill("");
  await expect(page.locator("th", { hasText: "Device" }).first()).toHaveAttribute("aria-sort", "ascending");

  // On a phone the line stays inside the table's card.
  await page.setViewportSize({ width: 390, height: 844 });
  await search.fill("example carrier");
  await expect(rows).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("K91 a crypto endpoint on a router's loopback names the router and its port, and an address two devices share names both and chooses neither", async ({ page }) => {
  const client = api(page.request);
  const before = (await client.get("/settings")).body.settings;
  expect((await client.put("/settings", { cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 64, cryptoPerHost: 4, cryptoTimeoutMs: 2000 })).status).toBe(200);
  try {
    const started = await client.post(`/networks/${networkId}/crypto-scan`, { scope: "all" });
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    await expect.poll(async () => (await client.get(`/crypto/scans?networkId=${networkId}`)).body.items[0].status, { timeout: 60_000 }).toBe("completed");
  } finally {
    await client.put("/settings", { cryptoConnectionsPerSecond: before.cryptoConnectionsPerSecond, cryptoMaxInFlight: before.cryptoMaxInFlight, cryptoPerHost: before.cryptoPerHost, cryptoTimeoutMs: before.cryptoTimeoutMs });
  }

  await page.goto(`/crypto?tab=endpoints&networkId=${networkId}`);
  const row = (address: string) => page.locator("main .crypto-table tbody tr", { hasText: `${address}:443` });
  await expect(row(LOOPBACK)).toContainText("lo-rtr1.example.com · Loopback0");
  await expect(row(LOOPBACK).getByRole("link", { name: "lo-rtr1.example.com" })).toHaveAttribute("href", `/devices/${router}`);
  await expect(row(GATEWAY)).toContainText("held by 2 devices: lo-gw1.example.com, lo-gw2.example.com");
  await expect(row(GATEWAY).getByRole("link")).toHaveCount(2);

  // The router's own page has it; the gateways' pages do not claim theirs.
  await page.goto(`/devices/${router}`);
  await expect(page.locator("section", { has: page.locator("h2", { hasText: "Cryptography" }) })).toContainText(`${LOOPBACK}:443HTTPS · Loopback0`);

  // Findings and the plan say the same.
  await page.goto(`/crypto?tab=findings&networkId=${networkId}&rule=tls-ssl3`);
  await expect(page.locator("main tbody tr", { hasText: `${GATEWAY}:443` }).first()).toContainText("held by 2 devices: lo-gw1.example.com, lo-gw2.example.com");
  const overlay = (await client.get(`/networks/${networkId}/topology?overlay=crypto`)).body.overlay.devices as { deviceId: number; endpoints: number }[];
  expect(overlay.filter((item) => item.endpoints > 0).map((item) => item.deviceId)).toEqual([router]);
});
