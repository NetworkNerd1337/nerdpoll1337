// Cabling checked against NerdGram's cable maps (#129): after a sync, NerdPoll sends NerdGram the
// CDP and LLDP neighbors of the devices it drew, and NerdGram compares them with the cable maps
// the diagram links, or the connection names. Diagrams and each device page show where they differ.
// This file adds its own network and connection, and deletes both at the end.
import type { Page } from "@playwright/test";
import { NERDGRAM_TOKEN, NERDGRAM_URL, answerYes, api, ensureNetwork, ensureV2c, exactly, expect, scan, test, openSettings } from "./lab.js";

test.describe.configure({ mode: "serial" });

const CONNECTION = "Cabling NerdGram";
const NETWORK = "Cabling site";
const PATH = `Cabling/${NETWORK}.mmd`;
const MAP = "Cabling/Wiring.cablemap.json";

const connections = (page: Page) => page.locator("section", { has: page.locator("h2", { hasText: "NerdGram connections" }) });

/** The cable map in the lab's NerdGram: Gi1/0/1 to cb-sw2, Gi1/0/2 to `second`, and Gi1/0/4 to a firewall no neighbor reports. */
const wiring = (page: Page, second: { device: string; port: string }) =>
  page.request.post(`${NERDGRAM_URL}/lab/nerdgram/cablemap`, {
    data: {
      path: MAP,
      cables: [
        { id: "C-101", a: { device: "cb-sw1", port: "Gi1/0/1" }, b: { device: "cb-sw2", port: "Gi0/1" } },
        { id: "C-102", a: { device: "cb-sw1", port: "Gi1/0/2" }, b: second },
        { id: "C-104", a: { device: "cb-sw1", port: "Gi1/0/4" }, b: { device: "cb-fw1", port: "port1" } },
      ],
      linkedFrom: [],
    },
  });

let networkId = 0;

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  networkId = await ensureNetwork(client, NETWORK, { targets: "203.0.113.54", snmpCredentialIds: [await ensureV2c(client)] });
  expect((await scan(client, networkId)).status).toBe("completed");
  const created = await client.post("/nerdgram", {
    name: CONNECTION,
    baseUrl: NERDGRAM_URL,
    allowHttp: true,
    token: NERDGRAM_TOKEN,
    folder: "Cabling",
    allNetworks: false,
    networkIds: [networkId],
    autoSync: false,
    baselineKeep: 0,
    tagFacts: [],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  // Checking cabling is on for a new connection, with no map of its own.
  expect(created.body.consumer.cableCheck).toBe(true);
  expect(created.body.consumer.cableMaps).toEqual([]);
  await context.close();
});

