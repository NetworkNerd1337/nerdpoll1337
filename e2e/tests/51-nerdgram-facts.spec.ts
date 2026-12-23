// NerdGram facts on device pages (#131): a device page asks each NerdGram that draws the device's network,
// when someone opens the card, where the device sits in NerdGram's rack elevations, what depends on it, and
// which documents name it. NerdPoll sends only the device's name and address, and changes nothing in NerdGram.
// This file adds its own network and connection, and deletes both at the end.
import type { Page } from "@playwright/test";
import { NERDGRAM_TOKEN, NERDGRAM_URL, api, ensureNetwork, ensureUser, ensureV2c, expect, scan, signedIn, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

const CONNECTION = "Racks NerdGram";
const NETWORK = "Rack site";
const RACKS = "Racks/HQ.racks.json";
const MAP = "Racks/Wiring.cablemap.json";

let networkId = 0;
let consumerId = 0;

const lab = (page: Page, path: string, data: unknown) => page.request.post(`${NERDGRAM_URL}/lab/nerdgram/${path}`, { data });

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  networkId = await ensureNetwork(client, NETWORK, { targets: "203.0.113.56", snmpCredentialIds: [await ensureV2c(client)] });
  expect((await scan(client, networkId)).status).toBe("completed");
  const created = await client.post("/nerdgram", {
    name: CONNECTION,
    baseUrl: NERDGRAM_URL,
    allowHttp: true,
    token: NERDGRAM_TOKEN,
    folder: "Racks",
    allNetworks: false,
    networkIds: [networkId],
    autoSync: false,
    baselineKeep: 0,
    tagFacts: [],
    cableCheck: false,
    planCheck: false,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  consumerId = created.body.consumer.id;
  expect((await client.post(`/nerdgram/${consumerId}/sync`, {})).status).toBe(200);
  // NerdGram's rack elevation puts rk-core1 in R12 at U20 on two PDUs, with a serial other than the one the switch reports.
  const racks = await context.request.post(`${NERDGRAM_URL}/lab/nerdgram/racks`, {
    data: {
      path: RACKS,
      document: {
        name: "HQ racks",
        devices: [
          { id: "d1", rack: "R12", position: "20", heightU: "2", face: "front", name: "rk-core1", manufacturer: "Cisco", model: "C9500-24Y4C", serial: "LAB0000R009", status: "Active", mgmtAddress: "203.0.113.56", psu1Pdu: "PDU-A", psu1Outlet: "7", psu2Pdu: "PDU-B", psu2Outlet: "7" },
          { id: "d2", rack: "R12", position: "30", heightU: "1", face: "front", name: "rk-core10", model: "C9300-24T", serial: "", status: "Active", mgmtAddress: "" },
        ],
      },
      impacts: {
        d1: {
          totals: { devices: 1, circuits: 1, cabling: 2, addresses: 0, documents: 2 },
          devices: [{ name: "rk-sw1", rack: "R12", lostCount: 1, keeps: 0, lost: [] }],
          circuits: [{ id: "CKT-100", carrier: "Example Carrier", status: "Active", a: "HQ rk-core1", z: "Branch", why: "Carried on Cable C-1", listed: true }],
          cabling: [
            { where: "Cable C-1", from: "rk-core1 Gi1/0/1", to: "rk-sw1 Gi1/0/1", status: "Active", direct: true },
            { where: "Cable C-2", from: "rk-core1 Gi1/0/2", to: "Patch P1-02", status: "Active", direct: false },
          ],
        },
      },
    },
  });
  expect(racks.ok()).toBe(true);
  const map = await context.request.post(`${NERDGRAM_URL}/lab/nerdgram/cablemap`, {
    data: {
      path: MAP,
      cables: [
        { id: "C-1", a: { device: "rk-core1", port: "Gi1/0/1" }, b: { device: "rk-sw1", port: "Gi1/0/1" } },
        { id: "C-9", a: { device: "rk-core10", port: "Gi1/0/1" }, b: { device: "rk-sw9", port: "Gi1/0/1" } },
      ],
      linkedFrom: [],
    },
  });
  expect(map.ok()).toBe(true);
  await context.close();
});

const devicePage = async (page: Page) => {
  const items = (await api(page.request).get("/devices?search=rk-core1")).body.items as { id: number; name: string }[];
  const device = items.find((item) => item.name === "rk-core1.example.com")!;
  await page.goto(`/devices/${device.id}`);
  return device;
};

test("G20 A device page looks the device up in NerdGram when asked: its rack, what depends on it, and the documents that name it", async ({ page }) => {
  await devicePage(page);
  const card = page.locator("section.ng-facts");
  await expect(card.locator("h2")).toHaveText("In NerdGram");
  // Lab NerdGram, from the Settings tests, sends every network, so it may draw this one too.
  await expect(card).toContainText(/from the (NerdGram connection that draws|\d+ NerdGram connections that draw) its network\./);
  await expect(card).toContainText("NerdPoll sends only the device's name and management address, and changes nothing in NerdGram.");
  // Nothing is asked until someone opens it.
  await expect(card.locator(".ng-rack")).toHaveCount(0);
  await card.getByRole("button", { name: "Look up in NerdGram" }).click();
  const ours = card.locator(".ng-connection", { has: page.locator(".ng-connection-name", { hasText: CONNECTION }) });
  await expect(ours.locator(".ng-asked")).toContainText(`${CONNECTION} · asked`);

  // Where it is: the rack elevation's row, with NerdGram's serial flagged against the one the switch reports.
  const rack = ours.locator(".ng-rack");
  await expect(rack).toHaveCount(1);
  await expect(rack.locator("h4").first()).toHaveText("HQ racks");
  await expect(rack).toContainText(RACKS);
  await expect(rack.getByRole("link", { name: /Open the rack elevation/ })).toHaveAttribute("href", `${NERDGRAM_URL}/tools/racks/edit/Racks/HQ.racks.json`);
  await expect(rack.getByRole("link", { name: /Open the rack elevation/ })).toHaveAttribute("target", "_blank");
  const facts = rack.locator("dl.ng-row-facts");
  await expect(facts.locator("dt")).toHaveText(["Where", "Model", "Serial", "Status", "Power"]);
  await expect(facts.locator("dd").nth(0)).toHaveText("Rack R12 · U20 (2U) · front");
  await expect(facts.locator("dd").nth(1)).toHaveText("Cisco C9500-24Y4C");
  await expect(facts.locator("dd").nth(2)).toContainText("LAB0000R009");
  await expect(facts.locator("dd").nth(2).locator(".pill-warn")).toHaveText("NerdPoll read LAB0000R001");
  await expect(facts.locator("dd").nth(4)).toHaveText("PSU 1 on PDU-A outlet 7 · PSU 2 on PDU-B outlet 7");

  // What depends on it, from NerdGram's impact report.
  const impact = rack.locator(".ng-impact");
  await expect(impact.locator(".cabling-count")).toHaveText(["1 device loses a connection", "1 circuit", "2 cables", "2 documents to check"]);
  await expect(impact.locator("tbody tr")).toHaveCount(1);
  await expect(impact.locator("tbody tr td")).toHaveText(["CKT-100", "Example Carrier", "Active", "HQ rk-core1 → Branch", "Carried on Cable C-1"]);
  await expect(impact.locator(".ng-cabling li")).toHaveText([
    "Cable C-1: rk-core1 Gi1/0/1 → rk-sw1 Gi1/0/1",
    "Cable C-2: rk-core1 Gi1/0/2 → Patch P1-02 (through a patch panel or splice)",
  ]);
  await expect(impact.getByRole("link", { name: /Open impact in NerdGram/ })).toHaveAttribute("href", `${NERDGRAM_URL}/impact?kind=device&path=Racks%2FHQ.racks.json&id=d1`);

  // The documents that name it, by kind: the diagram NerdPoll sent, the cable map (C-1, not rk-core10's C-9), and the rack elevation,
  // which also holds its address. Another connection's diagrams of the device may be listed too.
  const documents = ours.locator(".ng-documents tbody tr");
  const kinds = await documents.locator("td:nth-child(1)").allTextContents();
  expect(kinds.slice(-2)).toEqual(["Cable map", "Rack elevation"]);
  expect(new Set(kinds.slice(0, -2))).toEqual(new Set(["Diagram"]));
  const diagram = documents.filter({ hasText: "Racks/Rack site.mmd" });
  const map = documents.filter({ hasText: MAP });
  const elevation = documents.filter({ hasText: RACKS });
  await expect(diagram.locator("td")).toHaveText(["Diagram", /^Rack site/, "Name", /rk-core1/]);
  await expect(map.locator("td:nth-child(3)")).toHaveText("Name");
  await expect(map).toContainText("Cable C-1");
  await expect(map).not.toContainText("C-9");
  await expect(elevation.locator("td:nth-child(3)")).toHaveText("Name, Address");
  await expect(diagram.getByRole("link")).toHaveAttribute("href", `${NERDGRAM_URL}/edit/Racks/Rack%20site.mmd`);
  await expect(map.getByRole("link")).toHaveAttribute("href", `${NERDGRAM_URL}/tools/cables/edit/Racks/Wiring.cablemap.json`);

  // Refresh right away answers from what was kept, and says so.
  await card.getByRole("button", { name: "Refresh" }).click();
  await expect(ours.locator(".ng-asked")).toContainText("(kept for 5 minutes; Refresh asks again)");

  // Padded, in the theme's colors: the rack block sits inside the card with room around its text, in both themes.
  const box = (await card.boundingBox())!;
  const inner = (await rack.boundingBox())!;
  expect(inner.x).toBeGreaterThan(box.x + 8);
  expect(inner.x + inner.width).toBeLessThan(box.x + box.width - 8);
  expect(await rack.evaluate((element) => Number.parseFloat(getComputedStyle(element).paddingLeft))).toBeGreaterThan(8);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
    const [ink, ground] = await rack.locator("h4").first().evaluate((element) => [getComputedStyle(element).color, getComputedStyle(element.closest(".ng-rack")!).backgroundColor]);
    expect(ink).not.toBe(ground);
  }
});

