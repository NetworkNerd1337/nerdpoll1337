// Subnets, VLANs, and duplicate addresses in use (#274), from what is stored: nothing is asked of a device.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gapsOf, usableOf, vlanOfInterface } from "../src/devices/subnets.js";
import { adminAgent, apiToken, makeTestApp, userAgent, type TestApp } from "./helpers.js";
import { connect, data } from "./mcpClient.js";

type Body = Record<string, any>;
const NOW = "2026-12-30T00:00:00.000Z";
const v4 = (address: string, prefix: number) => ({ address, prefix });
type Port = { name: string; ipv4?: { address: string; prefix: number }[]; ipv6?: { address: string; prefix: number }[]; vrf?: string; access?: number; trunk?: string | null; native?: number };

let test: TestApp;
let viewer: Awaited<ReturnType<typeof adminAgent>>;
let admin: typeof viewer;
let hq: number;
let branch: number;
const ids: Record<string, number> = {};

function network(name: string): number {
  return Number(test.ctx.db.run("INSERT INTO networks (name, kind, targets, created_at, updated_at) VALUES (?, 'devices', '192.0.2.1', ?, ?)", [name, NOW, NOW]).lastInsertRowid);
}
function device(networkId: number, name: string, ip: string, ports: Port[], options: { site?: string; vlans?: Record<number, string> } = {}): number {
  const { db } = test.ctx;
  const id = Number(db.run("INSERT INTO devices (network_id, management_ip, sys_name, site, first_seen_at, last_seen_at, last_polled_at) VALUES (?, ?, ?, ?, ?, ?, ?)", [networkId, ip, `${name}.example.com`, options.site ?? "", NOW, NOW, NOW]).lastInsertRowid);
  ports.forEach((port, at) =>
    db.run("INSERT INTO interfaces (device_id, if_index, name, ipv4, ipv6, vrf, switchport_mode, access_vlan, native_vlan, trunk_vlans) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [
      id, at + 1, port.name, JSON.stringify(port.ipv4 ?? []), JSON.stringify(port.ipv6 ?? []), port.vrf ?? "", port.access ? "access" : port.trunk === undefined ? "" : "trunk", port.access ?? null, port.native ?? null, port.trunk ?? null,
    ]),
  );
  for (const [vlan, label] of Object.entries(options.vlans ?? {})) db.run("INSERT INTO vlans (device_id, vlan_id, name) VALUES (?, ?, ?)", [id, Number(vlan), label]);
  return (ids[name] = id);
}
const host = (on: string, port: string, vlan: number, mac: string, ips: string) =>
  test.ctx.db.run("INSERT INTO endpoints (device_id, interface, vlan, mac, ips, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)", [ids[on]!, port, vlan, mac, ips, NOW, NOW]);
const get = async (path: string, agent = viewer) => {
  const answer = await agent.get(path);
  expect(answer.status, `${path}: ${JSON.stringify(answer.body)}`).toBe(200);
  return answer.body as Body;
};
const cidrs = (body: Body) => body.items.map((item: Body) => item.cidr as string);