test("G16 A connection names its cable maps; a sync says how the neighbors compared, Diagrams lists each finding by kind, and Check cabling now checks again", async ({ page }) => {
  expect((await wiring(page, { device: "cb-sw2", port: "Gi0/2" })).ok()).toBe(true);
  await openSettings(page);
  const card = connections(page);
  const row = card.locator("tbody tr", { hasText: CONNECTION });

  // The form: Check cabling ticked, and the cable maps for a diagram that links none, one per line.
  await row.getByRole("button", { name: "Edit" }).click();
  const modal = page.locator(".modal");
  const settings = modal.locator(".cabling-settings");
  await expect(settings.locator("legend")).toHaveText("Cabling in NerdGram");
  await expect(settings.getByLabel("Check cabling against NerdGram’s cable maps")).toBeChecked();
  await expect(settings).toContainText("NerdGram reads the neighbor text and saves none of it.");
  const maps = settings.getByRole("textbox", { name: /^Cable maps/ });
  await expect(maps).toHaveValue("");
  await maps.fill(`${MAP}\n${MAP}\n`);
  // The textarea sits inside the fieldset's padding, below its hint: nothing overlaps.
  const box = (await settings.boundingBox())!;
  const field = (await maps.boundingBox())!;
  expect(field.x).toBeGreaterThan(box.x + 8);
  expect(field.x + field.width).toBeLessThan(box.x + box.width - 4);
  await modal.getByRole("button", { name: "Save connection" }).click();
  await expect(modal).toHaveCount(0);
  expect((await api(page.request).get("/nerdgram")).body.items.find((item: { name: string }) => item.name === CONNECTION).cableMaps).toEqual([MAP]);

  // Sync now: the result says how the neighbors compared with the map.
  await row.getByRole("button", { name: "Sync now" }).click();
  const sent = card.locator("ul li", { hasText: `${NETWORK} →` });
  await expect(sent).toContainText(`${NETWORK} → ${PATH}: Sent 1 device.`);
  await expect(sent).toContainText(`Cabling against ${MAP}: 1 matched, 2 differences, 1 recorded cable not seen.`);

  // Diagrams: a Cabling column, then a Cabling section with each finding, by kind.
  await row.getByRole("button", { name: "Diagrams" }).click();
  const diagram = modal.locator("tbody tr", { hasText: NETWORK }).first();
  await expect(modal.locator(".diagrams-table > thead th")).toHaveText(["Diagram", "Last sent", "Last sync", "Baseline", "Checks", "Cabling", "IP plans", ""]);
  await expect(diagram.locator(".cabling-cell .pill")).toHaveText(["2 differences", "1 not seen"]);
  const section = modal.locator(".cabling-section");
  await expect(section.getByRole("heading", { name: "Cabling", exact: true })).toBeVisible();
  const check = section.locator(".cabling-check");
  await expect(check).toHaveCount(1);
  await expect(check.getByRole("heading")).toHaveText(NETWORK);
  await expect(check).toContainText(`against ${MAP}`);
  await expect(check.locator(".cabling-count")).toHaveText(["3 neighbors", "1 matched", "2 differences", "1 not seen"]);
  await expect(check.locator("tr.cabling-kind")).toHaveText(["1 Another device than the map records", "1 No cable recorded", "1 Recorded, but no neighbor seen"]);
  const findings = check.locator("tr.cabling-finding");
  await expect(findings).toHaveCount(3);
  await expect(findings.nth(0)).toContainText("cb-sw1GigabitEthernet1/0/2");
  await expect(findings.nth(0)).toContainText("cb-sw3.example.com GigabitEthernet0/1");
  await expect(findings.nth(0)).toContainText("C-102");
  await expect(findings.nth(0)).toContainText("C-102 records cb-sw1 Gi1/0/2 to cb-sw2 Gi0/2.");
  await expect(findings.nth(1)).toContainText("cb-ap1.example.com GigabitEthernet0");
  await expect(findings.nth(1)).toContainText("No cable in use is recorded on either port.");
  await expect(findings.nth(2)).toContainText("GigabitEthernet1/0/4");
  await expect(findings.nth(2)).toContainText("cb-sw1 reports no neighbor on that port.");
  // A finding about a NerdPoll device links to its page.
  await expect(findings.nth(0).getByRole("link", { name: "cb-sw1" })).toHaveAttribute("href", /\/devices\/\d+$/);

  // In the dark theme the findings keep their contrast, and a difference keeps its red edge.
  const theme = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  const colors = await check.evaluate((item) => ({ ink: getComputedStyle(item).color, background: getComputedStyle(item).backgroundColor }));
  expect(colors.ink).not.toBe(colors.background);
  const edge = await findings.nth(0).locator("td").first().evaluate((cell) => getComputedStyle(cell).borderLeftColor);
  const warnEdge = await findings.nth(2).locator("td").first().evaluate((cell) => getComputedStyle(cell).borderLeftColor);
  expect(edge).not.toBe(warnEdge);
  await page.evaluate((value) => (value ? document.documentElement.setAttribute("data-theme", value) : document.documentElement.removeAttribute("data-theme")), theme);

  // The map is put right in NerdGram: Check cabling now checks again, without a sync.
  expect((await wiring(page, { device: "cb-sw3", port: "Gi0/1" })).ok()).toBe(true);
  await section.getByRole("button", { name: "Check cabling now" }).click();
  await expect(section.locator(".banner-ok")).toHaveText(`${NETWORK}: Cabling against ${MAP}: 2 matched, 1 difference, 1 recorded cable not seen.`);
  await expect(check.locator(".cabling-count")).toHaveText(["3 neighbors", "2 matched", "1 difference", "1 not seen"]);
  await expect(check.locator("tr.cabling-kind")).toHaveText(["1 No cable recorded", "1 Recorded, but no neighbor seen"]);
  await expect(diagram.locator(".cabling-cell .pill")).toHaveText(["1 difference", "1 not seen"]);
  await modal.locator(".form-actions").getByRole("button", { name: "Close" }).click();
  await expect(modal).toHaveCount(0);
});

