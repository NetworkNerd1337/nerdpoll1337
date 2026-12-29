// Every interface and endpoint of the inventory as two lists (#261), and the filters every page shares (#262): site,
// vendor, platform, OS version, and role, the same on a page, in its export, in the API, and in the MCP server.
// Synthetic devices, and TLS servers on 127.0.0.1 behind documentation addresses (cryptoLab.ts).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { atSite } from "../src/devices/filter.js";
import { startCryptoLab, type CryptoLab } from "./cryptoLab.js";
import { adminAgent, apiToken, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";
import { connect, data } from "./mcpClient.js";

type Body = Record<string, any>;
type Agent = Awaited<ReturnType<typeof adminAgent>>;

const COMMUNITY = "placeholder-community";
const HOSTS = ["192.0.2.131", "192.0.2.132", "192.0.2.133"] as const;
/** Lab TLS servers: on an interface of the first device, and at an address no device holds. */
const HELD = "192.0.2.254";
const NOBODY = "192.0.2.21";

const device = (at: number, loopback?: string) =>
  syntheticDevice({
    sysName: `sw${at + 1}.example.com`,
    sysObjectId: "1.3.6.1.4.1.9.1.1",
    sysDescr: "Cisco IOS Software, Version 17.6.5",
    community: COMMUNITY,
    interfaces: [
      { ifIndex: 1, name: "GigabitEthernet1/0/2", ip: HOSTS[at]!, mac: `02:00:00:00:2${at}:01`, alias: "user port" },
      { ifIndex: 2, name: "GigabitEthernet1/0/10", alias: "to core" },
      { ifIndex: 3, name: "GigabitEthernet1/0/3", vrf: "RED" },
      ...(loopback ? [{ ifIndex: 4, name: "Loopback0", ip: loopback }] : []),
    ],
  });

let lab: CryptoLab;
let test: TestApp;
let admin: Agent;
let viewer: Agent;
let networkId: number;
let otherNetwork: number;
let ids: number[];

beforeAll(async () => {
  lab = await startCryptoLab();
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(Object.fromEntries(HOSTS.map((host, at) => [host, device(at, at === 0 ? HELD : undefined)]))), cryptoProbe: lab.probe });
  admin = await adminAgent(test);
  const snmp = (await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } })).body.credential.id as number;
  await admin.put("/api/settings").send({ mcpEnabled: true, cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 32, cryptoPerHost: 8, cryptoTimeoutMs: 2000 });
  const body = { name: "Access", targets: "192.0.2.131-132", snmpCredentialIds: [snmp], snmpTimeoutMs: 250 };
  networkId = (await admin.post("/api/networks").send(body)).body.network.id;
  otherNetwork = (await admin.post("/api/networks").send({ ...body, name: "Branch", targets: HOSTS[2] })).body.network.id;
  for (const id of [networkId, otherNetwork]) {
    await admin.post(`/api/networks/${id}/scan`).send();
    await test.ctx.discovery.idle();
  }
  expect((await admin.put(`/api/networks/${networkId}`).send({ ...body, targets: `${HELD}\n${NOBODY}`, cryptoAllowed: true })).status).toBe(200);
  expect((await admin.post(`/api/networks/${networkId}/crypto-scan`).send({ scope: "all" })).status).toBe(202);
  await test.ctx.cryptoScans.idle();
  viewer = (await userAgent(test, admin)).agent;
  const { db } = test.ctx;
  ids = HOSTS.map((host) => db.get<{ id: number }>("SELECT id FROM devices WHERE management_ip = ?", [host])!.id);
  const set = (id: number, site: string, vendor: string, platform: string, os: string, role: string) =>
    db.run("UPDATE devices SET site = ?, vendor = ?, platform = ?, os_version = ?, role = ? WHERE id = ?", [site, vendor, platform, os, role, id]);
  set(ids[0]!, "East", "Cisco", "IOS XE", "17.6.5", "switch");
  set(ids[1]!, "West", "Cisco", "IOS XE", "17.9.1", "switch");
  set(ids[2]!, "", "Arista", "EOS", "4.30.1F", "");
  const port = (id: number, index: number, mode: string, access: number | null, native: number | null, trunk: string | null) =>
    db.run("UPDATE interfaces SET switchport_mode = ?, access_vlan = ?, native_vlan = ?, trunk_vlans = ? WHERE device_id = ? AND if_index = ?", [mode, access, native, trunk, id, index]);
  port(ids[0]!, 1, "access", 20, null, null);
  port(ids[0]!, 2, "trunk", null, 1, "10,18-22,30");
  port(ids[1]!, 1, "access", 2, null, null);
  port(ids[1]!, 2, "trunk", null, 20, "100");
  port(ids[2]!, 2, "trunk", null, 1, null);
  const old = new Date(Date.now() - 10 * 86_400_000).toISOString();
  const now = new Date().toISOString();
  const host = (id: number, name: string, vlan: number, mac: string, ips: string, seen: string) =>
    db.run("INSERT INTO endpoints (device_id, interface, vlan, mac, ips, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)", [id, name, vlan, mac, ips, old, seen]);
  host(ids[0]!, "GigabitEthernet1/0/2", 20, "02:aa:bb:cc:dd:01", "192.0.2.201,192.0.2.9", now);
  host(ids[1]!, "GigabitEthernet1/0/2", 2, "02:aa:bb:cc:dd:02", "192.0.2.200", old);
}, 60_000);
afterAll(async () => {
  await test.close();
  await lab.close();
});