beforeAll(async () => {
  test = await makeTestApp({});
  admin = await adminAgent(test);
  viewer = (await userAgent(test, admin)).agent;
  hq = network("HQ");
  branch = network("Branch");
  device(hq, "rtr1", "192.0.2.1", [
    { name: "Vlan10", ipv4: [v4("192.0.2.1", 28)], ipv6: [v4("2001:db8:10::1", 64), v4("fe80::1", 64)] },
    { name: "Vlan20", ipv4: [v4("198.51.100.1", 24)] },
    { name: "Gi0/0", ipv4: [v4("203.0.113.0", 31)] },
    { name: "Loopback0", ipv4: [v4("203.0.113.200", 32)] },
    { name: "Gi0/1", ipv4: [v4("192.0.2.1", 28)], vrf: "GUEST" },
    { name: "Gi0/2", ipv4: [v4("198.51.100.129", 25)], vrf: "GUEST" },
  ]);
  device(hq, "sw1", "192.0.2.2", [{ name: "Vlan10", ipv4: [v4("192.0.2.2", 28)] }, { name: "Gi1/0/1", access: 10 }, { name: "Gi1/0/2", access: 20 }, { name: "Gi1/0/48", trunk: "10,20" }], { site: "West", vlans: { 1: "default", 10: "Users", 20: "VLAN0020" } });
  device(hq, "sw2", "192.0.2.3", [{ name: "Vlan10", ipv4: [v4("192.0.2.3", 28)] }, { name: "Gi1/0/1", access: 10 }, { name: "Gi1/0/48", trunk: null }, { name: "Gi1/0/47", trunk: "30", native: 10 }], { vlans: { 10: "Staff", 20: "Printers" } });
  device(hq, "sw3", "198.51.100.60", [{ name: "Loopback0", ipv4: [v4("203.0.113.200", 32)] }], { vlans: { 10: "users" } });
  device(branch, "br1", "192.0.2.5", [{ name: "eth0", ipv4: [v4("192.0.2.5", 28), v4("192.0.2.1", 28)] }]);
  // A host in VLAN 20's subnet, one whose subnet both VRFs have, one in no subnet, and sw1's own address again.
  host("sw1", "Gi1/0/2", 20, "00:00:5e:00:53:01", "198.51.100.50");
  host("sw1", "Gi1/0/1", 10, "00:00:5e:00:53:02", "192.0.2.9");
  host("sw1", "Gi1/0/2", 20, "00:00:5e:00:53:03", "203.0.113.77");
}, 30_000);
afterAll(async () => {
  await test.close();
});

describe("the arithmetic", () => {
  it("counts both ends of a /31 and one address of a /32, and leaves out network and broadcast otherwise", () => {
    expect([32, 31, 30, 24, 16].map(usableOf)).toEqual([1, 2, 2, 254, 65534]);
    expect(gapsOf("192.0.2.0/30", ["192.0.2.1"])).toEqual([{ from: "192.0.2.2", to: "192.0.2.2", count: 1 }]);
    expect(gapsOf("192.0.2.0/31", ["192.0.2.0"])).toEqual([{ from: "192.0.2.1", to: "192.0.2.1", count: 1 }]);
    expect(gapsOf("192.0.2.0/28", ["192.0.2.14", "192.0.2.1", "192.0.2.5"])).toEqual([
      { from: "192.0.2.2", to: "192.0.2.4", count: 3 },
      { from: "192.0.2.6", to: "192.0.2.13", count: 8 },
    ]);
    expect(gapsOf("255.255.255.0/24", [])).toEqual([{ from: "255.255.255.1", to: "255.255.255.254", count: 254 }]);
    expect(gapsOf("2001:db8::/64", [])).toEqual([]);
  });
  it("reads a VLAN from a VLAN interface's name only", () => {
    expect(["Vlan10", "irb.20", "vlanif 30", "Gi0/0.40", "BVI1", "Vlan5000"].map(vlanOfInterface)).toEqual([10, 20, 30, null, null, null]);
  });
});

