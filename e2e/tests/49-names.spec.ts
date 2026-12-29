// Unknown hosts without AI identification (#259), and their names from NerdGram's IP plans (#260): naming a printer by
// hand, seeing it on the Map, and taking what a plan calls the others. AI identification stays off throughout. This file
// adds its own network and connection, and deletes both at the end.
import type { Page } from "@playwright/test";
import { NERDGRAM_TOKEN, NERDGRAM_URL, answerYes, api, ensureNetwork, ensureUser, ensureV2c, expect, scan, signedIn, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

const NETWORK = "Named floor";
const PLAN = "Names/Floor.ipplan.json";
const SWITCH = "floor-sw1.example.com";
const NAS = "198.51.100.57";
const PRINTER = "198.51.100.58";
const PHONE = "198.51.100.59";

let networkId = 0;
let consumerId = 0;

const panel = (page: Page) => page.getByRole("tabpanel");
const row = (page: Page, address: string) => panel(page).locator("table.ai-table > tbody > tr").filter({ has: page.getByText(address, { exact: true }) });
const node = (page: Page, name: string) => page.locator("svg.map .map-node", { has: page.locator(".map-name", { hasText: name }) });

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  await ensureUser(client, "vera");
  networkId = await ensureNetwork(client, NETWORK, { targets: "198.51.100.56", snmpCredentialIds: [await ensureV2c(client)], collectEndpoints: true });
  expect((await scan(client, networkId)).status).toBe("completed");
  await context.close();
});

test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  if (consumerId) await client.del(`/nerdgram/${consumerId}`);
  await client.del(`/networks/${networkId}`);
  await context.close();
});

test("K93 With AI identification off, Unknown hosts lists each host and where it connects, an administrator names one, and the Map shows it", async ({ page, browser }) => {
  expect((await api(page.request).get("/ai")).body).toMatchObject({ enabled: false });
  await page.goto("/devices");
  await page.getByRole("tab", { name: "Unknown hosts" }).click();
  await panel(page).getByRole("combobox", { name: "Network" }).selectOption({ label: NETWORK });
  await expect(row(page, PRINTER)).toContainText(`${NETWORK} · switch portOn ${SWITCH} Ethernet2, VLAN 10`);
  await expect(row(page, PRINTER)).toContainText("Not named");
  await expect(panel(page).getByRole("button", { name: "Not named: 3. Show them." })).toBeVisible();
  // Nothing on the page speaks of a model.
  await row(page, PRINTER).getByRole("button", { name: `Show the clues of ${PRINTER}` }).click();
  await expect(panel(page).locator(".ai-clues")).toBeVisible();
  await expect(panel(page)).not.toContainText(/\bAI\b|\bmodel\b|asked|suggest/i);
  await expect(panel(page).getByRole("button", { name: /Identify|See what is sent|Ask/ })).toHaveCount(0);
  await expect(panel(page).getByRole("link", { name: "Setup" })).toHaveCount(0);

  await row(page, PRINTER).getByRole("button", { name: `Name ${PRINTER}` }).click();
  const dialog = page.getByRole("dialog", { name: `What ${PRINTER} is` });
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Say what the host is");
  await dialog.getByLabel("Maker").fill("Example Print");
  await dialog.getByLabel("Product").fill("MFP 9");
  await dialog.getByLabel("Type").selectOption({ label: "Printer" });
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(panel(page)).toContainText(`Named: ${PRINTER} is Example Print MFP 9. NerdPoll shows it by that name now.`);
  await expect(row(page, PRINTER)).toContainText("Named by admin");

  await page.goto(`/map?networkId=${networkId}`);
  await expect(node(page, "Example Print MFP 9").locator("title").first()).toHaveText(`Example Print MFP 9: endpoint, neighbor NerdPoll did not poll, named by admin, ${PRINTER}`);
  await expect(node(page, "Example Print MFP 9").locator(".map-ai")).toHaveText("ID");
  await expect(page.locator(".map-legend")).toContainText("Identified by hand or from an IP plan, not polled");
  await expect(page.locator(".map-legend")).not.toContainText("Identified by AI");

  // Draw identified hosts is on this page, and holds for it too.
  await page.goto(`/devices?tab=hosts&networkId=${networkId}`);
  await panel(page).getByLabel(/^Draw identified hosts/).click();
  await expect.poll(async () => (await api(page.request).get("/ai")).body.drawAccepted).toBe(false);
  await page.goto(`/map?networkId=${networkId}`);
  await expect(node(page, "floor-sw1")).toBeVisible();
  await expect(page.locator("svg.map .map-ai")).toHaveCount(0);
  expect((await api(page.request).put("/ai/settings", { drawAccepted: true })).status).toBe(200);

  await page.goto("/audit");
  await expect(page.getByRole("row").filter({ hasText: "host.name" }).first()).toContainText("Example Print MFP 9");

  const viewer = await signedIn(browser, "vera");
  await viewer.page.goto(`/devices?tab=hosts&networkId=${networkId}`);
  await expect(row(viewer.page, PRINTER)).toContainText("Named by admin");
  await expect(panel(viewer.page).getByRole("button", { name: /^Name |Correct|Forget|Use / })).toHaveCount(0);
  await expect(panel(viewer.page).getByLabel(/^Draw identified hosts/)).toHaveCount(0);
  expect(viewer.watched.problems).toEqual([]);
  await viewer.context.close();
});

