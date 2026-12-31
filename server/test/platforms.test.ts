// CLI parity (#30): OSPF and BGP over SSH on Huawei VRP and H3C Comware, and the
// FortiOS, PAN-OS, and MikroTik RouterOS command sets. Every output here is
// synthetic, laid out like each platform's published sample output, with
// documentation addresses, example.com names, and placeholder serial numbers.
import { afterEach, describe, expect, it } from "vitest";
import { asNumber, parseArp, parseBgpSummary, parseDisplayOspfPeer, parseVersion } from "../src/discovery/cli.js";
import {
  parseFortiInterfaces,
  parseFortiLldp,
  parsePanosAggregates,
  parsePanosBgpSummary,
  parsePanosInterfaces,
  parsePanosLldp,
  parsePanosOspf,
  parsePanosVirtualRouters,
  parseRouterOsAddresses,
  parseRouterOsBgpPeers,
  parseRouterOsBgpSessions,
  parseRouterOsNeighbors,
  parseRouterOsOspf,
  routerOsItems,
} from "../src/discovery/cliPlatforms.js";
import type { SshRunner } from "../src/discovery/ssh.js";
import { pollCommands, profileFor, PROFILES, READ_ONLY, snapshotFromSsh, VERSION_COMMANDS, VERSION_PROBES } from "../src/discovery/sshProfiles.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type TestApp, sshPortProbe } from "./helpers.js";
import {
  FORTI_BGP,
  FORTI_INTERFACES,
  FORTI_OSPF,
  FORTI_STATUS,
  PANOS_BGP,
  PANOS_INFO,
  PANOS_INTERFACES,
  PANOS_LLDP,
  PANOS_OSPF,
  PLATFORM_DEVICES,
  ROUTEROS_ADDRESSES,
  ROUTEROS_BGP,
  ROUTEROS_NEIGHBORS,
  ROUTEROS_OSPF,
  ROUTEROS_RESOURCE,
  ROUTEROS_ROUTERBOARD,
  VRP_BGP_PEER,
  VRP_OSPF_PEER,
} from "./platformLab.js";
import { FORTI_LLDP, ROUTEROS6_BGP } from "./sshDepthLab.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

// --- Huawei VRP and H3C Comware ---------------------------------------------------

