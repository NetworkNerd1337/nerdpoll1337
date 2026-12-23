// Wider port coverage and scheduled crypto scans (#92). App servers is one
// address, app1 (198.51.100.40) in the lab's crypto servers
// (server/test/cryptoLab.ts): HTTPS on 443, a RabbitMQ console on 15671 (in
// the extended list only), and a metrics endpoint on 8050 (in no list). The
// lab's side server changes app1 between scans (443 stops, 15671 sends a
// renewed certificate) and makes the network's crypto schedule due now, so
// the scheduled scan starts through the product's scheduler without waiting
// for the clock. The rows raise the crypto scan rate and put it back at the end.
import type { Page } from "@playwright/test";
import { api, ensureNetwork, ensureV2c, expect, NERDGRAM_URL, networkBody, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

const APP = "198.51.100.40";
const DEFAULT_LIMITS = { cryptoConnectionsPerSecond: 20, cryptoMaxInFlight: 16, cryptoPerHost: 2, cryptoTimeoutMs: 3000 };
let networkId = 0;

test.beforeAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  expect((await client.put("/settings", { cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 64, cryptoPerHost: 4, cryptoTimeoutMs: 2000 })).status).toBe(200);
  networkId = await ensureNetwork(client, "App servers", { site: "Apps", targets: APP, snmpCredentialIds: [await ensureV2c(client)], cryptoAllowed: true });
  await admin.close();
});

test.afterAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  await client.put("/settings", DEFAULT_LIMITS);
  await admin.request.post(`${NERDGRAM_URL}/lab/crypto/undo-app`);
  // App servers goes with its crypto inventory, so the rows after these (such as O6's expiry alerts) see HQ devices' alone.
  if (networkId) await client.del(`/networks/${networkId}`);
  await admin.close();
});

function networkRow(page: Page, name: string) {
  return page.locator("main tbody tr", { has: page.locator("strong", { hasText: new RegExp(`^${name}$`) }) });
}

