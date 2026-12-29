// Which device holds an address (#253), and the device search (#252). A crypto scan's endpoint belongs to the router whose
// loopback it is, an address several devices hold belongs to none of them, and the search finds a device by any port.
// Synthetic devices, and TLS servers on 127.0.0.1 behind documentation addresses (cryptoLab.ts).
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { MIGRATIONS } from "../src/db/migrations.js";
import { holdersOf } from "../src/devices/addresses.js";
import { startCryptoLab, type CryptoLab } from "./cryptoLab.js";
import { adminAgent, apiToken, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type FakeAgent, type TestApp } from "./helpers.js";
import { connect, data } from "./mcpClient.js";

type Agent = Awaited<ReturnType<typeof adminAgent>>;
type Body = Record<string, any>;

const COMMUNITY = "placeholder-community";
const ROUTER = "192.0.2.130";
const TWINS = ["192.0.2.131", "192.0.2.132"] as const;
/** Lab TLS servers, held by the router's loopback, by both twins' gateway port, and by no device. */
const LOOPBACK = "192.0.2.254";
const GATEWAY = "192.0.2.11";
const NOBODY = "192.0.2.21";
/** On the router too: a server that takes SSL 3.0. */
const WEAK = "192.0.2.250";

const twin = (n: 0 | 1): FakeAgent =>
  syntheticDevice({
    sysName: `gw${n + 1}.example.com`,
    sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48",
    sysDescr: "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8",
    community: COMMUNITY,
    interfaces: [
      { ifIndex: 1, name: "Management1", ip: TWINS[n] },
      { ifIndex: 2, name: "Vlan10", ip: GATEWAY, mac: "02:00:00:00:13:0a" },
    ],
  });

const agents = (): Record<string, FakeAgent> => ({
  [ROUTER]: syntheticDevice({
    sysName: "rtr30.example.com",
    sysObjectId: "1.3.6.1.4.1.9.1.1",
    sysDescr: "Cisco IOS Software, ISR4000 Software, Version 17.6.5",
    community: COMMUNITY,
    interfaces: [
      { ifIndex: 1, name: "GigabitEthernet0/0/0", ip: ROUTER, mac: "02:00:00:00:30:01", alias: "uplink to core" },
      { ifIndex: 2, name: "Loopback0", ip: LOOPBACK, ipv6: "2001:db8:30::7/128" },
      { ifIndex: 3, name: "GigabitEthernet0/0/1", alias: "Acme circuit 4711", ipv6: "fe80::30/64" },
      { ifIndex: 4, name: "GigabitEthernet0/0/2", alias: "acme backup" },
      { ifIndex: 6, name: "Loopback1", ip: WEAK },
      { ifIndex: 5, name: "Tunnel1", ip: "169.254.11.2", mask: "255.255.255.252" },
    ],
  }),
  [TWINS[0]]: twin(0),
  [TWINS[1]]: twin(1),
});

let lab: CryptoLab;
let test: TestApp;
let admin: Agent;
let viewer: Agent;
let networkId: number;
let router: number;

beforeAll(async () => {
  lab = await startCryptoLab();
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents()), cryptoProbe: lab.probe });
  admin = await adminAgent(test);
  const snmp = (await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } })).body.credential.id as number;
  await admin.put("/api/settings").send({ mcpEnabled: true, cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 32, cryptoPerHost: 8, cryptoTimeoutMs: 2000 });
  const body = { name: "Core", targets: "192.0.2.130-132", snmpCredentialIds: [snmp], snmpTimeoutMs: 250 };
  networkId = (await admin.post("/api/networks").send(body)).body.network.id;
  await admin.post(`/api/networks/${networkId}/scan`).send();
  await test.ctx.discovery.idle();
  // The devices are known: now scan the addresses of their other interfaces.
  const crypto = { ...body, targets: `${LOOPBACK}\n${WEAK}\n${GATEWAY}\n${NOBODY}`, cryptoAllowed: true, cryptoUdp: true };
  expect((await admin.put(`/api/networks/${networkId}`).send(crypto)).status).toBe(200);
  expect((await admin.post(`/api/networks/${networkId}/crypto-scan`).send({ scope: "all" })).status).toBe(202);
  await test.ctx.cryptoScans.idle();
  viewer = (await userAgent(test, admin)).agent;
  router = test.ctx.db.get<{ id: number }>("SELECT id FROM devices WHERE management_ip = ?", [ROUTER])!.id;
}, 60_000);
afterAll(async () => {
  await test.close();
  await lab.close();
});