const get = async (path: string, as: Agent = viewer): Promise<Body> => {
  const answer = await as.get(path);
  expect(answer.status, `${path} ${answer.text.slice(0, 300)}`).toBe(200);
  return answer.body;
};
const csv = async (path: string): Promise<string[]> => (await viewer.get(path).expect(200)).text.trimEnd().split("\r\n").slice(1);
const ports = async (filters: string) => (await get(`/api/interfaces?${filters}`)).items.map((item: Body) => `${item.device.name.split(".")[0]} ${item.name.replace("GigabitEthernet", "Gi")}`);

describe("interfaces and endpoints of every device (#261)", () => {
  it("lists every access port in a VLAN and every trunk that carries it", async () => {
    expect(await ports("vlan=20")).toEqual(["sw1 Gi1/0/2", "sw1 Gi1/0/10", "sw2 Gi1/0/10", "sw3 Gi1/0/10"]);
    // 2 is no part of 20, 22, or 100. A trunk with no list carries every VLAN.
    expect(await ports("vlan=2")).toEqual(["sw2 Gi1/0/2", "sw3 Gi1/0/10"]);
    expect(await ports("vlan=21&site=East")).toEqual(["sw1 Gi1/0/10"]);
    expect(await ports(`vlan=20&networkId=${otherNetwork}`)).toEqual(["sw3 Gi1/0/10"]);
    await viewer.get("/api/interfaces?vlan=0").expect(400);
  });

  it("finds a port by a MAC address in any common form", async () => {
    for (const mac of ["02:aa:bb:cc:dd:01", "02-AA-BB-CC-DD-01", "02aa.bbcc.dd01", "02AABBCCDD01"]) {
      const { items, total } = await get(`/api/endpoints?search=${mac}`);
      expect(total, mac).toBe(1);
      expect(items[0]).toMatchObject({ device: { id: ids[0] }, interface: "GigabitEthernet1/0/2", vlan: 20, identified: null });
    }
    expect(await ports("search=0200.0000.2101")).toEqual(["sw2 Gi1/0/2"]);
    expect(await ports("search=192.0.2.254")).toEqual(["sw1 Loopback0"]);
  });

  it("sorts by each column, a port's numbers as numbers and rows without a value last", async () => {
    expect(await ports(`deviceId=${ids[0]}&sort=name`)).toEqual(["sw1 Gi1/0/2", "sw1 Gi1/0/3", "sw1 Gi1/0/10", "sw1 Loopback0"]);
    expect(await ports(`deviceId=${ids[0]}&sort=name&dir=desc`)).toEqual(["sw1 Loopback0", "sw1 Gi1/0/10", "sw1 Gi1/0/3", "sw1 Gi1/0/2"]);
    expect((await ports("sort=device&dir=desc"))[0]).toBe("sw3 Gi1/0/2");
    for (const dir of ["asc", "desc"]) expect((await ports(`sort=vrf&dir=${dir}`)).slice(0, 3).sort()).toEqual(["sw1 Gi1/0/3", "sw2 Gi1/0/3", "sw3 Gi1/0/3"]);
    for (const sort of ["description", "status", "speed", "address", "vlan", "memberOf"]) expect(await ports(`sort=${sort}`), sort).toHaveLength(10);
    const macs = async (filters: string) => (await get(`/api/endpoints?${filters}`)).items.map((item: Body) => item.mac.slice(-2));
    expect(await macs("sort=ip")).toEqual(["02", "01"]);
    expect(await macs("sort=lastSeen&dir=desc")).toEqual(["01", "02"]);
    for (const sort of ["device", "interface", "vlan", "mac", "firstSeen"]) expect(await macs(`sort=${sort}`), sort).toHaveLength(2);
    await viewer.get("/api/endpoints?sort=mac_address").expect(400);
  });

  it("exports exactly what the filters match, every page of it, and is audited", async () => {
    const paged = await get("/api/interfaces?vlan=20&pageSize=5&sort=name&dir=desc");
    const rows = await csv("/api/interfaces/export.csv?vlan=20&sort=name&dir=desc");
    expect(rows).toHaveLength(paged.total);
    expect(rows.map((row) => row.split(",")[0])).toEqual(paged.items.map((item: Body) => item.device.name));
    const since = encodeURIComponent(new Date(Date.now() - 86_400_000).toISOString());
    expect((await get(`/api/endpoints?seenSince=${since}`)).total).toBe(1);
    expect(await csv(`/api/endpoints/export.csv?seenSince=${since}`)).toEqual([expect.stringContaining("sw1.example.com,192.0.2.131,Access,GigabitEthernet1/0/2,20,02:aa:bb:cc:dd:01,192.0.2.201 192.0.2.9")]);
    await viewer.get("/api/interfaces/export.csv?page=1").expect(400);
    await viewer.get("/api/endpoints/export.csv?pageSize=5").expect(400);
    const actions = (await get("/api/audit?pageSize=20", admin)).items.map((item: Body) => item.action);
    expect(actions).toEqual(expect.arrayContaining(["interface.export", "endpoint.export"]));
  });

  it("counts what a device search finds on the other two tabs", async () => {
    expect((await get("/api/devices?search=user")).found).toEqual({ interfaces: 3, endpoints: 0 });
    expect((await get("/api/devices?search=user&site=West")).found).toEqual({ interfaces: 1, endpoints: 0 });
    expect((await get("/api/devices?search=02aa.bbcc.dd02")).found).toEqual({ interfaces: 0, endpoints: 1 });
    expect((await get("/api/devices")).found).toBeNull();
  });
});