async function editApps(page: Page) {
  await page.goto("/networks?size=100");
  await networkRow(page, "App servers").getByRole("button", { name: "Edit" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit App servers" });
  return { dialog, crypto: dialog.locator("fieldset", { has: page.locator("legend", { hasText: "Crypto inventory" }) }) };
}

/** Wait for a crypto scan to finish, through the API the page polls. */
async function finished(client: Api, scanId: number) {
  const until = Date.now() + 60_000;
  for (;;) {
    const { scan } = (await client.get(`/crypto/scans/${scanId}`)).body;
    if (scan.status !== "running" && scan.status !== "queued") return scan;
    if (Date.now() > until) throw new Error(`crypto scan ${scanId} is still ${scan.status}`);
    await new Promise((done) => setTimeout(done, 500));
  }
}

/** Crypto scan on App servers, of every target address; returns the log dialog once the scan is done. */
async function cryptoScan(page: Page, ports: string, portCount: string) {
  await page.goto("/networks?size=100");
  await networkRow(page, "App servers").getByRole("button", { name: "Crypto scan" }).click();
  const dialog = page.getByRole("dialog", { name: "Crypto scan of App servers" });
  await dialog.getByRole("radio", { name: /Every target address/ }).check();
  await expect(dialog).toContainText(`Ports: ${ports}, as the network's settings choose.`);
  await expect(dialog.locator(".crypto-plan-numbers")).toContainText(`${portCount}TCP ports each`);
  await dialog.getByRole("button", { name: "Start crypto scan" }).click();
  await expect(page).toHaveURL(/\/crypto\?tab=scans&scan=\d+/);
  const scanId = Number(new URL(page.url()).searchParams.get("scan"));
  const log = page.getByRole("dialog", { name: `Crypto scan ${scanId} · App servers` });
  await expect(log.locator(".crypto-scan-facts > .pill")).toHaveText("completed", { timeout: 60_000 });
  return { log, scanId };
}

test("K43 the network form chooses the ports a crypto scan tries and estimates it before it is saved; All ports warns first", async ({ page }) => {
  const { dialog, crypto } = await editApps(page);
  const tiers = crypto.locator("fieldset", { has: page.locator("legend", { hasText: "Ports to scan" }) });
  await expect(tiers.getByRole("radio")).toHaveCount(4);
  await expect(tiers.getByRole("radio", { name: /^Default/ })).toBeChecked();
  const estimate = crypto.getByLabel("Crypto scan estimate");
  await expect(estimate).toContainText("A crypto scan of every target address:");
  await expect(estimate.locator(".crypto-plan-numbers")).toContainText("1address");
  await expect(estimate.locator(".crypto-plan-numbers")).toContainText("61TCP ports each");
  await expect(estimate.locator(".crypto-plan-numbers")).toContainText("61connections at least");
  await expect(estimate.locator(".crypto-plan-numbers")).toContainText("at 500 a second");

  await tiers.getByRole("radio", { name: /^Extended/ }).check();
  await expect(estimate.locator(".crypto-plan-numbers")).toContainText("112TCP ports each");

  // Custom: the default ports and the admin's own, each checked as it is typed.
  await tiers.getByRole("radio", { name: /^Custom/ }).check();
  const custom = crypto.getByRole("textbox", { name: /^Ports and ranges/ });
  await expect(estimate).toContainText("Add the ports or ranges to scan.");
  await custom.fill("9000-8000");
  await expect(estimate).toContainText("9000-8000: a range runs from the lower port to the higher.");
  await custom.fill("0, 70000");
  await expect(estimate).toContainText("0: a port is from 1 to 65535. 70000: a port is from 1 to 65535.");
  await custom.fill("8000-8100, 15671");
  // 8006 is a default port already: 61 + 100 + 1.
  await expect(estimate.locator(".crypto-plan-numbers")).toContainText("162TCP ports each");
  await expect(estimate.locator(".banner-warn")).toHaveCount(0);

  // All ports warns with the count and the time, and so does a /24 of them: ports × addresses.
  await tiers.getByRole("radio", { name: /^All ports/ }).check();
  await expect(estimate.locator(".crypto-plan-numbers")).toContainText("65,535TCP ports each");
  await expect(estimate.locator(".banner-warn")).toContainText("All ports tries every TCP port on each address: about 65,535 connections");
  await expect(estimate.locator(".banner-warn")).toContainText("Intrusion detection will see a port scan, so tell your security team first.");
  await dialog.getByLabel("Targets").fill("198.51.100.0/24");
  await expect(estimate.locator(".crypto-plan-numbers")).toContainText("254addresses");
  await expect(estimate.locator(".crypto-plan-numbers")).toContainText("16,645,890connections at least");
  await expect(estimate.locator(".banner-warn")).toContainText("about 16.6 million connections, about 9.3 h at 500 a second");
  // Not saved: the network keeps its targets and the default list.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  const network = (await api(page.request).get(`/networks/${networkId}`)).body.network;
  expect(network).toMatchObject({ targets: APP, cryptoPortTier: "default" });

  // Saved, the Crypto scan dialog names the choice and counts its ports.
  const again = await editApps(page);
  await again.crypto.getByRole("radio", { name: /^Extended/ }).check();
  await again.dialog.getByRole("button", { name: "Save network" }).click();
  await expect(page.locator(".banner-ok")).toHaveText("Saved App servers.");
  await networkRow(page, "App servers").getByRole("button", { name: "Crypto scan" }).click();
  const scanDialog = page.getByRole("dialog", { name: "Crypto scan of App servers" });
  // No discovered devices: the dialog says so, and every target address is what it can scan.
  await expect(scanDialog).toContainText("The network has no discovered devices yet.");
  await scanDialog.getByRole("radio", { name: /Every target address/ }).check();
  await expect(scanDialog).toContainText("Ports: Extended, as the network's settings choose.");
  await expect(scanDialog.locator(".crypto-plan-numbers")).toContainText("112TCP ports each");
  await scanDialog.getByRole("button", { name: "Cancel" }).click();
});

test("K44 an extended scan finds TLS on a port only the extended list has, a custom range one only it holds, and each lists what changed", async ({ page }) => {
  const client = api(page.request);
  // A first scan on the default list: HTTPS on 443, nothing to compare with.
  const body = networkBody((await client.get(`/networks/${networkId}`)).body.network);
  expect((await client.put(`/networks/${networkId}`, { ...body, cryptoPortTier: "default" })).status).toBe(200);
  let { log, scanId } = await cryptoScan(page, "Default", "61");
  await expect(log.getByLabel("What changed")).toContainText("The network's first crypto scan: nothing to compare with yet.");
  await log.getByRole("button", { name: "Close" }).click();
  await expect(page.locator("main tbody tr").first()).toContainText("First scan");

  // Extended: the RabbitMQ console on 15671 is new.
  expect((await client.put(`/networks/${networkId}`, { ...body, cryptoPortTier: "extended" })).status).toBe(200);
  ({ log, scanId } = await cryptoScan(page, "Extended", "112"));
  await expect(log).toContainText("Every target address · Extended ports, 112 each");
  const changes = log.getByLabel("What changed");
  await expect(changes.locator("tbody tr")).toHaveCount(1);
  await expect(changes.locator("tbody tr")).toContainText(`New${APP}:15671RabbitMQ management over TLSTLS, certificate app1.example.com, expires`);
  await expect(log.getByLabel("Crypto scan log")).toContainText("Since the last crypto scan: 1 new endpoint, 0 endpoints gone, 0 certificates changed.");
  await log.getByRole("button", { name: "Close" }).click();
  const row = page.locator("main tbody tr").first();
  await expect(row).toContainText(`Crypto scan ${scanId} · every target address · extended ports`);
  await expect(row.locator(".change-new")).toHaveText("1 new");

  // Custom: the metrics endpoint on 8050, in no list; 15671 is tried again and has not changed.
  expect((await client.put(`/networks/${networkId}`, { ...body, cryptoPortTier: "custom", cryptoCustomPorts: "8000-8100, 15671" })).status).toBe(200);
  ({ log, scanId } = await cryptoScan(page, "Custom", "162"));
  await expect(log.getByLabel("What changed").locator("tbody tr")).toHaveCount(1);
  await expect(log.getByLabel("What changed").locator("tbody tr")).toContainText(`New${APP}:8050TCP 8050TLS, certificate app1.example.com`);
  await expect(log.getByLabel("Crypto scan log")).toContainText("on 162 TCP ports, the default list and 101 custom ports");
  await log.getByRole("button", { name: "Close" }).click();

  await page.goto(`/crypto?tab=endpoints&networkId=${networkId}`);
  await expect(page.locator("main tbody tr")).toHaveCount(3);
  await page.goto("/audit");
  await expect(page.locator("main tbody tr", { hasText: "crypto.scan_start" }).first()).toContainText(`crypto scan ${scanId}, every address, custom ports`);
});

test("K45 a scheduled crypto scan runs when due, on the network's ports, and lists the endpoints gone and the certificates changed", async ({ page }) => {
  const { dialog, crypto } = await editApps(page);
  const schedule = crypto.getByRole("checkbox", { name: "Run crypto scans on a schedule" });
  await expect(schedule).not.toBeChecked();
  await schedule.check();
  await expect(crypto.getByLabel("Crypto scan frequency")).toHaveValue("10080");
  await crypto.getByLabel("Crypto scan frequency").selectOption({ label: "Every day" });
  await crypto.getByLabel("Crypto scan addresses").selectOption({ label: "Every target address" });
  await expect(crypto).toContainText("it waits while a discovery scan of this network runs");
  await dialog.getByRole("button", { name: "Save network" }).click();
  await expect(page.locator(".banner-ok")).toHaveText("Saved App servers.");
  const row = networkRow(page, "App servers");
  await expect(row.locator(".crypto-schedule")).toContainText("Crypto");
  await expect(row.locator(".crypto-schedule")).toContainText("every day");
  await expect(row.locator(".crypto-schedule")).toContainText("next");
  // A row with a crypto schedule and four buttons still fits its card (the buttons wrap first).
  const fits = await page.locator("main .table-wrap").first().evaluate((wrap) => (wrap.querySelector("table") as HTMLElement).scrollWidth <= wrap.clientWidth);
  expect(fits).toBe(true);

  // app1 changes: 443 stops, and 15671 sends a renewed certificate. Then the schedule comes due.
  expect((await page.request.post(`${NERDGRAM_URL}/lab/crypto/change-app`)).ok()).toBe(true);
  const due = await page.request.post(`${NERDGRAM_URL}/lab/crypto/due?network=${encodeURIComponent("App servers")}`);
  expect(await due.json()).toEqual({ started: 1 });
  const client = api(page.request);
  const latest = (await client.get(`/crypto/scans?networkId=${networkId}`)).body.items[0];
  expect(latest).toMatchObject({ trigger: "schedule", requestedBy: "scheduler", scope: "all", portTier: "custom" });
  await finished(client, latest.id);

  await page.goto("/crypto?tab=scans");
  const scanRow = page.locator("main tbody tr", { hasText: `Crypto scan ${latest.id}` });
  await expect(scanRow.locator(".pill", { hasText: "Scheduled" })).toBeVisible();
  await expect(scanRow.locator(".change-gone")).toHaveText("1 gone");
  await expect(scanRow.locator(".change-certificate")).toHaveText("1 certificate");
  await scanRow.getByRole("button", { name: "Log" }).click();
  const log = page.getByRole("dialog", { name: `Crypto scan ${latest.id} · App servers` });
  await expect(log).toContainText("started on its schedule");
  const changes = log.getByLabel("What changed").locator("tbody tr");
  await expect(changes).toHaveCount(2);
  await expect(changes.nth(0)).toContainText(new RegExp(`Certificate changed${APP.replaceAll(".", "\\.")}:15671RabbitMQ management over TLSapp1\\.example\\.com, expires (\\d{4}-\\d\\d-\\d\\d) → app1\\.example\\.com, expires (?!\\1)\\d{4}-\\d\\d-\\d\\d`));
  await expect(changes.nth(1)).toContainText(`Gone${APP}:443HTTPSwas TLS`);
  await expect(log.getByLabel("Crypto scan log")).toContainText("Scheduled crypto scan of 1 address on 162 TCP ports");
  await expect(log.getByLabel("Crypto scan log")).toContainText("Since the last crypto scan: 0 new endpoints, 1 endpoint gone, 1 certificate changed.");
  await log.getByRole("button", { name: "Close" }).click();

  // The next run is a day on, and the audit log says it was the schedule.
  const network = (await client.get(`/networks/${networkId}`)).body.network;
  expect(Date.parse(network.cryptoNextRunAt) - Date.parse(network.cryptoLastRunAt)).toBe(86_400_000);
  await page.goto("/audit");
  await expect(page.locator("main tbody tr", { hasText: "crypto.scan_start" }).first()).toContainText(`crypto scan ${latest.id}, scheduled, every address, custom ports`);
  expect((await page.request.post(`${NERDGRAM_URL}/lab/crypto/undo-app`)).ok()).toBe(true);
});