const get = async (path: string): Promise<Body> => {
  const answer = await viewer.get(path);
  expect(answer.status, `${path} ${answer.text.slice(0, 300)}`).toBe(200);
  return answer.body;
};
const endpoints = async (address: string): Promise<Body[]> => (await get("/api/crypto/endpoints?pageSize=100")).items.filter((item: Body) => item.address === address);

describe("the device an address belongs to", () => {
  it("names the router and its port for each endpoint on its loopback", async () => {
    const found = await endpoints(LOOPBACK);
    expect(found.map((item) => item.port)).toEqual(expect.arrayContaining([22, 443, 10443]));
    for (const item of found) expect(item).toMatchObject({ device: { id: router, name: "rtr30.example.com", interface: "Loopback0" }, heldBy: [] });
    // The device's own card asks for the same.
    const own = (await get(`/api/crypto/endpoints?deviceId=${router}&pageSize=100`)).items;
    expect(own.map((item: Body) => item.id).sort()).toEqual([...found, ...(await endpoints(WEAK))].map((item) => item.id).sort());
    const detail = await get(`/api/crypto/endpoints/${found[0]!.id}`);
    expect((detail.endpoint ?? detail).device.interface).toBe("Loopback0");
  });

  it("chooses none of several devices with the address, and names each", async () => {
    const found = await endpoints(GATEWAY);
    expect(found.length).toBeGreaterThan(0);
    for (const item of found) {
      expect(item.device).toBeNull();
      expect(item.heldBy.map((holder: Body) => [holder.name, holder.interface])).toEqual([["gw1.example.com", "Vlan10"], ["gw2.example.com", "Vlan10"]]);
    }
    for (const item of await endpoints(NOBODY)) expect(item).toMatchObject({ device: null, heldBy: [] });
    // Neither twin's card claims it.
    expect((await get(`/api/crypto/endpoints?deviceId=${found[0]!.heldBy[0].id}`)).items).toEqual([]);
  });

  it("follows in the certificates, the findings, the Map, the plan, the CBOM, the exports, and the assistant", async () => {
    const certificate = (await get("/api/crypto/certificates?pageSize=100")).items.find((item: Body) => item.commonName === "fw1.example.com" && !item.isCa);
    const senders = (await get(`/api/crypto/certificates/${certificate.id}`)).endpoints;
    expect(senders.length).toBeGreaterThan(1);
    for (const item of senders) expect(item.device.interface).toBe("Loopback0");

    const findings = (await get("/api/crypto/findings?pageSize=500")).items as Body[];
    const at = (address: string) => findings.filter((item) => item.target.kind === "endpoint" && item.label.startsWith(`${address}:`));
    expect(at(GATEWAY).length).toBeGreaterThan(0);
    for (const item of at(GATEWAY)) expect(item).toMatchObject({ device: null, heldBy: [{ name: "gw1.example.com" }, { name: "gw2.example.com" }] });
    expect(at(WEAK).length).toBeGreaterThan(0);
    for (const item of at(WEAK)) expect(item.device).toMatchObject({ id: router, interface: "Loopback1" });

    const overlay = (await get(`/api/networks/${networkId}/topology?overlay=crypto`)).overlay.devices as Body[];
    const mark = (id: number) => overlay.find((item) => item.deviceId === id)!;
    expect(mark(router).endpoints).toBeGreaterThan(0);
    const twins = test.ctx.db.all<{ id: number }>("SELECT id FROM devices WHERE sys_name LIKE 'gw%'").map((row) => row.id);
    for (const id of twins) expect(mark(id).endpoints).toBe(0);

    const plan = (await get("/api/crypto/plan?pageSize=200")).items as Body[];
    expect(plan.find((item) => item.location === `${LOOPBACK}:443`)).toMatchObject({ device: { id: router }, interface: "Loopback0", heldBy: [] });
    expect(plan.find((item) => item.location === `${GATEWAY}:443`)).toMatchObject({ device: null, heldBy: [{ name: "gw1.example.com" }, { name: "gw2.example.com" }] });
    const csv = (await viewer.get("/api/crypto/plan.csv")).text.split("\r\n");
    expect(csv.find((line) => line.includes(`${LOOPBACK}:443`))).toMatch(/,Loopback0,$/);
    expect(csv.find((line) => line.includes(`${GATEWAY}:443`))).toMatch(/,,gw1\.example\.com \| gw2\.example\.com$/);

    const rows = (await viewer.get("/api/crypto/endpoints.csv")).text.split("\r\n");
    expect(rows.find((line) => line.startsWith(`Core,rtr30.example.com,${LOOPBACK},443,`))).toMatch(/,Loopback0,$/);
    expect(rows.find((line) => line.startsWith(`Core,,${GATEWAY},443,`))).toMatch(/,,gw1\.example\.com \| gw2\.example\.com$/);

    const bom = JSON.parse((await viewer.get("/api/crypto/cbom")).text) as Body;
    const devices = bom.components.filter((item: Body) => item.type === "device").map((item: Body) => item.name);
    expect(devices).toContain("rtr30.example.com");

    const client = await connect(test.app, (await apiToken(test, admin, "viewer")).secret);
    const found = data(await client.call("crypto_findings", { deviceId: router }));
    expect(found.items.some((item: Body) => JSON.stringify(item).includes(WEAK))).toBe(true);
  });

  it("names it in what a crypto scan found changed (#255)", async () => {
    const rescan = async () => {
      expect((await admin.post(`/api/networks/${networkId}/crypto-scan`).send({ scope: "all" })).status).toBe(202);
      await test.ctx.cryptoScans.idle();
      return (await get(`/api/crypto/scans/${(await get("/api/crypto/scans")).items[0].id}`)).changes as Body[];
    };
    const kept = [LOOPBACK, GATEWAY].map((address) => [lab.table[address]!, lab.table[address]![443]!] as const);
    for (const [ports] of kept) delete ports[443];
    const gone = await rescan();
    expect(gone.find((item) => item.address === LOOPBACK)).toMatchObject({ kind: "gone", port: 443, device: { id: router, name: "rtr30.example.com", interface: "Loopback0" }, heldBy: [] });
    expect(gone.find((item) => item.address === GATEWAY)).toMatchObject({ kind: "gone", device: null, heldBy: [{ name: "gw1.example.com" }, { name: "gw2.example.com" }] });
    for (const [ports, server] of kept) ports[443] = server;
    expect((await rescan()).map((item) => item.kind)).toEqual(["new", "new"]);
    // And in the change history (#256), on the device's own page, from the crypto scan that found it. The first scan was a baseline.
    const kinds = "crypto_endpoint_new,crypto_endpoint_gone,crypto_certificate_changed";
    const history = (await get(`/api/changes?kind=${kinds}`)).items as Body[];
    expect(history.map((item) => [item.kind, item.subject, item.deviceId, item.deviceName])).toEqual(
      expect.arrayContaining([
        ["crypto_endpoint_new", `${LOOPBACK}:443`, router, "rtr30.example.com"],
        ["crypto_endpoint_gone", `${LOOPBACK}:443`, router, "rtr30.example.com"],
        ["crypto_endpoint_gone", `${GATEWAY}:443`, null, "gw1.example.com, gw2.example.com"],
      ]),
    );
    expect(history).toHaveLength(4);
    const own = (await get(`/api/changes?deviceId=${router}&kind=${kinds}&latest=true`)).items as Body[];
    expect(own).toHaveLength(2);
    for (const item of own) expect(item).toMatchObject({ source: "crypto", runId: null, cryptoScanId: expect.any(Number) });
    expect(own[1]!.description).toMatch(new RegExp(`^endpoint ${LOOPBACK.replaceAll(".", "\\.")}:443 gone: `));
  });

  it("never crosses networks, and lets the management address win over an interface", () => {
    const { db } = test.ctx;
    const now = new Date().toISOString();
    db.transaction(() => {
      const other = Number(db.run("INSERT INTO networks (name, kind, targets, created_at, updated_at) VALUES ('Lab copy', 'devices', '192.0.2.0/24', ?, ?)", [now, now]).lastInsertRowid);
      const device = (ip: string, name: string, network: number) =>
        Number(db.run("INSERT INTO devices (network_id, management_ip, sys_name, first_seen_at, last_seen_at, last_polled_at) VALUES (?, ?, ?, ?, ?, ?)", [network, ip, name, now, now, now]).lastInsertRowid);
      const copy = device("192.0.2.200", "copy.example.com", other);
      db.run(`INSERT INTO interfaces (device_id, if_index, name, ipv4) VALUES (?, 1, 'Loopback0', '[{"address":"${LOOPBACK}","prefixLength":32}]')`, [copy]);
      expect(holdersOf(db, networkId, LOOPBACK).map((item) => item.name)).toEqual(["rtr30.example.com"]);
      expect(holdersOf(db, other, LOOPBACK).map((item) => item.name)).toEqual(["copy.example.com"]);
      // The router is managed at an address another device also has on a port: the router.
      db.run(`INSERT INTO interfaces (device_id, if_index, name, ipv4) VALUES (?, 50, 'Vlan50', '[{"address":"${ROUTER}","prefixLength":24}]')`, [test.ctx.devices.idByAddress(TWINS[0])!]);
      expect(holdersOf(db, networkId, ROUTER)).toEqual([{ id: router, name: "rtr30.example.com", interface: "" }]);
      // An address that names no device: link-local.
      expect(holdersOf(db, networkId, "169.254.11.2")).toEqual([]);
      // The table follows an interface that changes, moves, or goes.
      const held = () => db.all<{ address: string }>("SELECT address FROM device_addresses WHERE device_id = ? ORDER BY address", [copy]).map((row) => row.address);
      db.run(`UPDATE interfaces SET ipv6 = '[{"address":"2001:db8:77::1","prefixLength":64}]', ipv4 = '[]' WHERE device_id = ?`, [copy]);
      expect(held()).toEqual(["2001:db8:77::1"]);
      db.run("DELETE FROM interfaces WHERE device_id = ?", [copy]);
      expect(held()).toEqual([]);
      db.run("DELETE FROM devices WHERE id = ?", [copy]);
      db.run("DELETE FROM networks WHERE id = ?", [other]);
      db.run("DELETE FROM interfaces WHERE if_index = 50");
    });
  });

  it("fills the addresses of the interfaces an older database holds", () => {
    const old = new DatabaseSync(":memory:");
    try {
      old.exec("CREATE TABLE devices (id INTEGER PRIMARY KEY, management_ip TEXT); CREATE TABLE interfaces (id INTEGER PRIMARY KEY, device_id INTEGER, if_index INTEGER, name TEXT, ipv4 TEXT, ipv6 TEXT)");
      old.exec(`INSERT INTO devices VALUES (1, '192.0.2.1');
        INSERT INTO interfaces VALUES (1, 1, 1, 'Vlan1', '[{"address":"192.0.2.1"},{"address":"198.51.100.7"}]', '[{"address":"2001:db8::1"},{"address":"fe80::1"}]');
        INSERT INTO interfaces VALUES (2, 1, 2, 'Vlan2', '', 'not json')`);
      old.exec(MIGRATIONS.find((item) => item.id === 58)!.sql);
      expect(old.prepare("SELECT if_index, address, local FROM device_addresses ORDER BY address").all().map((row) => ({ ...row }))).toEqual([
        { if_index: 1, address: "192.0.2.1", local: 0 },
        { if_index: 1, address: "198.51.100.7", local: 0 },
        { if_index: 1, address: "2001:db8::1", local: 0 },
        { if_index: 1, address: "fe80::1", local: 1 },
      ]);
    } finally {
      old.close();
    }
  });
});

