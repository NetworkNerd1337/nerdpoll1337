// Device messages (#309): the ports for SNMP traps and syslog, and a scan of the one device that said something changed.
// This file adds its own network and deletes it at the end, and leaves the ports closed.
import { createSocket } from "node:dgram";
import { NERDGRAM_URL, api, ensureNetwork, ensureV2c, expect, scan, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

const LINE = "<187>45: %LINK-3-UPDOWN: Interface GigabitEthernet1/0/1, changed state to down";
let networkId = 0;

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  expect((await context.request.post(`${NERDGRAM_URL}/lab/message`, { data: {} })).ok()).toBe(true);
  const client = api(context.request);
  networkId = await ensureNetwork(client, "Messages", { targets: "203.0.113.35-36", snmpCredentialIds: [await ensureV2c(client)] });
  expect(await scan(client, networkId)).toMatchObject({ status: "completed", devicesFound: 2 });
  await context.close();
});

test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  await context.request.post(`${NERDGRAM_URL}/lab/message`, { data: {} });
  await client.put("/settings", { deviceMessages: false, trapPort: 1162, syslogPort: 1514, messageRescanMinutes: 5 });
  if (networkId) expect((await client.del(`/networks/${networkId}`)).status).toBeLessThan(300);
  await context.close();
});

test("D58 device messages are off until an administrator opens the ports, and one from no device is only counted", async ({ page }) => {
  await page.goto("/settings#messages");
  const card = page.locator("#messages");
  await expect(card.locator(".fold-line")).toContainText("Off");
  await expect(card.getByLabel(/^SNMP trap port/)).toHaveValue("1162");
  await expect(card.getByLabel(/^Syslog port/)).toHaveValue("1514");
  await expect(card.getByLabel(/^Minutes between/)).toHaveValue("5");
  await card.getByRole("button", { name: "Turn on" }).click();
  await expect(card).toContainText("NerdPoll listens for device messages.");
  await expect(card.locator(".fold-line")).toContainText("On");
  const syslog = card.getByRole("row", { name: /^Syslog/ });
  await expect(syslog).toContainText("UDP 1514");
  await expect(card.getByRole("row", { name: /^SNMP traps/ })).toContainText("UDP 1162");

  const socket = createSocket("udp4");
  await new Promise<void>((resolve, reject) => socket.send(LINE, 1514, "127.0.0.1", (error) => (error ? reject(error) : resolve())));
  socket.close();
  await expect(async () => {
    await page.reload();
    await expect(syslog.getByRole("cell").nth(4)).toHaveText("1", { timeout: 1000 });
  }).toPass();
  await expect(card).toContainText("came from 127.0.0.1");

  await card.getByLabel(/^SNMP trap port/).fill("1514");
  await card.getByRole("button", { name: "Save device messages" }).click();
  await expect(card).toContainText("Traps and syslog need a port each.");
  await card.getByRole("button", { name: "Turn off" }).click();
  await expect(card.locator(".fold-line")).toContainText("Off");
});

test("D59 a device that says its link changed is scanned again alone", async ({ page }) => {
  await page.goto("/networks?size=100");
  await page.locator("tr", { hasText: "Messages" }).getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Read a device again when it says that something changed").check();
  await page.getByRole("button", { name: "Save network" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  const sent = await page.request.post(`${NERDGRAM_URL}/lab/message`, { data: { down: true, protocol: "syslog", text: LINE } });
  expect(await sent.json()).toEqual({ ok: true, result: "rescan" });
  await expect
    .poll(async () => (await api(page.request).get(`/scans?networkId=${networkId}`)).body.items[0], { timeout: 20_000 })
    .toMatchObject({ trigger: "message", requestedBy: "link", status: "completed", hostsTotal: 1 });
  await page.goto("/scans");
  await page.locator("main tbody tr", { hasText: "Device message: link" }).first().getByRole("link").first().click();
  await expect(page.getByText("started by a device message (link), for that device alone")).toBeVisible();
  await expect(page.locator("main")).toContainText("Reading mg-sw1.example.com (203.0.113.35) again");
  await expect(page.locator("main")).not.toContainText("changed state to down");

  await page.goto(`/changes?networkId=${networkId}`);
  await expect(page.locator("main tbody tr", { hasText: "mg-sw2.example.com" }).first()).toContainText("mg-sw1.example.com");
  await page.goto(`/devices?networkId=${networkId}`);
  await expect(page.locator("tr", { hasText: "mg-sw2.example.com" })).not.toContainText(/unreachable/i);
});
