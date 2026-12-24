// Ansible dynamic inventory (#75), read as an inventory script reads it: a
// request context with no cookies that sends only a viewer API token, made by
// tara (lab.ts tokenAdmin). The row compares the inventory with the Devices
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
  const created = await tara.client.post("/tokens", { name: "Ansible inventory", role: "viewer", expiresInDays: 30, code: await tara.codes.next() });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  token = created.body.secret;
  tokenId = created.body.token.id;
  // No cookies: Ansible has only its token.
  tool = await playwrightRequest.newContext({ storageState: { cookies: [], origins: [] } });
});
test.afterAll(async () => {
  await tool.dispose();
  if (tokenId) await tara.client.del(`/tokens/${tokenId}`);
  await tara.context.close();
});
test.afterEach(() => expect(tara.watched.problems, "problems seen in the browser").toEqual([]));

type HostVars = { ansible_host: string; nerdpoll_device_id: number; nerdpoll_network: string; nerdpoll_vendor: string };
type Inventory = { _meta: { hostvars: Record<string, HostVars> } } & Record<string, unknown>;
type Device = { id: number; name: string; managementIp: string; polledVia: string; vendor: string; networkName: string; snmpCredentialName: string };

/** The group name the docs give: the prefix, then the value in lower case with each run of other characters one underscore. */
const group = (prefix: string, value: string) =>
  `${prefix}_${value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")}`;

/** A group's hosts, or [] when there is no such group. */
const hostsOf = (inventory: Inventory, name: string) => (inventory[name] as { hosts: string[] } | undefined)?.hosts ?? [];

test("K27 a viewer token reads the Ansible inventory: every device polled at an address as a host, with its address, groups, and no credential", async ({ page }) => {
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
  const polled = devices.filter((device) => ["snmp", "ssh", "gnmi"].includes(device.polledVia) && device.managementIp !== "");
  expect(polled.length).toBeGreaterThan(0);

  const reader = bearer(tool, token);
  const all = await reader.get("/integrations/ansible");
  expect(all.status, JSON.stringify(all.body)).toBe(200);
  const inventory = all.body as unknown as Inventory;
  const hostvars = inventory._meta.hostvars;

  // One host per device polled over SNMP, SSH, or gNMI (#156) with an address, none from a cloud, each at its management address.
  expect(Object.values(hostvars).map((vars) => vars.ansible_host).sort()).toEqual(polled.map((device) => device.managementIp).sort());
  for (const device of polled) {
    const entry = Object.entries(hostvars).find(([, vars]) => vars.nerdpoll_device_id === device.id);
    expect(entry, `${device.name} is a host`).toBeDefined();
    const [host, vars] = entry!;
    expect(vars.ansible_host).toBe(device.managementIp);
    expect(vars.nerdpoll_network).toBe(device.networkName);
    // In its network's group, unless its network was deleted (as C9 does to Branch), and its vendor's group.
    if (device.networkName) expect(hostsOf(inventory, group("network", device.networkName)), `${host} in its network's group`).toContain(host);
    else expect(Object.keys(inventory).filter((name) => name.startsWith("network_") && hostsOf(inventory, name).includes(host))).toEqual([]);
    if (device.vendor) expect(hostsOf(inventory, group("vendor", device.vendor)), `${host} in its vendor's group`).toContain(host);
  }
  // Every group is {hosts}, named as Ansible takes without a warning, and lists only hosts with variables.
  const groups = Object.entries(inventory).filter(([name]) => name !== "_meta") as [string, { hosts: string[] }][];
  expect(groups.length).toBeGreaterThan(0);
  for (const [name, value] of groups) {
    expect(name).toMatch(/^[a-z][a-z0-9_]*$/);
    expect(Object.keys(value)).toEqual(["hosts"]);
    for (const host of value.hosts) expect(hostvars[host], `${name}: ${host}`).toBeDefined();
  }
  expect(hostsOf(inventory, "network_hq_devices").length).toBeGreaterThan(0);
  // No credential's name anywhere in it: neither SNMP nor SSH.
  const text = JSON.stringify(inventory);
  const credentials = (await client.get("/credentials")).body.items as { name: string }[];
  expect(credentials.length).toBeGreaterThan(0);
  for (const { name } of credentials) expect(text).not.toContain(name);

  // One network: HQ devices' hosts only.
  const one = await reader.get(`/integrations/ansible?networkId=${hq}`);
  expect(one.status).toBe(200);
  const hqHosts = (one.body as unknown as Inventory)._meta.hostvars;
  expect(Object.values(hqHosts).map((vars) => vars.ansible_host).sort()).toEqual(
    polled.filter((device) => device.networkName === "HQ devices").map((device) => device.managementIp).sort(),
  );
  expect(Object.keys(one.body).filter((name) => name.startsWith("network_"))).toEqual(["network_hq_devices"]);

  // Without the token it answers 401.
  const anonymous = await tool.get(`${BASE_URL}/api/integrations/ansible`);
  expect(anonymous.status()).toBe(401);
});
