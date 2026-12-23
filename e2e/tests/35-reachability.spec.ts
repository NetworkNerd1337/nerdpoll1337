// Reachability without SNMP (#32): the lab's "Locked out" network. lock-sw1
// (198.51.100.201) answers SNMP and answers TCP on 22 and 830; with an old
// community it answers only TCP. 198.51.100.202 answers only TCP (22 refused),
// and 198.51.100.203 answers nothing (server/test/lab.ts).
import { api, ensureNetwork, ensureV2c, expect, scan, test, waitForRun, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

const NETWORK = "Locked out";
const TARGETS = "198.51.100.201-203";
const SWITCH = "lock-sw1.example.com";

async function oldCommunity(client: Api): Promise<number> {
  const found = (await client.get("/credentials")).body.items.find((item: { name: string }) => item.name === "Old community");
  if (found) return found.id;
  const created = await client.post("/credentials", { kind: "snmp_v2c", name: "Old community", secrets: { secret: "placeholder-old-community" } });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.credential.id;
}

async function useCredential(client: Api, networkId: number, credentialId: number) {
  const put = await client.put(`/networks/${networkId}`, { name: NETWORK, targets: TARGETS, snmpTimeoutMs: 500, snmpCredentialIds: [credentialId] });
  expect(put.status, JSON.stringify(put.body)).toBe(200);
}

async function deviceId(client: Api, name: string): Promise<number> {
  const found = (await client.get(`/devices?search=${encodeURIComponent(name)}`)).body.items.find((item: { name: string }) => item.name === name);
  expect(found, `${name} is in the inventory`).toBeTruthy();
  return found.id;
}

const facts = (page: import("@playwright/test").Page) => page.locator("dl.facts");
const tile = (page: import("@playwright/test").Page, label: string) => page.locator(".stats .stat", { has: page.locator("span", { hasText: label }) });

let lockedRun = 0;

test("W1 a known switch whose community changed shows no management access, with the ports that answered TCP", async ({ page }) => {
  const client = api(page.request);
  const right = await ensureV2c(client);
  const networkId = await ensureNetwork(client, NETWORK, { targets: TARGETS, snmpTimeoutMs: 500, snmpCredentialIds: [right] });
  await useCredential(client, networkId, right);
  expect(await scan(client, networkId)).toMatchObject({ status: "completed", devicesFound: 1 });

  // The device's community changed: NerdPoll still has the old one.
  await useCredential(client, networkId, await oldCommunity(client));
  await page.goto("/networks?size=100");
  await page.locator("tr", { hasText: NETWORK }).getByRole("button", { name: "Scan now" }).click();
  await page.waitForURL(/\/scans\/\d+$/);
  lockedRun = Number(page.url().split("/").pop());
  expect(await waitForRun(client, lockedRun)).toMatchObject({ status: "completed", devicesFound: 0 });

  await page.goto(`/devices/${await deviceId(client, SWITCH)}`);
  await expect(page.locator("h1")).toHaveText(SWITCH);
  await expect(page.locator(".page-head .pill")).toHaveText("no management access");
  const polling = facts(page).nth(1);
  await expect(polling).toContainText("TCP");
  await expect(polling).toContainText("Answers on 22 open, 830 open, but neither SNMP nor SSH answered.");
});

test("W2 the scan log names the switch, lists the address that answers only TCP, and leaves out the silent one", async ({ page }) => {
  expect(lockedRun, "W1 ran first").toBeGreaterThan(0);
  await page.goto(`/scans/${lockedRun}`);
  const main = page.locator("main");
  await expect(main).toContainText(
    "198.51.100.201: lock-sw1.example.com answered neither SNMP nor SSH, but answers TCP (22 open, 830 open); marked no management access.",
  );
  await expect(main).toContainText(
    "1 address answers TCP but neither SNMP nor SSH, so NerdPoll cannot read it: 198.51.100.202 (22 refused). If one is a network device, check its credentials and access lists.",
  );
  await expect(main).not.toContainText("198.51.100.203");
  await expect(main).not.toContainText("marked unreachable");
});

test("W3 the dashboard counts it under No management access, and the device table filters by it", async ({ page }) => {
  await page.goto("/dashboard");
  const locked = tile(page, "No management access");
  await expect(locked.locator("strong")).toHaveText("1");
  await expect(locked).toHaveClass(/\bwarn\b/);

  await page.goto("/devices");
  await page.getByLabel("Status").selectOption("reachable");
  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(SWITCH);
  await expect(rows.first().locator(".pill")).toHaveText("no management access");
});

test("W4 a scan with the right community brings the switch back to up", async ({ page }) => {
  const client = api(page.request);
  const networkId = await ensureNetwork(client, NETWORK, {});
  await useCredential(client, networkId, await ensureV2c(client));
  expect(await scan(client, networkId)).toMatchObject({ status: "completed", devicesFound: 1 });

  await page.goto(`/devices/${await deviceId(client, SWITCH)}`);
  await expect(page.locator("h1")).toHaveText(SWITCH);
  await expect(page.locator(".page-head .pill")).toHaveText("up");
  await expect(facts(page).nth(1)).not.toContainText("TCP");
  await page.goto("/dashboard");
  await expect(tile(page, "No management access").locator("strong")).toHaveText("0");
  await expect(tile(page, "No management access")).not.toHaveClass(/\bwarn\b/);
});