describe("Huawei VRP and H3C Comware routing peers over SSH", () => {
  it("reads VRP display ospf peer: the interface from each area line, the address and router ID, and the device's own router ID", () => {
    const peers = parseDisplayOspfPeer(VRP_OSPF_PEER);
    expect(peers.map((peer) => [peer.remoteId, peer.remoteAddress, peer.localInterface, peer.localId, peer.state, peer.up])).toEqual([
      ["198.51.100.142", "198.51.100.178", "Vlanif10", "198.51.100.141", "Full", true],
      ["203.0.113.140", "203.0.113.130", "GigabitEthernet0/0/2", "198.51.100.141", "Exstart", false],
    ]);
    expect(peers.every((peer) => peer.protocol === "ospf" && peer.source === "ssh")).toBe(true);
  });

  it("reads Comware display ospf peer, a table with the router ID first and the interface last", () => {
    const text = [
      "",
      "         OSPF Process 1 with Router ID 198.51.100.151",
      "               Neighbor Brief Information",
      "",
      " Area: 0.0.0.0",
      " Router ID       Address         Pri Dead-Time  State             Interface",
      " 198.51.100.152  192.0.2.170     1   37         Full/BDR          XGE1/0/49",
      " 198.51.100.153  192.0.2.174     1   32         Init/ -           Vlan-interface20",
    ].join("\n");
    expect(parseDisplayOspfPeer(text).map((peer) => [peer.remoteId, peer.remoteAddress, peer.localInterface, peer.localId, peer.state, peer.up])).toEqual([
      ["198.51.100.152", "192.0.2.170", "XGE1/0/49", "198.51.100.151", "Full", true],
      ["198.51.100.153", "192.0.2.174", "Vlan-interface20", "198.51.100.151", "Init", false],
    ]);
  });

  it("reads VRP display bgp peer with asdot AS numbers, and Comware display bgp peer ipv4 with its dynamic-peer mark", () => {
    expect(parseBgpSummary(VRP_BGP_PEER).map((peer) => [peer.remoteAddress, peer.remoteAs, peer.state, peer.up, peer.localId])).toEqual([
      ["198.51.100.178", 65000 * 65536 + 20, "Established", true, "198.51.100.141"],
      ["203.0.113.130", 64512, "Idle", false, "198.51.100.141"],
    ]);
    const comware = [
      " BGP local router ID: 198.51.100.151",
      " Local AS number: 65100",
      " Total number of peers: 2                 Peers in established state: 1",
      "",
      "  * - Dynamically created peer",
      "  Peer                    AS  MsgRcvd  MsgSent OutQ PrefRcv Up/Down  State",
      "",
      "  192.0.2.170           65101       10       12    0       3 00:05:01 Established",
      "* 192.0.2.178           65102        0        0    0       0 00:00:09 Connect",
    ].join("\n");
    expect(parseBgpSummary(comware).map((peer) => [peer.remoteAddress, peer.remoteAs, peer.state, peer.up, peer.localId])).toEqual([
      ["192.0.2.170", 65101, "Established", true, "198.51.100.151"],
      ["192.0.2.178", 65102, "Connect", false, "198.51.100.151"],
    ]);
  });

  it("reads an AS number plain or in asdot form, and refuses anything else", () => {
    expect([asNumber("65001"), asNumber("1.0"), asNumber("65535.65535"), asNumber("0"), asNumber("0.0"), asNumber("65536.1"), asNumber("4294967296"), asNumber("AS1")]).toEqual([
      65001,
      65536,
      4294967295,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it("asks VRP and Comware for their OSPF and BGP peers", () => {
    expect(pollCommands(PROFILES.vrp, { arp: false })).toEqual(expect.arrayContaining(["display ospf peer", "display bgp peer"]));
    expect(pollCommands(PROFILES.comware, { arp: false })).toEqual(expect.arrayContaining(["display ospf peer", "display bgp peer ipv4"]));
    const { snapshot } = snapshotFromSsh("198.51.100.177", PROFILES.vrp, "Huawei Versatile Routing Platform Software\nVRP (R) software, Version 5.170 (S5720 V200R011C10SPC600)", {
      "display current-configuration | include sysname": " sysname agg41",
      "display ip interface brief": "Interface    IP Address/Mask   Physical  Protocol\nVlanif10     198.51.100.177/29    up        up\nGigabitEthernet0/0/2  203.0.113.129/30  up  up",
      "display ospf peer": VRP_OSPF_PEER,
      "display bgp peer": VRP_BGP_PEER,
    });
    expect(snapshot.routingPeers.map((peer) => [peer.protocol, peer.remoteAddress, peer.localInterface])).toEqual([
      ["ospf", "198.51.100.178", "Vlanif10"],
      ["ospf", "203.0.113.130", "GigabitEthernet0/0/2"],
      // BGP names no interface: the one facing the peer is used.
      ["bgp", "198.51.100.178", "Vlanif10"],
      ["bgp", "203.0.113.130", "GigabitEthernet0/0/2"],
    ]);
  });
});

// --- FortiOS ---------------------------------------------------------------------

describe("FortiOS over SSH", () => {
  it("reads get system status: platform, firewall role, model, version and build, host name, and serial number", () => {
    expect(parseVersion(FORTI_STATUS)).toEqual({
      platform: "FortiOS",
      vendor: "Fortinet",
      role: "firewall",
      model: "FortiGate-60F",
      osVersion: "7.4.3 build 2573",
      hostname: "edge-fw9",
      serial: "LAB0000H001",
    });
  });

  it("reads get system interface physical: each port's addresses, status, and speed, and not the group line", () => {
    const ports = parseFortiInterfaces(FORTI_INTERFACES);
    expect(ports.map((port) => [port.name, port.ipv4, port.ipv6, port.operStatus, port.speedMbps])).toEqual([
      ["port1", [{ address: "198.51.100.162", prefix: 30 }], [], "up", 1000],
      ["port2", [{ address: "198.51.100.165", prefix: 30 }], [{ address: "2001:db8:a1::1", prefix: 64 }], "up", 10000],
      ["port3", [], [], "down", null],
    ]);
    expect(ports.map((port) => port.ifIndex)).toEqual([1, 2, 3]);
  });

  it("reads get router info ospf neighbor and get router info bgp summary", () => {
    const { snapshot, facts } = snapshotFromSsh("198.51.100.162", PROFILES.fortios, FORTI_STATUS, {
      "get system interface physical": FORTI_INTERFACES,
      "get router info ospf neighbor": FORTI_OSPF,
      "get router info bgp summary": FORTI_BGP,
    });
    expect(facts.platform).toBe("FortiOS");
    expect(snapshot).toMatchObject({ sysName: "edge-fw9", model: "FortiGate-60F", serial: "LAB0000H001", neighbors: [] });
    expect(snapshot.routingPeers.map((peer) => [peer.protocol, peer.remoteAddress, peer.remoteId, peer.remoteAs, peer.localInterface, peer.localId, peer.state, peer.up])).toEqual([
      ["ospf", "198.51.100.161", "198.51.100.190", null, "port1", undefined, "Full", true],
      ["bgp", "198.51.100.166", "", 65020, "port2", "198.51.100.189", "Established", true],
      ["bgp", "203.0.113.229", "", 65030, "", "198.51.100.189", "Active", false],
    ]);
  });
});

// --- PAN-OS ----------------------------------------------------------------------

describe("PAN-OS over SSH", () => {
  it("reads show system info, and leaves out a serial number a VM reports as unknown", () => {
    expect(parseVersion(PANOS_INFO)).toEqual({
      platform: "PAN-OS",
      vendor: "Palo Alto Networks",
      role: "firewall",
      model: "PA-440",
      osVersion: "11.1.2",
      hostname: "pa-fw9",
      serial: "LAB0000P001",
    });
    expect(parseVersion(PANOS_INFO.replace("serial: LAB0000P001", "serial: unknown")).serial).toBe("");
  });

  it("reads show interface all: hardware ports with state, speed, and MAC, logical interfaces with every address", () => {
    const items = parsePanosInterfaces(PANOS_INTERFACES);
    expect(items.map((item) => [item.name, item.operStatus, item.speedMbps, item.mac, item.ipv4.map((entry) => `${entry.address}/${entry.prefix}`)])).toEqual([
      ["ethernet1/1", "up", 1000, "02:00:00:00:0f:11", ["198.51.100.166/30"]],
      ["ethernet1/2", "up", 1000, "02:00:00:00:0f:12", ["198.51.100.170/30"]],
      ["ethernet1/3", "up", 10000, "02:00:00:00:0f:13", []],
      ["ethernet1/4", "down", null, "02:00:00:00:0f:14", []],
      ["ae1", "up", null, "02:00:00:00:0f:40", []],
      ["ae1.20", "", null, "", ["203.0.113.225/28", "203.0.113.241/28"]],
      ["tunnel.1", "", null, "", []],
    ]);
    expect(parsePanosAggregates(PANOS_INTERFACES)).toEqual([
      { bundle: "ae1", member: "ethernet1/3" },
      { bundle: "ae1", member: "ethernet1/4" },
    ]);
    // The default virtual router is the default table.
    expect(parsePanosVirtualRouters(PANOS_INTERFACES)).toEqual([{ vrf: "dmz-vr", interface: "ae1.20" }]);
  });

  it("reads show lldp neighbors all, skipping a port with no neighbor", () => {
    expect(parsePanosLldp(PANOS_LLDP)).toEqual([
      {
        protocol: "lldp",
        source: "ssh",
        localInterface: "ethernet1/2",
        remoteName: "core-rtr9",
        remoteInterface: "ether2",
        remotePlatform: "MikroTik RouterOS 7.15.3 (stable) RB5009UG+S+",
        remoteIp: "198.51.100.169",
        remoteChassisId: "02:00:00:00:0e:01",
        remoteCapabilities: "R",
      },
    ]);
  });

  it("reads show routing protocol bgp summary: each virtual router's peers, its router ID, and the virtual router as the VRF", () => {
    expect(parsePanosBgpSummary(PANOS_BGP).map((peer) => [peer.remoteAddress, peer.remoteAs, peer.state, peer.up, peer.localId, peer.vrf])).toEqual([
      ["198.51.100.165", 65010, "Established", true, "198.51.100.188", ""],
      ["203.0.113.230", 65021, "Active", false, "203.0.113.225", "dmz-vr"],
    ]);
    expect(parsePanosBgpSummary("    peer v6: AS 65030, Established, IP 2001:DB8:A3::1\n    peer odd: AS none, Established, IP 192.0.2.1")).toMatchObject([{ remoteAddress: "2001:db8:a3::1" }]);
  });
});

describe("neighbors no command listed before (#336)", () => {
  it("reads PAN-OS's OSPF neighbors after the legend, each in its virtual router", () => {
    const more = PANOS_OSPF.slice(PANOS_OSPF.indexOf("  =====")).replace("default", "dmz-vr").replace("198.51.100.169", "203.0.113.230").replace("0.0.0.0", "203.0.113.225").replace("full", "exstart");
    expect(parsePanosOspf(`${PANOS_OSPF}\n${more}`)).toEqual([
      { protocol: "ospf", source: "ssh", localInterface: "", localAddress: "", remoteAddress: "198.51.100.169", remoteId: "198.51.100.161", localId: "", remoteAs: null, state: "Full", up: true, vrf: "" },
      { protocol: "ospf", source: "ssh", localInterface: "", localAddress: "203.0.113.225", remoteAddress: "203.0.113.230", remoteId: "198.51.100.161", localId: "", remoteAs: null, state: "ExStart", up: false, vrf: "dmz-vr" },
    ]);
    expect(parsePanosOspf("")).toEqual([]);
  });

  it("reads FortiOS's LLDP neighbors in both spellings, with a description over two lines", () => {
    const neighbor = { protocol: "lldp", source: "ssh", localInterface: "port3", remoteName: "sd-core9.example.com", remoteInterface: "Ethernet1/7", remotePlatform: "Example Networks Switch Version 9.1", remoteIp: "198.51.100.85", remoteChassisId: "02:00:5e:00:85:01", remoteCapabilities: "Bridge, Router" };
    expect(parseFortiLldp(FORTI_LLDP)).toEqual([neighbor]);
    expect(parseFortiLldp(FORTI_LLDP.replaceAll("lldprx.neighbor.1.", "1 "))).toEqual([neighbor]);
    // A port whose neighbor says neither its name nor its chassis is left out.
    expect(parseFortiLldp("lldprx.neighbor.2.port.txt: port4\nlldprx.neighbor.2.ttl: 120")).toEqual([]);
  });

  it("reads RouterOS 6's BGP peers, without the ones that are turned off", () => {
    expect(parseRouterOsBgpPeers(ROUTEROS6_BGP)).toEqual([
      { protocol: "bgp", source: "ssh", localInterface: "", localAddress: "192.0.2.225", remoteAddress: "192.0.2.226", remoteId: "198.51.100.226", localId: "", remoteAs: 64996, state: "Established", up: true },
    ]);
    expect(parseRouterOsBgpPeers(' 0   name="isp" remote-address=192.0.2.226 remote-as=64996 state=active')).toMatchObject([{ state: "Active", up: false }]);
    expect(parseRouterOsBgpPeers("bad command name peer (line 1 column 14)")).toEqual([]);
  });
});

// --- MikroTik RouterOS --------------------------------------------------------------

describe("MikroTik RouterOS over SSH", () => {
  it("reads /system resource, identity, and routerboard print together", () => {
    expect(parseVersion([ROUTEROS_RESOURCE, "  name: core-rtr9", ROUTEROS_ROUTERBOARD].join("\n"))).toEqual({
      platform: "MikroTik RouterOS",
      vendor: "MikroTik",
      role: "router",
      model: "RB5009UG+S+IN",
      osVersion: "7.15.3",
      hostname: "core-rtr9",
      serial: "LAB0000M001",
    });
    // A CHR (a virtual router) has no routerboard: the board name stands in for the model.
    expect(parseVersion(ROUTEROS_RESOURCE.replace("RB5009UG+S+", "CHR QEMU Standard PC"))).toMatchObject({ model: "CHR QEMU Standard PC", hostname: "", serial: "" });
  });

  it("splits print output into items with their flags, comments, and fields, continuing a dotted key's prefix", () => {
    const items = routerOsItems(
      [
        "Flags: X - disabled",
        " 0 X ;;; spare uplink",
        "     address=203.0.113.245/30 interface=ether5",
        " 1   address=192.0.2.1/24 comment=\"two words\" interface=ether1",
        "     remote.address=192.0.2.2 .as=65001",
      ].join("\n"),
    );
    expect(items).toEqual([
      { flags: "X", comment: "spare uplink", fields: { address: "203.0.113.245/30", interface: "ether5" } },
      { flags: "", comment: "", fields: { address: "192.0.2.1/24", comment: "two words", interface: "ether1", "remote.address": "192.0.2.2", "remote.as": "65001" } },
    ]);
  });

  it("reads /ip address print terse, skipping a disabled address", () => {
    expect(parseRouterOsAddresses(ROUTEROS_ADDRESSES).map((item) => [item.name, item.ipv4])).toEqual([
      ["ether1", [{ address: "198.51.100.161", prefix: 30 }]],
      ["ether2", [{ address: "198.51.100.169", prefix: 30 }]],
      ["lo0", [{ address: "198.51.100.190", prefix: 32 }]],
    ]);
  });

  it("reads /ip neighbor print detail: the local port, not the bridge, and CDP only for a neighbor CDP alone found", () => {
    expect(parseRouterOsNeighbors(ROUTEROS_NEIGHBORS).map((item) => [item.protocol, item.localInterface, item.remoteName, item.remoteInterface, item.remoteIp, item.remotePlatform, item.remoteCapabilities])).toEqual([
      ["lldp", "ether2", "pa-fw9", "ethernet1/2", "198.51.100.170", "Palo Alto Networks PA-440", "router"],
      ["lldp", "ether3", "ap9", "ether1", "", "MikroTik cAPax 7.15.3 (stable)", "bridge,wlan-ap"],
      ["cdp", "ether4", "sw9.example.com", "Gi1/0/1", "2001:db8:a4::9", "cisco WS-C2960X", ""],
    ]);
  });

  it("reads /routing ospf neighbor print and /routing bgp session print", () => {
    expect(parseRouterOsOspf(ROUTEROS_OSPF).map((peer) => [peer.remoteId, peer.remoteAddress, peer.localInterface, peer.state, peer.up])).toEqual([
      ["198.51.100.189", "198.51.100.162", "", "Full", true],
    ]);
    expect(parseRouterOsBgpSessions(ROUTEROS_BGP).map((peer) => [peer.remoteAddress, peer.remoteAs, peer.remoteId, peer.localAddress, peer.localId, peer.localInterface, peer.state, peer.up])).toEqual([
      ["203.0.113.233", 65050, "203.0.113.233", "198.51.100.161", "198.51.100.190", "", "Established", true],
      ["fe80::1", 65000 * 65536 + 10, "203.0.113.250", "fe80::2", "198.51.100.190", "ether7", "Not established", false],
    ]);
  });

  it("reads /ip arp print terse", () => {
    expect(parseArp(" 0 DC address=198.51.100.162 mac-address=02:00:00:00:0F:01 interface=ether1 published=no")).toEqual([{ ip: "198.51.100.162", mac: "02:00:00:00:0f:01", interface: "ether1" }]);
  });
});

// --- command sets ------------------------------------------------------------------

describe("command sets for FortiOS, PAN-OS, and RouterOS", () => {
  it("are picked by platform, ask only read-only commands, and ask the version first", () => {
    expect(VERSION_PROBES).toEqual(["show version", "display version", "show system info", "get system status", "/system resource print"]);
    expect([profileFor("FortiOS").id, profileFor("PAN-OS").id, profileFor("MikroTik RouterOS").id]).toEqual(["fortios", "panos", "routeros"]);
    expect(PROFILES.fortios.identity[0]).toBe(VERSION_COMMANDS.fortios);
    expect(PROFILES.panos.identity[0]).toBe(VERSION_COMMANDS.panos);
    expect(PROFILES.routeros.identity[0]).toBe(VERSION_COMMANDS.routeros);
    expect(pollCommands(PROFILES.fortios, { arp: true })).toEqual(["get system interface physical", "show system interface", "diagnose lldprx neighbor details", "diagnose lldp rx neighbor details", "get system arp", "get vpn ipsec tunnel summary", "get router info ospf neighbor", "get router info bgp summary"]);
    // show interface all serves the interfaces, the aggregate groups, and the virtual routers: it is asked once.
    expect(pollCommands(PROFILES.panos, { arp: false })).toEqual(["show interface all", "show lldp neighbors all", "show vpn ipsec-sa", "show vpn ike-sa", "show routing protocol ospf neighbor", "show routing protocol bgp summary"]);
    expect(pollCommands(PROFILES.routeros, { arp: true })).toEqual([
      "/system identity print",
      "/system routerboard print",
      "/ip address print terse",
      "/interface print terse",
      "/ip neighbor print detail",
      "/ip arp print terse",
      "/ipv6 neighbor print terse",
      "/routing ospf neighbor print",
      "/routing bgp session print",
      "/routing bgp peer print status",
      "/interface bonding print terse",
      "/ip vrf print terse",
      "/interface bridge print terse",
      "/interface bridge vlan print terse",
      "/interface bridge port print terse",
      "/interface vlan print terse",
    ]);
    for (const profile of Object.values(PROFILES)) for (const command of [...profile.identity, ...pollCommands(profile, { arp: true, fdb: true, platform: "Cisco IOS-XE" })]) expect(command).toMatch(READ_ONLY);
    for (const command of VERSION_PROBES) expect(command).toMatch(READ_ONLY);
    // What READ_ONLY refuses: anything that is not show, display, get, or a RouterOS print.
    for (const command of ["configure terminal", "execute reboot", "/system reboot", "/ip address add address=192.0.2.1/24 interface=ether1", "/ip address print; /system reboot", "request restart system", "set cli pager off", "show version; reload"]) {
      expect(command).not.toMatch(READ_ONLY);
    }
  });
});

// --- a scan ------------------------------------------------------------------------

/** The three SSH-only devices of platformLab.ts. Unknown commands get each platform's own refusal. */
function platformLab(seen: { host: string; commands: string[] }[]): SshRunner {
  return {
    async run(host, _port, _credential, commands) {
      seen.push({ host, commands });
      const device = PLATFORM_DEVICES[host];
      if (!device) throw Object.assign(new Error(`connect ECONNREFUSED ${host}:22`), { code: "ECONNREFUSED" });
      return { hostKey: device.hostKey, outputs: Object.fromEntries(commands.map((command) => [command, device.outputs[command] ?? device.refusal])) };
    },
  };
}

describe("FortiOS, PAN-OS, and RouterOS in a scan", () => {
  it("asks a FortiGate that answered SNMP for its LLDP neighbors and its IPsec tunnels over SSH, and for nothing else", async () => {
    const seen: { host: string; commands: string[] }[] = [];
    const fortigate = syntheticDevice({
      sysName: "fw-snmp9.example.com",
      sysObjectId: "1.3.6.1.4.1.12356.101.1.1004",
      sysDescr: "FortiGate-60F v7.4.3,build2573,240201 (GA.F)",
      community: "placeholder-community",
      interfaces: [{ ifIndex: 1, name: "port1", ip: "198.51.100.185", mask: "255.255.255.252" }],
    });
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "198.51.100.185": fortigate }), sshRunner: platformLab(seen), tcpProbe: sshPortProbe });
    const admin = await adminAgent(test);
    const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: "placeholder-community" } });
    const ssh = await admin.post("/api/credentials").send({ kind: "ssh", name: "Lab SSH", username: "netops", secrets: { secret: "placeholder-ssh-pass" } });
    const created = await admin
      .post("/api/networks")
      .send({ name: "Fw", targets: "198.51.100.185", snmpTimeoutMs: 250, snmpCredentialIds: [snmp.body.credential.id], sshCredentialIds: [ssh.body.credential.id], sshMode: "always" });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const started = await admin.post(`/api/networks/${created.body.network.id}/scan`).send();
    await test.ctx.discovery.idle();
    expect((await admin.get(`/api/scans/${started.body.run.id}`)).body.run).toMatchObject({ status: "completed", devicesFound: 1 });
    const device = (await admin.get("/api/devices")).body.items[0];
    expect(device).toMatchObject({ platform: "FortiOS", polledVia: "snmp" });
    expect(seen).toEqual([{ host: "198.51.100.185", commands: ["diagnose lldprx neighbor details", "diagnose lldp rx neighbor details", "get vpn ipsec tunnel summary"] }]);
  });


  it("finds each platform by its version command, reads it over SSH alone, and links the three devices", async () => {
    const seen: { host: string; commands: string[] }[] = [];
    test = await makeTestApp({ sshRunner: platformLab(seen), tcpProbe: sshPortProbe });
    const admin = await adminAgent(test);
    const ssh = await admin.post("/api/credentials").send({ kind: "ssh", name: "Lab SSH", username: "netops", secrets: { secret: "placeholder-ssh-pass" } });
    const created = await admin.post("/api/networks").send({ name: "Edge", targets: "198.51.100.161-162\n198.51.100.166", sshDiscovery: true, sshCredentialIds: [ssh.body.credential.id] });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const started = await admin.post(`/api/networks/${created.body.network.id}/scan`).send();
    await test.ctx.discovery.idle();
    const { run, log } = (await admin.get(`/api/scans/${started.body.run.id}`)).body;
    expect(run).toMatchObject({ status: "completed", devicesFound: 3 });
    expect(log).toContain("198.51.100.162: no SNMP answer; signed in over SSH with Lab SSH and read it with the Fortinet FortiOS commands.");
    expect(log).toContain("198.51.100.166: no SNMP answer; signed in over SSH with Lab SSH and read it with the Palo Alto Networks PAN-OS commands.");
    expect(log).toContain("198.51.100.161: no SNMP answer; signed in over SSH with Lab SSH and read it with the MikroTik RouterOS commands.");

    // Each device is asked the version commands in turn until one names its platform.
    const probes = (host: string) => seen.filter((call) => call.host === host && call.commands.length === 1 && VERSION_PROBES.includes(call.commands[0]! as never)).map((call) => call.commands[0]);
    expect(probes("198.51.100.166")).toEqual(["show version", "display version", "show system info"]);
    expect(probes("198.51.100.162")).toEqual(["show version", "display version", "show system info", "get system status"]);
    expect(probes("198.51.100.161")).toEqual(VERSION_PROBES);
    for (const call of seen) for (const command of call.commands) expect(command).toMatch(READ_ONLY);

    const list = (await admin.get("/api/devices")).body.items as { id: number; name: string }[];
    const ids = Object.fromEntries(list.map((item) => [item.name, item.id]));
    expect(Object.keys(ids).sort()).toEqual(["core-rtr9", "edge-fw9", "pa-fw9"]);
    const detail = async (name: string) => (await admin.get(`/api/devices/${ids[name]}`)).body;
    const fw = await detail("edge-fw9");
    const pa = await detail("pa-fw9");
    const rtr = await detail("core-rtr9");
    expect(fw.device).toMatchObject({ polledVia: "ssh", platform: "FortiOS", vendor: "Fortinet", role: "firewall", model: "FortiGate-60F", serial: "LAB0000H001", osVersion: "7.4.3 build 2573" });
    expect(pa.device).toMatchObject({ polledVia: "ssh", platform: "PAN-OS", vendor: "Palo Alto Networks", role: "firewall", model: "PA-440", serial: "LAB0000P001", osVersion: "11.1.2" });
    expect(rtr.device).toMatchObject({ polledVia: "ssh", platform: "MikroTik RouterOS", vendor: "MikroTik", role: "router", model: "RB5009UG+S+IN", serial: "LAB0000M001", osVersion: "7.15.3" });

    type Iface = { name: string; memberOf: string; vrf: string };
    expect(pa.interfaces.filter((item: Iface) => item.memberOf).map((item: Iface) => [item.name, item.memberOf])).toEqual([
      ["ethernet1/3", "ae1"],
      ["ethernet1/4", "ae1"],
    ]);
    expect(pa.interfaces.find((item: Iface) => item.name === "ae1.20").vrf).toBe("dmz-vr");

    type Peer = { protocol: string; remoteAddress: string; localInterface: string; knownDeviceId: number | null; vrf: string };
    const peers = (body: { routingPeers: Peer[] }) => body.routingPeers.map((peer) => [peer.protocol, peer.remoteAddress, peer.localInterface, peer.vrf, peer.knownDeviceId]);
    expect(peers(fw)).toEqual([
      ["bgp", "198.51.100.166", "port2", "", ids["pa-fw9"]],
      ["bgp", "203.0.113.229", "", "", null],
      ["ospf", "198.51.100.161", "port1", "", ids["core-rtr9"]],
    ]);
    expect(peers(pa)).toEqual([
      ["bgp", "198.51.100.165", "ethernet1/1", "", ids["edge-fw9"]],
      ["bgp", "203.0.113.230", "ae1.20", "dmz-vr", null],
      ["ospf", "198.51.100.169", "ethernet1/2", "", ids["core-rtr9"]],
    ]);

    type Link = { kind: string; localInterface: string; remoteName: string; remoteInterface: string };
    const links = (body: { links: Link[] }) => body.links.map((link) => `${link.kind} ${link.localInterface} -> ${link.remoteName} ${link.remoteInterface}`).sort();
    expect(links(rtr)).toEqual(expect.arrayContaining(["lldp ether2 -> pa-fw9 ethernet1/2", "ospf ether1 -> edge-fw9 port1"]));
    expect(links(fw)).toEqual(expect.arrayContaining(["bgp port2 -> pa-fw9 ethernet1/1", "ospf port1 -> core-rtr9 ether1"]));
    expect(rtr.neighbors.map((item: { protocol: string; remoteName: string }) => `${item.protocol} ${item.remoteName}`)).toEqual(["lldp pa-fw9", "lldp ap9", "cdp sw9.example.com"]);
  });
});
