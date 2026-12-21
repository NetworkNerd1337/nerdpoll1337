// Prometheus HTTP service discovery (#75), read as Prometheus reads it: a
// request context with no cookies that sends only a viewer API token, made by
// tara (lab.ts tokenAdmin). The row compares the target list with the Devices
// list. It deletes the token it makes.
import { request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import { api, bearer, ensureHqDevices, expect, scan, test, tokenAdmin } from "./lab.js";
import { BASE_URL } from "./ports.js";

test.describe.configure({ mode: "serial" });

let tara: Awaited<ReturnType<typeof tokenAdmin>>;
let tool: APIRequestContext;
let token = "";
let tokenId = 0;

test.beforeAll(async ({ browser }) => {
  tara = await tokenAdmin(browser);
  const created = await tara.client.post("/tokens", { name: "Prometheus SD", role: "viewer", expiresInDays: 30, code: await tara.codes.next() });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  token = created.body.secret;
  tokenId = created.body.token.id;
  // No cookies: Prometheus has only its token.
  tool = await playwrightRequest.newContext({ storageState: { cookies: [], origins: [] } });
});
test.afterAll(async () => {
  await tool.dispose();
  if (tokenId) await tara.client.del(`/tokens/${tokenId}`);
  await tara.context.close();
});
test.afterEach(() => expect(tara.watched.problems, "problems seen in the browser").toEqual([]));

type Group = { targets: string[]; labels: Record<string, string> };
type Device = { id: number; name: string; managementIp: string; polledVia: string; vendor: string; networkName: string; snmpCredentialName: string };

test("K22 a viewer token reads the Prometheus targets: every device polled over SNMP, with its network and labels, and filters", async ({ page }) => {
  const client = api(page.request);
  const hq = await ensureHqDevices(client);
  expect((await scan(client, hq)).status).toBe("completed");

  // Every device in the lab, page by page.
  const devices: Device[] = [];
  for (let page = 1; ; page += 1) {
    const listed = (await client.get(`/devices?pageSize=200&page=${page}`)).body as { items: Device[]; total: number };
    devices.push(...listed.items);
    if (devices.length >= listed.total || listed.items.length === 0) break;
  }
  const snmp = devices.filter((device) => device.polledVia === "snmp" && device.managementIp !== "");
  expect(snmp.length).toBeGreaterThan(0);

  const reader = bearer(tool, token);
  // The whole list: exactly the devices read over SNMP, none read over SSH alone or from a cloud.
  const all = await reader.get("/integrations/prometheus");
  expect(all.status, JSON.stringify(all.body)).toBe(200);
  const groups = all.body as unknown as Group[];
  expect(groups.map((group) => group.targets[0]).sort()).toEqual(snmp.map((device) => device.managementIp).sort());
  for (const group of groups) {
    for (const value of Object.values(group.labels)) expect(typeof value).toBe("string");
  }
  // No credential name in any label.
  const text = JSON.stringify(groups);
  for (const name of new Set(devices.map((device) => device.snmpCredentialName).filter(Boolean))) expect(text).not.toContain(name);

  // One network: HQ devices' SNMP devices, each labelled with its network and name.
  const hqSnmp = snmp.filter((device) => device.networkName === "HQ devices");
  const one = await reader.get(`/integrations/prometheus?networkId=${hq}`);
  expect(one.status).toBe(200);
  const hqGroups = one.body as unknown as Group[];
  expect(hqGroups.map((group) => group.targets[0]).sort()).toEqual(hqSnmp.map((device) => device.managementIp).sort());
  const core = hqSnmp.find((device) => device.name === "core1.example.com")!;
  expect(hqGroups.find((group) => group.targets[0] === core.managementIp)?.labels).toMatchObject({
    nerdpoll_device: "core1.example.com",
    nerdpoll_device_id: String(core.id),
    nerdpoll_network: "HQ devices",
    nerdpoll_vendor: core.vendor,
  });

  // The vendor filter ignores case; a vendor with no device gives [].
  const byVendor = await reader.get(`/integrations/prometheus?networkId=${hq}&vendor=${encodeURIComponent(core.vendor.toLowerCase())}`);
  expect((byVendor.body as unknown as Group[]).map((group) => group.targets[0]).sort()).toEqual(
    hqSnmp.filter((device) => device.vendor === core.vendor).map((device) => device.managementIp).sort(),
  );
  const none = await reader.get("/integrations/prometheus?vendor=No%20such%20vendor");
  expect(none.status).toBe(200);
  expect(none.body).toEqual([]);

  // Without the token it answers 401; tara's token list shows the token was used.
  const anonymous = await tool.get(`${BASE_URL}/api/integrations/prometheus`);
  expect(anonymous.status()).toBe(401);
  await tara.page.goto("/tokens");
  await expect(tara.page.getByRole("row", { name: /Prometheus SD/ })).toContainText("4 calls");
});