describe("the filters every page shares (#262)", () => {
  const names = async (filters: string) => (await get(`/api/devices?${filters}`)).items.map((item: Body) => item.name.split(".")[0]);

  it("lists only values in use, with the OS versions of the platform chosen", async () => {
    const { filters } = await get("/api/devices/filters");
    expect(filters).toEqual({
      site: { values: ["East", "West"], none: true },
      vendor: { values: ["Arista", "Cisco"], none: false },
      platform: { values: ["EOS", "IOS XE"], none: false },
      osVersion: { values: ["4.30.1F", "17.6.5", "17.9.1"], none: false },
      role: { values: ["switch"], none: true },
    });
    expect((await get("/api/devices/filters?platform=IOS%20XE")).filters.osVersion).toEqual({ values: ["17.6.5", "17.9.1"], none: false });
    expect((await get(`/api/devices/filters?networkId=${networkId}`)).filters.site).toEqual({ values: ["East", "West"], none: false });
    await viewer.get("/api/devices/filters?colour=red").expect(400);
  });

  it("filters devices by each, together, and by what is not set, and the exports with them", async () => {
    expect(await names("site=East")).toEqual(["sw1"]);
    expect(await names("site=none")).toEqual(["sw3"]);
    expect(await names("role=none&vendor=Arista")).toEqual(["sw3"]);
    expect(await names("platform=IOS%20XE&osVersion=17.9.1")).toEqual(["sw2"]);
    expect(await names("platform=EOS&osVersion=17.9.1")).toEqual([]);
    // An empty value is no filter, as before.
    expect(await names("vendor=&site=")).toHaveLength(3);
    expect(await csv("/api/devices/export.csv?platform=IOS%20XE&osVersion=17.9.1")).toEqual([expect.stringContaining("sw2.example.com")]);
    expect(await csv("/api/devices/interfaces.csv?site=none")).toHaveLength(3);
    expect(atSite("", "none")).toBe(true);
    expect(atSite("East", "none")).toBe(false);
    expect(atSite(null, "East")).toBe(false);
  });

  it("leaves crypto endpoints no device holds out of a site, and says how many", async () => {
    const all = await get("/api/crypto/endpoints?pageSize=200");
    const held = all.items.filter((item: Body) => item.device?.id === ids[0]);
    const nobody = all.items.filter((item: Body) => !item.device);
    expect(held.length).toBeGreaterThan(0);
    expect(nobody.length).toBeGreaterThan(0);
    const east = await get("/api/crypto/endpoints?site=East&pageSize=200");
    expect(east.items.map((item: Body) => item.id)).toEqual(held.map((item: Body) => item.id));
    const { summary } = await get("/api/crypto/summary?site=East");
    expect(summary).toMatchObject({ endpoints: held.length, withoutDevice: nobody.length });
    expect((await get("/api/crypto/summary")).summary.withoutDevice).toBeNull();
    expect((await get("/api/crypto/summary?site=West")).summary).toMatchObject({ endpoints: 0, certificates: 0, withoutDevice: nobody.length });
    // Each other list, and the files, by the same rule.
    expect((await get("/api/crypto/certificates?site=East")).total).toBe(summary.certificates);
    expect((await get("/api/crypto/certificates?site=West")).total).toBe(0);
    const findings = await get("/api/crypto/findings?site=East&pageSize=500");
    expect(findings.counts).toEqual(summary.findings);
    expect(findings.items.every((item: Body) => item.device?.id === ids[0] || item.target.kind === "certificate")).toBe(true);
    expect((await get("/api/crypto/known?site=none")).items.map((item: Body) => item.device.id)).toEqual([ids[2]]);
    expect((await get("/api/crypto/ssh?site=West")).total).toBe(0);
    expect((await get("/api/crypto/tunnels?site=West")).total).toBe(0);
    expect(await csv("/api/crypto/endpoints.csv?site=East")).toHaveLength(held.length);
    expect(await csv("/api/crypto/findings.csv?site=East")).toHaveLength(findings.total);
  });

  it("keeps the CBOM, the policies, and the migration plan to a site", async () => {
    const out = (await get("/api/crypto/summary?site=East")).summary.withoutDevice;
    const assets = async (filters: string) => get(`/api/crypto/cbom/assets?pageSize=200&${filters}`);
    const [all, east, west] = [await assets(""), await assets("site=East"), await assets("site=West")];
    expect(all.withoutDevice).toBeNull();
    expect(east.withoutDevice).toBe(out);
    expect(east.total).toBeGreaterThan(0);
    expect(east.total).toBeLessThan(all.total);
    expect(west.total).toBe(0);
    expect(await csv("/api/crypto/cbom/assets.csv?site=East")).toHaveLength(east.total);
    const bom = JSON.parse((await viewer.get("/api/crypto/cbom?site=East").buffer(true).parse((res, done) => { let text = ""; res.on("data", (part) => (text += part)); res.on("end", () => done(null, text)); })).body as string);
    expect(bom.metadata.properties).toContainEqual({ name: "nerdpoll:site", value: "East" });
    expect(JSON.stringify(bom)).not.toContain(NOBODY);
    expect((await get("/api/crypto/cbom/policies?site=West")).policies[0].days[0].counts.total).toBe(0);
    const plan = await get("/api/crypto/plan?site=East&pageSize=200");
    expect(plan).toMatchObject({ withoutDevice: out });
    expect(plan.items.every((item: Body) => item.device?.id === ids[0])).toBe(true);
    expect(await csv("/api/crypto/plan.csv?site=East")).toHaveLength(plan.total);
  });

  it("gives the MCP tools the same filters", async () => {
    const mcp = await connect(test.app, (await apiToken(test, admin, "viewer")).secret);
    expect(data(await mcp.call("list_device_filters", { platform: "EOS" })).filters.osVersion.values).toEqual(["4.30.1F"]);
    expect(data(await mcp.call("search_devices", { platform: "IOS XE", osVersion: "17.6.5", site: "East", role: "switch" })).items).toEqual([expect.objectContaining({ id: ids[0] })]);
    expect(data(await mcp.call("list_interfaces", { vlan: 20, site: "none" })).total).toBe(1);
    expect(data(await mcp.call("list_endpoints", { site: "West" })).total).toBe(1);
    const nobody = (await get("/api/crypto/summary?site=East")).summary.withoutDevice;
    expect(data(await mcp.call("crypto_findings", { site: "East" })).endpointsWithoutDevice).toBe(nobody);
    expect(data(await mcp.call("search_crypto_assets", { site: "West" }))).toMatchObject({ total: 0, endpointsWithoutDevice: nobody });
    expect(data(await mcp.call("check_crypto_policy", { site: "East" })).endpointsWithoutDevice).toBe(nobody);
    expect(data(await mcp.call("migration_plan", { site: "East" })).endpointsWithoutDevice).toBe(nobody);
    expect(data(await mcp.call("list_changes", { site: "East" })).items.length).toBeGreaterThan(0);
  });

  // Last: it deletes a device.
  it("leaves a change whose device was deleted out of a site, and says so", async () => {
    const link = { kind: "link_lost" as const, subject: "Ethernet1", before: "", after: "" };
    test.ctx.changes.record([{ ...link, deviceId: ids[0]!, otherDeviceId: ids[1]!, deviceName: "sw1.example.com" }], { networkId });
    const [east, west] = [await get("/api/changes?site=East&kind=link_lost"), await get("/api/changes?site=West&kind=link_lost")];
    // A link is at the site of either end.
    expect([east.total, west.total]).toEqual([1, 1]);
    const before = (await get("/api/changes?site=none")).withoutDevice as number;
    const mine = (await get(`/api/changes?deviceId=${ids[2]}`)).total as number;
    expect(mine).toBeGreaterThan(0);
    await admin.delete(`/api/devices/${ids[2]}`).expect(200);
    const after = await get("/api/changes?site=none");
    expect(after).toMatchObject({ total: 0, withoutDevice: before + mine });
    expect(await csv("/api/changes/export.csv?site=none")).toEqual([]);
    expect((await get("/api/changes")).withoutDevice).toBeNull();
  });
});
