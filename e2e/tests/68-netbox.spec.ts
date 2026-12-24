// NetBox outputs (#75): the lab's fake NerdGram is also a fake NetBox 4.7 under
// /netbox (server/test/fakeNetbox.ts), which keeps what it is sent and enforces
// the NetBox rules a sync depends on. The rows read it back through NetBox's own
// REST API with the lab token, and delete their connection at the end.
import type { APIRequestContext, Page } from "@playwright/test";
import { NERDGRAM_URL, answerYes, api, ensureHqDevices, expect, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

const NETBOX_URL = `${NERDGRAM_URL}/netbox`;
const NETBOX_TOKEN = "placeholder-lab-netbox-token";
const NETBOX_READONLY_TOKEN = "placeholder-lab-netbox-readonly";

type NbDevice = { id: number; name: string; tags: { slug: string }[]; custom_fields: Record<string, unknown>; primary_ip4: { address: string } | null; site: { name: string } };

/** Read a list from the lab's NetBox, as any NetBox client would. */
async function netbox<T>(request: APIRequestContext, path: string): Promise<T[]> {
  const response = await request.get(`${NETBOX_URL}${path}${path.includes("?") ? "&" : "?"}limit=1000`, { headers: { Authorization: `Token ${NETBOX_TOKEN}` } });
  expect(response.status()).toBe(200);
  return ((await response.json()) as { results: T[] }).results;
}

const card = (page: Page) => page.locator("section", { has: page.locator("h2", { hasText: "NetBox" }) });
const row = (page: Page, name: string) => card(page).locator("tbody tr", { hasText: name });

type Polled = { id: number; name: string; polledVia: string; site: string };

/** HQ devices that NerdPoll read over SNMP, SSH, or gNMI: the devices a sync writes, by name. */
async function polledDevices(page: Page, networkId: number): Promise<Map<string, Polled>> {
  const items = (await api(page.request).get(`/devices?networkId=${networkId}&pageSize=200`)).body.items as Polled[];
  return new Map(items.filter((item) => ["snmp", "ssh", "gnmi"].includes(item.polledVia)).map((item) => [item.name, item]));
}

/** The same, by name and id. */
async function polled(page: Page, networkId: number): Promise<Map<string, number>> {
  return new Map([...(await polledDevices(page, networkId))].map(([name, item]) => [name, item.id]));
}

test("K23 Add NetBox refuses plain HTTP until it is allowed, never shows the token again, and Test reads NetBox's version", async ({ page }) => {
  await ensureHqDevices(api(page.request));
  await page.goto("/settings");
  await expect(card(page).locator(".empty")).toHaveText("No NetBox connection yet. Add one to keep a NetBox up to date with what NerdPoll discovers.");
  await card(page).getByRole("button", { name: "Add NetBox" }).click();
  const modal = page.locator(".modal");
  await expect(modal.locator(".modal-head")).toContainText("Add NetBox");
  await modal.getByLabel("Name", { exact: true }).fill("Lab NetBox");
  await modal.getByLabel("NetBox address").fill(NETBOX_URL);
  await modal.getByLabel("API token").fill(NETBOX_READONLY_TOKEN);
  await expect(modal.getByLabel("Every network, including ones added later")).toBeChecked();
  await expect(modal.getByLabel("Sync after scans")).toBeChecked();
  await expect(modal.getByLabel("Delete removed devices")).not.toBeChecked();
  await modal.getByLabel("Only the networks I choose").check();
  await expect(modal.getByRole("button", { name: "Save connection" })).toBeDisabled();
  await modal.locator(".check-grid").getByLabel("HQ devices", { exact: true }).check();
  // Delete removed devices warns what it deletes; the row leaves it off.
  await modal.getByLabel("Delete removed devices").check();
  await expect(modal.locator(".banner-warn")).toContainText("the next sync deletes it from NetBox, with its interfaces, their addresses, and its cables. Only devices NerdPoll created are deleted.");
  await modal.getByLabel("Delete removed devices").uncheck();
  await modal.getByLabel("Sync after scans").uncheck();
  await modal.getByRole("button", { name: "Save connection" }).click();
  await expect(modal.locator(".banner-error")).toHaveText("url: Use an https:// address, or turn on Allow plain HTTP for this connection.");
  await modal.getByLabel("Allow plain HTTP for this connection").check();
  await expect(modal.locator(".banner-warn")).toContainText("Over plain HTTP, the API token and every device, address, and interface cross the network unencrypted");
  await modal.getByRole("button", { name: "Save connection" }).click();
  await expect(modal).toHaveCount(0);
  await expect(card(page).locator(".banner-ok")).toHaveText("Saved Lab NetBox. Use Test, then Dry run, to check it.");

  const lab = row(page, "Lab NetBox");
  await expect(lab).toContainText(NETBOX_URL);
  await expect(lab).toContainText("Only with Sync now");
  await expect(lab).toContainText("HQ devices");
  await expect(lab.locator(".pill", { hasText: "Plain HTTP" })).toBeVisible();
  await expect(lab).toContainText("Never");
  await expect(page.locator("body")).not.toContainText(NETBOX_READONLY_TOKEN);
  expect(JSON.stringify((await api(page.request).get("/netbox")).body)).not.toContain(NETBOX_READONLY_TOKEN);

  // A read-only token passes Test, which writes nothing.
  await lab.getByRole("button", { name: "Test" }).click();
  await expect(card(page).locator(".banner-ok")).toHaveText("Lab NetBox: Connected to NetBox 4.7.7. The token can read devices. Run a dry run to see what a sync would write.");
  await expect(lab).toContainText("NetBox 4.7.7");

  // Edit keeps the stored token unless a new one is entered.
  await lab.getByRole("button", { name: "Edit" }).click();
  await expect(modal.getByLabel("API token")).toHaveValue("");
  await expect(modal).toContainText("A token is stored. Leave empty to keep it.");
  await modal.getByLabel("API token").fill("placeholder-not-a-netbox-token");
  await modal.getByRole("button", { name: "Save connection" }).click();
  await expect(modal).toHaveCount(0);
  await lab.getByRole("button", { name: "Test" }).click();
  await expect(card(page).locator(".banner-error")).toHaveText(
    "Lab NetBox: NetBox answered 403 to GET /api/status/: Invalid v1 token. Check the API token, that it is write enabled, and that its user has the permissions in the NetBox section of the docs.",
  );
});

test("K24 Dry run lists what a sync would create and writes nothing; Sync now writes HQ devices to NetBox, each tagged nerdpoll with its NerdPoll ID", async ({ page }) => {
  const networkId = await ensureHqDevices(api(page.request));
  const devices = await polled(page, networkId);
  const sites = new Map([...(await polledDevices(page, networkId))].map(([name, item]) => [name, item.site || "HQ"]));
  await page.goto("/settings");
  const lab = row(page, "Lab NetBox");
  await lab.getByRole("button", { name: "Edit" }).click();
  const modal = page.locator(".modal");
  await modal.getByLabel("API token").fill(NETBOX_TOKEN);
  await modal.getByRole("button", { name: "Save connection" }).click();
  await expect(modal).toHaveCount(0);

  await lab.getByRole("button", { name: "Dry run" }).click();
  const report = page.locator(".modal");
  await expect(report.locator(".modal-head")).toContainText("Dry run: Lab NetBox");
  await expect(report.locator(".banner").first()).toHaveText(/^Would create \d+, change 0, and leave 0 as they are\.$/);
  await expect(report).toContainText("Nothing was written to NetBox.");
  // The report pages like every list; 100 a page shows every line.
  await expect(report.getByRole("navigation", { name: "Report pages" }).locator(".pager-count")).toHaveText(/^1–10 of \d+$/);
  await report.getByRole("navigation", { name: "Report pages" }).getByLabel("Per page").selectOption("100");
  const lines = await report.locator("tbody tr").evaluateAll((rows) => rows.map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent?.trim() ?? "")));
  expect(lines.filter(([action, object]) => action === "Create" && object === "device").map((line) => line[2]).sort()).toEqual([...devices.keys()].sort());
  expect(lines).toContainEqual(["Create", "tag", "NerdPoll", "Marks every object NerdPoll creates."]);
  expect(lines).toContainEqual(["Create", "custom field", "nerdpoll_device_id", "Holds NerdPoll's device ID on each device it creates."]);
  await report.locator(".form-actions").getByRole("button", { name: "Close" }).click();
  expect(await netbox<NbDevice>(page.request, "/api/dcim/devices/")).toEqual([]);
  // A dry run is not a sync.
  await expect(lab).toContainText("Never");

  await lab.getByRole("button", { name: "Sync now" }).click();
  await expect(report.locator(".modal-head")).toContainText("Sync: Lab NetBox");
  await expect(report.locator(".banner").first()).toHaveText(/^Created \d+, changed 0, \d+ unchanged\.$/);
  await report.locator(".form-actions").getByRole("button", { name: "Close" }).click();
  await expect(lab.locator(".pill", { hasText: "ok" })).toBeVisible();

  const written = await netbox<NbDevice>(page.request, "/api/dcim/devices/?tag=nerdpoll");
  expect(written.map((device) => device.name).sort()).toEqual([...devices.keys()].sort());
  for (const device of written) {
    expect(device.custom_fields.nerdpoll_device_id).toBe(devices.get(device.name));
    // The device's own site, else its network's.
    expect(device.site.name).toBe(sites.get(device.name));
    expect(device.primary_ip4).not.toBeNull();
  }

  // NetBox now matches: the next dry run would write nothing.
  await lab.getByRole("button", { name: "Dry run" }).click();
  await expect(report.locator(".banner").first()).toHaveText(/^Would create 0, change 0, and leave \d+ as they are\.$/);
  await report.locator(".form-actions").getByRole("button", { name: "Close" }).click();

  // The dashboard lists it with its last sync.
  await page.goto("/dashboard");
  const outputs = page.locator("section", { has: page.locator("h2", { hasText: "Outputs" }) });
  const item = outputs.locator("li", { hasText: "Lab NetBox" });
  await expect(item.locator(".pill").first()).toHaveText("NetBox");
  await expect(item.locator("time.when")).toHaveText(/^synced (just now|\d+ min ago)$/);
  await expect(item.locator(".pill", { hasText: "ok" })).toBeVisible();
});