describe("the device search", () => {
  let restore: (() => void) | undefined;
  afterEach(() => restore?.());

  const search = async (text: string, more = ""): Promise<[string, Body | null][]> => (await get(`/api/devices?search=${encodeURIComponent(text)}${more}`)).items.map((item: Body) => [item.name, item.matched]);

  it("finds a device by its ports, and says by which", async () => {
    const at = (text: string, more = 0) => [["rtr30.example.com", { text, more }]];
    expect(await search(LOOPBACK)).toEqual(at(`Loopback0 · ${LOOPBACK}`));
    expect(await search("2001:db8:30:0::7")).toEqual(at("Loopback0 · 2001:db8:30::7"));
    expect(await search("ACME")).toEqual(at("GigabitEthernet0/0/1 · Acme circuit 4711", 1));
    expect(await search("loopback0")).toEqual(at("Loopback0"));
    for (const mac of ["02:00:00:00:30:01", "02-00-00-00-30-01", "0200.0000.3001"]) expect(await search(mac)).toEqual(at("GigabitEthernet0/0/0 · 02:00:00:00:30:01"));
    // Both twins have the gateway's address.
    expect((await search(GATEWAY)).map(([name]) => name)).toEqual(["gw1.example.com", "gw2.example.com"]);
  });

  it("finds a device by its version, role, and host name, which need no explaining", async () => {
    expect(await search("17.6.5")).toEqual([["rtr30.example.com", null]]);
    expect((await admin.patch(`/api/devices/${router}`).send({ role: "wan-edge", site: "Basel" })).status).toBe(200);
    expect(await search("wan-ed")).toEqual([["rtr30.example.com", null]]);
    expect(await search("basel")).toEqual([["rtr30.example.com", { text: "Site Basel", more: 0 }]]);
    expect(await search("no-such-thing")).toEqual([]);
    // A percent sign is text, not a wildcard.
    expect(await search("%")).toEqual([]);
  });

  it("lists the device it names exactly first, until a sort is chosen", async () => {
    const { db } = test.ctx;
    db.run("UPDATE devices SET sys_name = 'zz-gw' WHERE management_ip = ?", [TWINS[1]]);
    db.run("UPDATE interfaces SET alias = 'to zz-gw' WHERE device_id = ? AND if_index = 1", [router]);
    restore = () => {
      db.run("UPDATE devices SET sys_name = 'gw2.example.com' WHERE management_ip = ?", [TWINS[1]]);
      db.run("UPDATE interfaces SET alias = 'uplink to core' WHERE device_id = ? AND if_index = 1", [router]);
    };
    expect((await search("ZZ-GW")).map(([name]) => name)).toEqual(["zz-gw", "rtr30.example.com"]);
    expect((await search("ZZ-GW", "&sort=name")).map(([name]) => name)).toEqual(["rtr30.example.com", "zz-gw"]);
  });

  it("gives the exports and the assistant the same devices", async () => {
    const csv = (await viewer.get("/api/devices/export.csv?search=acme")).text.trim().split("\r\n");
    expect(csv).toHaveLength(2);
    expect(csv[1]).toContain("rtr30.example.com");
    expect((await viewer.get("/api/devices/export.json?search=acme")).body.count).toBe(1);
    const client = await connect(test.app, (await apiToken(test, admin, "viewer", "search token")).secret);
    const found = data(await client.call("search_devices", { query: "acme" }));
    expect(found.items).toMatchObject([{ name: "rtr30.example.com", matched: { text: "GigabitEthernet0/0/1 · Acme circuit 4711", more: 1 } }]);
  });
});