describe("subnets", () => {
  it("lists each network's and VRF's subnets apart, with what was seen in use, who routes, and the VLAN", async () => {
    const all = (await viewer.get("/api/subnets")).body as { items: Body[]; total: number; unplaced: unknown };
    expect(all.items.map((item: Body) => [item.networkName, item.vrf, item.cidr, item.used, item.usable, item.share])).toEqual([
      ["Branch", "", "192.0.2.0/28", 2, 14, 14.3],
      ["HQ", "", "192.0.2.0/28", 3, 14, 21.4],
      ["HQ", "GUEST", "192.0.2.0/28", 1, 14, 7.1],
      ["HQ", "", "198.51.100.0/24", 3, 254, 1.2],
      ["HQ", "GUEST", "198.51.100.128/25", 1, 126, 0.8],
      ["HQ", "", "203.0.113.0/31", 1, 2, 50],
      ["HQ", "", "2001:db8:10::/64", 1, null, null],
    ]);
    const users = all.items[1];
    expect(users).toMatchObject({ devices: 3, hosts: 0, vlans: [10], inside: null, gateways: [{ id: ids.rtr1, name: "rtr1.example.com", interface: "Vlan10" }] });
    expect(users).not.toHaveProperty("addresses");
    expect(all.items[3]).toMatchObject({ devices: 2, hosts: 1, vlans: [20] });
    // Another VRF's subnet is not one it is inside.
    expect(all.items[4]!.inside).toBeNull();
    expect(all.unplaced).toEqual({ outside: 1, ambiguous: 1 });
  });

  it("shows one subnet's addresses, what has each, and the ranges nothing was seen in", async () => {
    const one = (await viewer.get(`/api/subnets/addresses?networkId=${hq}&cidr=198.51.100.0/24`)).body as Body;
    expect(one.items).toMatchObject([
      { address: "198.51.100.1", devices: [{ id: ids.rtr1, interface: "Vlan20" }], host: null },
      { address: "198.51.100.50", devices: [], host: { mac: "00:00:5e:00:53:01", connectedTo: { deviceId: ids.sw1, interface: "Gi1/0/2", vlan: 20 } } },
      // sw3 has no interface with its management address: it counts all the same.
      { address: "198.51.100.60", devices: [{ id: ids.sw3, interface: "" }], host: null },
    ]);
    expect(one.gaps).toEqual([{ from: "198.51.100.2", to: "198.51.100.49", count: 48 }, { from: "198.51.100.51", to: "198.51.100.59", count: 9 }, { from: "198.51.100.61", to: "198.51.100.254", count: 194 }]);
    expect(one.notSeen).toBe(251);
    expect((await get(`/api/subnets/addresses?networkId=${hq}&vrf=guest&cidr=192.0.2.0/28`)).total).toBe(1);
    expect((await get(`/api/subnets/addresses?networkId=${hq}&cidr=2001:db8:10::/64`))).toMatchObject({ gaps: [], notSeen: null, total: 1 });
    expect((await viewer.get(`/api/subnets/addresses?networkId=${branch}&cidr=198.51.100.0/24`)).status).toBe(404);
    expect((await viewer.get("/api/subnets/addresses?cidr=198.51.100.0/24")).status).toBe(400);
  });

  it("filters by network and site, finds an address's subnets, a device, and a VLAN, and sorts with what has no value last", async () => {
    expect((await get(`/api/subnets?networkId=${branch}`)).total).toBe(1);
    expect(cidrs(await get("/api/subnets?site=West"))).toEqual(["192.0.2.0/28"]);
    expect(cidrs(await get("/api/subnets?search=198.51.100.200"))).toEqual(["198.51.100.0/24", "198.51.100.128/25"]);
    expect(cidrs(await get("/api/subnets?search=guest"))).toEqual(["192.0.2.0/28", "198.51.100.128/25"]);
    expect(cidrs(await get(`/api/subnets?search=20&networkId=${hq}`))).toContain("198.51.100.0/24");
    expect((await get("/api/subnets?search=sw1")).total).toBe(1);
    for (const dir of ["asc", "desc"]) expect(cidrs(await get(`/api/subnets?sort=share&dir=${dir}`)).at(-1), dir).toBe("2001:db8:10::/64");
    expect((await get("/api/subnets?sort=used&dir=desc")).items.map((item: Body) => item.used)).toEqual([3, 3, 2, 1, 1, 1, 1]);
    expect((await get("/api/subnets?pageSize=5&page=2")).items).toHaveLength(2);
    expect((await viewer.get("/api/subnets?sort=nothing")).status).toBe(400);
    const csv = (await viewer.get(`/api/subnets/export.csv?networkId=${hq}`)).text.trimEnd().split("\r\n");
    expect(csv[0]).toBe("network,vrf,subnet,used,usable,sharePercent,devices,hosts,gateways,vlans,inside");
    expect(csv).toHaveLength(7);
    expect(csv[1]).toBe("HQ,,192.0.2.0/28,3,14,21.4,3,0,rtr1.example.com,10,");
  });

  it("says which subnet another is inside, once something stored changes", async () => {
    test.ctx.db.run("UPDATE interfaces SET ipv4 = ? WHERE device_id = ? AND name = 'Vlan10'", [JSON.stringify([v4("192.0.2.3", 24)]), ids.sw2!]);
    const items = (await get(`/api/subnets?networkId=${hq}&search=192.0.2`)).items as Body[];
    expect(items.filter((item) => item.vrf === "").map((item) => [item.cidr, item.used, item.inside])).toEqual([["192.0.2.0/24", 1, null], ["192.0.2.0/28", 2, "192.0.2.0/24"]]);
    test.ctx.db.run("UPDATE interfaces SET ipv4 = ? WHERE device_id = ? AND name = 'Vlan10'", [JSON.stringify([v4("192.0.2.3", 28)]), ids.sw2!]);
  });
});

