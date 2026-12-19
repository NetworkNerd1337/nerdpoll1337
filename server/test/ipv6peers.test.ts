// IPv6 routing peers: IPv6 BGP sessions from the vendors' BGP MIBs and IPv6
// BGP summaries, OSPFv3 neighbors from OSPFV3-MIB and the CLI, each session's
// local router ID, and links between routers that know each other only by
// router ID. Synthetic devices only: documentation addresses and example.com names.
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Database } from "../src/db/database.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { deriveLinks, routingLabel } from "../src/devices/links.js";
import type { DeviceRow, InterfaceRow, RoutingPeerRow } from "../src/devices/store.js";
import { parseBgpSummary, parseOspfv3Neighbors } from "../src/discovery/cli.js";
import { collectInterfaces, collectRoutingPeers, dottedId, inetFromIndex } from "../src/discovery/collect.js";
import { pollCommands, PROFILES, READ_ONLY, snapshotFromSsh, VERSION_COMMANDS } from "../src/discovery/sshProfiles.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type FakeAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const COMMUNITY = "placeholder-community";
const IOS = "Cisco IOS Software, ISR4000 Software (X86_64_LINUX_IOSD-UNIVERSALK9-M), Version 17.6.5";
const EOS = "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8";
const JUNOS = "Juniper Networks, Inc. mx204 internet router, kernel JUNOS 22.4R3";

