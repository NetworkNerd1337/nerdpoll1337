// A NetBox sync that fails is told to a webhook and counted in the metrics
// (#119). Runs after the webhook rows (52-webhooks) and the NetBox rows
// (68-netbox), which delete their endpoints and connection at the end. This
// file adds its own endpoint and connection, and deletes them at the end.
import type { Page } from "@playwright/test";
import { NERDGRAM_URL, api, ensureHqDevices, expect, test, openSettings } from "./lab.js";

const NETBOX_URL = `${NERDGRAM_URL}/netbox`;
const NETBOX_TOKEN = "placeholder-lab-netbox-token";
const NETBOX_READONLY_TOKEN = "placeholder-lab-netbox-readonly";
const HOOK_PATH = "/hook/ok/netbox-alerts";
const EVENT_LABEL = "A NetBox sync fails, or NetBox refuses objects";

type Delivery = { path: string; body: { summary?: string; network?: unknown; events?: { event: string; subject?: string; text: string }[] } | null };

async function delivered(page: Page): Promise<Delivery[]> {
  const items = (await (await page.request.get(`${NERDGRAM_URL}/hook/received`)).json()).items as Delivery[];
  return items.filter((item) => item.path === HOOK_PATH);
}

async function metric(page: Page, sample: string): Promise<number | undefined> {
  const line = (await (await page.request.get("/api/metrics")).text()).split("\n").find((item) => item.startsWith(`${sample} `));
  return line === undefined ? undefined : Number(line.slice(sample.length + 1));
}

const netboxHeaders = { Authorization: `Token ${NETBOX_TOKEN}` };

test("O7 a NetBox sync that NetBox refuses is told to an endpoint that chose it and counted in the metrics; a dry run is neither", async ({ page }) => {
  const client = api(page.request);
  await ensureHqDevices(client);

  // The endpoint, from the form: the NetBox event is offered, and ticked for a new endpoint.
  await openSettings(page);
  const hooks = page.locator("section", { has: page.locator("h2", { hasText: "Webhooks" }) });
  await hooks.getByRole("button", { name: "Add webhook" }).click();
  const modal = page.locator(".modal");
  await expect(modal.getByLabel(EVENT_LABEL)).toBeChecked();
  await modal.getByLabel("Name", { exact: true }).fill("NetBox alerts");
  await modal.getByLabel("Format").selectOption("json");
  await modal.getByLabel("Endpoint address").fill(`${NERDGRAM_URL}${HOOK_PATH}`);
  for (const box of await modal.locator("fieldset input[type=checkbox]").all()) await box.uncheck();
  await modal.getByLabel(EVENT_LABEL).check();
  await modal.getByLabel("Allow plain HTTP for this endpoint").check();
  await modal.getByRole("button", { name: "Save webhook" }).click();
  await expect(modal).toHaveCount(0);
  const hook = ((await client.get("/webhooks")).body.items as { id: number; name: string; events: string[] }[]).find((item) => item.name === "NetBox alerts")!;
  expect(hook.events).toEqual(["netbox.failed"]);
  const before = (await delivered(page)).length;

  // NetBox holds what an earlier sync wrote, or nothing: either way the next sync has something to write.
  const devices = (await (await page.request.get(`${NETBOX_URL}/api/dcim/devices/?tag=nerdpoll&limit=1`, { headers: netboxHeaders })).json()).results as { id: number; serial: string }[];
  const changed = devices[0];
  if (changed) {
    const patched = await page.request.patch(`${NETBOX_URL}/api/dcim/devices/${changed.id}/`, { headers: netboxHeaders, data: { serial: "CHANGED-IN-NETBOX" } });
    expect(patched.status()).toBe(200);
  }

  // A connection with NetBox's read-only token: every write is refused.
  const made = await client.post("/netbox", { name: "Failing NetBox", url: NETBOX_URL, token: NETBOX_READONLY_TOKEN, allowHttp: true, syncAfterScans: false });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const connectionId = made.body.connection.id as number;
  await page.reload();
  const card = page.locator("section", { has: page.locator("h2", { hasText: "NetBox" }) });
  const row = card.locator("tbody tr", { hasText: "Failing NetBox" });
  const report = page.locator(".modal");

  // A dry run reads only: nothing is raised and nothing counted.
  await row.getByRole("button", { name: "Dry run" }).click();
  await expect(report.locator(".modal-head")).toContainText("Dry run: Failing NetBox");
  await report.locator(".form-actions").getByRole("button", { name: "Close" }).click();
  expect(await metric(page, 'nerdpoll_netbox_syncs_total{connection="Failing NetBox",result="partial"}')).toBe(0);
  expect(await metric(page, 'nerdpoll_netbox_last_sync_success{connection="Failing NetBox"}')).toBeUndefined();

  await row.getByRole("button", { name: "Sync now" }).click();
  await expect(report.locator(".modal-head")).toContainText("Sync: Failing NetBox");
  const summary = report.locator(".banner").first();
  await expect(summary).toHaveText(/^Created 0, changed 0, \d+ unchanged\. \d+ refused by NetBox\.$/);
  const message = (await summary.textContent())!.trim();
  await report.locator(".form-actions").getByRole("button", { name: "Close" }).click();

  await expect.poll(async () => (await delivered(page)).length).toBe(before + 1);
  const [delivery] = (await delivered(page)).slice(before);
  expect(delivery!.body).toMatchObject({
    summary: "1 NetBox sync failed",
    network: null,
    events: [{ event: "netbox.failed", subject: "Failing NetBox", text: `Failing NetBox: ${message}` }],
  });
  expect(JSON.stringify(delivery)).not.toContain(NETBOX_READONLY_TOKEN);
  expect(await metric(page, 'nerdpoll_netbox_syncs_total{connection="Failing NetBox",result="partial"}')).toBe(1);
  expect(await metric(page, 'nerdpoll_netbox_syncs_total{connection="Failing NetBox",result="ok"}')).toBe(0);
  expect(await metric(page, 'nerdpoll_netbox_last_sync_success{connection="Failing NetBox"}')).toBe(0);

  // Put NetBox back, and leave no endpoint or connection behind.
  if (changed) {
    const restored = await page.request.patch(`${NETBOX_URL}/api/dcim/devices/${changed.id}/`, { headers: netboxHeaders, data: { serial: changed.serial } });
    expect(restored.status()).toBe(200);
  }
  expect((await client.del(`/netbox/${connectionId}`)).status).toBe(200);
  expect((await client.del(`/webhooks/${hook.id}`)).status).toBe(200);
});
