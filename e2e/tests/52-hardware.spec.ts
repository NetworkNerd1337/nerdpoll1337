// Hardware inventory (#132): hw-sw1's ENTITY-MIB lists a network module in a slot, two power supplies, a fan tray,
// a sensor (left out), and two optics. The device page shows them as a tree with a filter and a CSV export; the
// Devices search finds the switch by an optic's serial; swapping an optic and pulling a power supply are changes in
// its history. This file adds its own network and deletes it at the end.
import type { Page } from "@playwright/test";
import { NERDGRAM_URL, api, ensureNetwork, ensureV2c, expect, scan, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

const NETWORK = "Hardware site";
let networkId = 0;

const swap = (page: Page, swapped: boolean) => page.request.post(`${NERDGRAM_URL}/lab/hardware`, { data: { swapped } });

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  expect((await context.request.post(`${NERDGRAM_URL}/lab/hardware`, { data: { swapped: false } })).ok()).toBe(true);
  networkId = await ensureNetwork(client, NETWORK, { targets: "203.0.113.57", snmpCredentialIds: [await ensureV2c(client)] });
  expect((await scan(client, networkId)).status).toBe("completed");
  await context.close();
});

test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  await context.request.post(`${NERDGRAM_URL}/lab/hardware`, { data: { swapped: false } });
  if (networkId) expect((await api(context.request).del(`/networks/${networkId}`)).status).toBeLessThan(300);
  await context.close();
});

async function openSwitch(page: Page) {
  await page.goto("/devices");
  await page.getByLabel("Search devices").fill("hw-sw1");
  await page.getByRole("link", { name: "hw-sw1.example.com" }).click();
  await expect(page.getByRole("heading", { name: "hw-sw1.example.com", level: 1 })).toBeVisible();
}

test.describe("hardware inventory", () => {

  test("D11 the Hardware card shows the device's parts as a tree, filters them, and exports them as CSV", async ({ page }) => {
    await openSwitch(page);
    const card = page.locator("section.hardware");
    await expect(card.getByRole("heading", { name: "Hardware (7)" })).toBeVisible();
    await expect(card).toContainText("1 chassis · 1 module · 2 power supplies · 1 fan · 2 optics");
    const rows = card.locator("tbody tr");
    // Each part under the one it sits in: the optics under the module, the module under the chassis.
    await expect(rows.locator(".hw-name")).toHaveText([
      "ChassisC9500-24Y4C",
      "ModuleNetwork Module 1",
      "OpticTenGigabitEthernet1/1/1",
      "OpticTenGigabitEthernet1/1/2",
      "Power supplyPower Supply 1",
      "Power supplyPower Supply 2",
      "FanFan Tray 1",
    ]);
    const optic = rows.filter({ hasText: "TenGigabitEthernet1/1/1" });
    await expect(optic).toContainText("SFP-10G-LR");
    await expect(optic).toContainText("Example Optics");
    await expect(optic).toContainText("LAB0000W301");
    await expect(optic).toContainText("FW 1.2");
    await expect(rows.filter({ hasText: "Network Module 1" })).toContainText("HW V02");
    // Deeper parts are indented further.
    const indent = async (name: string) => Number.parseFloat(await rows.filter({ hasText: name }).locator(".hw-name").evaluate((el) => getComputedStyle(el).paddingLeft));
    expect(await indent("Network Module 1")).toBeGreaterThan(await indent("C9500-24Y4C"));
    expect(await indent("TenGigabitEthernet1/1/1")).toBeGreaterThan(await indent("Network Module 1"));
    // The sensor is not hardware NerdPoll keeps.
    await expect(card).not.toContainText("Inlet Temp Sensor");

    // One kind at a time, each with what it sits in.
    await card.getByLabel("Show one kind of hardware").selectOption({ label: "Optic" });
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText("in Network Module 1");
    await card.getByLabel("Show one kind of hardware").selectOption({ label: "Every kind" });
    await card.getByLabel("Filter hardware").fill("PWR-650");
    await expect(rows).toHaveCount(2);
    await card.getByLabel("Filter hardware").fill("no such part");
    await expect(card).toContainText("No hardware matches the filter.");
    await card.getByLabel("Filter hardware").fill("");

    const download = page.waitForEvent("download");
    await card.getByRole("link", { name: "Export the hardware as CSV" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("nerdpoll-hw-sw1.example.com-hardware.csv");
    const text = await (await file.createReadStream()).toArray().then((parts) => Buffer.concat(parts).toString("utf8"));
    expect(text.split(/\r?\n/)[0]).toBe("index,parent,class,position,name,description,manufacturer,model,serial,hardwareRev,firmwareRev,softwareRev,fru,firstSeenAt,lastSeenAt");
    expect(text).toContain("LAB0000W302");
  });

  test("D12 the Devices search finds a switch by the serial number of one of its optics", async ({ page }) => {
    await page.goto("/devices");
    await page.getByLabel("Search devices").fill("LAB0000W302");
    await expect(page.locator("tbody tr")).toHaveCount(1);
    await expect(page.locator("tbody tr")).toContainText("hw-sw1.example.com");
  });

  test("D13 a swapped optic and a pulled power supply are changes in the device's history, under Hardware on the Changes page", async ({ page }) => {
    expect((await swap(page, true)).ok()).toBe(true);
    expect((await scan(api(page.request), networkId)).status).toBe("completed");
    await openSwitch(page);
    const card = page.locator("section.hardware");
    await expect(card.getByRole("heading", { name: "Hardware (6)" })).toBeVisible();
    await expect(card).not.toContainText("Power Supply 2");
    await expect(card).toContainText("LAB0000W309");
    const history = page.locator("section.card", { has: page.getByRole("heading", { name: /^History/ }) });
    await expect(history).toContainText("hardware replaced: TenGigabitEthernet1/1/2, SFP-10G-SR, serial LAB0000W302 → SFP-10G-SR, serial LAB0000W309");
    await expect(history).toContainText("hardware removed: Power Supply 2 (C9K-PWR-650WAC-R, serial LAB0000W202)");

    await page.goto(`/changes?networkId=${networkId}`);
    await page.getByLabel("Kind").selectOption({ label: "Hardware" });
    await expect(page.locator("tbody tr")).toHaveCount(2);
    await expect(page.locator("tbody tr").filter({ hasText: "hardware removed" }).locator(".change-loss, .bad, [class*=bad]").first()).toBeVisible();
  });
});