test("K25 a device someone else made in NetBox with an HQ device's name is a conflict, left alone, and a change in NetBox to a field NerdPoll maps is put back", async ({ page }) => {
  const networkId = await ensureHqDevices(api(page.request));
  const [name, id] = [...(await polled(page, networkId)).entries()].sort()[0]!;
  const ours = (await netbox<NbDevice & { site: { id: number }; role: { id: number }; device_type: { id: number } }>(page.request, "/api/dcim/devices/?tag=nerdpoll")).find(
    (device) => device.name === name,
  )!;
  const auth = { Authorization: `Token ${NETBOX_TOKEN}` };
  // Someone renames NerdPoll's device in NetBox, then adds their own device with its name.
  expect((await page.request.patch(`${NETBOX_URL}/api/dcim/devices/${ours.id}/`, { headers: auth, data: { name: `${name}-renamed` } })).status()).toBe(200);
  const theirs = await page.request.post(`${NETBOX_URL}/api/dcim/devices/`, {
    headers: auth,
    data: { name, site: ours.site.id, role: ours.role.id, device_type: ours.device_type.id, status: "planned" },
  });
  expect(theirs.status()).toBe(201);

  await page.goto("/settings");
  await row(page, "Lab NetBox").getByRole("button", { name: "Dry run" }).click();
  const report = page.locator(".modal");
  await expect(report.locator(".banner").first()).toHaveText(/^Would create 0, change 1, and leave \d+ as they are\.$/);
  const lines = await report.locator("tbody tr").evaluateAll((rows) => rows.map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent?.trim() ?? "")));
  expect(lines).toEqual([["Change", "device", name, "name"]]);
  await report.locator(".form-actions").getByRole("button", { name: "Close" }).click();

  await row(page, "Lab NetBox").getByRole("button", { name: "Sync now" }).click();
  // NerdPoll cannot take its name back while their device holds it: NetBox refuses, and the sync says so.
  await expect(report.locator(".banner").first()).toHaveText(/^Created 0, changed 0, \d+ unchanged\. 1 refused by NetBox\.$/);
  await expect(report.locator("tbody tr", { hasText: "Error" })).toContainText("Not changed: NetBox answered 400");
  await report.locator(".form-actions").getByRole("button", { name: "Close" }).click();
  await expect(row(page, "Lab NetBox").locator(".pill", { hasText: "partial" })).toBeVisible();
  const after = await netbox<NbDevice & { status: { value: string } }>(page.request, `/api/dcim/devices/?name=${encodeURIComponent(name)}`);
  expect(after).toHaveLength(1);
  expect(after[0]).toMatchObject({ tags: [], status: { value: "planned" } });

  // Once they remove theirs, the next sync puts NerdPoll's name back on its own device.
  expect((await page.request.delete(`${NETBOX_URL}/api/dcim/devices/${after[0]!.id}/`, { headers: auth })).status()).toBe(204);
  await row(page, "Lab NetBox").getByRole("button", { name: "Sync now" }).click();
  await expect(report.locator(".banner").first()).toHaveText(/^Created 0, changed 1, \d+ unchanged\.$/);
  await report.locator(".form-actions").getByRole("button", { name: "Close" }).click();
  const back = (await netbox<NbDevice>(page.request, "/api/dcim/devices/?tag=nerdpoll")).find((device) => device.id === ours.id)!;
  expect(back.name).toBe(name);
  expect(back.custom_fields.nerdpoll_device_id).toBe(id);
});

test("K26 Delete asks first, leaves NetBox as it is, and the audit log has the sync and never the token", async ({ page }) => {
  await page.goto("/settings");
  const before = (await netbox<NbDevice>(page.request, "/api/dcim/devices/")).length;
  await row(page, "Lab NetBox").getByRole("button", { name: "Delete" }).click();
  expect(await answerYes(page)).toBe("Delete the NetBox connection Lab NetBox? Nothing in NetBox is changed.");
  await expect(card(page).locator(".banner-ok")).toHaveText("Deleted Lab NetBox. Nothing in NetBox was changed.");
  await expect(card(page).locator(".empty")).toHaveText("No NetBox connection yet. Add one to keep a NetBox up to date with what NerdPoll discovers.");
  expect(await netbox<NbDevice>(page.request, "/api/dcim/devices/")).toHaveLength(before);
  const audit = JSON.stringify((await api(page.request).get("/audit?search=netbox")).body);
  for (const action of ["netbox.create", "netbox.update", "netbox.sync", "netbox.delete"]) expect(audit).toContain(action);
  for (const token of [NETBOX_TOKEN, NETBOX_READONLY_TOKEN]) expect(audit).not.toContain(token);
});
