// Change history (#36): chg-sw1 (198.51.100.211) is upgraded in the lab between
// its first and second poll (server/test/lab.ts). Each scan's log says what
// changed since the scan before.
import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { api, ensureNetwork, ensureV2c, expect, scan, test, type Api, openSettings } from "./lab.js";

test.describe.configure({ mode: "serial" });

async function runs(client: Api, networkId: number): Promise<number[]> {
  const items = (await client.get(`/scans?networkId=${networkId}`)).body.items as { id: number; status: string }[];
  return items
    .filter((run) => run.status === "completed")
    .map((run) => run.id)
    .sort((a, b) => a - b);
}

/** The network Changes, scanned three times: its id and its runs, oldest first. */
async function scanned(client: Api): Promise<{ networkId: number; runIds: number[] }> {
  const networkId = await ensureNetwork(client, "Changes", { targets: "198.51.100.211", snmpTimeoutMs: 500, snmpCredentialIds: [await ensureV2c(client)] });
  for (let done = (await runs(client, networkId)).length; done < 3; done += 1) expect((await scan(client, networkId)).status).toBe("completed");
  return { networkId, runIds: await runs(client, networkId) };
}

const section = (page: Page, heading: RegExp) => page.locator("section", { has: page.locator("h2", { hasText: heading }) });
const changeCells = (page: Page, scope = page.locator("main")) => scope.locator("tbody tr td:last-child");

const SECOND_SCAN = ["OS version 4.30.1F → 4.31.2F", "interface Ethernet2 added", "link gained: Ethernet2 to chg-ap1 eth0 (LLDP)"];
const ALL_FOUR = [...SECOND_SCAN, "found, new to NerdPoll (up)"];

test("X1 each scan logs what changed since the one before: a device found, then a new OS version, interface, and link, then nothing", { tag: "@quick" }, async ({ page }) => {
  const [first, second, third] = (await scanned(api(page.request))).runIds;

  await page.goto(`/scans/${first}`);
  const main = page.locator("main");
  await expect(main).toContainText("Changes since the last scan: 1 device found.");
  await expect(main).toContainText("chg-sw1.example.com: found, new to NerdPoll (up).");

  await page.goto(`/scans/${second}`);
  await expect(main).toContainText("Changes since the last scan: 1 OS version changed, 1 interface added, 1 link gained.");
  await expect(main).toContainText("chg-sw1.example.com: OS version 4.30.1F → 4.31.2F.");
  await expect(main).toContainText("chg-sw1.example.com: interface Ethernet2 added.");
  await expect(main).toContainText("chg-sw1.example.com: link gained: Ethernet2 to chg-ap1 eth0 (LLDP).");

  await page.goto(`/scans/${third}`);
  await expect(main).toContainText("No changes since the last scan.");
  await expect(main).not.toContainText("Changes since the last scan:");
});

test("X2 Settings saves Change history (days), and the server refuses values out of range", { tag: "@quick" }, async ({ page }) => {
  const client = api(page.request);
  const before = (await client.get("/settings")).body.settings;
  expect(before.changeRetentionDays).toBe(90);
  await openSettings(page);
  const card = page.locator("section", { has: page.locator("h2", { hasText: "Scanning" }) });
  await expect(card.getByLabel("Change history (days)")).toHaveValue("90");
  await card.getByLabel("Change history (days)").fill("365");
  await card.getByRole("button", { name: "Save settings" }).click();
  await expect(card.locator(".banner-ok")).toHaveText("Saved settings.");
  expect((await client.get("/settings")).body.settings.changeRetentionDays).toBe(365);
  await page.reload();
  await expect(card.getByLabel("Change history (days)")).toHaveValue("365");
  expect((await client.put("/settings", { changeRetentionDays: 0 })).status).toBe(400);
  expect((await client.put("/settings", { changeRetentionDays: 3651 })).status).toBe(400);
  expect((await client.put("/settings", { changeRetentionDays: 90 })).status).toBe(200);
});

