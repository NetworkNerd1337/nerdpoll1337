// VLANs: the VLAN table and each switch port's VLANs from Q-BRIDGE-MIB, from
// Cisco's VTP and VLAN membership MIBs, and from each vendor's VLAN commands
// over SSH; what the API returns; and the fields NerdGram's network JSON takes.
// Synthetic devices only: documentation addresses and example.com names.
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildNetworkJson } from "../src/consumers/networkJson.js";
import { Database } from "../src/db/database.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { canonicalInterface } from "../src/devices/links.js";
import type { DeviceRow, InterfaceRow, NeighborRow, VlanRow } from "../src/devices/store.js";
import { collectInterfaces, collectVlans, type InterfaceSnapshot } from "../src/discovery/collect.js";
import type { SshRunner } from "../src/discovery/ssh.js";
import { applyPortVlans, PROFILES, pollCommands, snapshotFromSsh, VERSION_COMMANDS } from "../src/discovery/sshProfiles.js";
import { parseCiscoStyleVlans, parseDisplayVlan, parseJunosVlans, parseShowInterfacesTrunk, parseShowVlanBrief } from "../src/discovery/vlanText.js";
import { compressVlans, mergeVlans, parseVlanList, setBits, storedSwitchport } from "../src/discovery/vlans.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type FakeAgent, type TestApp, sshPortProbe } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const COMMUNITY = "placeholder-community";
const EOS = "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8";
const IOSXE = "Cisco IOS Software, Catalyst L3 Switch Software (CAT9K_IOSXE), IOS-XE Software, Version 17.9.4a";
const switchports = (interfaces: InterfaceSnapshot[]) => Object.fromEntries(interfaces.filter((item) => item.switchport).map((item) => [item.name, item.switchport]));

