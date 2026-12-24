// The topology export (#72), read as another tool reads it: a request context
// with no cookies that sends only a viewer API token, made by tara (lab.ts
// tokenAdmin). The row compares the document with the Devices list and with a
// device's own page. It deletes the token it makes.
import { request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import { api, bearer, ensureHqDevices, expect, scan, test, tokenAdmin } from "./lab.js";

test.describe.configure({ mode: "serial" });

let tara: Awaited<ReturnType<typeof tokenAdmin>>;
let tool: APIRequestContext;
let token = "";
let tokenId = 0;

test.beforeAll(async ({ browser }) => {
  tara = await tokenAdmin(browser);
  const created = await tara.client.post("/tokens", { name: "Topology export", role: "viewer", expiresInDays: 30, code: await tara.codes.next() });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  token = created.body.secret;
  tokenId = created.body.token.id;
  // No cookies: the tool has only its token.
  tool = await playwrightRequest.newContext({ storageState: { cookies: [], origins: [] } });
});
test.afterAll(async () => {
  await tool.dispose();
  if (tokenId) await tara.client.del(`/tokens/${tokenId}`);
  await tara.context.close();
});
test.afterEach(() => expect(tara.watched.problems, "problems seen in the browser").toEqual([]));

type Topology = {
  format: string;
  schemaVersion: number;
  networks: { id: number; name: string; kind: string; nerdgram: { connection: string; path: string; url: string | null }[] }[];
  devices: { id: number; name: string; nerdgram: { connection: string; path: string; url: string | null }[] }[];
  interfaces: { deviceId: number }[];
  links: { a: { deviceId: number }; b: { deviceId: number | null } }[];
  leftOutStale: number;
};

test("K17 a viewer token reads HQ devices as one topology document: the Devices list's devices, and each device's links as its page shows them", async ({ page }) => {
  const client = api(page.request);
  const hq = await ensureHqDevices(client);
  expect((await scan(client, hq)).status).toBe("completed");

  const reader = bearer(tool, token);
  const res = await reader.get(`/networks/${hq}/topology`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const topology = res.body as Topology;
  expect(topology.format).toBe("nerdpoll.topology");
  expect(topology.schemaVersion).toBe(1);
  expect(topology.networks).toEqual([{ id: hq, name: "HQ devices", kind: "devices", nerdgram: expect.any(Array) }]);
  // The diagrams NerdGram holds of HQ devices (#138), as an administrator sees them, without their addresses for a viewer token.
  const held = ((await client.get(`/networks/${hq}/topology`)).body as Topology).networks[0]!.nerdgram;
  expect(topology.networks[0]!.nerdgram).toEqual(held.map((link) => ({ ...link, url: null })));
  for (const device of topology.devices) expect(device.nerdgram).toEqual(topology.networks[0]!.nerdgram);
  expect(topology.leftOutStale).toBe(0);

  // The same devices as the Devices list for HQ devices.
  const list = (await client.get(`/devices?networkId=${hq}&pageSize=200`)).body.items as { id: number; name: string }[];
  expect(topology.devices.map((device) => device.id).sort((a, b) => a - b)).toEqual(list.map((device) => device.id).sort((a, b) => a - b));
  expect(topology.interfaces.length).toBeGreaterThan(topology.devices.length);

  // core1's page counts the links the document has for it.
  const core = topology.devices.find((device) => device.name === "core1.example.com")!;
  const linksOfCore = topology.links.filter((link) => link.a.deviceId === core.id || link.b.deviceId === core.id).length;
  expect(linksOfCore).toBeGreaterThan(0);
  await page.goto(`/devices/${core.id}`);
  await expect(page.getByRole("heading", { name: `Links (${linksOfCore})` })).toBeVisible();

  // Several networks: the same network asked twice is listed once.
  const twice = await reader.get(`/topology?networkIds=${hq},${hq}`);
  expect(twice.status, JSON.stringify(twice.body)).toBe(200);
  expect((twice.body as Topology).networks).toHaveLength(1);
  expect((twice.body as Topology).devices).toHaveLength(topology.devices.length);

  // The token reads, but the export answers no one without a token or a session.
  const anonymous = await tool.get(`${new URL(page.url()).origin}/api/networks/${hq}/topology`);
  expect(anonymous.status()).toBe(401);
  // tara's token list shows the token was used.
  await tara.page.goto("/tokens");
  await expect(tara.page.getByRole("row", { name: /Topology export/ })).toContainText("2 calls");
});
