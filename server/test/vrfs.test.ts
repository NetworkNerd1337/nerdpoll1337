// VRFs: the VRF of each interface from MPLS-L3VPN-STD-MIB and each vendor's
// VRF command over SSH, the VRF of each routing peer, and link rules that never
// join two different VRFs. Synthetic devices only: documentation addresses and
// example.com names.
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildNetworkJson } from "../src/consumers/networkJson.js";
import { Database } from "../src/db/database.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { deriveLinks, vrfCompatible } from "../src/devices/links.js";
import type { DeviceRow, InterfaceRow, RoutingPeerRow } from "../src/devices/store.js";
import { parseBgpNeighbors, parseBgpSummary, parseIosVrfInterfaces, parseJunosInstances, parseNxosVrfInterface, parseVpnInstance, parseVrfTable } from "../src/discovery/cli.js";
import { collectInterfaces, collectRoutingPeers, vrfName } from "../src/discovery/collect.js";
import type { SshRunner } from "../src/discovery/ssh.js";
import { pollCommands, PROFILES, READ_ONLY, snapshotFromSsh, VERSION_COMMANDS } from "../src/discovery/sshProfiles.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type FakeAgent, type TestApp, sshPortProbe } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const COMMUNITY = "placeholder-community";

describe("migration 8", () => {
  it("adds a VRF to routing peers and keeps every peer already stored", () => {
    const dir = mkdtempSync(joinPath(tmpdir(), "nerdpoll-migrate-"));
    try {
      const file = joinPath(dir, "nerdpoll.db");
      const old = new DatabaseSync(file);
      old.exec("CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
      for (const migration of MIGRATIONS.filter((item) => item.id <= 7)) {
        old.exec(migration.sql);
        old.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?)").run(migration.id, migration.name, "2026-01-01T00:00:00.000Z");
      }
      old.prepare("INSERT INTO devices (management_ip, first_seen_at, last_seen_at, last_polled_at) VALUES ('192.0.2.1', 'now', 'now', 'now')").run();
      old.prepare("INSERT INTO routing_peers (device_id, protocol, source, remote_address, remote_as, up) VALUES (1, 'bgp', 'snmp', '192.0.2.2', 64500, 1)").run();
      old.close();
      const db = new Database(file);
      expect(db.all("SELECT remote_address, remote_as, vrf FROM routing_peers")).toEqual([{ remote_address: "192.0.2.2", remote_as: 64500, vrf: "" }]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- over SNMP ---------------------------------------------------------------------------

describe("VRFs over SNMP", () => {
  const client = (agent: FakeAgent) =>
    fakeSnmpFactory({ "192.0.2.31": agent })("192.0.2.31", { id: 1, name: "lab", kind: "snmp_v2c", community: COMMUNITY }, { port: 161, timeoutMs: 250, retries: 0 });
  const base = {
    sysName: "pe31.example.com",
    sysObjectId: "1.3.6.1.4.1.9.1.1",
    sysDescr: "Cisco IOS Software, ISR4000 Software (X86_64_LINUX_IOSD-UNIVERSALK9-M), Version 17.6.5",
    community: COMMUNITY,
  };

  it("reads each interface's VRF from MPLS-L3VPN-STD-MIB, and stores the default table as no VRF", async () => {
    const agent = syntheticDevice({
      ...base,
      interfaces: [
        { ifIndex: 1, name: "GigabitEthernet0/0/0", ip: "192.0.2.31" },
        { ifIndex: 2, name: "GigabitEthernet0/0/1", ip: "203.0.113.1", mask: "255.255.255.252", vrf: "CUST-A" },
        { ifIndex: 3, name: "GigabitEthernet0/0/2", ip: "203.0.113.5", mask: "255.255.255.252", vrf: "Gäste-WLAN" },
        { ifIndex: 4, name: "GigabitEthernet0/0/3", vrf: "default" },
      ],
    });
    const interfaces = await collectInterfaces(client(agent));
    expect(Object.fromEntries(interfaces.map((item) => [item.name, item.vrf ?? ""]))).toEqual({
      "GigabitEthernet0/0/0": "",
      "GigabitEthernet0/0/1": "CUST-A",
      "GigabitEthernet0/0/2": "Gäste-WLAN",
      "GigabitEthernet0/0/3": "",
    });
    // An agent without the MIB gives no VRFs, as before.
    const plain = syntheticDevice({ ...base, interfaces: [{ ifIndex: 1, name: "GigabitEthernet0/0/0", ip: "192.0.2.31" }] });
    expect((await collectInterfaces(client(plain))).map((item) => item.vrf ?? "")).toEqual([""]);
  });

  it("puts BGP4-MIB and OSPF-MIB peers in the default table, on the default table's interface when a VRF reuses the subnet", async () => {
    const agent = syntheticDevice({
      ...base,
      interfaces: [
        // The VRF interface comes first: the default table's still faces the peer.
        { ifIndex: 1, name: "GigabitEthernet0/0/1", ip: "198.51.100.18", mask: "255.255.255.248", vrf: "CUST-A" },
        { ifIndex: 2, name: "GigabitEthernet0/0/2", ip: "198.51.100.17", mask: "255.255.255.248" },
      ],
      bgp: [{ remote: "198.51.100.19", as: 64500 }],
      ospf: [{ address: "198.51.100.20", routerId: "192.0.2.20" }],
    });
    const snmp = client(agent);
    const peers = await collectRoutingPeers(snmp, await collectInterfaces(snmp));
    expect(peers.map((peer) => [peer.protocol, peer.remoteAddress, peer.localInterface, peer.vrf])).toEqual([
      ["bgp", "198.51.100.19", "GigabitEthernet0/0/2", ""],
      ["ospf", "198.51.100.20", "GigabitEthernet0/0/2", ""],
    ]);
  });
});

// --- over SSH ----------------------------------------------------------------------------

const IOS_VRF_INTERFACES = [
  "Interface              IP-Address      VRF                              Protocol",
  "Gi0/0/1                203.0.113.1     CUST-A                           up",
  "Gi0/0/2                unassigned      CUST-B                           down",
  "Tu10                   203.0.113.9     CUST-A                           up",
].join("\n");

const NXOS_VRF_INTERFACE = [
  "Interface                 VRF-Name                        VRF-ID  Site-of-Origin",
  "Ethernet1/1               default                              1  --",
  "Ethernet1/2               CUST-A                               3  --",
  "mgmt0                     management                           2  --",
].join("\n");

const EOS_SHOW_VRF = [
  "Maximum number of vrfs allowed: 1023",
  "   VRF            RD            Protocols       State             Interfaces",
  "-------------- ------------- --------------- ----------------- -------------------",
  "   CUST-A         65000:1       ipv4,ipv6       v4:routing,       Ethernet3, Ethernet4,",
  "                                                v6:no routing     Vlan10",
  "   default        <not set>     ipv4,ipv6       v4:routing,       Ethernet1, Management1",
  "                                                v6:no routing",
  "   tenant-with-a-long-name 65000:9 ipv4         v4:routing        Ethernet5",
].join("\n");

const JUNOS_INSTANCES = [
  "master:",
  "  Router ID: 192.0.2.40",
  "  Type: forwarding        State: Active",
  "  Interfaces:",
  "    ge-0/0/0.0",
  "  Tables:",
  "    inet.0                 : 12 routes (12 active, 0 holddown, 0 hidden)",
  "__juniper_private1__:",
  "  Router ID: 0.0.0.0",
  "  Type: forwarding        State: Active",
  "  Interfaces:",
  "    lo0.16385",
  "GUEST:",
  "  Router ID: 203.0.113.17",
  "  Type: vrf               State: Active",
  "  Interfaces:",
  "    ge-0/0/1.0",
  "    lo0.1",
  "  Route-distinguisher: 65000:1",
  "  Vrf-import: [ GUEST-import ]",
  "  Tables:",
  "    GUEST.inet.0          : 5 routes (5 active, 0 holddown, 0 hidden)",
].join("\n");

const VRP_VPN_INSTANCE = [
  " Total VPN-Instances configured : 2",
  " Total IPv4 VPN-Instances configured : 2",
  "",
  " VPN-Instance Name and ID : CUST-A, 1",
  "  Interfaces : GigabitEthernet0/0/1,",
  "               GigabitEthernet0/0/2",
  " Address family ipv4",
  "  Create date : 2026/01/01 00:00:00 UTC+00:00",
  "  Route Distinguisher : 65000:1",
  "",
  " VPN-Instance Name and ID : CUST-B, 2",
  "  Interfaces : Vlanif20",
  " Address family ipv4",
].join("\n");

describe("VRFs over SSH", () => {
  it("parses IOS, NX-OS, EOS, Junos, and VRP VRF commands", () => {
    expect(parseIosVrfInterfaces(IOS_VRF_INTERFACES)).toEqual([
      { vrf: "CUST-A", interface: "Gi0/0/1" },
      { vrf: "CUST-B", interface: "Gi0/0/2" },
      { vrf: "CUST-A", interface: "Tu10" },
    ]);
    expect(parseNxosVrfInterface(NXOS_VRF_INTERFACE)).toEqual([
      { vrf: "", interface: "Ethernet1/1" },
      { vrf: "CUST-A", interface: "Ethernet1/2" },
      { vrf: "management", interface: "mgmt0" },
    ]);
    expect(parseVrfTable(EOS_SHOW_VRF)).toEqual([
      { vrf: "CUST-A", interface: "Ethernet3" },
      { vrf: "CUST-A", interface: "Ethernet4" },
      { vrf: "CUST-A", interface: "Vlan10" },
      { vrf: "", interface: "Ethernet1" },
      { vrf: "", interface: "Management1" },
      { vrf: "tenant-with-a-long-name", interface: "Ethernet5" },
    ]);
    expect(parseJunosInstances(JUNOS_INSTANCES)).toEqual([
      { vrf: "", interface: "ge-0/0/0.0" },
      { vrf: "GUEST", interface: "ge-0/0/1.0" },
      { vrf: "GUEST", interface: "lo0.1" },
    ]);
    expect(parseVpnInstance(VRP_VPN_INSTANCE)).toEqual([
      { vrf: "CUST-A", interface: "GigabitEthernet0/0/1" },
      { vrf: "CUST-A", interface: "GigabitEthernet0/0/2" },
      { vrf: "CUST-B", interface: "Vlanif20" },
    ]);
    for (const parse of [parseIosVrfInterfaces, parseNxosVrfInterface, parseVrfTable, parseJunosInstances, parseVpnInstance]) {
      expect(parse("% Invalid input detected at '^' marker.")).toEqual([]);
      expect(parse("")).toEqual([]);
    }
    expect(["default", "Default", "global", "master", "<not set>", "GUEST"].map(vrfName)).toEqual(["", "", "", "", "", "GUEST"]);
  });

  it("reads each BGP peer's VRF from NX-OS and EOS vrf all headers and from the Junos instance under each peer", () => {
    const nxos = [
      "BGP summary information for VRF default, address family IPv4 Unicast",
      "BGP router identifier 192.0.2.81, local AS number 65000",
      "Neighbor        V    AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd",
      "192.0.2.82      4 65000     100     100       10    0    0 01:00:00 5",
      "",
      "BGP summary information for VRF CUST-A, address family IPv4 Unicast",
      "BGP router identifier 203.0.113.33, local AS number 65000",
      "Neighbor        V    AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd",
      "203.0.113.34    4 64512      50      50       10    0    0 00:30:00 Idle",
    ].join("\n");
    expect(parseBgpSummary(nxos).map((peer) => [peer.remoteAddress, peer.remoteAs, peer.state, peer.vrf])).toEqual([
      ["192.0.2.82", 65000, "Established", ""],
      ["203.0.113.34", 64512, "Idle", "CUST-A"],
    ]);
    const junos = [
      "Threading mode: BGP I/O",
      "Groups: 2 Peers: 3 Down peers: 1",
      "Table          Tot Paths  Act Paths Suppressed    History Damp State    Pending",
      "GUEST.inet.0",
      "                       2          2          0          0          0          0",
      "Peer                     AS      InPkt     OutPkt    OutQ   Flaps Last Up/Dwn State|#Active/Received/Accepted/Damped...",
      "198.51.100.1          65000         10         12       0       0        4:01 Establ",
      "  inet.0: 3/3/3/0",
      "203.0.113.18          64501         10         12       0       0        4:01 Establ",
      "  GUEST.inet.0: 2/2/2/0",
      "203.0.113.29          64502          0          0       0       0        4:01 Active",
    ].join("\n");
    expect(parseBgpSummary(junos).map((peer) => [peer.remoteAddress, peer.state, peer.vrf])).toEqual([
      ["198.51.100.1", "Established", ""],
      ["203.0.113.18", "Established", "GUEST"],
      ["203.0.113.29", "Active", ""],
    ]);
  });

  it("asks each command set for its VRF command, and gives a peer the VRF of the interface its output names", () => {
    expect(pollCommands(PROFILES.ios, { arp: false })).toContain("show ip vrf interfaces");
    expect(pollCommands(PROFILES.nxos, { arp: false })).toEqual(expect.arrayContaining(["show vrf interface", "show ip bgp summary vrf all"]));
    expect(pollCommands(PROFILES.eos, { arp: false })).toEqual(expect.arrayContaining(["show vrf", "show ip bgp summary vrf all"]));
    expect(pollCommands(PROFILES.junos, { arp: false })).toContain("show route instance detail");
    expect(pollCommands(PROFILES.vrp, { arp: false })).toContain("display ip vpn-instance verbose");
    expect(PROFILES.comware.vrfs?.command).toBe("display ip interface brief");
    expect(PROFILES.generic.vrfs).toBeNull();
    for (const profile of Object.values(PROFILES)) for (const command of pollCommands(profile, { arp: true })) expect(command).toMatch(READ_ONLY);

    const { snapshot } = snapshotFromSsh("192.0.2.35", PROFILES.ios, "Cisco IOS Software, ISR4000 Software, Version 17.6.5\npe35 uptime is 1 week", {
      "show interfaces": [
        "GigabitEthernet0/0/1 is up, line protocol is up",
        "  Internet address is 203.0.113.1/30",
        "GigabitEthernet0/0/2 is up, line protocol is up",
        "  Internet address is 203.0.113.1/30",
        "Tunnel10 is up, line protocol is up",
        "  Internet address is 203.0.113.9/30",
      ].join("\n"),
      "show ip vrf interfaces": IOS_VRF_INTERFACES,
      "show ip ospf neighbor": [
        "Neighbor ID     Pri   State           Dead Time   Address         Interface",
        "192.0.2.80        1   FULL/DR         00:00:35    203.0.113.10    Tunnel10",
      ].join("\n"),
      "show ip bgp summary": [
        "Neighbor        V           AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd",
        "203.0.113.2     4        64500      10      10        1    0    0 00:10:00        3",
      ].join("\n"),
    });
    expect(snapshot.interfaces.map((item) => [item.name, item.vrf ?? ""])).toEqual([
      ["GigabitEthernet0/0/1", "CUST-A"],
      ["GigabitEthernet0/0/2", "CUST-B"],
      ["Tunnel10", "CUST-A"],
    ]);
    // OSPF names Tunnel10, which is in CUST-A. IOS's show ip bgp summary reads the default table:
    // of two interfaces in 203.0.113.0/30, neither is in it, so the first is used.
    expect(snapshot.routingPeers.map((peer) => [peer.protocol, peer.remoteAddress, peer.localInterface, peer.vrf])).toEqual([
      ["ospf", "203.0.113.10", "Tunnel10", "CUST-A"],
      ["bgp", "203.0.113.2", "GigabitEthernet0/0/1", ""],
    ]);
  });

  it("reads the BGP sessions inside IOS VRFs, which its summaries leave out (#329)", () => {
    const vpnv4 = [
      "BGP neighbor is 203.0.113.2,  vrf CUST-A,  remote AS 64500, external link",
      "  BGP version 4, remote router ID 192.0.2.99",
      "  BGP state = Established, up for 1d02h",
      "Local host: 203.0.113.1, Local port: 179",
      "BGP neighbor is *203.0.113.2,  vrf CUST-B,  remote AS 65000.10, local AS 64999, external link",
      "  BGP version 4, remote router ID 0.0.0.0",
      "  BGP state = Idle, down for never",
      "BGP neighbor is 192.0.2.80,  remote AS 65010, internal link",
      "  BGP version 4, remote router ID 192.0.2.80",
      "  BGP state = Established, up for 3w4d",
      "Local host: 192.0.2.35, Local port: 24410",
      "BGP neighbor is unreadable",
      "  BGP state = Established, up for 3w4d",
    ].join("\n");
    const vpnv6 = [
      "BGP neighbor is 2001:DB8:70::2,  vrf CUST-A,  remote AS 64500, external link",
      "  BGP version 4, remote router ID 192.0.2.99",
      "  BGP state = Active",
      // The same session as above, which carries both kinds of routes.
      "BGP neighbor is 192.0.2.80,  remote AS 65010, internal link",
      "  BGP state = Established, up for 3w4d",
    ].join("\n");
    expect(parseBgpNeighbors(vpnv4).map((peer) => [peer.remoteAddress, peer.vrf, peer.remoteAs, peer.state, peer.up, peer.remoteId, peer.localAddress])).toEqual([
      ["203.0.113.2", "CUST-A", 64500, "Established", true, "192.0.2.99", "203.0.113.1"],
      ["203.0.113.2", "CUST-B", 4259840010, "Idle", false, "", ""],
      ["192.0.2.80", "", 65010, "Established", true, "192.0.2.80", "192.0.2.35"],
    ]);
    expect(parseBgpNeighbors("% Command accepted but obsolete, unreleased or unsupported; see documentation.\n% BGP not active\n")).toEqual([]);

    const [four, six] = PROFILES.ios.bgpVrfs!;
    const { snapshot } = snapshotFromSsh("192.0.2.35", PROFILES.ios, "Cisco IOS Software, ISR4000 Software, Version 17.6.5\npe35 uptime is 1 week", {
      "show interfaces": "GigabitEthernet0/0/1 is up, line protocol is up\n  Internet address is 203.0.113.1/30\nGigabitEthernet0/0/2 is up, line protocol is up\n  Internet address is 203.0.113.1/30\n",
      "show ip vrf interfaces": IOS_VRF_INTERFACES,
      "show ip bgp summary": [
        "BGP router identifier 192.0.2.35, local AS number 65010",
        "Neighbor        V           AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd",
        "192.0.2.80      4        65010      10      10        1    0    0 00:10:00        3",
      ].join("\n"),
      [four!.command]: vpnv4,
      [six!.command]: vpnv6,
    });
    // The session both commands list is there once, with the identifiers of each.
    expect(snapshot.routingPeers.map((peer) => [peer.remoteAddress, peer.vrf, peer.localInterface, peer.localId, peer.remoteId])).toEqual([
      ["192.0.2.80", "", "", "192.0.2.35", "192.0.2.80"],
      ["203.0.113.2", "CUST-A", "GigabitEthernet0/0/1", "", "192.0.2.99"],
      ["203.0.113.2", "CUST-B", "GigabitEthernet0/0/2", "", ""],
      ["2001:db8:70::2", "CUST-A", "", "", "192.0.2.99"],
    ]);
  });

  it("puts a Junos unit's VRF on the port that holds its address", () => {
    const { snapshot } = snapshotFromSsh("192.0.2.40", PROFILES.junos, "Hostname: ce40\nModel: srx345\nJunos: 22.4R2-S2", {
      "show interfaces terse": [
        "Interface               Admin Link Proto    Local                 Remote",
        "ge-0/0/0                up    up",
        "ge-0/0/0.0              up    up   inet     192.0.2.40/24",
        "ge-0/0/1                up    up",
        "ge-0/0/1.0              up    up   inet     203.0.113.17/30",
      ].join("\n"),
      "show route instance detail": JUNOS_INSTANCES,
      "show ospf neighbor": "Address          Interface              State           ID               Pri  Dead\n203.0.113.18     ge-0/0/1.0             Full            192.0.2.18       128    36\n",
    });
    expect(snapshot.interfaces.map((item) => [item.name, item.vrf ?? ""])).toEqual([
      ["ge-0/0/0", ""],
      ["ge-0/0/1", "GUEST"],
    ]);
    expect(snapshot.routingPeers.map((peer) => [peer.remoteAddress, peer.localInterface, peer.vrf])).toEqual([["203.0.113.18", "ge-0/0/1.0", "GUEST"]]);
  });
});

// --- links -------------------------------------------------------------------------------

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
    platform: "Cisco IOS-XE",
    os_version: "",
    model: "",
    serial: "",
    role: "router",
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
function port(owner: DeviceRow, name: string, address: string, vrf = ""): InterfaceRow {
  const [ip = "", prefix = "30"] = address.split("/");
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
    ipv4: ip ? JSON.stringify([{ address: ip, prefix: Number(prefix) }]) : "[]",
    ipv6: "[]",
    vrf,
    member_of: "",
    switchport_mode: "",
    access_vlan: null,
    native_vlan: null,
    trunk_vlans: null,
  };
}
function bgp(owner: DeviceRow, remote: string, as: number, vrf = ""): RoutingPeerRow {
  return { id: nextId++, device_id: owner.id, protocol: "bgp", source: "ssh", local_interface: "", local_address: "", remote_address: remote, remote_id: "", local_id: "", remote_as: as, local_as: null, state: "Established", up: 1, vrf };
}
const lines = (links: ReturnType<typeof deriveLinks>, devices: DeviceRow[]) => {
  const name = (id: number | null) => devices.find((device) => device.id === id)?.sys_name.split(".")[0] ?? "?";
  return links.map((link) => `${link.kind} ${name(link.a.deviceId)} ${link.a.interface} -> ${link.b.deviceId === null ? `[${link.b.external?.label}]` : name(link.b.deviceId)} ${link.b.interface} (${link.label})`);
};

describe("links and VRFs", () => {
  it("draws no subnet link between two devices that reuse a subnet in different VRFs", () => {
    // pe1 and pe2 each hand 203.0.113.0/30 to a different customer: the subnet is all they share.
    const pe1 = polled("pe1.example.com", "192.0.2.1");
    const pe2 = polled("pe2.example.com", "192.0.2.2");
    const links = deriveLinks({ devices: [pe1, pe2], interfaces: [port(pe1, "Gi0/0/1", "203.0.113.1/30", "RED"), port(pe2, "Gi0/0/1", "203.0.113.2/30", "BLUE")], neighbors: [], routingPeers: [] });
    expect(links).toEqual([]);
    expect([vrfCompatible("RED", "BLUE"), vrfCompatible("RED", "RED"), vrfCompatible("RED", ""), vrfCompatible("", "")]).toEqual([false, true, true, true]);
  });

  it("pairs a subnet reused in two VRFs by VRF name, labeled with the VRF", () => {
    const devices = ["r1", "r2", "r3", "r4"].map((name, i) => polled(`${name}.example.com`, `192.0.2.${i + 11}`)) as [DeviceRow, DeviceRow, DeviceRow, DeviceRow];
    const [r1, r2, r3, r4] = devices;
    const interfaces = [port(r1, "Gi1", "203.0.113.5/30", "RED"), port(r2, "Gi1", "203.0.113.6/30", "RED"), port(r3, "Gi1", "203.0.113.5/30", "BLUE"), port(r4, "Gi1", "203.0.113.6/30", "BLUE")];
    expect(lines(deriveLinks({ devices, interfaces, neighbors: [], routingPeers: [] }), devices)).toEqual([
      "subnet r1 Gi1 -> r2 Gi1 (subnet 203.0.113.4/30, VRF RED)",
      "subnet r3 Gi1 -> r4 Gi1 (subnet 203.0.113.4/30, VRF BLUE)",
    ]);
    // Without VRFs, four devices in one /30 draw nothing, as before.
    const flat = interfaces.map((item) => ({ ...item, vrf: "" }));
    expect(deriveLinks({ devices, interfaces: flat, neighbors: [], routingPeers: [] })).toEqual([]);
  });

  it("still joins a VRF interface to a router's default table, and never two interfaces with the same address", () => {
    const pe = polled("pe5.example.com", "192.0.2.5");
    const ce = polled("ce5.example.com", "192.0.2.6");
    const other = polled("ce6.example.com", "192.0.2.7");
    const devices = [pe, ce, other];
    expect(lines(deriveLinks({ devices, interfaces: [port(pe, "Gi0/0/1", "203.0.113.9/30", "CUST-A"), port(ce, "Gi0/0", "203.0.113.10/30")], neighbors: [], routingPeers: [] }), devices)).toEqual([
      "subnet pe5 Gi0/0/1 -> ce5 Gi0/0 (subnet 203.0.113.8/30)",
    ]);
    // The same address on two devices is a duplicate, not the two ends of a link.
    expect(deriveLinks({ devices, interfaces: [port(pe, "Gi0/0/1", "203.0.113.13/30"), port(other, "Gi0/0", "203.0.113.13/30")], neighbors: [], routingPeers: [] })).toEqual([]);
  });

  it("ends a BGP peer in a VRF on the device that holds its address in that VRF, and keeps two VRFs' external peers apart", () => {
    const pe = polled("pe7.example.com", "192.0.2.17");
    const red = polled("ce-red.example.com", "192.0.2.18");
    const blue = polled("ce-blue.example.com", "192.0.2.19");
    const devices = [pe, red, blue];
    const interfaces = [
      port(pe, "Gi0/0/1", "203.0.113.21/29", "RED"),
      port(pe, "Gi0/0/2", "203.0.113.21/29", "BLUE"),
      port(red, "Gi0/0", "203.0.113.22/29", "RED"),
      port(blue, "Gi0/0", "203.0.113.22/29", "BLUE"),
      port(pe, "Gi0/0/3", "198.51.100.121/29", "RED"),
      port(pe, "Gi0/0/4", "198.51.100.121/29", "BLUE"),
    ];
    const routingPeers = [
      bgp(pe, "203.0.113.22", 64601, "BLUE"),
      bgp(pe, "203.0.113.22", 64602, "RED"),
      // Two customers' routers at the same address, neither polled.
      bgp(pe, "198.51.100.122", 64603, "RED"),
      bgp(pe, "198.51.100.122", 64604, "BLUE"),
    ];
    const links = deriveLinks({ devices, interfaces, neighbors: [], routingPeers });
    expect(lines(links, devices)).toEqual([
      "bgp pe7 Gi0/0/2 -> ce-blue Gi0/0 (BGP AS 64601)",
      "bgp pe7 Gi0/0/1 -> ce-red Gi0/0 (BGP AS 64602)",
      "bgp pe7 Gi0/0/3 -> [198.51.100.122] 198.51.100.122 (BGP AS 64603)",
      "bgp pe7 Gi0/0/4 -> [198.51.100.122] 198.51.100.122 (BGP AS 64604)",
    ]);
    expect(links.slice(2).map((link) => link.b.external?.platform)).toEqual(["BGP peer, AS 64603, VRF RED", "BGP peer, AS 64604, VRF BLUE"]);

    // NerdGram draws the two customers' routers as two devices.
    const json = buildNetworkJson({ devices, interfaces, neighbors: [], routingPeers });
    expect(json.devices.filter((device) => device.managementIp === "198.51.100.122").map((device) => device.platform)).toEqual(["BGP peer, AS 64603, VRF RED", "BGP peer, AS 64604, VRF BLUE"]);
    expect(new Set(json.devices.map((device) => device.name)).size).toBe(json.devices.length);
    expect(json.interfaces.filter((item) => item.device === "pe7").map((item) => [item.name, item.vrf])).toEqual([
      ["Gi0/0/1", "RED"],
      ["Gi0/0/2", "BLUE"],
      ["Gi0/0/3", "RED"],
      ["Gi0/0/4", "BLUE"],
    ]);
  });

  it("draws no adjacency when two devices hold the peer's address and neither is in its VRF", () => {
    const pe = polled("pe8.example.com", "192.0.2.28");
    const a = polled("ce8a.example.com", "192.0.2.29");
    const b = polled("ce8b.example.com", "192.0.2.30");
    const devices = [pe, a, b];
    const interfaces = [port(pe, "Gi0/0/1", "203.0.113.41/29", "GREEN"), port(a, "Gi0/0", "203.0.113.42/29"), port(b, "Gi0/0", "203.0.113.42/29")];
    expect(deriveLinks({ devices, interfaces, neighbors: [], routingPeers: [bgp(pe, "203.0.113.42", 64610, "GREEN")] })).toEqual([]);
  });
});

// --- through a scan and the API ------------------------------------------------------------

describe("VRFs through a scan", () => {
  it("stores interface and peer VRFs from SNMP and SSH, and links only within compatible VRFs", async () => {
    const pe = syntheticDevice({
      sysName: "pe71.example.com",
      sysObjectId: "1.3.6.1.4.1.9.1.1",
      sysDescr: "Cisco IOS Software, ISR4000 Software (X86_64_LINUX_IOSD-UNIVERSALK9-M), Version 17.6.5",
      community: COMMUNITY,
      interfaces: [
        { ifIndex: 1, name: "GigabitEthernet0/0/0", ip: "192.0.2.71" },
        { ifIndex: 2, name: "GigabitEthernet0/0/1", ip: "203.0.113.221", mask: "255.255.255.252", vrf: "GUEST" },
        { ifIndex: 3, name: "GigabitEthernet0/0/2", ip: "203.0.113.225", mask: "255.255.255.252", vrf: "LAB" },
      ],
    });
    const sshRunner: SshRunner = {
      async run(host, _port, _credential, commands) {
        if (host !== "192.0.2.72") throw Object.assign(new Error(`connect ECONNREFUSED ${host}:22`), { code: "ECONNREFUSED" });
        const outputs: Record<string, string> = {
          [VERSION_COMMANDS.show]: "Hostname: ce72\nModel: srx345\nJunos: 22.4R2-S2",
          "show interfaces terse": [
            "Interface               Admin Link Proto    Local                 Remote",
            "ge-0/0/0                up    up",
            "ge-0/0/0.0              up    up   inet     192.0.2.72/24",
            "ge-0/0/1                up    up",
            "ge-0/0/1.0              up    up   inet     203.0.113.222/30",
            "ge-0/0/2                up    up",
            "ge-0/0/2.0              up    up   inet     203.0.113.226/30",
          ].join("\n"),
          "show route instance detail": ["GUEST:", "  Type: vrf", "  Interfaces:", "    ge-0/0/1.0", "OTHER:", "  Type: virtual-router", "  Interfaces:", "    ge-0/0/2.0"].join("\n"),
          "show bgp summary": [
            "Peer                     AS      InPkt     OutPkt    OutQ   Flaps Last Up/Dwn State|#Active/Received/Accepted/Damped...",
            "203.0.113.221         64501         10         12       0       0        4:01 Establ",
            "  GUEST.inet.0: 2/2/2/0",
            "203.0.113.225         64502         10         12       0       0        4:01 Establ",
            "  OTHER.inet.0: 1/1/1/0",
          ].join("\n"),
          "show lldp neighbors": "",
          "show ospf neighbor": "",
        };
        return { hostKey: "SHA256:placeholder-ce72", outputs: Object.fromEntries(commands.map((command) => [command, outputs[command] ?? "% Invalid input detected at '^' marker."])) };
      },
    };
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.71": pe }), sshRunner, tcpProbe: sshPortProbe });
    const admin = await adminAgent(test);
    const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
    const ssh = await admin.post("/api/credentials").send({ kind: "ssh", name: "Lab SSH", username: "netops", secrets: { secret: "placeholder-ssh-pass" } });
    const created = await admin
      .post("/api/networks")
      .send({ name: "Edge", targets: "192.0.2.71-72", snmpCredentialIds: [snmp.body.credential.id], sshCredentialIds: [ssh.body.credential.id], sshDiscovery: true, snmpTimeoutMs: 250 });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    await admin.post(`/api/networks/${created.body.network.id}/scan`).send();
    await test.ctx.discovery.idle();

    const list = await admin.get("/api/devices");
    const ids = Object.fromEntries(list.body.items.map((item: { name: string; id: number }) => [item.name.split(".")[0], item.id]));
    const peDetail = (await admin.get(`/api/devices/${ids.pe71}`)).body;
    const ceDetail = (await admin.get(`/api/devices/${ids.ce72}`)).body;
    expect(Object.fromEntries(peDetail.interfaces.map((item: { name: string; vrf: string }) => [item.name, item.vrf]))).toEqual({
      "GigabitEthernet0/0/0": "",
      "GigabitEthernet0/0/1": "GUEST",
      "GigabitEthernet0/0/2": "LAB",
    });
    expect(Object.fromEntries(ceDetail.interfaces.map((item: { name: string; vrf: string }) => [item.name, item.vrf]))).toEqual({ "ge-0/0/0": "", "ge-0/0/1": "GUEST", "ge-0/0/2": "OTHER" });
    expect(ceDetail.routingPeers.map((peer: { remoteAddress: string; localInterface: string; vrf: string; knownDeviceId: number | null }) => [peer.remoteAddress, peer.localInterface, peer.vrf, peer.knownDeviceId])).toEqual([
      ["203.0.113.221", "ge-0/0/1", "GUEST", ids.pe71],
      ["203.0.113.225", "ge-0/0/2", "OTHER", null],
    ]);
    // GUEST meets GUEST: a BGP link to pe71. pe71 holds 203.0.113.225 in LAB, not OTHER: that peer is another
    // router, drawn at the edge, and OTHER and LAB sharing 203.0.113.224/30 is no subnet link.
    expect(ceDetail.links.map((link: { kind: string; localInterface: string; remoteName: string; remoteInterface: string; label: string }) => `${link.kind} ${link.localInterface} -> ${link.remoteName} ${link.remoteInterface} (${link.label})`)).toEqual([
      "bgp ge-0/0/1 -> pe71.example.com GigabitEthernet0/0/1 (BGP AS 64501)",
      "bgp ge-0/0/2 -> 203.0.113.225 203.0.113.225 (BGP AS 64502)",
    ]);
    expect(peDetail.links.map((link: { remoteName: string }) => link.remoteName)).toEqual(["ce72"]);
    expect(test.ctx.db.all("SELECT remote_address, vrf FROM routing_peers ORDER BY remote_address")).toEqual([
      { remote_address: "203.0.113.221", vrf: "GUEST" },
      { remote_address: "203.0.113.225", vrf: "OTHER" },
    ]);
  });
});
