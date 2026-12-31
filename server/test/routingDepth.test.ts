// EIGRP and IS-IS neighbors, the VRFs older Cisco devices report, and BGP
// sessions in every VRF (#297). Synthetic devices only.
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Database } from "../src/db/database.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { collectDevice } from "../src/discovery/collect.js";
import { setBgpPeer3, setCiscoVrfs, setContextOspf, setDraftVrf, setEigrp, setIsis } from "./depthMibs.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type FakeAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const COMMUNITY = "placeholder-community";
const HOST = "192.0.2.91";
const CISCO = { sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, 2800 Software (C2800NM-ADVENTERPRISEK9-M), Version 12.4(24)T8" };
const JUNOS = { sysObjectId: "1.3.6.1.4.1.2636.1.1.1.2.29", sysDescr: "Juniper Networks, Inc. mx240 internet router, kernel JUNOS 21.4R3" };
const PORTS = [
  { ifIndex: 1, name: "Gi0/0", ip: "198.51.100.1", mask: "255.255.255.252" },
  { ifIndex: 2, name: "Gi0/1", ip: "203.0.113.1", mask: "255.255.255.252" },
];
const router = (facts = CISCO, interfaces: Parameters<typeof syntheticDevice>[0]["interfaces"] = PORTS, sysName = "r1.example.com") => syntheticDevice({ sysName, ...facts, community: COMMUNITY, interfaces });
const poll = (agent: FakeAgent) => collectDevice(fakeSnmpFactory({ [HOST]: agent })(HOST, { id: 1, name: "lab", kind: "snmp_v2c", community: COMMUNITY }, { port: 161, timeoutMs: 250, retries: 0 }), HOST);

describe("EIGRP and IS-IS over SNMP", () => {
  it("reads EIGRP neighbors in every VRF, on Cisco alone", async () => {
    const peers = [{ as: 100, ifIndex: 1, address: "198.51.100.2" }, { as: 200, ifIndex: 2, address: "203.0.113.2", vpn: 1 }];
    const found = await poll(setEigrp(router(), peers, { vrfs: { 0: "default", 1: "CUST-A" }, routerId: "192.0.2.201" }));
    expect(found.routingPeers).toEqual([
      { protocol: "eigrp", source: "snmp", localInterface: "Gi0/0", localAddress: "", remoteAddress: "198.51.100.2", remoteId: "", localId: "192.0.2.201", remoteAs: 100, state: "Up", up: true, vrf: "" },
      { protocol: "eigrp", source: "snmp", localInterface: "Gi0/1", localAddress: "", remoteAddress: "203.0.113.2", remoteId: "", localId: "192.0.2.201", remoteAs: 200, state: "Up", up: true, vrf: "CUST-A" },
    ]);
    expect((await poll(setEigrp(router(JUNOS), peers))).routingPeers).toEqual([]);
  });

  it("reads IS-IS adjacencies once for both levels, with the IPv4 address first, and those that are down", async () => {
    const agent = setIsis(router(JUNOS), "standard", "1920.0000.2001", [
      { ifIndex: 1, systemId: "1920.0000.2002", addresses: ["fe80::2", "198.51.100.2"], levels: 2 },
      { ifIndex: 2, systemId: "1920.0000.2003", state: 2 },
    ]);
    expect((await poll(agent)).routingPeers.map((peer) => [peer.protocol, peer.localInterface, peer.remoteAddress, peer.remoteId, peer.localId, peer.state, peer.up])).toEqual([
      ["isis", "Gi0/0", "198.51.100.2", "1920.0000.2002", "1920.0000.2001", "Up", true],
      ["isis", "Gi0/1", "", "1920.0000.2003", "1920.0000.2001", "Initializing", false],
    ]);
  });

  it("falls back to Cisco's own IS-IS MIB on Cisco alone", async () => {
    const adjacency = [{ ifIndex: 1, systemId: "1920.0000.2002", addresses: ["198.51.100.2"] }];
    expect((await poll(setIsis(router(), "cisco", "1920.0000.2001", adjacency))).routingPeers).toMatchObject([{ protocol: "isis", localInterface: "Gi0/0", remoteAddress: "198.51.100.2", up: true }]);
    expect((await poll(setIsis(router(JUNOS), "cisco", "1920.0000.2001", adjacency))).routingPeers).toEqual([]);
  });
});

describe("OSPF inside VRFs over SNMPv3 (#335)", () => {
  const V3 = { id: 1, name: "lab", kind: "snmp_v3" as const, username: "nerdpoll", level: "noAuthNoPriv" as const };
  const contexts = [
    { context: "ctx-a", vrf: "CUST-A", routerId: "192.0.2.201", neighbors: [{ address: "203.0.113.2", routerId: "192.0.2.202" }] },
    { context: "ctx-b", vrf: "CUST-B" },
    // A context for the default table names no VRF: it is what the plain view shows.
    { context: "ctx-0", vrf: "", neighbors: [{ address: "198.51.100.9", routerId: "192.0.2.209" }] },
  ];
  const agent = (facts: typeof CISCO) => setContextOspf(syntheticDevice({ sysName: "r1", ...facts, community: COMMUNITY, interfaces: [PORTS[0]!, { ...PORTS[1]!, vrf: "CUST-A" }], ospf: [{ address: "198.51.100.2", routerId: "192.0.2.203" }] }), contexts);
  const read = async (facts: typeof CISCO, withContexts = true) => {
    const factory = fakeSnmpFactory({ [HOST]: agent(facts) });
    const options = { port: 161, timeoutMs: 250, retries: 0 };
    const asked: string[] = [];
    const contextClient = (context: string) => (asked.push(context), factory(HOST, { ...V3, context } as never, options));
    const found = await collectDevice(factory(HOST, V3 as never, options), HOST, undefined, withContexts ? { contextClient } : {});
    return { asked, peers: found.routingPeers.map((peer) => [peer.remoteAddress, peer.remoteId, peer.localId, peer.vrf, peer.localInterface, peer.state]) };
  };

  it("reads the context of each VRF, and goes on after one it may not read", async () => {
    const plain = ["198.51.100.2", "192.0.2.203", "", "", "Gi0/0", "Full"];
    expect(await read(CISCO)).toEqual({ asked: ["ctx-a", "ctx-b"], peers: [plain, ["203.0.113.2", "192.0.2.202", "192.0.2.201", "CUST-A", "Gi0/1", "Full"]] });
    expect(await read(CISCO, false)).toEqual({ asked: [], peers: [plain] });
    // Another vendor's device is not asked.
    expect(await read(JUNOS)).toEqual({ asked: [], peers: [plain] });
  });
});

describe("VRFs of Cisco devices without the standard MIB", () => {
  const vrfs = async (agent: FakeAgent) => Object.fromEntries((await poll(agent)).interfaces.map((item) => [item.name, item.vrf ?? ""]));

  it("come from CISCO-VRF-MIB, without the ones IOS-XE keeps for itself, and then from the draft MPLS-VPN-MIB", async () => {
    expect(await vrfs(setCiscoVrfs(router(), { 1: { name: "__Platform_iVRF:_ID00_", ifIndexes: [1] }, 2: { name: "CUST-A", ifIndexes: [2] } }))).toEqual({ "Gi0/0": "", "Gi0/1": "CUST-A" });
    expect(await vrfs(setDraftVrf(router(), "Mgmt-intf", 2))).toEqual({ "Gi0/0": "", "Gi0/1": "Mgmt-intf" });
  });

  it("are not asked for when the standard MIB has them, or on another vendor's device", async () => {
    const standard = router(CISCO, [PORTS[0]!, { ...PORTS[1]!, vrf: "FROM-STANDARD" }]);
    expect(await vrfs(setCiscoVrfs(standard, { 2: { name: "OTHER", ifIndexes: [1, 2] } }))).toEqual({ "Gi0/0": "", "Gi0/1": "FROM-STANDARD" });
    expect(await vrfs(setCiscoVrfs(router(JUNOS), { 2: { name: "OTHER", ifIndexes: [1] } }))).toEqual({ "Gi0/0": "", "Gi0/1": "" });
  });
});

describe("BGP sessions in every VRF on Cisco", () => {
  it("come from the table with a VRF index, once each, and those of an unnamed instance are left out", async () => {
    const agent = syntheticDevice({
      sysName: "pe.example.com",
      ...CISCO,
      community: COMMUNITY,
      interfaces: [
        { ifIndex: 1, name: "Gi0/0", ip: "198.51.100.1", mask: "255.255.255.248", vrf: "CUST-A" },
        { ifIndex: 2, name: "Gi0/1", ip: "198.51.100.3", mask: "255.255.255.248", vrf: "CUST-B" },
        { ifIndex: 3, name: "Gi0/2", ip: "203.0.113.1", mask: "255.255.255.252" },
      ],
      // The same session in BGP4-MIB and the older table, and one only the older table has.
      bgp: [{ remote: "203.0.113.2", as: 64500 }],
      vendorBgp: [{ mib: "cisco", remote: "203.0.113.2", as: 64500 }, { mib: "cisco", remote: "2001:db8::9", as: 64509 }],
    });
    setBgpPeer3(agent, [
      { vrfId: 0, vrf: "", remote: "203.0.113.2", as: 64500 },
      { vrfId: 1, vrf: "CUST-A", remote: "198.51.100.2", as: 64501 },
      { vrfId: 2, vrf: "CUST-B", remote: "198.51.100.2", as: 64502 },
      { vrfId: 3, vrf: "", remote: "198.51.100.200", as: 64503 },
    ]);
    expect((await poll(agent)).routingPeers.map((peer) => [peer.remoteAddress, peer.remoteAs, peer.vrf, peer.localInterface])).toEqual([
      ["203.0.113.2", 64500, "", "Gi0/2"],
      ["198.51.100.2", 64501, "CUST-A", "Gi0/0"],
      ["198.51.100.2", 64502, "CUST-B", "Gi0/1"],
      ["2001:db8::9", 64509, "", ""],
    ]);
  });
});

describe("a network that routes with them", () => {
  it("links the two routers, names both, sends them out, and records a neighbor that goes away", async () => {
    const [A, B, C] = ["192.0.2.91", "192.0.2.92", "192.0.2.93"];
    const loopback = (ip: string) => ({ ifIndex: 9, name: "Loopback0", ip, mask: "255.255.255.255" });
    const a = router(CISCO, [loopback(A!), { ifIndex: 1, name: "Gi0/0", ip: "198.51.100.1", mask: "255.255.255.0" }, { ifIndex: 2, name: "Gi0/1", ip: "" as string }].map(({ ip, ...item }) => (ip ? { ip, ...item } : item)), "ra.example.com");
    const b = router(CISCO, [loopback(B!), { ifIndex: 1, name: "Gi0/0", ip: "198.51.100.2", mask: "255.255.255.0" }], "rb.example.com");
    const c = router(JUNOS, [loopback(C!), { ifIndex: 1, name: "ge-0/0/0" }], "rc.example.com");
    setEigrp(a, [{ as: 100, ifIndex: 1, address: "198.51.100.2" }]);
    setEigrp(b, [{ as: 100, ifIndex: 1, address: "198.51.100.1" }]);
    // IS-IS with no address at all: the two system IDs join them.
    setIsis(a, "cisco", "1920.0000.2091", [{ ifIndex: 2, systemId: "1920.0000.2093" }]);
    setIsis(c, "standard", "1920.0000.2093", [{ ifIndex: 1, systemId: "1920.0000.2091" }]);
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ [A!]: a, [B!]: b, [C!]: c }) });
    const admin = await adminAgent(test);
    const credential = (await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } })).body.credential.id as number;
    const networkId = (await admin.post("/api/networks").send({ name: "WAN", targets: `${A}, ${B}, ${C}`, snmpTimeoutMs: 250, snmpCredentialIds: [credential] })).body.network.id as number;
    const scan = async () => {
      expect((await admin.post(`/api/networks/${networkId}/scan`).send()).status).toBe(202);
      await test!.ctx.discovery.idle();
    };
    await scan();
    const items = (await admin.get("/api/devices")).body.items as { id: number; name: string }[];
    const id = (name: string) => items.find((item) => item.name.startsWith(name))!.id;
    const page = (await admin.get(`/api/devices/${id("ra")}`)).body;
    expect(page.routingPeers.map((peer: { protocol: string; knownDeviceId: number }) => [peer.protocol, peer.knownDeviceId])).toEqual([["eigrp", id("rb")], ["isis", id("rc")]]);
    expect(page.links.map((link: Record<string, unknown>) => [link.kind, link.label, link.localInterface, link.remoteName, link.remoteInterface, link.inferred]).toSorted()).toEqual([
      ["eigrp", "EIGRP AS 100", "Gi0/0", "rb.example.com", "Gi0/0", true],
      ["isis", "IS-IS", "Gi0/1", "rc.example.com", "ge-0/0/0", true],
    ]);
    const { buildNetworkJson } = await import("../src/consumers/networkJson.js");
    expect(buildNetworkJson(test.ctx.devices.forNetwork(networkId)).links.map((link) => link.label).toSorted()).toEqual(["EIGRP AS 100", "IS-IS"]);
    expect((await admin.get(`/api/devices/${id("ra")}/export.csv?table=routingPeers`)).text).toContain("eigrp,Gi0/0,,198.51.100.2,,100,Up,yes,,snmp");

    for (const oid of a.values.keys()) if (oid.startsWith("1.3.6.1.4.1.9.9.449.1.4.") || oid.startsWith("1.3.6.1.4.1.9.10.118.1.6.")) a.values.delete(oid);
    await scan();
    const changes = (await admin.get(`/api/changes?networkId=${networkId}&kind=peer_down`)).body.items as { deviceName: string; subject: string; after: string }[];
    expect(changes.map((item) => [item.deviceName, item.subject, item.after]).toSorted()).toEqual([
      ["ra.example.com", "EIGRP 198.51.100.2 AS 100", "gone"],
      ["ra.example.com", "IS-IS 1920.0000.2093", "gone"],
    ]);
  });
});