test("K94 A host in a checked IP plan is offered under its planned name, taken by itself or with every other, and the Map gives the plan", async ({ page }) => {
  const client = api(page.request);
  const lab = async (hosts: object[]) => {
    const response = await page.request.post(`${NERDGRAM_URL}/lab/nerdgram/ipplan`, { data: { path: PLAN, plan: { name: "Floor addressing", subnets: [], vlans: [], hosts } } });
    expect(response.ok()).toBe(true);
  };
  const planned = (address: string, hostname: string, more: object = {}) => ({ id: `h-${address}`, address, hostname, device: "", interface: "", role: "", status: "Active", mac: "", ...more });
  await lab([planned(NAS, "nas-floor", { role: "Server" }), planned(PHONE, "phone-floor", { mac: "02:00:00:00:99:99" }), planned(PRINTER, "prn-floor", { role: "Printer" })]);
  const created = await client.post("/nerdgram", {
    name: "Names NerdGram", baseUrl: NERDGRAM_URL, allowHttp: true, token: NERDGRAM_TOKEN, folder: "Names", allNetworks: false, networkIds: [networkId], autoSync: false, baselineKeep: 0, tagFacts: [], ipPlans: [PLAN],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  consumerId = created.body.consumer.id;
  expect((await client.post(`/nerdgram/${consumerId}/sync`, {})).status).toBe(200);

  await page.goto(`/devices?tab=hosts&networkId=${networkId}`);
  await expect(row(page, NAS)).toContainText("nas-floor from the IP plan Floor addressing");
  await expect(row(page, PHONE)).toContainText("Planned with MAC address 02:00:00:00:99:99, seen with 02:00:00:00:56:59. It may be another host.");
  // Named by hand already: the plan's name is there, and takes nothing by itself.
  await expect(row(page, PRINTER)).toContainText("Example Print MFP 9");
  await expect(row(page, PRINTER)).toContainText("prn-floor from the IP plan Floor addressing");
  await panel(page).getByRole("button", { name: "Named in an IP plan: 2. Show them." }).click();
  await expect(panel(page).locator("table.ai-table > tbody > tr")).toHaveCount(2);

  await panel(page).getByRole("button", { name: "Use every planned name" }).click();
  expect(await answerYes(page)).toContain("Name 1 host as NerdGram's IP plans do? 1 more is left out");
  await expect(panel(page)).toContainText("Took 1 planned name.");
  await panel(page).getByRole("button", { name: `Use the name phone-floor for ${PHONE}` }).click();
  await panel(page).getByRole("button", { name: "Clear filters" }).click();
  await expect(row(page, PHONE)).toContainText("From the IP plan Floor addressing");
  await expect(row(page, NAS)).toContainText("From the IP plan Floor addressing");

  await page.goto(`/map?networkId=${networkId}`);
  await expect(node(page, "phone-floor").locator("title").first()).toHaveText(`phone-floor: no role, neighbor NerdPoll did not poll, from the IP plan Floor addressing, ${PHONE}`);

  // The plan changes: the name taken stays, and the row says that they differ.
  await lab([planned(NAS, "nas-attic")]);
  expect((await client.post(`/nerdgram/${consumerId}/ipplans/check`, {})).status).toBe(200);
  await page.goto(`/devices?tab=hosts&networkId=${networkId}`);
  await expect(row(page, NAS)).toContainText("nas-floor");
  await expect(row(page, NAS)).toContainText("The plan has another name now");
  await expect(row(page, NAS)).toContainText("nas-attic from the IP plan Floor addressing");
});