describe("migration 10", () => {
  it("adds a local router ID to routing peers and keeps every peer already stored", () => {
    const dir = mkdtempSync(joinPath(tmpdir(), "nerdpoll-migrate-"));
    try {
      const file = joinPath(dir, "nerdpoll.db");
      const old = new DatabaseSync(file);
      old.exec("CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
      for (const migration of MIGRATIONS.filter((item) => item.id <= 9)) {
        old.exec(migration.sql);
        old.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?)").run(migration.id, migration.name, "2026-01-01T00:00:00.000Z");
      }
      old.prepare("INSERT INTO devices (management_ip, first_seen_at, last_seen_at, last_polled_at) VALUES ('192.0.2.1', 'now', 'now', 'now')").run();
      old.prepare("INSERT INTO routing_peers (device_id, protocol, source, remote_address, remote_id, up) VALUES (1, 'ospf', 'snmp', '192.0.2.2', '192.0.2.2', 1)").run();
      old.close();
      const db = new Database(file);
      expect(db.all("SELECT remote_address, remote_id, local_id FROM routing_peers")).toEqual([{ remote_address: "192.0.2.2", remote_id: "192.0.2.2", local_id: "" }]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- over SNMP ---------------------------------------------------------------------------

describe("IPv6 routing peers over SNMP", () => {
  const client = (agent: FakeAgent) =>
    fakeSnmpFactory({ "192.0.2.41": agent })("192.0.2.41", { id: 1, name: "lab", kind: "snmp_v2c", community: COMMUNITY }, { port: 161, timeoutMs: 250, retries: 0 });
  const read = async (agent: FakeAgent) => collectRoutingPeers(client(agent), await collectInterfaces(client(agent)));
  const row = (peer: Awaited<ReturnType<typeof read>>[number]) => [peer.protocol, peer.remoteAddress, peer.localInterface, peer.remoteId, peer.localId, peer.remoteAs, peer.state, peer.up];

  it("decodes an address in a table index and an Unsigned32 router ID", () => {
    expect(inetFromIndex([1, 4, 192, 0, 2, 1], 0)).toEqual({ address: "192.0.2.1", next: 6 });
    expect(inetFromIndex([1, 2, 16, 32, 1, 13, 184, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1], 1)).toEqual({ address: "2001:db8::1", next: 19 });
    // A zoned address (ipv6z) is skipped, but the index still goes on after it.
    expect(inetFromIndex([4, 20, ...Array.from({ length: 20 }, () => 0), 7], 0)).toEqual({ address: "", next: 22 });
    expect(inetFromIndex([1, 4, 192, 0], 0)).toBeNull();
    expect(inetFromIndex([1, 4, 192, 0, 2, 300], 0)).toBeNull();
    expect([dottedId(3325256769), dottedId(0), dottedId(null), dottedId(2 ** 32)]).toEqual(["198.51.100.65", "", "", ""]);
  });

  it("reads IPv4 and IPv6 sessions from CISCO-BGP4-MIB, taking a session BGP4-MIB also lists from the vendor table", async () => {
    const agent = syntheticDevice({
      sysName: "rtr41.example.com",
      sysObjectId: "1.3.6.1.4.1.9.1.1",
      sysDescr: IOS,
      community: COMMUNITY,
      interfaces: [
        { ifIndex: 1, name: "GigabitEthernet0/0/0", ip: "203.0.113.46", mask: "255.255.255.252", ipv6: "2001:db8:45::2/64" },
        { ifIndex: 9, name: "Loopback0", ip: "198.51.100.41", mask: "255.255.255.255" },
      ],
      bgp: [
        { remote: "203.0.113.45", as: 64500 },
        { remote: "203.0.113.49", as: 64501, state: 3 },
      ],
      vendorBgp: [
        { mib: "cisco", remote: "203.0.113.45", as: 64500, local: "203.0.113.46", id: "203.0.113.45", localId: "198.51.100.41" },
        { mib: "cisco", remote: "2001:db8:45::1", as: 64500, local: "2001:db8:45::2", id: "203.0.113.45", localId: "198.51.100.41" },
      ],
      routerIds: { bgp: "198.51.100.41" },
    });
    const peers = await read(agent);
    expect(peers.map(row)).toEqual([
      ["bgp", "203.0.113.49", "", "203.0.113.49", "198.51.100.41", 64501, "Active", false],
      ["bgp", "203.0.113.45", "GigabitEthernet0/0/0", "203.0.113.45", "198.51.100.41", 64500, "Established", true],
      ["bgp", "2001:db8:45::1", "GigabitEthernet0/0/0", "203.0.113.45", "198.51.100.41", 64500, "Established", true],
    ]);
    expect(peers.map((peer) => peer.localAddress)).toEqual(["", "203.0.113.46", "2001:db8:45::2"]);
  });

  it("reads the Juniper and Arista tables in the lowest routing instance only, with BGP4-MIB's identifier where the table has none", async () => {
    const juniper = syntheticDevice({
      sysName: "mx41.example.com",
      sysObjectId: "1.3.6.1.4.1.2636.1.1.1.2.137",
      sysDescr: JUNOS,
      community: COMMUNITY,
      interfaces: [{ ifIndex: 501, name: "xe-0/0/0.0", ipv6: "2001:db8:41::1/64" }],
      vendorBgp: [
        { mib: "juniper", remote: "2001:db8:41::2", as: 65002, local: "2001:db8:41::1", id: "198.51.100.42", instance: 0 },
        { mib: "juniper", remote: "2001:db8:99::2", as: 65099, local: "2001:db8:99::1", id: "198.51.100.99", instance: 7 },
      ],
      routerIds: { bgp: "198.51.100.41" },
    });
    expect((await read(juniper)).map(row)).toEqual([["bgp", "2001:db8:41::2", "xe-0/0/0.0", "198.51.100.42", "198.51.100.41", 65002, "Established", true]]);

    const arista = syntheticDevice({
      sysName: "spine41.example.com",
      sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48",
      sysDescr: EOS,
      community: COMMUNITY,
      interfaces: [{ ifIndex: 1, name: "Ethernet1", ipv6: "2001:db8:41::1/64" }],
      vendorBgp: [
        { mib: "arista", remote: "2001:db8:41::2", as: 65002, id: "198.51.100.42", localId: "198.51.100.43", instance: 1 },
        { mib: "arista", remote: "2001:db8:41::3", as: 65003, state: 1, id: "0.0.0.0", localId: "198.51.100.43", instance: 1 },
        { mib: "arista", remote: "2001:db8:99::2", as: 65099, id: "198.51.100.99", localId: "198.51.100.98", instance: 2 },
      ],
    });
    expect((await read(arista)).map(row)).toEqual([
      ["bgp", "2001:db8:41::2", "Ethernet1", "198.51.100.42", "198.51.100.43", 65002, "Established", true],
      ["bgp", "2001:db8:41::3", "Ethernet1", "", "198.51.100.43", 65003, "Idle", false],
    ]);
  });

  it("reads OSPFv3 neighbors with their interface from the index, their router ID, and the device's own", async () => {
    const agent = syntheticDevice({
      sysName: "rtr41.example.com",
      sysObjectId: "1.3.6.1.4.1.9.1.1",
      sysDescr: IOS,
      community: COMMUNITY,
      interfaces: [
        { ifIndex: 1, name: "GigabitEthernet0/0/0", ip: "198.51.100.69", mask: "255.255.255.252" },
        { ifIndex: 2, name: "GigabitEthernet0/0/1" },
        { ifIndex: 3, name: "GigabitEthernet0/0/2" },
      ],
      ospf: [{ address: "198.51.100.70", routerId: "198.51.100.66" }],
      ospfv3: [
        { ifIndex: 2, routerId: "198.51.100.67", address: "fe80::67" },
        { ifIndex: 3, routerId: "198.51.100.68", state: 4 },
        { ifIndex: 3, routerId: "198.51.100.69", state: 3 },
      ],
      routerIds: { ospf: "198.51.100.65", ospfv3: "198.51.100.65" },
    });
    expect((await read(agent)).map(row)).toEqual([
      ["ospf", "198.51.100.70", "GigabitEthernet0/0/0", "198.51.100.66", "198.51.100.65", null, "Full", true],
      ["ospf", "fe80::67", "GigabitEthernet0/0/1", "198.51.100.67", "198.51.100.65", null, "Full", true],
      ["ospf", "", "GigabitEthernet0/0/2", "198.51.100.68", "198.51.100.65", null, "2-Way", true],
      ["ospf", "", "GigabitEthernet0/0/2", "198.51.100.69", "198.51.100.65", null, "Init", false],
    ]);
  });

  it("answers with BGP4-MIB and OSPF-MIB alone from an agent without the vendor tables, OSPFV3-MIB, or the router IDs", async () => {
    const agent = syntheticDevice({
      sysName: "rtr42.example.com",
      sysObjectId: "1.3.6.1.4.1.9.1.1",
      sysDescr: IOS,
      community: COMMUNITY,
      interfaces: [{ ifIndex: 1, name: "GigabitEthernet0/0/0", ip: "198.51.100.70", mask: "255.255.255.252" }],
      bgp: [{ remote: "198.51.100.69", as: 65001 }],
      ospf: [{ address: "198.51.100.69", routerId: "198.51.100.65" }],
    });
    expect((await read(agent)).map(row)).toEqual([
      ["bgp", "198.51.100.69", "GigabitEthernet0/0/0", "198.51.100.69", "", 65001, "Established", true],
      ["ospf", "198.51.100.69", "GigabitEthernet0/0/0", "198.51.100.65", "", null, "Full", true],
    ]);
  });
});

// --- over SSH ----------------------------------------------------------------------------

describe("IPv6 routing peers over SSH", () => {
  const row = (peer: ReturnType<typeof parseOspfv3Neighbors>[number]) => [peer.remoteId, peer.remoteAddress, peer.localInterface, peer.localId, peer.state, peer.up, peer.vrf];

  it("reads IOS show ipv6 ospf neighbor, which gives no neighbor address, with the device's own router ID from the header", () => {
    const text = [
      "",
      "            OSPFv3 Router with ID (198.51.100.65) (Process ID 1)",
      "",
      "Neighbor ID     Pri   State           Dead Time   Interface ID    Interface",
      "198.51.100.67     1   FULL/  -        00:00:33    5               GigabitEthernet0/0/5",
      "198.51.100.68     1   2WAY/DROTHER    00:00:31    6               GigabitEthernet0/0/6",
      "198.51.100.69     1   INIT/  -        00:00:39    7               GigabitEthernet0/0/7",
    ].join("\n");
    expect(parseOspfv3Neighbors(text).map(row)).toEqual([
      ["198.51.100.67", "", "GigabitEthernet0/0/5", "198.51.100.65", "Full", true, ""],
      ["198.51.100.68", "", "GigabitEthernet0/0/6", "198.51.100.65", "2-Way", true, ""],
      ["198.51.100.69", "", "GigabitEthernet0/0/7", "198.51.100.65", "Init", false, ""],
    ]);
  });

  it("reads NX-OS show ospfv3 neighbors vrf all, with each VRF and each neighbor's link-local address", () => {
    const text = [
      " OSPFv3 Process ID 1 VRF default",
      " Total number of neighbors: 1",
      " Neighbor ID     Pri State            Up Time  Interface ID    Interface",
      " 198.51.100.67     1 FULL/ -          01:02:03 5               Eth1/1",
      "   Neighbor address FE80::67",
      " OSPFv3 Process ID 1 VRF GUEST",
      " Total number of neighbors: 1",
      " Neighbor ID     Pri State            Up Time  Interface ID    Interface",
      " 198.51.100.77     1 FULL/ -          01:02:03 6               Eth1/2",
      "   Neighbor address fe80::77",
    ].join("\n");
    expect(parseOspfv3Neighbors(text).map(row)).toEqual([
      ["198.51.100.67", "fe80::67", "Eth1/1", "", "Full", true, ""],
      ["198.51.100.77", "fe80::77", "Eth1/2", "", "Full", true, "GUEST"],
    ]);
  });

  it("reads Junos show ospf3 neighbor and Arista show ipv6 ospf neighbor", () => {
    const junos = [
      "ID               Interface              State     Pri   Dead",
      "198.51.100.67    ge-0/0/2.0             Full      128     36",
      "  Neighbor-address fe80::5668:a3ff:fe00:67",
    ].join("\n");
    expect(parseOspfv3Neighbors(junos).map(row)).toEqual([["198.51.100.67", "fe80::5668:a3ff:fe00:67", "ge-0/0/2.0", "", "Full", true, ""]]);
    const eos = [
      'Routing Process "ospfv3 1" with ID 198.51.100.66 VRF default',
      "Neighbor ID     Pri   State            Dead Time   Uptime      Interface",
      "198.51.100.65   1     FULL             00:00:33    00:10:00    Ethernet2",
    ].join("\n");
    expect(parseOspfv3Neighbors(eos).map(row)).toEqual([["198.51.100.65", "", "Ethernet2", "198.51.100.66", "Full", true, ""]]);
    expect(parseOspfv3Neighbors("% Invalid input detected at '^' marker.")).toEqual([]);
  });

  it("reads an IPv6 BGP summary, with IOS's long addresses wrapped onto a line of their own, and the device's BGP identifier", () => {
    const ios = [
      "BGP router identifier 198.51.100.66, local AS number 65002",
      "BGP table version is 5, main routing table version 5",
      "",
      "Neighbor        V           AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd",
      "2001:DB8:66::A1 4        65003      12      11        5    0    0 00:05:12        3",
      "2001:DB8:66:1234:5678:9ABC:DEF0:1",
      "                4        65004       0       0        1    0    0 never    Active",
    ].join("\n");
    expect(parseBgpSummary(ios).map((peer) => [peer.remoteAddress, peer.remoteAs, peer.state, peer.up, peer.localId])).toEqual([
      ["2001:db8:66::a1", 65003, "Established", true, "198.51.100.66"],
      ["2001:db8:66:1234:5678:9abc:def0:1", 65004, "Active", false, "198.51.100.66"],
    ]);
    const eos = [
      "BGP summary information for VRF default",
      "Router identifier 198.51.100.67, local AS number 65003",
      "Neighbor Status Codes: m - Under maintenance",
      "  Neighbor         V AS           MsgRcvd   MsgSent  InQ OutQ  Up/Down State   PfxRcd PfxAcc",
      "  2001:db8:66::a0  4 65002             11        12    0    0 00:05:12 Estab   3      3",
    ].join("\n");
    expect(parseBgpSummary(eos).map((peer) => [peer.remoteAddress, peer.remoteAs, peer.state, peer.localId, peer.vrf])).toEqual([["2001:db8:66::a0", 65002, "Established", "198.51.100.67", ""]]);
  });

  it("asks each vendor for its OSPFv3 neighbors and IPv6 BGP summary, read-only, and reads them into the snapshot", () => {
    expect(pollCommands(PROFILES.ios, { arp: false })).toEqual(expect.arrayContaining(["show ipv6 ospf neighbor", "show bgp ipv6 unicast summary"]));
    expect(pollCommands(PROFILES.nxos, { arp: false })).toEqual(expect.arrayContaining(["show ospfv3 neighbors vrf all", "show bgp ipv6 unicast summary vrf all"]));
    expect(pollCommands(PROFILES.eos, { arp: false })).toEqual(expect.arrayContaining(["show ipv6 ospf neighbor", "show ipv6 bgp summary vrf all"]));
    // Junos's show bgp summary already lists IPv6 sessions.
    expect(pollCommands(PROFILES.junos, { arp: false })).toEqual(expect.arrayContaining(["show ospf3 neighbor", "show bgp summary"]));
    for (const profile of Object.values(PROFILES)) for (const command of pollCommands(profile, { arp: true })) expect(command).toMatch(READ_ONLY);

    const { snapshot } = snapshotFromSsh("198.51.100.83", PROFILES.junos, "Hostname: wan-sw9\nModel: ex4300-48t\nJunos: 22.4R3", {
      "show interfaces terse": ["Interface               Admin Link Proto    Local                 Remote", "ge-0/0/2                up    up", "ge-0/0/2.0              up    up   inet6    2001:db8:83::1/64"].join("\n"),
      "show ospf3 neighbor": ["ID               Interface              State     Pri   Dead", "198.51.100.67    ge-0/0/2.0             Full      128     36", "  Neighbor-address fe80::67"].join("\n"),
      "show bgp summary": ["Peer                     AS      InPkt     OutPkt    OutQ   Flaps Last Up/Dwn State|#Active/Received/Accepted/Damped...", "2001:db8:83::2        65004         10         12       0       0        4:01 Establ"].join("\n"),
    });
    expect(snapshot.routingPeers.map((peer) => [peer.protocol, peer.remoteAddress, peer.remoteId, peer.localInterface, peer.up])).toEqual([
      ["bgp", "2001:db8:83::2", "", "ge-0/0/2", true],
      ["ospf", "fe80::67", "198.51.100.67", "ge-0/0/2.0", true],
    ]);
    expect(VERSION_COMMANDS.show).toBe("show version");
  });
});

// --- links -------------------------------------------------------------------------------

let nextId = 1;
function router(name: string, ip: string): DeviceRow {
  return { id: nextId++, network_id: 1, management_ip: ip, sys_name: name, hostname: "", platform: "Cisco IOS-XE", role: "router", polled_via: "snmp", cloud_resource_id: "" } as DeviceRow;
}
function port(owner: DeviceRow, name: string, address = ""): InterfaceRow {
  const [ip = "", prefix = "32"] = address.split("/");
  const family = ip.includes(":") ? "ipv6" : "ipv4";
  return {
    id: nextId++,
    device_id: owner.id,
    if_index: nextId,
    name,
    descr: name,
    alias: "",
    if_type: null,
    mtu: null,
    speed_mbps: null,
    mac: "",
    admin_status: "up",
    oper_status: "up",
    ipv4: family === "ipv4" && ip ? JSON.stringify([{ address: ip, prefix: Number(prefix) }]) : "[]",
    ipv6: family === "ipv6" && ip ? JSON.stringify([{ address: ip, prefix: Number(prefix) }]) : "[]",
    vrf: "",
    member_of: "",
    switchport_mode: "",
    access_vlan: null,
    native_vlan: null,
    trunk_vlans: null,
  };
}
function session(owner: DeviceRow, fields: Partial<RoutingPeerRow>): RoutingPeerRow {
  return {
    id: nextId++,
    device_id: owner.id,
    protocol: "ospf",
    source: "snmp",
    local_interface: "",
    local_address: "",
    remote_address: "",
    remote_id: "",
    local_id: "",
    remote_as: null,
    local_as: null,
    state: "Full",
    up: 1,
    vrf: "",
    ...fields,
  };
}
const lines = (links: ReturnType<typeof deriveLinks>, devices: DeviceRow[]) => {
  const name = (id: number | null) => devices.find((device) => device.id === id)?.sys_name.split(".")[0] ?? "?";
  return links.map((link) => `${link.kind} ${name(link.a.deviceId)} ${link.a.interface} -> ${link.b.deviceId === null ? `[${link.b.external?.key}: ${link.b.external?.platform}]` : name(link.b.deviceId)} ${link.b.interface} (${link.label})`);
};

describe("links between routers known by router ID", () => {
  it("pairs two OSPFv3 neighbors by router ID, the far one by the IDs its sessions report or by a loopback it holds", () => {
    const r1 = router("r1.example.com", "198.51.100.65");
    const r3 = router("r3.example.com", "2001:db8:66::a1");
    const devices = [r1, r3];
    const interfaces = [port(r1, "Loopback0", "198.51.100.65/32"), port(r1, "Gi0/0/5"), port(r3, "Ethernet2")];
    const routingPeers = [
      // r1 reports no local ID: its loopback holds its router ID. r3's sessions report r3's.
      session(r1, { local_interface: "Gi0/0/5", remote_address: "fe80::67", remote_id: "198.51.100.67" }),
      session(r3, { local_interface: "Ethernet2", remote_address: "", remote_id: "198.51.100.65", local_id: "198.51.100.67" }),
    ];
    expect(lines(deriveLinks({ devices, interfaces, neighbors: [], routingPeers }), devices)).toEqual(["ospf r1 Gi0/0/5 -> r3 Ethernet2 (OSPFv3)"]);
  });

  it("does not pair a router-ID match with the far router's OSPFv2 session, nor draw one link per side", () => {
    const r1 = router("r1.example.com", "198.51.100.65");
    const r2 = router("r2.example.com", "198.51.100.66");
    const devices = [r1, r2];
    const interfaces = [port(r1, "Gi0/0/0", "198.51.100.69/30"), port(r1, "Gi0/0/5"), port(r2, "Gi0/0/0", "198.51.100.70/30"), port(r2, "Gi0/0/5")];
    const v2only = [
      session(r1, { remote_address: "198.51.100.70", remote_id: "198.51.100.66", local_id: "198.51.100.65" }),
      session(r2, { remote_address: "198.51.100.69", remote_id: "198.51.100.65", local_id: "198.51.100.66" }),
      // r1 has an OSPFv3 neighbor r2, but r2's only session back to r1 is OSPFv2: r2's OSPFv3 side was not read.
      session(r1, { local_interface: "Gi0/0/5", remote_address: "fe80::66", remote_id: "198.51.100.66", local_id: "198.51.100.65" }),
    ];
    // The OSPFv2 link stands; the OSPFv3 one has no far interface and is left out, not drawn at the edge.
    expect(lines(deriveLinks({ devices, interfaces, neighbors: [], routingPeers: v2only }), devices)).toEqual(["ospf r1 Gi0/0/0 -> r2 Gi0/0/0 (OSPF)"]);
    // Both sides of an OSPFv3 adjacency are one link.
    const both = [
      session(r1, { local_interface: "Gi0/0/5", remote_address: "fe80::66", remote_id: "198.51.100.66", local_id: "198.51.100.65" }),
      session(r2, { local_interface: "Gi0/0/5", remote_address: "fe80::65", remote_id: "198.51.100.65", local_id: "198.51.100.66" }),
    ];
    expect(lines(deriveLinks({ devices, interfaces, neighbors: [], routingPeers: both }), devices)).toEqual(["ospf r1 Gi0/0/5 -> r2 Gi0/0/5 (OSPFv3)"]);
  });

  it("draws no link between parallel adjacencies it cannot tell apart, or to a router ID two devices claim", () => {
    const r1 = router("r1.example.com", "198.51.100.65");
    const r2 = router("r2.example.com", "198.51.100.66");
    const r4 = router("r4.example.com", "198.51.100.68");
    const devices = [r1, r2, r4];
    const interfaces = [port(r1, "Gi0/0/5"), port(r1, "Gi0/0/6"), port(r2, "Gi0/0/5"), port(r2, "Gi0/0/6"), port(r4, "Gi0/0/1")];
    const parallel = [
      session(r1, { local_interface: "Gi0/0/5", remote_id: "198.51.100.66", local_id: "198.51.100.65" }),
      session(r1, { local_interface: "Gi0/0/6", remote_id: "198.51.100.66", local_id: "198.51.100.65" }),
      session(r2, { local_interface: "Gi0/0/5", remote_id: "198.51.100.65", local_id: "198.51.100.66" }),
      session(r2, { local_interface: "Gi0/0/6", remote_id: "198.51.100.65", local_id: "198.51.100.66" }),
    ];
    expect(deriveLinks({ devices, interfaces, neighbors: [], routingPeers: parallel })).toEqual([]);
    const claimed = [
      session(r1, { local_interface: "Gi0/0/5", remote_id: "198.51.100.99", local_id: "198.51.100.65" }),
      session(r2, { local_interface: "Gi0/0/5", remote_id: "198.51.100.65", local_id: "198.51.100.99" }),
      session(r4, { local_interface: "Gi0/0/1", remote_id: "198.51.100.65", local_id: "198.51.100.99" }),
    ];
    expect(deriveLinks({ devices, interfaces, neighbors: [], routingPeers: claimed }).filter((link) => link.a.deviceId === r1.id)).toEqual([]);
  });

  it("draws a router no device holds at the edge, keyed by its router ID, and a BGP session over link-local addresses the same way", () => {
    const r1 = router("r1.example.com", "198.51.100.65");
    const devices = [r1];
    const interfaces = [port(r1, "Gi0/0/5"), port(r1, "Gi0/0/6"), port(r1, "Gi0/0/7")];
    const routingPeers = [
      session(r1, { local_interface: "Gi0/0/5", remote_address: "fe80::90", remote_id: "203.0.113.90", local_id: "198.51.100.65" }),
      session(r1, { local_interface: "Gi0/0/7", remote_address: "", remote_id: "203.0.113.90", local_id: "198.51.100.65", vrf: "GUEST" }),
      session(r1, { protocol: "bgp", local_interface: "Gi0/0/6", remote_address: "fe80::91", remote_id: "203.0.113.91", remote_as: 64591, state: "Established" }),
      // No router ID and no address: nothing to draw.
      session(r1, { local_interface: "Gi0/0/6", remote_address: "", remote_id: "" }),
      // No local interface: nothing to draw from.
      session(r1, { remote_address: "fe80::92", remote_id: "203.0.113.92" }),
    ];
    expect(lines(deriveLinks({ devices, interfaces, neighbors: [], routingPeers }), devices)).toEqual([
      "ospf r1 Gi0/0/5 -> [rid:203.0.113.90: OSPFv3 neighbor, router ID 203.0.113.90] fe80::90 (OSPFv3)",
      "ospf r1 Gi0/0/7 -> [rid:203.0.113.90%GUEST: OSPFv3 neighbor, router ID 203.0.113.90, VRF GUEST] 203.0.113.90 (OSPFv3)",
      "bgp r1 Gi0/0/6 -> [rid:203.0.113.91: BGP peer, AS 64591] fe80::91 (BGP AS 64591)",
    ]);
    expect([routingLabel({ protocol: "ospf", remote_address: "192.0.2.1", remote_as: null }), routingLabel({ protocol: "ospf", remote_address: "2001:db8::1", remote_as: null }), routingLabel({ protocol: "bgp", remote_address: "2001:db8::1", remote_as: 65001 })]).toEqual([
      "OSPF",
      "OSPFv3",
      "BGP AS 65001",
    ]);
  });

  it("links an IPv6 BGP session by the global address the far router holds", () => {
    const r2 = router("r2.example.com", "198.51.100.66");
    const r3 = router("r3.example.com", "2001:db8:66::a1");
    const devices = [r2, r3];
    const interfaces = [port(r2, "Gi0/0/4", "2001:db8:66::a0/127"), port(r3, "Ethernet1", "2001:db8:66::a1/127")];
    const routingPeers = [session(r2, { protocol: "bgp", remote_address: "2001:db8:66::a1", remote_id: "198.51.100.67", remote_as: 65003, state: "Established" })];
    expect(lines(deriveLinks({ devices, interfaces, neighbors: [], routingPeers }), devices)).toEqual(["bgp r2 Gi0/0/4 -> r3 Ethernet1 (BGP AS 65003)"]);
  });
});

// --- a scan, through the API ---------------------------------------------------------------

describe("IPv6 routing peers in a scan", () => {
  it("crawls an IPv6 BGP peer, not a link-local OSPFv3 one, and links all three routers", async () => {
    const r1 = syntheticDevice({
      sysName: "r1.example.com",
      sysObjectId: "1.3.6.1.4.1.9.1.1",
      sysDescr: IOS,
      community: COMMUNITY,
      interfaces: [
        { ifIndex: 1, name: "GigabitEthernet0/0/0", ip: "198.51.100.69", mask: "255.255.255.252" },
        { ifIndex: 7, name: "GigabitEthernet0/0/5" },
        { ifIndex: 9, name: "Loopback0", ip: "198.51.100.65", mask: "255.255.255.255" },
      ],
      ospf: [{ address: "198.51.100.70", routerId: "198.51.100.66" }],
      ospfv3: [{ ifIndex: 7, routerId: "198.51.100.67", address: "fe80::67" }],
      routerIds: { ospf: "198.51.100.65", ospfv3: "198.51.100.65" },
    });
    const r2 = syntheticDevice({
      sysName: "r2.example.com",
      sysObjectId: "1.3.6.1.4.1.9.1.1",
      sysDescr: IOS,
      community: COMMUNITY,
      interfaces: [
        { ifIndex: 1, name: "GigabitEthernet0/0/0", ip: "198.51.100.70", mask: "255.255.255.252" },
        { ifIndex: 5, name: "GigabitEthernet0/0/4", ipv6: "2001:db8:66::a0/127" },
        { ifIndex: 9, name: "Loopback0", ip: "198.51.100.66", mask: "255.255.255.255" },
      ],
      ospf: [{ address: "198.51.100.69", routerId: "198.51.100.65" }],
      vendorBgp: [{ mib: "cisco", remote: "2001:db8:66::a1", as: 65003, local: "2001:db8:66::a0", id: "198.51.100.67", localId: "198.51.100.66" }],
    });
    const r3 = syntheticDevice({
      sysName: "r3.example.com",
      sysObjectId: "1.3.6.1.4.1.30065.1.3011.7280.3740.32",
      sysDescr: EOS,
      community: COMMUNITY,
      interfaces: [
        { ifIndex: 1, name: "Ethernet1", ipv6: "2001:db8:66::a1/127" },
        { ifIndex: 2, name: "Ethernet2" },
        { ifIndex: 5000, name: "Loopback0", ip: "198.51.100.67", mask: "255.255.255.255" },
      ],
      vendorBgp: [{ mib: "arista", remote: "2001:db8:66::a0", as: 65002, local: "2001:db8:66::a1", id: "198.51.100.66", localId: "198.51.100.67" }],
      ospfv3: [{ ifIndex: 2, routerId: "198.51.100.65", address: "fe80::65" }],
      routerIds: { ospfv3: "198.51.100.67" },
    });
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "198.51.100.65": r1, "198.51.100.70": r2, "2001:db8:66::a1": r3, "2001:db8:66::a0": r2 }) });
    const admin = await adminAgent(test);
    const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
    const created = await admin
      .post("/api/networks")
      .send({ name: "WAN", targets: "198.51.100.65", snmpCredentialIds: [snmp.body.credential.id], snmpTimeoutMs: 250, crawlNeighbors: true, crawlScope: "198.51.100.64/26\n2001:db8:66::/64\nfe80::/10" });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const run = await admin.post(`/api/networks/${created.body.network.id}/scan`).send();
    await test.ctx.discovery.idle();
    const log = (await admin.get(`/api/scans/${run.body.run.id}`)).body.log as string;
    expect(log).toContain("following BGP peer 2001:db8:66::a1");
    expect(log).not.toContain("fe80::");

    const list = await admin.get("/api/devices");
    const ids = Object.fromEntries(list.body.items.map((item: { name: string; id: number }) => [item.name.split(".")[0], item.id]));
    expect(Object.keys(ids).sort()).toEqual(["r1", "r2", "r3"]);
    const r1Detail = (await admin.get(`/api/devices/${ids.r1}`)).body;
    const r3Detail = (await admin.get(`/api/devices/${ids.r3}`)).body;
    type Peer = { protocol: string; remoteAddress: string; remoteId: string; localId: string; localInterface: string; knownDeviceId: number | null };
    const peers = (detail: { routingPeers: Peer[] }) => detail.routingPeers.map((item) => [item.protocol, item.remoteAddress, item.remoteId, item.localId, item.localInterface, item.knownDeviceId]);
    expect(peers(r1Detail)).toEqual([
      ["ospf", "198.51.100.70", "198.51.100.66", "198.51.100.65", "GigabitEthernet0/0/0", ids.r2],
      ["ospf", "fe80::67", "198.51.100.67", "198.51.100.65", "GigabitEthernet0/0/5", ids.r3],
    ]);
    expect(peers(r3Detail)).toEqual([
      ["bgp", "2001:db8:66::a0", "198.51.100.66", "198.51.100.67", "Ethernet1", ids.r2],
      ["ospf", "fe80::65", "198.51.100.65", "198.51.100.67", "Ethernet2", ids.r1],
    ]);
    type Link = { kind: string; localInterface: string; remoteName: string; remoteInterface: string; label: string };
    const links = (detail: { links: Link[] }) => detail.links.map((link) => `${link.kind} ${link.localInterface} -> ${link.remoteName} ${link.remoteInterface} (${link.label})`);
    // The BGP link is derived from r2's session, so it carries r2's label: r3's AS.
    expect(links(r3Detail)).toEqual(["ospf Ethernet2 -> r1.example.com GigabitEthernet0/0/5 (OSPFv3)", "bgp Ethernet1 -> r2.example.com GigabitEthernet0/0/4 (BGP AS 65003)"]);
    expect(links(r1Detail)).toContain("ospf GigabitEthernet0/0/5 -> r3.example.com Ethernet2 (OSPFv3)");
    // r2 has no OSPF-MIB router ID: its OSPF session's local ID stays empty.
    expect(test.ctx.db.all("SELECT DISTINCT local_id FROM routing_peers ORDER BY local_id")).toEqual([{ local_id: "" }, { local_id: "198.51.100.65" }, { local_id: "198.51.100.66" }, { local_id: "198.51.100.67" }]);
  });
});