describe("VLANs", () => {
  it("joins the switches' names, ports, trunks, hosts, and subnets, and counts ports as Interfaces does", async () => {
    const { items } = (await viewer.get("/api/vlans")).body as { items: Body[] };
    expect(items.map((item: Body) => item.vlan)).toEqual([1, 10, 20]);
    // users and Users are one name, and VLAN0020 is none.
    expect(items[1]).toEqual({ networkId: hq, networkName: "HQ", vlan: 10, names: [{ name: "Users", switches: 2 }, { name: "Staff", switches: 1 }], switches: 3, accessPorts: 2, trunks: 3, hosts: 1, subnets: ["192.0.2.0/28", "2001:db8:10::/64"] });
    expect(items[2]).toMatchObject({ names: [{ name: "Printers", switches: 1 }], switches: 2, accessPorts: 1, trunks: 2, hosts: 2, subnets: ["198.51.100.0/24"] });
    expect(items[0]!.names).toEqual([]);
    for (const item of items) {
      expect((await get(`/api/interfaces?networkId=${hq}&vlan=${item.vlan}`)).total, `ports of ${item.vlan}`).toBe(item.accessPorts + item.trunks);
      expect((await get(`/api/endpoints?networkId=${hq}&vlan=${item.vlan}`)).total, `hosts of ${item.vlan}`).toBe(item.hosts);
    }
    expect((await get("/api/vlans?severalNames=true")).items.map((item: Body) => item.vlan)).toEqual([10]);
    expect((await get("/api/vlans?search=print")).items.map((item: Body) => item.vlan)).toEqual([20]);
    expect((await get("/api/vlans?sort=hosts&dir=desc")).items[0].vlan).toBe(20);
    expect((await get(`/api/vlans?networkId=${branch}`)).total).toBe(0);
    expect((await viewer.get("/api/vlans/export.csv?search=10")).text.split("\r\n")[1]).toBe("HQ,10,Users; Staff,3,2,3,1,192.0.2.0/28 2001:db8:10::/64");
  });
});

describe("duplicate addresses", () => {
  it("lists an address on two devices of one network and VRF, and no other", async () => {
    const { items } = (await viewer.get("/api/duplicate-addresses")).body as { items: Body[] };
    expect(items).toEqual([{ networkId: hq, networkName: "HQ", vrf: "", address: "203.0.113.200", devices: [{ id: ids.rtr1, name: "rtr1.example.com", interface: "Loopback0" }, { id: ids.sw3, name: "sw3.example.com", interface: "Loopback0" }] }]);
    expect((await get("/api/duplicate-addresses?search=sw3")).total).toBe(1);
    expect((await get("/api/duplicate-addresses?search=sw1")).total).toBe(0);
    expect((await viewer.get("/api/duplicate-addresses/export.csv")).text.split("\r\n")[1]).toBe("HQ,,203.0.113.200,2,rtr1.example.com Loopback0; sw3.example.com Loopback0");
    expect((await admin.get("/api/audit?search=duplicate.export")).body.items[0].detail).toBe("1 rows");
  });

  it("gives an MCP client the same", async () => {
    await admin.put("/api/settings").send({ mcpEnabled: true });
    const client = await connect(test.app, (await apiToken(test, admin, "viewer")).secret);
    expect(data(await client.call("list_subnets", { networkId: hq })).total).toBe(6);
    expect(data(await client.call("get_subnet", { networkId: hq, cidr: "198.51.100.0/24" })).notSeen).toBe(251);
    expect(data(await client.call("list_vlans", { severalNames: true })).total).toBe(1);
    expect(data(await client.call("list_duplicate_addresses", {})).total).toBe(1);
  });
});
