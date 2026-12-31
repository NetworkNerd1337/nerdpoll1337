// Switches that work together (#299 to #301): a vPC pair, the spanning tree with the link it blocks, and a host that has
// only an IPv6 address. This file adds its own network and deletes it at the end.
import type { Page } from "@playwright/test";
import { NERDGRAM_URL, api, ensureNetwork, ensureV2c, expect, joins, scan, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

let networkId = 0;

const set = async (page: Pick<Page, "request">, state: { switched?: boolean }) => expect((await page.request.post(`${NERDGRAM_URL}/lab/depth`, { data: state })).ok()).toBe(true);

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  await set(context, {});
  const client = api(context.request);
  networkId = await ensureNetwork(client, "Switching", { targets: "203.0.113.76-78", snmpCredentialIds: [await ensureV2c(client)], collectEndpoints: true });
  expect(await scan(client, networkId)).toMatchObject({ status: "completed", devicesFound: 3 });
  await context.close();
});

test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  await set(context, {});
  if (networkId) expect((await api(context.request).del(`/networks/${networkId}`)).status).toBeLessThan(300);
  await context.close();
});

async function open(page: Page, name: string) {
  await page.goto(`/devices?networkId=${networkId}`);
  await page.getByRole("link", { name: `${name}.example.com` }).click();
  await expect(page.getByRole("heading", { name: `${name}.example.com`, level: 1 })).toBeVisible();
}

test("D37 a switch's page names the root of its spanning tree and the port it blocks, and the Map marks the link", async ({ page }) => {
  await open(page, "dp-acc1");
  const tree = page.locator("section", { has: page.locator("#device-spanning-tree") });
  for (const text of ["02:00:5e:00:76:01", "priority 4097", "GigabitEthernet1/0/1", "cost 4", "GigabitEthernet1/0/2"]) await expect(tree).toContainText(text);
  await expect(page.locator("section", { has: page.getByRole("heading", { name: /^Links/ }) }).locator("tr", { hasText: "dp-nx2.example.com" })).toContainText("Blocked by spanning tree at this end");
  await tree.getByRole("link", { name: "dp-nx1.example.com" }).click();
  await expect(page.getByRole("heading", { name: "dp-nx1.example.com", level: 1 })).toBeVisible();
  await expect(tree).toContainText("This device");
  await expect(tree).toContainText("None");

  await page.goto(`/map?networkId=${networkId}`);
  const blocked = page.locator(".map-link-blocked");
  await expect(blocked).toHaveCount(1);
  const title = (await blocked.locator("title").textContent()) ?? "";
  expect(joins(title, "dp-acc1.example.com", "dp-nx2.example.com")).toBe(true);
  expect(title).toContain("blocked by spanning tree at dp-acc1.example.com GigabitEthernet1/0/2");
  await expect(blocked.locator(".map-link-cross")).toHaveCount(1);
  await expect(page.locator(".map-legend")).toContainText("Blocked by spanning tree");
});

test("D38 a vPC switch's page has its pair: the domain, the peer link, the shared port-channel, and the other switch", async ({ page }) => {
  await open(page, "dp-nx1");
  const row = page.getByRole("table", { name: "Redundancy" }).locator("tbody tr");
  await expect(row).toHaveCount(1);
  for (const text of ["MLAG domain 10", "vPC", "port-channel10", "peer link", "Primary", "shares port-channel20", "Secondary"]) await expect(row).toContainText(text);
  await row.getByRole("link", { name: "dp-nx2.example.com" }).click();
  await expect(page.getByRole("heading", { name: "dp-nx2.example.com", level: 1 })).toBeVisible();
  await expect(row).toContainText("Secondary");
  await page.goto(`/map?networkId=${networkId}`);
  await expect(page.locator(".map-node", { hasText: "dp-nx1.example.com" })).toContainText("MLAG primary");
  await expect(page.locator(".map-node", { hasText: "dp-nx2.example.com" })).toContainText("MLAG secondary");
});

test("D39 a host with only an IPv6 address has it in the endpoints", async ({ page }) => {
  await open(page, "dp-acc1");
  const host = page.locator("tr", { hasText: "02:00:5e:00:76:50" });
  await expect(host).toContainText("2001:db8:76::50");
  await expect(host).toContainText("GigabitEthernet1/0/5");
});

test("D40 another root, another blocked port, and another primary are changes", async ({ page }) => {
  await set(page, { switched: true });
  expect((await scan(api(page.request), networkId)).status).toBe("completed");
  await page.goto(`/changes?networkId=${networkId}&kind=spanning-tree`);
  const rows = page.locator("main tbody tr");
  await expect(rows).toHaveCount(5);
  await expect(rows.filter({ hasText: "root dp-nx1.example.com → dp-nx2.example.com" })).toHaveCount(3);
  await expect(rows.filter({ hasText: "GigabitEthernet1/0/1" })).toContainText("forwarding → blocking");
  await page.goto(`/changes?networkId=${networkId}&kind=redundancy`);
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: "dp-nx2.example.com" })).toContainText("MLAG domain 10: secondary → primary");
});