test("X3 Scans shows each run's changes, and a scan's page lists them in a Changes card", { tag: "@quick" }, async ({ page }) => {
  const { networkId, runIds } = await scanned(api(page.request));
  const [first, second, third] = runIds;
  await page.goto("/scans");
  await page.getByLabel("Network").selectOption(String(networkId));
  const row = (id: number) => page.locator("tbody tr", { has: page.locator("div", { hasText: new RegExp(`^Run ${id}$`) }) });
  await expect(row(first!)).toContainText("1 device found");
  await expect(row(second!)).toContainText("1 OS version changed, 1 interface added, 1 link gained");
  await expect(row(third!)).toContainText("None");

  await row(second!).getByRole("link", { name: "Changes" }).click();
  await expect(page).toHaveURL(new RegExp(`/scans/${second}$`));
  const card = section(page, /^Changes \(3\)$/);
  await expect(card).toContainText("1 OS version changed, 1 interface added, 1 link gained.");
  await expect(changeCells(page, card)).toHaveText(SECOND_SCAN);
  await card.getByRole("link", { name: "Open on Changes" }).click();
  await expect(page.locator("main .pill", { hasText: `Scan run ${second}` })).toBeVisible();
  await expect(page.getByRole("button", { name: "All", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(changeCells(page)).toHaveText(SECOND_SCAN);

  await page.goto(`/scans/${third}`);
  await expect(section(page, /^Changes \(0\)$/)).toContainText("No changes since the last scan.");
});

test("X4 the Changes page shows the changes since the last scan, in 24 hours, or in 7 days, by network and kind", { tag: "@quick" }, async ({ page }) => {
  const { networkId } = await scanned(api(page.request));
  await page.goto("/dashboard");
  await page.getByRole("navigation").getByRole("link", { name: "Changes" }).click();
  await expect(page.locator("h1")).toHaveText("Changes");
  await expect(page.getByRole("button", { name: "Since the last scan" })).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("Network").selectOption(String(networkId));
  await expect(page.locator("main .empty")).toHaveText("No changes since the last scan.");

  await page.getByRole("button", { name: "24 hours" }).click();
  await expect(page.locator(".change-summary")).toHaveText("4 changes: 1 device found, 1 OS version changed, 1 interface added, 1 link gained.");
  await expect(changeCells(page)).toHaveText(ALL_FOUR);
  await expect(page.locator("tbody tr").first()).toContainText("chg-sw1.example.com");

  await page.getByLabel("Kind").selectOption({ label: "Links" });
  await expect(page.locator(".change-summary")).toHaveText("1 change: 1 link gained.");
  await expect(changeCells(page)).toHaveText(["link gained: Ethernet2 to chg-ap1 eth0 (LLDP)"]);
  // The choices are in the address, so a reload keeps them.
  await page.reload();
  await expect(page.getByRole("button", { name: "24 hours" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Kind")).toHaveValue("links");
  await expect(changeCells(page)).toHaveCount(1);

  await page.getByLabel("Kind").selectOption({ label: "Any kind" });
  await page.getByRole("button", { name: "7 days" }).click();
  await expect(page.locator(".change-summary")).toHaveText("4 changes: 1 device found, 1 OS version changed, 1 interface added, 1 link gained.");
  await page.locator("tbody tr").first().getByRole("link", { name: "chg-sw1.example.com" }).click();
  await expect(page.locator("h1")).toHaveText("chg-sw1.example.com");
});

test("X5 Export CSV downloads the changes the page shows", { tag: "@quick" }, async ({ page }) => {
  const { networkId } = await scanned(api(page.request));
  await page.goto(`/changes?range=7d&networkId=${networkId}`);
  await expect(changeCells(page)).toHaveCount(4);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Export CSV" }).click()]);
  expect(download.suggestedFilename()).toBe("nerdpoll-changes.csv");
  const lines = readFileSync(await download.path(), "utf8").trimEnd().split("\r\n");
  expect(lines[0]).toBe("at,networkName,deviceName,kind,description,subject,before,after,runId,source,cryptoScanId");
  expect(lines).toHaveLength(5);
  expect(lines[1]).toContain(",Changes,chg-sw1.example.com,os_changed,OS version 4.30.1F → 4.31.2F,,4.30.1F,4.31.2F,");
  expect(lines[4]).toContain(",Changes,chg-sw1.example.com,device_found,");
});

test("X6 a device's page has its History, and All changes opens them on the Changes page", { tag: "@quick" }, async ({ page }) => {
  const client = api(page.request);
  await scanned(client);
  const device = (await client.get("/devices?search=chg-sw1")).body.items[0];
  await page.goto(`/devices/${device.id}`);
  const history = section(page, /^History \(4\)$/);
  await expect(changeCells(page, history)).toHaveText(ALL_FOUR);
  await history.getByRole("link", { name: "All changes" }).click();
  await expect(page.locator("h1")).toHaveText("Changes");
  await expect(page.locator("main .pill", { hasText: "Device: chg-sw1.example.com" })).toBeVisible();
  await expect(page.getByRole("button", { name: "All", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(changeCells(page)).toHaveText(ALL_FOUR);
  await page.getByRole("button", { name: "Show every device" }).click();
  await expect(page.locator("main .pill", { hasText: "Device:" })).toHaveCount(0);
  await expect(page).not.toHaveURL(/deviceId=/);
});