test("G21 A viewer sees the same facts without links into NerdGram, and a deleted connection is no longer asked", async ({ page, browser }) => {
  await ensureUser(api(page.request), "vera");
  const vera = await signedIn(browser, "vera");
  const device = await devicePage(vera.page);
  const card = vera.page.locator("section.ng-facts");
  await expect(card).toContainText("Links into NerdGram are for administrators.");
  await card.getByRole("button", { name: "Look up in NerdGram" }).click();
  const ours = card.locator(".ng-connection", { has: vera.page.locator(".ng-connection-name", { hasText: CONNECTION }) });
  await expect(ours.locator(".ng-rack dl dd").first()).toHaveText("Rack R12 · U20 (2U) · front");
  await expect(ours.locator(".ng-impact .cabling-count")).toHaveCount(4);
  await expect(ours.locator(".ng-documents tbody tr", { hasText: RACKS })).toContainText("Name, Address");
  await expect(ours.locator(".ng-documents tbody tr", { hasText: MAP })).toContainText("Cable C-1");
  await expect(card.locator("a")).toHaveCount(0);
  expect(JSON.stringify((await vera.client.get(`/devices/${device.id}/nerdgram`)).body)).not.toContain(NERDGRAM_URL);
  await vera.context.close();

  // Once the connection is deleted, it is no longer counted or asked: with no other connection drawing the network, the card is gone.
  const client = api(page.request);
  const before = (await client.get(`/devices/${device.id}`)).body.nerdgramConnections as number;
  expect((await client.del(`/nerdgram/${consumerId}`)).status).toBeLessThan(300);
  expect((await client.get(`/devices/${device.id}`)).body.nerdgramConnections).toBe(before - 1);
  const left = (await client.get(`/devices/${device.id}/nerdgram`)).body.items as { consumerName: string }[];
  expect(left.map((item) => item.consumerName)).not.toContain(CONNECTION);
  await devicePage(page);
  await expect(page.locator("h2", { hasText: "Interfaces (" })).toBeVisible();
  await expect(page.locator("section.ng-facts")).toHaveCount(before - 1 > 0 ? 1 : 0);

  // Leave the lab as the files after this one expect.
  expect((await lab(page, "racks", { path: RACKS })).ok()).toBe(true);
  expect((await lab(page, "cablemap", { path: MAP, cables: [] })).ok()).toBe(true);
  expect((await client.del(`/networks/${networkId}`)).status).toBeLessThan(300);
});