describe("migration 9", () => {
  it("adds the VLAN table and switch port columns and keeps every interface already stored", () => {
    const dir = mkdtempSync(joinPath(tmpdir(), "nerdpoll-migrate-"));
    try {
      const file = joinPath(dir, "nerdpoll.db");
      const old = new DatabaseSync(file);
      old.exec("CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
      for (const migration of MIGRATIONS.filter((item) => item.id <= 8)) {
        old.exec(migration.sql);
        old.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?)").run(migration.id, migration.name, "2026-01-01T00:00:00.000Z");
      }
      old.prepare("INSERT INTO devices (management_ip, first_seen_at, last_seen_at, last_polled_at) VALUES ('192.0.2.1', 'now', 'now', 'now')").run();
      old.prepare("INSERT INTO interfaces (device_id, if_index, name) VALUES (1, 1, 'Ethernet1')").run();
      old.close();
      const db = new Database(file);
      expect(db.all("SELECT name, switchport_mode, access_vlan, native_vlan, trunk_vlans FROM interfaces")).toEqual([
        { name: "Ethernet1", switchport_mode: "", access_vlan: null, native_vlan: null, trunk_vlans: null },
      ]);
      db.run("INSERT INTO vlans (device_id, vlan_id, name) VALUES (1, 10, 'USERS')");
      expect(() => db.run("INSERT INTO vlans (device_id, vlan_id, name) VALUES (1, 4095, 'x')")).toThrow();
      expect(() => db.run("UPDATE interfaces SET switchport_mode = 'hybrid'")).toThrow();
      db.run("DELETE FROM devices");
      expect(db.all("SELECT * FROM vlans")).toEqual([]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("VLAN lists", () => {
  it("reads and writes VLAN lists the way switches and NerdGram print them", () => {
    expect(parseVlanList("10,20,30-32 40")).toEqual([10, 20, 30, 31, 32, 40]);
    expect(parseVlanList("1-4094")).toBeNull();
    expect(parseVlanList("All")).toBeNull();
    expect(parseVlanList("none")).toEqual([]);
    expect(parseVlanList("10-x")).toBeUndefined();
    expect(parseVlanList("0-2,4094-4095")).toEqual([1, 2, 4094]);
    expect(compressVlans([40, 10, 20, 31, 30, 32, 10, 0, 4095])).toBe("10,20,30-32,40");
    expect(setBits(Buffer.from([0b1010_0000, 0b0000_0001]), 1)).toEqual([1, 3, 16]);
    expect(setBits(Buffer.from([0b0100_0000]), 1024)).toEqual([1025]);
    expect(mergeVlans([{ id: 10, name: "" }, { id: 10, name: "USERS" }, { id: 10, name: "OTHER" }, { id: 1003, name: "token-ring-default" }, { id: 0, name: "x" }])).toEqual([{ id: 10, name: "USERS" }]);
    expect(storedSwitchport({ switchport_mode: "trunk", access_vlan: null, native_vlan: 99, trunk_vlans: "10,20-21" })).toEqual({ mode: "trunk", accessVlan: null, nativeVlan: 99, trunkVlans: [10, 20, 21] });
    expect(storedSwitchport({ switchport_mode: "trunk", access_vlan: null, native_vlan: null, trunk_vlans: null })).toEqual({ mode: "trunk", accessVlan: null, nativeVlan: null, trunkVlans: null });
    expect(storedSwitchport({ switchport_mode: "access", access_vlan: 10, native_vlan: null, trunk_vlans: null })).toEqual({ mode: "access", accessVlan: 10, nativeVlan: null, trunkVlans: null });
    expect(storedSwitchport({ switchport_mode: "", access_vlan: null, native_vlan: null, trunk_vlans: null })).toBeNull();
  });
});

// --- over SNMP ---------------------------------------------------------------------------

describe("VLANs over SNMP", () => {
  const client = (agent: FakeAgent) =>
    fakeSnmpFactory({ "192.0.2.41": agent })("192.0.2.41", { id: 1, name: "lab", kind: "snmp_v2c", community: COMMUNITY }, { port: 161, timeoutMs: 250, retries: 0 });

  it("reads VLAN names and access and trunk ports from Q-BRIDGE-MIB, through BRIDGE-MIB's port numbers", async () => {
    const agent = syntheticDevice({
      sysName: "sw41.example.com",
      sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48",
      sysDescr: EOS,
      community: COMMUNITY,
      interfaces: [
        { ifIndex: 1, name: "Ethernet1" },
        { ifIndex: 3, name: "Ethernet3" },
        { ifIndex: 4, name: "Ethernet4" },
        { ifIndex: 1002000, name: "Port-Channel2000", type: 161 },
        { ifIndex: 999001, name: "Management1", ip: "192.0.2.41" },
      ],
      vlans: {
        list: [
          { id: 1, name: "default" },
          { id: 10, name: "USERS" },
          { id: 20, name: "VOICE" },
        ],
        ports: [
          { ifIndex: 3, access: 10 },
          { ifIndex: 1002000, trunk: [10, 20], native: 1 },
          // Every VLAN the switch has, and an untagged VLAN with no name.
          { ifIndex: 1, native: 99 },
          // Tagged only: a trunk with no native VLAN.
          { ifIndex: 4, trunk: [20] },
        ],
      },
    });
    const snmp = client(agent);
    const interfaces = await collectInterfaces(snmp);
    const vlans = await collectVlans(snmp, interfaces);
    expect(vlans).toEqual([
      { id: 1, name: "default" },
      { id: 10, name: "USERS" },
      { id: 20, name: "VOICE" },
      { id: 99, name: "" },
    ]);
    expect(switchports(interfaces)).toEqual({
      Ethernet1: { mode: "trunk", accessVlan: null, nativeVlan: 99, trunkVlans: [1, 10, 20, 99] },
      Ethernet3: { mode: "access", accessVlan: 10, nativeVlan: null, trunkVlans: null },
      Ethernet4: { mode: "trunk", accessVlan: null, nativeVlan: null, trunkVlans: [20] },
      "Port-Channel2000": { mode: "trunk", accessVlan: null, nativeVlan: 1, trunkVlans: [1, 10, 20] },
    });
  });

  it("falls back to CISCO-VTP-MIB and CISCO-VLAN-MEMBERSHIP-MIB, and leaves out Cisco's FDDI and Token Ring VLANs", async () => {
    const agent = syntheticDevice({
      sysName: "access41.example.com",
      sysObjectId: "1.3.6.1.4.1.9.1.2588",
      sysDescr: IOSXE,
      community: COMMUNITY,
      interfaces: [
        { ifIndex: 1, name: "GigabitEthernet1/1/1" },
        { ifIndex: 2, name: "GigabitEthernet1/1/2" },
        { ifIndex: 5, name: "GigabitEthernet1/0/5" },
        { ifIndex: 100, name: "Vlan100", ip: "192.0.2.41" },
      ],
      vlans: {
        mib: "cisco",
        list: [
          { id: 1, name: "default" },
          { id: 100, name: "USERS" },
          { id: 1002, name: "fddi-default" },
        ],
        ports: [
          { ifIndex: 1 },
          { ifIndex: 2, trunk: [100, 1500, 3000, 4094], native: 99 },
          { ifIndex: 5, access: 100 },
        ],
      },
    });
    const snmp = client(agent);
    const interfaces = await collectInterfaces(snmp);
    expect(await collectVlans(snmp, interfaces)).toEqual([
      { id: 1, name: "default" },
      { id: 100, name: "USERS" },
    ]);
    expect(switchports(interfaces)).toEqual({
      "GigabitEthernet1/1/1": { mode: "trunk", accessVlan: null, nativeVlan: 1, trunkVlans: null },
      "GigabitEthernet1/1/2": { mode: "trunk", accessVlan: null, nativeVlan: 99, trunkVlans: [100, 1500, 3000, 4094] },
      "GigabitEthernet1/0/5": { mode: "access", accessVlan: 100, nativeVlan: null, trunkVlans: null },
    });
  });

  it("reads no VLANs from a router that has none", async () => {
    const snmp = client(syntheticDevice({ sysName: "rtr41.example.com", sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software", community: COMMUNITY, interfaces: [{ ifIndex: 1, name: "GigabitEthernet0/0/0", ip: "192.0.2.41" }] }));
    const interfaces = await collectInterfaces(snmp);
    expect(await collectVlans(snmp, interfaces)).toEqual([]);
    expect(switchports(interfaces)).toEqual({});
  });
});

// --- over SSH ----------------------------------------------------------------------------

const IOS_BRIEF = [
  "",
  "VLAN Name                             Status    Ports",
  "---- -------------------------------- --------- -------------------------------",
  "1    default                          active    Gi1/0/2, Gi1/0/3",
  "10   USERS                            active    Gi1/0/5, Gi1/0/6, Gi1/0/7, Gi1/0/8",
  "                                                Gi1/0/9",
  "20   VOICE                            active    ",
  "1002 fddi-default                     act/unsup ",
  "1003 token-ring-default               act/unsup ",
].join("\n");
const IOS_TRUNK = [
  "",
  "Port        Mode             Encapsulation  Status        Native vlan",
  "Gi1/0/1     on               802.1q         trunking      99",
  "Po1         on               802.1q         trunking      1",
  "",
  "Port        Vlans allowed on trunk",
  "Gi1/0/1     10,20,30-32,40,50,60,70,80,90,100,110,120,130,140,150,160,170,180,190,200",
  "            270,280",
  "Po1         1-4094",
  "",
  "Port        Vlans allowed and active in management domain",
  "Gi1/0/1     10,20",
  "Po1         1,10,20",
  "",
  "Port        Vlans in spanning tree forwarding state and not pruned",
  "Gi1/0/1     10,20",
  "Po1         1,10,20",
].join("\n");

describe("VLANs over SSH", () => {
  it("parses IOS show vlan brief and show interfaces trunk", () => {
    const brief = parseShowVlanBrief(IOS_BRIEF);
    expect(brief.vlans).toEqual([
      { id: 1, name: "default" },
      { id: 10, name: "USERS" },
      { id: 20, name: "VOICE" },
    ]);
    expect(Object.fromEntries(brief.members)).toEqual({ "Gi1/0/2": [1], "Gi1/0/3": [1], "Gi1/0/5": [10], "Gi1/0/6": [10], "Gi1/0/7": [10], "Gi1/0/8": [10], "Gi1/0/9": [10] });
    expect(parseShowInterfacesTrunk(IOS_TRUNK)).toEqual([
      { interface: "Gi1/0/1", mode: "trunk", accessVlan: null, nativeVlan: 99, trunkVlans: [10, 20, 30, 31, 32, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 270, 280] },
      { interface: "Po1", mode: "trunk", accessVlan: null, nativeVlan: 1, trunkVlans: null },
    ]);
  });

  it("parses NX-OS show interface trunk, skipping its two-line header and the err-disabled section", () => {
    const text = [
      "",
      "--------------------------------------------------------------------------------",
      "Port          Native  Status        Port",
      "              Vlan                  Channel",
      "--------------------------------------------------------------------------------",
      "Eth1/1        1       trnk-bndl     Po10",
      "Po10          1       trunking      --",
      "Eth1/9        30      trunking      --",
      "",
      "--------------------------------------------------------------------------------",
      "Port          Vlans Allowed on Trunk",
      "--------------------------------------------------------------------------------",
      "Eth1/1        1-4094",
      "Po10          10,20",
      "Eth1/9        none",
      "",
      "--------------------------------------------------------------------------------",
      "Port          Vlans Err-disabled on Trunk",
      "--------------------------------------------------------------------------------",
      "Eth1/1        none",
    ].join("\n");
    expect(parseShowInterfacesTrunk(text)).toEqual([
      { interface: "Eth1/1", mode: "trunk", accessVlan: null, nativeVlan: 1, trunkVlans: null },
      { interface: "Po10", mode: "trunk", accessVlan: null, nativeVlan: 1, trunkVlans: [10, 20] },
      { interface: "Eth1/9", mode: "trunk", accessVlan: null, nativeVlan: 30, trunkVlans: [] },
    ]);
  });

  it("parses EOS, where show vlan brief also lists trunks, MLAG peer ports, and the CPU", () => {
    const brief = [
      "VLAN  Name                             Status    Ports",
      "----- -------------------------------- --------- -------------------------------",
      "1     default                          active    Et1, Po2000",
      "10    USERS                            active    Et1, Et3, Po2000, PEt3",
      "20    VOICE                            active    Et1, Po2000, Cpu",
      "30    LAB                              active    Et7",
      "40    LAB2                             active    Et7",
    ].join("\n");
    const trunk = [
      "Port       Mode         Status       Native vlan",
      "Et1        trunk        trunking     1",
      "Po2000     trunk        trunking     99",
      "",
      "Port       Vlans allowed",
      "Et1        All",
      "Po2000     10,20",
      "",
      "Port       Vlans allowed and active in mgmt domain",
      "Et1        1,10,20",
      "Po2000     10,20",
    ].join("\n");
    const reading = parseCiscoStyleVlans(brief, trunk);
    expect(reading.vlans.map((vlan) => vlan.id)).toEqual([1, 10, 20, 30, 40]);
    expect(reading.ports).toEqual([
      { interface: "Et1", mode: "trunk", accessVlan: null, nativeVlan: 1, trunkVlans: null },
      { interface: "Po2000", mode: "trunk", accessVlan: null, nativeVlan: 99, trunkVlans: [10, 20] },
      { interface: "Et3", mode: "access", accessVlan: 10, nativeVlan: null, trunkVlans: null },
      // In two VLANs and not in the trunk output: a trunk carrying both, with no native VLAN known.
      { interface: "Et7", mode: "trunk", accessVlan: null, nativeVlan: null, trunkVlans: [30, 40] },
    ]);
  });

  it("parses Junos show vlans extensive, in the ELS and the older form", () => {
    const els = [
      "",
      "Routing instance: default-switch",
      "  VLAN Name: USERS                          State: Active",
      "  Tag: 10",
      "  Internal index: 5, Generation Index: 5, Origin: Static",
      "  Layer 3 interface: irb.10",
      "  Interfaces:",
      "    ge-0/0/1.0*,untagged,access",
      "    ge-0/0/47.0*,tagged,trunk",
      "  Number of interfaces: Tagged 1    , Untagged 1",
      "",
      "Routing instance: default-switch",
      "  VLAN Name: VOICE                          State: Active",
      "  Tag: 20",
      "  Interfaces:",
      "    ge-0/0/47.0*,tagged,trunk",
      "    ge-0/0/2.0,untagged,access",
      "",
      "Routing instance: default-switch",
      "  VLAN Name: default                        State: Active",
      "  Tag: 1",
      "  Interfaces:",
      "    ge-0/0/47.0*,untagged,trunk",
    ].join("\n");
    expect(parseJunosVlans(els)).toEqual({
      vlans: [
        { id: 1, name: "default" },
        { id: 10, name: "USERS" },
        { id: 20, name: "VOICE" },
      ],
      ports: [
        { interface: "ge-0/0/1", mode: "access", accessVlan: 10, nativeVlan: null, trunkVlans: null },
        { interface: "ge-0/0/47", mode: "trunk", accessVlan: null, nativeVlan: 1, trunkVlans: [1, 10, 20] },
        { interface: "ge-0/0/2", mode: "access", accessVlan: 20, nativeVlan: null, trunkVlans: null },
      ],
    });
    const older = [
      "VLAN: USERS, Created at: Thu Jan  1 00:00:00 2026",
      "802.1Q Tag: 10, Internal index: 2, Admin State: Enabled, Origin: Static",
      "Number of interfaces: Tagged 1 (Active = 1), Untagged  1 (Active = 1)",
      "      ge-0/0/3.0*, untagged, access",
      "      ge-0/0/46.0*, tagged, trunk",
    ].join("\n");
    expect(parseJunosVlans(older)).toEqual({
      vlans: [{ id: 10, name: "USERS" }],
      ports: [
        { interface: "ge-0/0/3", mode: "access", accessVlan: 10, nativeVlan: null, trunkVlans: null },
        { interface: "ge-0/0/46", mode: "trunk", accessVlan: null, nativeVlan: null, trunkVlans: [10] },
      ],
    });
  });

  it("parses VRP display vlan: UT and TG ports, then each VLAN's description as its name", () => {
    const text = [
      "The total number of vlans is : 3",
      "--------------------------------------------------------------------------------",
      "U: Up;         D: Down;         TG: Tagged;         UT: Untagged;",
      "MP: Vlan-mapping;               ST: Vlan-stacking;",
      "#: ProtocolTransparent-vlan;    *: Management-vlan;",
      "--------------------------------------------------------------------------------",
      "",
      "VID  Type    Ports",
      "--------------------------------------------------------------------------------",
      "1    common  UT:GE0/0/1(U)     GE0/0/2(D)",
      "             TG:GE0/0/24(U)",
      "10   common  UT:GE0/0/3(U)",
      "             TG:GE0/0/24(U)",
      "20   common  TG:GE0/0/24(U)",
      "",
      "VID  Status  Property      MAC-LRN Statistics Description",
      "--------------------------------------------------------------------------------",
      "1    enable  default       enable  disable    VLAN 0001",
      "10   enable  default       enable  disable    USERS",
      "20   enable  default       enable  disable    VOICE",
    ].join("\n");
    expect(parseDisplayVlan(text)).toEqual({
      vlans: [
        { id: 1, name: "VLAN 0001" },
        { id: 10, name: "USERS" },
        { id: 20, name: "VOICE" },
      ],
      ports: [
        { interface: "GE0/0/1", mode: "access", accessVlan: 1, nativeVlan: null, trunkVlans: null },
        { interface: "GE0/0/2", mode: "access", accessVlan: 1, nativeVlan: null, trunkVlans: null },
        { interface: "GE0/0/3", mode: "access", accessVlan: 10, nativeVlan: null, trunkVlans: null },
        { interface: "GE0/0/24", mode: "trunk", accessVlan: null, nativeVlan: null, trunkVlans: [1, 10, 20] },
      ],
    });
    expect(canonicalInterface("GE0/0/24")).toBe(canonicalInterface("GigabitEthernet0/0/24"));
    expect(canonicalInterface("XGE0/0/1")).toBe(canonicalInterface("XGigabitEthernet0/0/1"));
    expect(canonicalInterface("ge-0/0/1")).toBe("ge-0/0/1");
  });

  it("asks each command set for its VLAN commands, and none on the generic set", () => {
    expect(PROFILES.ios.vlans?.commands).toEqual(["show vlan brief", "show interfaces trunk"]);
    expect(PROFILES.nxos.vlans?.commands).toEqual(["show vlan brief", "show interface trunk"]);
    expect(PROFILES.eos.vlans?.commands).toEqual(["show vlan brief", "show interfaces trunk"]);
    expect(PROFILES.junos.vlans?.commands).toEqual(["show vlans extensive"]);
    expect(PROFILES.vrp.vlans?.commands).toEqual(["display vlan"]);
    expect(PROFILES.comware.vlans?.commands).toEqual(["display vlan brief", "display interface brief", "display port trunk", "display port hybrid"]);
    expect(PROFILES.generic.vlans).toBeNull();
    expect(pollCommands(PROFILES.junos, { arp: false })).toContain("show vlans extensive");
  });

  it("puts the VLANs on the ports an SSH poll lists, and adds a VLAN port the interface command did not list", () => {
    const { snapshot } = snapshotFromSsh("198.51.100.44", PROFILES.vrp, "Huawei Versatile Routing Platform Software\nVRP (R) software, Version 8.180\nHUAWEI S5735", {
      "display ip interface brief": [
        "Interface                         IP Address/Mask      Physical   Protocol",
        "GigabitEthernet0/0/24             unassigned           up         up",
        "Vlanif10                          198.51.100.44/28     up         up",
      ].join("\n"),
      "display vlan": [
        "VID  Type    Ports",
        "--------------------------------------------------------------------------------",
        "10   common  UT:GE0/0/3(U)",
        "             TG:GE0/0/24(U)",
        "",
        "VID  Status  Property      MAC-LRN Statistics Description",
        "--------------------------------------------------------------------------------",
        "10   enable  default       enable  disable    USERS",
      ].join("\n"),
    });
    expect(snapshot.vlans).toEqual([{ id: 10, name: "USERS" }]);
    // VRP's brief output lists only addressed interfaces: both switch ports are added.
    expect(snapshot.interfaces.map((item) => item.name)).toEqual(["Vlanif10", "GE0/0/3", "GE0/0/24"]);
    expect(switchports(snapshot.interfaces)).toEqual({
      "GE0/0/24": { mode: "trunk", accessVlan: null, nativeVlan: null, trunkVlans: [10] },
      "GE0/0/3": { mode: "access", accessVlan: 10, nativeVlan: null, trunkVlans: null },
    });
    // A port the interface command did list keeps its own name: GE0/0/24 is GigabitEthernet0/0/24.
    const listed: InterfaceSnapshot[] = [{ ifIndex: 1, name: "GigabitEthernet0/0/24", descr: "", alias: "", type: null, mtu: null, speedMbps: null, mac: "", adminStatus: "up", operStatus: "up", ipv4: [], ipv6: [] }];
    applyPortVlans(listed, [{ interface: "GE0/0/24", mode: "trunk", accessVlan: null, nativeVlan: 1, trunkVlans: [10] }]);
    expect(switchports(listed)).toEqual({ "GigabitEthernet0/0/24": { mode: "trunk", accessVlan: null, nativeVlan: 1, trunkVlans: [10] } });
  });
});

// --- NerdGram ----------------------------------------------------------------------------

let nextId = 1;
function device(name: string): DeviceRow {
  return { id: nextId++, sys_name: `${name}.example.com`, management_ip: "", cloud_resource_id: "", platform: "", model: "", role: "", site: "" } as DeviceRow;
}
function port(owner: DeviceRow, name: string, switchport: Partial<Pick<InterfaceRow, "switchport_mode" | "access_vlan" | "native_vlan" | "trunk_vlans">> = {}): InterfaceRow {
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
    ipv4: "[]",
    ipv6: "[]",
    vrf: "",
    member_of: "",
    switchport_mode: "",
    access_vlan: null,
    native_vlan: null,
    trunk_vlans: null,
    ...switchport,
  };
}
function lldp(owner: DeviceRow, local: string, remote: DeviceRow, remoteInterface: string): NeighborRow {
  return { id: nextId++, device_id: owner.id, protocol: "lldp", source: "snmp", local_interface: local, remote_name: remote.sys_name, remote_interface: remoteInterface, remote_platform: "", remote_ip: "", remote_chassis_id: "", remote_capabilities: "", remote_ip_source: "" } as NeighborRow;
}
const vlan = (owner: DeviceRow, id: number, name: string): VlanRow => ({ id: nextId++, device_id: owner.id, vlan_id: id, name });

describe("VLANs in NerdGram's network JSON", () => {
  it("sends each linked port's switchport fields and one VLAN list, so NerdGram writes the VLAN line itself", () => {
    const dist = device("dist51");
    const access = device("access51");
    const devices = [dist, access];
    const interfaces = [
      port(dist, "Ethernet1", { switchport_mode: "trunk", native_vlan: 1, trunk_vlans: "10,20" }),
      port(dist, "Ethernet2", { switchport_mode: "trunk", native_vlan: null, trunk_vlans: null }),
      // A switch port with no link and no address: not sent, as before.
      port(dist, "Ethernet9", { switchport_mode: "access", access_vlan: 10 }),
      port(access, "GigabitEthernet1/1/1", { switchport_mode: "trunk", native_vlan: 1, trunk_vlans: "10,20,30" }),
      port(access, "GigabitEthernet1/0/5", { switchport_mode: "access", access_vlan: 10 }),
      port(access, "GigabitEthernet1/0/6"),
    ];
    const edge = device("phone51");
    const neighbors = [
      lldp(dist, "Ethernet1", access, "GigabitEthernet1/1/1"),
      lldp(dist, "Ethernet2", edge, "eth0"),
      lldp(access, "GigabitEthernet1/0/5", edge, "eth1"),
      lldp(access, "GigabitEthernet1/0/6", edge, "eth2"),
    ];
    const json = buildNetworkJson({
      devices,
      interfaces,
      neighbors,
      vlans: [vlan(dist, 1, "default"), vlan(dist, 10, ""), vlan(dist, 20, "VOICE"), vlan(access, 10, "USERS"), vlan(access, 20, "PHONES"), vlan(access, 30, "")],
    });
    const fields = Object.fromEntries(
      json.interfaces.map((item) => [`${item.device} ${item.name}`, { switchportMode: item.switchportMode, accessVlan: item.accessVlan, trunkVlans: item.trunkVlans, nativeVlan: item.nativeVlan }]),
    );
    expect(fields).toEqual({
      "dist51 Ethernet1": { switchportMode: "trunk", accessVlan: undefined, trunkVlans: [10, 20], nativeVlan: 1 },
      "dist51 Ethernet2": { switchportMode: "trunk", accessVlan: undefined, trunkVlans: undefined, nativeVlan: undefined },
      "access51 GigabitEthernet1/1/1": { switchportMode: "trunk", accessVlan: undefined, trunkVlans: [10, 20, 30], nativeVlan: 1 },
      "access51 GigabitEthernet1/0/5": { switchportMode: "access", accessVlan: 10, trunkVlans: undefined, nativeVlan: undefined },
      "access51 GigabitEthernet1/0/6": { switchportMode: undefined, accessVlan: undefined, trunkVlans: undefined, nativeVlan: undefined },
    });
    expect(json.interfaces.find((item) => item.name === "GigabitEthernet1/0/6")).not.toHaveProperty("switchportMode");
    // Each id once; a name another switch gives the same id comes second and is not used.
    expect(json.vlans).toEqual([{ id: 1, name: "default" }, { id: 10, name: "USERS" }, { id: 20, name: "VOICE" }, { id: 30 }]);
    expect(Object.keys(json)).toEqual(["schemaVersion", "format", "devices", "interfaces", "links", "vlans"]);
    expect(Object.keys(buildNetworkJson({ devices, interfaces: [], neighbors: [] }))).not.toContain("vlans");
  });
});

// --- through a scan -----------------------------------------------------------------------

describe("VLANs through a scan", () => {
  it("stores VLANs and switch ports from SNMP and SSH, returns them from the API, and sends them to NerdGram", async () => {
    const dist = syntheticDevice({
      sysName: "dist61.example.com",
      sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48",
      sysDescr: EOS,
      community: COMMUNITY,
      interfaces: [
        { ifIndex: 47, name: "Ethernet47" },
        { ifIndex: 5, name: "Ethernet5" },
        { ifIndex: 999001, name: "Management1", ip: "192.0.2.61" },
      ],
      lldp: [{ localPort: 47, remoteName: "access62.example.com", remotePort: "ge-0/0/47", remoteIp: "192.0.2.62" }],
      vlans: {
        list: [
          { id: 10, name: "USERS" },
          { id: 20, name: "VOICE" },
        ],
        ports: [
          { ifIndex: 47, trunk: [10, 20], native: 1 },
          { ifIndex: 5, access: 20 },
        ],
      },
    });
    const sshRunner: SshRunner = {
      async run(host, _port, _credential, commands) {
        if (host !== "192.0.2.62") throw Object.assign(new Error(`connect ECONNREFUSED ${host}:22`), { code: "ECONNREFUSED" });
        const outputs: Record<string, string> = {
          [VERSION_COMMANDS.show]: "Hostname: access62\nModel: ex4300-48p\nJunos: 22.4R2-S2",
          "show interfaces terse": [
            "Interface               Admin Link Proto    Local                 Remote",
            "ge-0/0/1                up    up",
            "ge-0/0/1.0              up    up   eth-switch",
            "ge-0/0/47               up    up",
            "ge-0/0/47.0             up    up   eth-switch",
            "irb                     up    up",
            "irb.0                   up    up   inet     192.0.2.62/24",
          ].join("\n"),
          "show lldp neighbors": "Local Interface    Parent Interface    Chassis Id          Port info          System Name\nge-0/0/47          -                   02:00:00:00:61:01   Ethernet47         dist61.example.com\n",
          "show vlans extensive": [
            "Routing instance: default-switch",
            "  VLAN Name: USERS                          State: Active",
            "  Tag: 10",
            "  Interfaces:",
            "    ge-0/0/1.0*,untagged,access",
            "    ge-0/0/47.0*,tagged,trunk",
            "Routing instance: default-switch",
            "  VLAN Name: PHONES                         State: Active",
            "  Tag: 20",
            "  Interfaces:",
            "    ge-0/0/47.0*,tagged,trunk",
          ].join("\n"),
        };
        return { hostKey: "SHA256:placeholder-access62", outputs: Object.fromEntries(commands.map((command) => [command, outputs[command] ?? "% Invalid input detected at '^' marker."])) };
      },
    };
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.61": dist }), sshRunner, tcpProbe: sshPortProbe });
    const admin = await adminAgent(test);
    const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
    const ssh = await admin.post("/api/credentials").send({ kind: "ssh", name: "Lab SSH", username: "netops", secrets: { secret: "placeholder-ssh-pass" } });
    const created = await admin
      .post("/api/networks")
      .send({ name: "Campus", targets: "192.0.2.61-62", snmpCredentialIds: [snmp.body.credential.id], sshCredentialIds: [ssh.body.credential.id], sshDiscovery: true, snmpTimeoutMs: 250 });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    await admin.post(`/api/networks/${created.body.network.id}/scan`).send();
    await test.ctx.discovery.idle();

    const list = await admin.get("/api/devices");
    const ids = Object.fromEntries(list.body.items.map((item: { name: string; id: number }) => [item.name.split(".")[0], item.id]));
    const distDetail = (await admin.get(`/api/devices/${ids.dist61}`)).body;
    const accessDetail = (await admin.get(`/api/devices/${ids.access62}`)).body;
    expect(distDetail.vlans).toEqual([
      { id: 1, name: "" },
      { id: 10, name: "USERS" },
      { id: 20, name: "VOICE" },
    ]);
    expect(accessDetail.vlans).toEqual([
      { id: 10, name: "USERS" },
      { id: 20, name: "PHONES" },
    ]);
    const byName = (detail: { interfaces: { name: string; switchport: unknown }[] }) => Object.fromEntries(detail.interfaces.map((item) => [item.name, item.switchport]));
    expect(byName(distDetail)).toEqual({
      Ethernet5: { mode: "access", accessVlan: 20, nativeVlan: null, trunkVlans: null },
      Ethernet47: { mode: "trunk", accessVlan: null, nativeVlan: 1, trunkVlans: [1, 10, 20] },
      Management1: null,
    });
    expect(byName(accessDetail)).toEqual({
      "ge-0/0/1": { mode: "access", accessVlan: 10, nativeVlan: null, trunkVlans: null },
      "ge-0/0/47": { mode: "trunk", accessVlan: null, nativeVlan: null, trunkVlans: [10, 20] },
      irb: null,
    });
    expect(test.ctx.db.all("SELECT name, switchport_mode, access_vlan, native_vlan, trunk_vlans FROM interfaces WHERE switchport_mode <> '' ORDER BY name")).toEqual([
      { name: "Ethernet47", switchport_mode: "trunk", access_vlan: null, native_vlan: 1, trunk_vlans: "1,10,20" },
      { name: "Ethernet5", switchport_mode: "access", access_vlan: 20, native_vlan: null, trunk_vlans: null },
      { name: "ge-0/0/1", switchport_mode: "access", access_vlan: 10, native_vlan: null, trunk_vlans: null },
      { name: "ge-0/0/47", switchport_mode: "trunk", access_vlan: null, native_vlan: null, trunk_vlans: "10,20" },
    ]);

    const json = buildNetworkJson(test.ctx.devices.forNetwork(created.body.network.id));
    expect(json.links.map((link) => `${link.a.device} ${link.a.interface} - ${link.b.device} ${link.b.interface}`)).toEqual(["access62 ge-0/0/47 - dist61 Ethernet47"]);
    expect(json.interfaces.filter((item) => item.switchportMode).map((item) => [item.device, item.name, item.switchportMode, item.trunkVlans, item.nativeVlan])).toEqual([
      ["access62", "ge-0/0/47", "trunk", [10, 20], undefined],
      ["dist61", "Ethernet47", "trunk", [1, 10, 20], 1],
    ]);
    // access62 sorts before dist61: its name for VLAN 20 is the one sent.
    expect(json.vlans).toEqual([{ id: 1 }, { id: 10, name: "USERS" }, { id: 20, name: "PHONES" }]);

    // A second scan replaces the VLANs; a device that is deleted takes its VLANs with it.
    await admin.delete(`/api/devices/${ids.access62}`).send();
    expect(test.ctx.db.all("SELECT vlan_id FROM vlans ORDER BY vlan_id")).toEqual([{ vlan_id: 1 }, { vlan_id: 10 }, { vlan_id: 20 }]);
  });
});