test("X8 a cabling difference that was put right, and one that appears, are in the device's History and on Changes as found by a check", async ({ page }) => {
  const client = api(page.request);
  const device = (await client.get("/devices?search=cb-sw1")).body.items[0] as { id: number };
  const consumer = (await client.get("/nerdgram")).body.items.find((item: { name: string }) => item.name === CONNECTION).id as number;
  // G16 put C-102 right, so its difference was cleared. The first check, with three of them, was a baseline.
  await page.goto(`/devices/${device.id}`);
  const history = page.locator("section", { has: page.locator("h2", { hasText: /^History/ }) });
  await expect(history).toContainText("cabling difference cleared: cb-sw1 GigabitEthernet1/0/2 sees cb-sw3.example.com GigabitEthernet0/1.");
  await expect(history.locator("tbody tr", { hasText: "cabling differs" })).toHaveCount(0);

  // C-101 is moved in the map: a new difference.
  expect((await page.request.post(`${NERDGRAM_URL}/lab/nerdgram/cablemap`, { data: { path: MAP, cables: [
    { id: "C-101", a: { device: "cb-sw1", port: "Gi1/0/1" }, b: { device: "cb-sw9", port: "Gi0/1" } },
    { id: "C-102", a: { device: "cb-sw1", port: "Gi1/0/2" }, b: { device: "cb-sw3", port: "Gi0/1" } },
    { id: "C-104", a: { device: "cb-sw1", port: "Gi1/0/4" }, b: { device: "cb-fw1", port: "port1" } },
  ], linkedFrom: [] } })).ok()).toBe(true);
  for (let round = 0; round < 2; round += 1) expect((await client.post(`/nerdgram/${consumer}/cabling/check`, {})).status).toBe(200);
  await page.goto(`/changes?networkId=${networkId}`);
  await page.getByLabel("Kind").selectOption({ label: "Plans" });
  await expect(page.locator(".change-summary")).toHaveText("2 changes: 1 cabling difference found, 1 cabling difference cleared.");
  const found = page.locator("tbody tr", { hasText: "cabling differs from the plan: cb-sw1 GigabitEthernet1/0/1" });
  await expect(found.locator("td.change-loss")).toHaveCount(1);
  await expect(found.locator("td").first()).toContainText("check");
  await expect(found.locator("td").first().getByRole("link")).toHaveCount(0);
  await expect(found.getByRole("link", { name: "cb-sw1.example.com" })).toHaveAttribute("href", `/devices/${device.id}`);

  // Put right again for the row after this one.
  expect((await wiring(page, { device: "cb-sw3", port: "Gi0/1" })).ok()).toBe(true);
  expect((await client.post(`/nerdgram/${consumer}/cabling/check`, {})).status).toBe(200);
  await page.reload();
  await expect(page.locator(".change-summary")).toHaveText("3 changes: 1 cabling difference found, 2 cabling differences cleared.");
});

test("G17 A device page has a Cabling column: each port whose neighbor differs from the cable map, or that the map cables but sees nothing", async ({ page }) => {
  const items = (await api(page.request).get("/devices?search=cb-sw1")).body.items as { id: number; name: string }[];
  const device = items.find((item) => item.name === "cb-sw1.example.com")!;
  await page.goto(`/devices/${device.id}`);
  const interfaces = page.locator("section", { has: page.locator("h2", { hasText: "Interfaces (" }) });
  await expect(interfaces.locator(".cabling-note")).toContainText(`Cabling checked against ${MAP}`);
  await expect(interfaces.locator(".cabling-note")).toContainText("1 port differs from the map, 1 recorded cable not seen.");
  await expect(interfaces.locator("thead th").last()).toHaveText("Cabling");
  const port = (name: string) => interfaces.locator("tbody tr", { has: page.locator("td", { hasText: exactly(name) }) }).locator("td").last();
  await expect(port("GigabitEthernet1/0/1")).toHaveText("—");
  await expect(port("GigabitEthernet1/0/2")).toHaveText("—");
  await expect(port("GigabitEthernet1/0/3").locator(".pill")).toHaveText("Not in map");
  await expect(port("GigabitEthernet1/0/3").locator(".pill")).toHaveClass(/pill-bad/);
  await expect(port("GigabitEthernet1/0/3").locator(".pill")).toHaveAttribute("title", /No cable in use is recorded on either port\./);
  await expect(port("GigabitEthernet1/0/4").locator(".pill")).toHaveText("Not seen");
  await expect(port("GigabitEthernet1/0/4").locator(".pill")).toHaveClass(/pill-warn/);

  // Leave the lab as the files after this one expect.
  await openSettings(page);
  const card = connections(page);
  const row = card.locator("tbody tr", { hasText: CONNECTION });
  await row.getByRole("button", { name: "Delete" }).click();
  await answerYes(page);
  await expect(card.locator(".banner-ok")).toHaveText(`Deleted ${CONNECTION}.`);
  expect((await api(page.request).del(`/networks/${networkId}`)).status).toBeLessThan(300);
});
