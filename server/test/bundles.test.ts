// Port-channels (LAGs): bundle membership from IEEE8023-LAG-MIB, IF-MIB
// ifStackTable, and each vendor's bundle command over SSH, and one link per
// bundle instead of one per member port. Synthetic devices only: documentation
// addresses and example.com names.
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildNetworkJson } from "../src/consumers/networkJson.js";
import { Database } from "../src/db/database.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { deriveLinks } from "../src/devices/links.js";
import type { DeviceRow, InterfaceRow, NeighborRow } from "../src/devices/store.js";
import { parseEosPortChannel, parseEtherchannelSummary, parseEthTrunk, parseJunosLacp, parseJunosTerse } from "../src/discovery/cli.js";
import { collectInterfaces, isAggregate } from "../src/discovery/collect.js";
import type { SshRunner } from "../src/discovery/ssh.js";
import { pollCommands, PROFILES, READ_ONLY, snapshotFromSsh, VERSION_COMMANDS } from "../src/discovery/sshProfiles.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type FakeAgent, type TestApp, sshPortProbe } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const COMMUNITY = "placeholder-community";

describe("migration 7", () => {
  it("adds port-channel membership to interfaces and keeps every interface already stored", () => {
    const dir = mkdtempSync(joinPath(tmpdir(), "nerdpoll-migrate-"));
    try {
      const file = joinPath(dir, "nerdpoll.db");
      const old = new DatabaseSync(file);
      old.exec("CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
      for (const migration of MIGRATIONS.filter((item) => item.id <= 6)) {
        old.exec(migration.sql);
        old.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?)").run(migration.id, migration.name, "2026-01-01T00:00:00.000Z");
      }
      old.prepare("INSERT INTO devices (management_ip, first_seen_at, last_seen_at, last_polled_at) VALUES ('192.0.2.1', 'now', 'now', 'now')").run();
      old.prepare("INSERT INTO interfaces (device_id, if_index, name) VALUES (1, 47, 'Ethernet47')").run();
      old.close();
      const db = new Database(file);
      expect(db.all("SELECT if_index, name, member_of FROM interfaces")).toEqual([{ if_index: 47, name: "Ethernet47", member_of: "" }]);
      db.run("UPDATE interfaces SET member_of = 'Port-Channel2000'");
      expect(db.get("SELECT member_of FROM interfaces")).toEqual({ member_of: "Port-Channel2000" });
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- membership over SNMP -------------------------------------------------------------

describe("bundle membership over SNMP", () => {
  const read = async (agent: FakeAgent) => {
    const client = fakeSnmpFactory({ "192.0.2.31": agent })("192.0.2.31", { id: 1, name: "lab", kind: "snmp_v2c", community: COMMUNITY }, { port: 161, timeoutMs: 250, retries: 0 });
    return Object.fromEntries((await collectInterfaces(client)).map((item) => [item.name, item.memberOf ?? ""]));
  };
  const base = {
    sysName: "sw31.example.com",
    sysObjectId: "1.3.6.1.4.1.9.1.2588",
    sysDescr: "Cisco IOS Software, Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.9.4a",
    community: COMMUNITY,
  };

  it("reads members from IEEE8023-LAG-MIB's attached aggregator", async () => {
    const agent = syntheticDevice({
      ...base,
      interfaces: [
        { ifIndex: 1, name: "GigabitEthernet1/0/1" },
        { ifIndex: 2, name: "GigabitEthernet1/0/2" },
        { ifIndex: 3, name: "GigabitEthernet1/0/3" },
        // A name NerdPoll would not take for a bundle: the MIB alone says it is one.
        { ifIndex: 100, name: "Uplink-Bundle", type: 161 },
      ],
      bundles: [{ ifIndex: 100, members: [1, 2], via: "lag" }],
    });
    expect(await read(agent)).toEqual({ "GigabitEthernet1/0/1": "Uplink-Bundle", "GigabitEthernet1/0/2": "Uplink-Bundle", "GigabitEthernet1/0/3": "", "Uplink-Bundle": "" });
  });

  it("reads members from ifStackTable under a port-channel, by its type or its name, and not sub-interfaces or VLAN interfaces", async () => {
    const agent = syntheticDevice({
      ...base,
      interfaces: [
        { ifIndex: 1, name: "GigabitEthernet1/0/1" },
        { ifIndex: 2, name: "GigabitEthernet1/0/2" },
        { ifIndex: 3, name: "GigabitEthernet1/0/3" },
        { ifIndex: 4, name: "GigabitEthernet1/0/3.100" },
        // Cisco gives a port-channel propVirtual (53): its name says what it is.
        { ifIndex: 50, name: "Port-channel1", type: 53 },
        { ifIndex: 60, name: "Vlan60", type: 53 },
      ],
      bundles: [{ ifIndex: 50, members: [1, 2], via: "stack" }],
      // A sub-interface on a port, and a VLAN interface on the port-channel: stacked, but not members.
      stack: [
        [4, 3],
        [60, 50],
      ],
    });
    expect(await read(agent)).toEqual({
      "GigabitEthernet1/0/1": "Port-channel1",
      "GigabitEthernet1/0/2": "Port-channel1",
      "GigabitEthernet1/0/3": "",
      "GigabitEthernet1/0/3.100": "",
      "Port-channel1": "",
      Vlan60: "",
    });
  });

  it("takes a bundle by type or by each vendor's name for one", () => {
    for (const name of ["Port-channel1", "port-channel10", "Po2", "ae0", "bond0", "Eth-Trunk1", "Bridge-Aggregation3", "lag1"]) expect(isAggregate({ type: 6, name })).toBe(true);
    for (const name of ["port1", "Portal", "GigabitEthernet0/1", "aex", "Vlan10", "Loopback0"]) expect(isAggregate({ type: 6, name })).toBe(false);
    expect(isAggregate({ type: 161, name: "anything" })).toBe(true);
  });
});

// --- membership over SSH ---------------------------------------------------------------

const IOS_ETHERCHANNEL = [
  "Flags:  D - down        P - bundled in port-channel",
  "        I - stand-alone s - suspended",
  "",
  "Number of channel-groups in use: 2",
  "Number of aggregators:           2",
  "",
  "Group  Port-channel  Protocol    Ports",
  "------+-------------+-----------+-----------------------------------------------",
  "1      Po1(SU)         LACP      Gi1/0/1(P)  Gi1/0/2(P)  Gi1/0/3(P)",
  "                                 Gi1/0/4(D)",
  "2      Po2(SD)         LACP      ",
  "",
].join("\n");

const NXOS_PORT_CHANNEL = [
  "Flags:  D - Down        P - Up in port-channel (members)",
  "--------------------------------------------------------------------------------",
  "Group Port-       Type     Protocol  Member Ports",
  "      Channel",
  "--------------------------------------------------------------------------------",
  "10    Po10(SU)    Eth      LACP      Eth1/1(P)    Eth1/2(P)",
  "20    Po20(SU)    Eth      NONE      Eth1/3(P)",
].join("\n");

const EOS_PORT_CHANNEL = [
  "Port Channel Port-Channel10:",
  "  Active Ports: Ethernet1 Ethernet2 ",
  "Port Channel Port-Channel20:",
  "  No Active Ports",
  "  Configured, but inactive ports:",
  "       Port            Reason unconfigured",
  "    ---------------- --------------------------",
  "       Ethernet3       Not compatible with port-channel",
].join("\n");

const JUNOS_LACP = [
  "Aggregated interface: ae0",
  "    LACP state:       Role   Exp   Def  Dist  Col  Syn  Aggr  Timeout  Activity",
  "      xe-0/0/0       Actor    No    No   Yes  Yes  Yes   Yes     Fast    Active",
  "      xe-0/0/0     Partner    No    No   Yes  Yes  Yes   Yes     Fast    Active",
  "      xe-0/0/1       Actor    No    No   Yes  Yes  Yes   Yes     Fast    Active",
  "    LACP protocol:        Receive State  Transmit State          Mux State",
  "      xe-0/0/0                  Current   Fast periodic Collecting distributing",
  "      xe-0/0/1                  Current   Fast periodic Collecting distributing",
].join("\n");

const VRP_ETH_TRUNK = [
  "Eth-Trunk1's state information is:",
  "Local:",
  "LAG ID: 1                   WorkingMode: LACP",
  "ActorPortName          Status   PortType PortPri PortNo PortKey PortState Weight",
  "GigabitEthernet0/0/1   Selected 1GE      32768   2      305     10111100  1",
  "GigabitEthernet0/0/2   Selected 1GE      32768   3      305     10111100  1",
  "",
  "Partner:",
  "--------------------------------------------------------------------------------",
  "ActorPortName          SysPri   SystemID        PortPri PortNo PortKey PortState",
  "GigabitEthernet0/0/1   32768    0200-0000-0e01  32768   2      305     10111100",
  "GigabitEthernet0/0/2   32768    0200-0000-0e01  32768   3      305     10111100",
  "",
  "Eth-Trunk2's state information is:",
  "WorkingMode: NORMAL         Hash arithmetic: According to SIP-XOR-DIP",
  "PortName                      Status      Weight",
  "GigabitEthernet0/0/3          Up          1",
].join("\n");

describe("bundle membership over SSH", () => {
  it("parses IOS, NX-OS, EOS, Junos, and VRP bundle commands", () => {
    expect(parseEtherchannelSummary(IOS_ETHERCHANNEL)).toEqual([
      { bundle: "Po1", member: "Gi1/0/1" },
      { bundle: "Po1", member: "Gi1/0/2" },
      { bundle: "Po1", member: "Gi1/0/3" },
      { bundle: "Po1", member: "Gi1/0/4" },
    ]);
    expect(parseEtherchannelSummary(NXOS_PORT_CHANNEL)).toEqual([
      { bundle: "Po10", member: "Eth1/1" },
      { bundle: "Po10", member: "Eth1/2" },
      { bundle: "Po20", member: "Eth1/3" },
    ]);
    expect(parseEosPortChannel(EOS_PORT_CHANNEL)).toEqual([
      { bundle: "Port-Channel10", member: "Ethernet1" },
      { bundle: "Port-Channel10", member: "Ethernet2" },
      { bundle: "Port-Channel20", member: "Ethernet3" },
    ]);
    expect(parseJunosLacp(JUNOS_LACP)).toEqual([
      { bundle: "ae0", member: "xe-0/0/0" },
      { bundle: "ae0", member: "xe-0/0/1" },
    ]);
    expect(parseEthTrunk(VRP_ETH_TRUNK)).toEqual([
      { bundle: "Eth-Trunk1", member: "GigabitEthernet0/0/1" },
      { bundle: "Eth-Trunk1", member: "GigabitEthernet0/0/2" },
      { bundle: "Eth-Trunk2", member: "GigabitEthernet0/0/3" },
    ]);
    for (const parse of [parseEtherchannelSummary, parseEosPortChannel, parseJunosLacp, parseEthTrunk]) {
      expect(parse("% Invalid input detected at '^' marker.")).toEqual([]);
      expect(parse("")).toEqual([]);
    }
  });

  it("reads a Junos member's unit from show interfaces terse", () => {
    const terse = [
      "Interface               Admin Link Proto    Local                 Remote",
      "xe-0/0/0                up    up",
      "xe-0/0/0.0              up    up   aenet    --> ae0.0",
      "ae0                     up    up",
      "ae0.0                   up    up   inet     198.51.100.33/30",
    ].join("\n");
    const parsed = parseJunosTerse(terse);
    expect(parsed.map((item) => [item.name, item.memberOf ?? "", item.ipv4.map((entry) => entry.address)])).toEqual([
      ["xe-0/0/0", "ae0", []],
      ["ae0", "", ["198.51.100.33"]],
    ]);
  });

  it("asks each command set for its bundle command, and marks members on the interfaces, adding any the interface command left out", () => {
    expect(pollCommands(PROFILES.ios, { arp: false })).toContain("show etherchannel summary");
    expect(pollCommands(PROFILES.nxos, { arp: false })).toContain("show port-channel summary");
    expect(pollCommands(PROFILES.eos, { arp: false })).toContain("show port-channel");
    expect(pollCommands(PROFILES.junos, { arp: false })).toContain("show lacp interfaces");
    expect(pollCommands(PROFILES.vrp, { arp: false })).toContain("display eth-trunk");
    for (const profile of Object.values(PROFILES)) for (const command of pollCommands(profile, { arp: true })) expect(command).toMatch(READ_ONLY);

    // VRP lists only interfaces with an address; the trunk's ports are added.
    const { snapshot } = snapshotFromSsh("192.0.2.140", PROFILES.vrp, "Huawei Versatile Routing Platform Software\nVRP (R) software, Version 8.180", {
      "display current-configuration | include sysname": " sysname core-vrp",
      "display ip interface brief": "Interface                     IP Address/Mask    Physical   Protocol\nEth-Trunk1                    198.51.100.37/30   up         up\n",
      "display eth-trunk": VRP_ETH_TRUNK,
    });
    expect(snapshot.interfaces.map((item) => [item.name, item.memberOf ?? ""])).toEqual([
      ["Eth-Trunk1", ""],
      ["GigabitEthernet0/0/1", "Eth-Trunk1"],
      ["GigabitEthernet0/0/2", "Eth-Trunk1"],
      ["GigabitEthernet0/0/3", "Eth-Trunk2"],
      ["Eth-Trunk2", ""],
    ]);
    expect(new Set(snapshot.interfaces.map((item) => item.ifIndex)).size).toBe(snapshot.interfaces.length);
  });
});

// --- one link per bundle -------------------------------------------------------------

let nextId = 1;
function polled(name: string, ip: string): DeviceRow {
  return {
    id: nextId++,
    network_id: 1,
    management_ip: ip,
    hostname: "",
    sys_name: name,
    sys_descr: "",
    sys_object_id: "",
    sys_object_name: "",
    sys_location: "",
    sys_contact: "",
    uptime_seconds: null,
    vendor: "",
    platform: "Arista EOS",
    os_version: "",
    model: "",
    serial: "",
    role: "switch",
    site: "",
    snmp_credential_id: null,
    snmp_version: "",
    ssh_credential_id: null,
    gnmi_credential_id: null,
    ssh_host_key: "",
    first_seen_at: "",
    last_seen_at: "",
    last_polled_at: "",
    last_scan_run_id: null,
    status: "up",
    polled_via: "snmp",
    cloud_resource_id: "",
    cloud_account: "",
    cloud_region: "",
    cloud_details: "",
  } as DeviceRow;
}
function port(owner: DeviceRow, name: string, memberOf = ""): InterfaceRow {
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
    member_of: memberOf,
    switchport_mode: "",
    access_vlan: null,
    native_vlan: null,
    trunk_vlans: null,
  };
}
function lldp(owner: DeviceRow, local: string, remoteName: string, remotePort: string, remoteIp = ""): NeighborRow {
  return {
    id: nextId++,
    device_id: owner.id,
    protocol: "lldp",
    source: "snmp",
    local_interface: local,
    remote_name: remoteName,
    remote_interface: remotePort,
    remote_platform: "",
    remote_ip: remoteIp,
    remote_chassis_id: "",
    remote_capabilities: "Bridge, Router",
    remote_ip_source: "",
  } as NeighborRow;
}

describe("one link per bundle", () => {
  it("joins members reported from both ends into one link between the bundles, labeled with its member count", () => {
    const a = polled("leaf1.example.com", "192.0.2.41");
    const b = polled("leaf2.example.com", "192.0.2.42");
    const data = {
      devices: [a, b],
      interfaces: [port(a, "Ethernet47", "Port-Channel10"), port(a, "Ethernet48", "Port-Channel10"), port(a, "Port-Channel10"), port(a, "Ethernet1"), port(b, "Ethernet47", "Port-Channel10"), port(b, "Ethernet48", "Port-Channel10"), port(b, "Port-Channel10"), port(b, "Ethernet1")],
      neighbors: [
        lldp(a, "Ethernet47", "leaf2.example.com", "Ethernet47"),
        lldp(a, "Et48", "leaf2.example.com", "Ethernet48"),
        lldp(b, "Ethernet47", "leaf1.example.com", "Ethernet47"),
        lldp(b, "Ethernet48", "leaf1.example.com", "Ethernet48"),
        // An ordinary port beside the bundle stays its own link.
        lldp(a, "Ethernet1", "leaf2.example.com", "Ethernet1"),
      ],
      routingPeers: [],
    };
    const links = deriveLinks(data);
    expect(links).toEqual([
      {
        kind: "lldp",
        a: { deviceId: a.id, interface: "Port-Channel10" },
        b: { deviceId: b.id, interface: "Port-Channel10" },
        label: "LAG, 2 members",
        inferred: false,
        members: [
          { a: "Ethernet47", b: "Ethernet47" },
          { a: "Ethernet48", b: "Ethernet48" },
        ],
      },
      { kind: "lldp", a: { deviceId: a.id, interface: "Ethernet1" }, b: { deviceId: b.id, interface: "Ethernet1" }, label: "", inferred: false },
    ]);

    // NerdGram gets one edge per bundle; its schema takes no other link fields.
    const json = buildNetworkJson(data);
    expect(json.links).toEqual([
      { a: { device: "leaf1", interface: "Port-Channel10" }, b: { device: "leaf2", interface: "Port-Channel10" }, label: "LAG, 2 members" },
      { a: { device: "leaf1", interface: "Ethernet1" }, b: { device: "leaf2", interface: "Ethernet1" } },
    ]);
    expect(json.interfaces.map((item) => `${item.device} ${item.name}`).sort()).toEqual(["leaf1 Ethernet1", "leaf1 Port-Channel10", "leaf2 Ethernet1", "leaf2 Port-Channel10"]);
  });

  it("uses the bundle at the end that reports one when the other end does not", () => {
    const a = polled("leaf3.example.com", "192.0.2.43");
    const b = polled("leaf4.example.com", "192.0.2.44");
    const links = deriveLinks({
      devices: [a, b],
      interfaces: [port(a, "Ethernet47", "Port-Channel10"), port(a, "Ethernet48", "Port-Channel10"), port(b, "Ethernet47"), port(b, "Ethernet48")],
      neighbors: [lldp(a, "Ethernet47", "leaf4.example.com", "Ethernet47"), lldp(a, "Ethernet48", "leaf4.example.com", "Ethernet48")],
      routingPeers: [],
    });
    expect(links.map((link) => [link.a.interface, link.b.interface, link.label, link.members?.length])).toEqual([["Port-Channel10", "Ethernet47", "LAG, 1 member", 1], ["Port-Channel10", "Ethernet48", "LAG, 1 member", 1]]);
  });

  it("draws a bundle to a device NerdPoll did not poll as one link that names the far ports", () => {
    const a = polled("leaf5.example.com", "192.0.2.45");
    const links = deriveLinks({
      devices: [a],
      interfaces: [port(a, "Ethernet47", "Port-Channel10"), port(a, "Ethernet48", "Port-Channel10")],
      neighbors: [lldp(a, "Ethernet47", "fw-cluster.example.com", "port5", "203.0.113.20"), lldp(a, "Ethernet48", "fw-cluster.example.com", "port6", "203.0.113.20")],
      routingPeers: [],
    });
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      kind: "lldp",
      a: { deviceId: a.id, interface: "Port-Channel10" },
      b: { deviceId: null, interface: "port5, port6", external: { label: "fw-cluster", ip: "203.0.113.20" } },
      label: "LAG, 2 members",
      members: [
        { a: "Ethernet47", b: "port5" },
        { a: "Ethernet48", b: "port6" },
      ],
    });
  });
});

// --- through a scan and the API ------------------------------------------------------------

describe("bundles through a scan", () => {
  const eos = "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8";
  const leaf = (n: number, peer: number, via: "lag" | "stack") =>
    syntheticDevice({
      sysName: `leaf${n}.example.com`,
      sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48",
      sysDescr: eos,
      community: COMMUNITY,
      interfaces: [
        { ifIndex: 47, name: "Ethernet47" },
        { ifIndex: 48, name: "Ethernet48" },
        { ifIndex: 1002000, name: "Port-Channel2000", type: via === "lag" ? 161 : 53 },
        { ifIndex: 999001, name: "Management1", ip: `192.0.2.5${n}` },
      ],
      bundles: [{ ifIndex: 1002000, members: [47, 48], via }],
      lldp: [
        { localPort: 47, remoteName: `leaf${peer}.example.com`, remotePort: "Ethernet47", remoteIp: `192.0.2.5${peer}` },
        { localPort: 48, remoteName: `leaf${peer}.example.com`, remotePort: "Ethernet48", remoteIp: `192.0.2.5${peer}` },
      ],
    });

  it("stores each member's bundle, and lists one link with its members on both devices' pages", async () => {
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.51": leaf(1, 2, "lag"), "192.0.2.52": leaf(2, 1, "stack") }) });
    const admin = await adminAgent(test);
    const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
    const created = await admin.post("/api/networks").send({ name: "Leaves", targets: "192.0.2.51-52", snmpCredentialIds: [snmp.body.credential.id], snmpTimeoutMs: 250 });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    await admin.post(`/api/networks/${created.body.network.id}/scan`).send();
    await test.ctx.discovery.idle();

    const list = await admin.get("/api/devices?search=leaf");
    const ids = Object.fromEntries(list.body.items.map((item: { name: string; id: number }) => [item.name, item.id]));
    for (const [name, peer] of [
      ["leaf1.example.com", "leaf2.example.com"],
      ["leaf2.example.com", "leaf1.example.com"],
    ] as const) {
      const detail = (await admin.get(`/api/devices/${ids[name]}`)).body;
      expect(Object.fromEntries(detail.interfaces.map((item: { name: string; memberOf: string }) => [item.name, item.memberOf]))).toEqual({
        Ethernet47: "Port-Channel2000",
        Ethernet48: "Port-Channel2000",
        "Port-Channel2000": "",
        Management1: "",
      });
      const links = detail.links;
      expect(links).toEqual([
        {
          kind: "lldp",
          label: "LAG, 2 members",
          inferred: false,
          localInterface: "Port-Channel2000",
          remoteDeviceId: ids[peer],
          remoteName: peer,
          remoteInterface: "Port-Channel2000",
          blocked: [],
          members: [
            { localInterface: "Ethernet47", remoteInterface: "Ethernet47" },
            { localInterface: "Ethernet48", remoteInterface: "Ethernet48" },
          ],
        },
      ]);
    }
  });

  it("reads a bundle over SSH from a device that answers only SSH", async () => {
    const seen: string[][] = [];
    const sshRunner: SshRunner = {
      async run(host, _port, _credential, commands) {
        seen.push(commands);
        if (host !== "192.0.2.60") throw Object.assign(new Error(`connect ECONNREFUSED ${host}:22`), { code: "ECONNREFUSED" });
        const outputs: Record<string, string> = {
          [VERSION_COMMANDS.show]: [
            "Cisco IOS XE Software, Version 17.09.04a",
            "Cisco IOS Software [Cupertino], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.9.4a, RELEASE SOFTWARE (fc3)",
            "access60 uptime is 3 weeks, 2 days, 4 hours, 1 minute",
            "Model Number                       : C9300-48P",
            "System Serial Number               : LAB0000S060",
          ].join("\n"),
          "show interfaces": [
            "GigabitEthernet1/0/1 is up, line protocol is up (connected)",
            "GigabitEthernet1/0/2 is up, line protocol is up (connected)",
            "Port-channel1 is up, line protocol is up (connected)",
            "Vlan60 is up, line protocol is up",
            "  Internet address is 192.0.2.60/24",
          ].join("\n"),
          "show etherchannel summary": IOS_ETHERCHANNEL.replace("Gi1/0/3(P)", "").replace("                                 Gi1/0/4(D)\n", ""),
          "show cdp neighbors detail": [
            "Device ID: dist60.example.com",
            "Platform: cisco C9500-48Y4C,  Capabilities: Router Switch",
            "Interface: GigabitEthernet1/0/1,  Port ID (outgoing port): TenGigabitEthernet1/0/1",
            "-------------------------",
            "Device ID: dist60.example.com",
            "Platform: cisco C9500-48Y4C,  Capabilities: Router Switch",
            "Interface: GigabitEthernet1/0/2,  Port ID (outgoing port): TenGigabitEthernet1/0/2",
          ].join("\n"),
          "show lldp neighbors detail": "",
        };
        return { hostKey: "SHA256:placeholder-access60", outputs: Object.fromEntries(commands.map((command) => [command, outputs[command] ?? "% Invalid input detected at '^' marker."])) };
      },
    };
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory({}), sshRunner, tcpProbe: sshPortProbe });
    const admin = await adminAgent(test);
    const ssh = await admin.post("/api/credentials").send({ kind: "ssh", name: "Lab SSH", username: "netops", secrets: { secret: "placeholder-ssh-pass" } });
    const created = await admin.post("/api/networks").send({ name: "Access", targets: "192.0.2.60", sshCredentialIds: [ssh.body.credential.id], sshDiscovery: true, snmpTimeoutMs: 250 });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    await admin.post(`/api/networks/${created.body.network.id}/scan`).send();
    await test.ctx.discovery.idle();
    expect(seen.flat()).toContain("show etherchannel summary");

    const list = await admin.get("/api/devices?search=access60");
    const id = list.body.items[0].id as number;
    const detail = (await admin.get(`/api/devices/${id}`)).body;
    expect(detail.interfaces.filter((item: { memberOf: string }) => item.memberOf).map((item: { name: string; memberOf: string }) => [item.name, item.memberOf])).toEqual([
      ["GigabitEthernet1/0/1", "Port-channel1"],
      ["GigabitEthernet1/0/2", "Port-channel1"],
    ]);
    const links = detail.links;
    expect(links).toEqual([
      expect.objectContaining({
        kind: "cdp",
        label: "LAG, 2 members",
        localInterface: "Port-channel1",
        remoteName: "dist60",
        remoteInterface: "TenGigabitEthernet1/0/1, TenGigabitEthernet1/0/2",
        members: [
          { localInterface: "GigabitEthernet1/0/1", remoteInterface: "TenGigabitEthernet1/0/1" },
          { localInterface: "GigabitEthernet1/0/2", remoteInterface: "TenGigabitEthernet1/0/2" },
        ],
      }),
    ]);
  });
});