describe("migration 68", () => {
  it("allows EIGRP and IS-IS, and keeps every routing peer already stored", () => {
    const dir = mkdtempSync(join(tmpdir(), "nerdpoll-migrate-"));
    try {
      const file = join(dir, "nerdpoll.db");
      const old = new DatabaseSync(file);
      old.exec("PRAGMA foreign_keys = OFF");
      old.exec("CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
      old.function("ip_sort_key", (value) => String(value));
      for (const migration of MIGRATIONS.filter((item) => item.id < 68)) {
        old.exec(migration.sql);
        old.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?)").run(migration.id, migration.name, "2026-01-01T00:00:00.000Z");
      }
      old.prepare("INSERT INTO devices (management_ip, first_seen_at, last_seen_at, last_polled_at) VALUES ('192.0.2.1', 'now', 'now', 'now')").run();
      old
        .prepare("INSERT INTO routing_peers (id, device_id, protocol, source, local_interface, local_address, remote_address, remote_id, remote_as, state, up, local_as, vrf, local_id) VALUES (7, 1, 'ospf', 'gnmi', 'Gi1', 'a', '192.0.2.2', '192.0.2.202', 5, 'Full', 1, 6, 'RED', '192.0.2.201')")
        .run();
      old.close();
      const db = new Database(file);
      expect(db.all("SELECT * FROM routing_peers")).toEqual([
        { id: 7, device_id: 1, protocol: "ospf", source: "gnmi", local_interface: "Gi1", local_address: "a", remote_address: "192.0.2.2", remote_id: "192.0.2.202", remote_as: 5, state: "Full", up: 1, local_as: 6, vrf: "RED", local_id: "192.0.2.201" },
      ]);
      for (const protocol of ["eigrp", "isis"]) db.run("INSERT INTO routing_peers (device_id, protocol, source) VALUES (1, ?, 'snmp')", [protocol]);
      expect(() => db.run("INSERT INTO routing_peers (device_id, protocol, source) VALUES (1, 'rip', 'snmp')")).toThrow(/CHECK constraint/);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
