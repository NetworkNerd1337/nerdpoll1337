// How far discovery reaches: devices that answer only SSH, vendor command
// sets, neighbors that report no address, IPv6 and host names with several
// addresses, and links that CDP and LLDP do not show (subnets, OSPF, BGP).
// Synthetic devices only: documentation addresses and example.com names.
import { afterEach, describe, expect, it } from "vitest";
import { buildNetworkJson } from "../src/consumers/networkJson.js";
import { parseArp, parseBgpSummary, parseDisplayIpBrief, parseJunosTerse, parseOspfNeighbors, parseShowInterfaces, parseVersion } from "../src/discovery/cli.js";
import { collectDevice, collectSystem } from "../src/discovery/collect.js";
import { bigIntToIpv6, canonicalIp, inSubnet, ipv6ToBigInt, isLocalOnly, normalizeMac, subnetOf } from "../src/discovery/ip.js";
import { parseCdpDetail, parseDisplayLldp, parseJunosLldp, parseLldpDetail } from "../src/discovery/neighborText.js";
import { tableResolver } from "../src/discovery/resolve.js";
import type { SshRunner } from "../src/discovery/ssh.js";
import { tableTcpProbe, type TcpProbe } from "../src/discovery/tcp.js";
import { profileFor, READ_ONLY, VERSION_COMMANDS } from "../src/discovery/sshProfiles.js";
import { addressListErrors, AddressSet, expandTargets, parseTargets } from "../src/discovery/targets.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type FakeAgent, type TestApp, sshPortProbe } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const COMMUNITY = "placeholder-community";

async function setup(agents: Record<string, FakeAgent>, seams: { sshRunner?: SshRunner; resolver?: Record<string, string[]>; tcpProbe?: TcpProbe } = {}) {
  const calls: string[] = [];
  test = await makeTestApp({
    snmpFactory: fakeSnmpFactory(agents, calls),
    ...(seams.sshRunner ? { sshRunner: seams.sshRunner, tcpProbe: seams.tcpProbe ?? sshPortProbe } : {}),
    resolver: tableResolver(seams.resolver ?? {}),
  });
  const admin = await adminAgent(test);
  const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
  const ssh = await admin.post("/api/credentials").send({ kind: "ssh", name: "Lab SSH", username: "netops", secrets: { secret: "placeholder-ssh-pass" } });
  return { admin, calls, snmpId: snmp.body.credential.id as number, sshId: ssh.body.credential.id as number };
}

async function scan(admin: Awaited<ReturnType<typeof setup>>["admin"], body: Record<string, unknown>) {
  const created = await admin.post("/api/networks").send({ name: "Net", snmpTimeoutMs: 250, ...body });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const networkId = created.body.network.id as number;
  const started = await admin.post(`/api/networks/${networkId}/scan`).send();
  await test!.ctx.discovery.idle();
  const run = await admin.get(`/api/scans/${started.body.run.id}`);
  return { networkId, run: run.body.run, log: run.body.log as string };
}

async function deviceByName(admin: Awaited<ReturnType<typeof setup>>["admin"], name: string) {
  const list = await admin.get(`/api/devices?search=${encodeURIComponent(name)}`);
  const item = list.body.items.find((device: { name: string }) => device.name === name);
  expect(item, `device ${name}`).toBeTruthy();
  return (await admin.get(`/api/devices/${item.id}`)).body;
}

/** What NerdGram's validator checks: unique names, every end and interface names a declared device. */
function expectValidNetworkJson(json: ReturnType<typeof buildNetworkJson>) {
  const names = new Set(json.devices.map((device) => device.name.toLowerCase()));
  expect(names.size).toBe(json.devices.length);
  for (const link of json.links) {
    for (const end of [link.a, link.b]) expect(names.has(end.device.toLowerCase())).toBe(true);
    expect(Object.keys(link).every((key) => ["a", "b", "label", "inferred"].includes(key))).toBe(true);
  }
  for (const item of json.interfaces) {
    expect(names.has(item.device.toLowerCase())).toBe(true);
    for (const entry of item.ipv6 ?? []) expect(canonicalIp(entry.address)).toBe(entry.address);
  }
}

// --- addresses ---------------------------------------------------------------

describe("IPv6 addresses and subnets", () => {
  it("prints IPv6 in canonical form and does subnet arithmetic", () => {
    expect(canonicalIp("2001:DB8:0:0::1")).toBe("2001:db8::1");
    expect(canonicalIp("2001:db8:0:1:0:0:0:1")).toBe("2001:db8:0:1::1");
    expect(canonicalIp("::ffff:192.0.2.1")).toBe("::ffff:c000:201");
    expect(bigIntToIpv6(ipv6ToBigInt("2001:db8::")!)).toBe("2001:db8::");
    expect(subnetOf("192.0.2.6", 30)).toBe("192.0.2.4/30");
    expect(subnetOf("2001:db8:0:5::9", 64)).toBe("2001:db8:0:5::/64");
    expect(inSubnet("2001:db8::7", "2001:db8::1", 120)).toBe(true);
    expect(inSubnet("192.0.2.9", "192.0.2.1", 29)).toBe(false);
    expect(isLocalOnly("fe80::1")).toBe(true);
    expect(isLocalOnly("2001:db8::1")).toBe(false);
    expect(normalizeMac("0200.0000.0B01")).toBe("02:00:00:00:0b:01");
    expect(normalizeMac("02-00-00-00-0b-01")).toBe("02:00:00:00:0b:01");
    expect(normalizeMac("not a mac")).toBe("");
  });

  it("accepts small IPv6 blocks as targets and any IPv6 block as an exclusion or scope", () => {
    const parsed = parseTargets("2001:db8::/126\n2001:DB8:0::10");
    expect(parsed.errors).toEqual([]);
    expect([...expandTargets(parsed.specs, AddressSet.fromText("2001:db8::2"))]).toEqual(["2001:db8::1", "2001:db8::3", "2001:db8::10"]);
    expect(parseTargets("2001:db8::/64").errors[0]).toMatch(/too large\. Use \/112/);
    expect(parseTargets("2001:db8::5/126").errors[0]).toMatch(/Did you mean 2001:db8::4\/126/);
    expect(parseTargets("2001:db8::zz").errors[0]).toMatch(/not a valid IPv6/);
    expect(addressListErrors("2001:db8::/32\nfc00::/7")).toEqual([]);
    expect(addressListErrors("2001:db8::/129")).toHaveLength(1);
    const scope = AddressSet.fromText("2001:db8::/32");
    expect(scope.has("2001:DB8:ffff::1")).toBe(true);
    expect(scope.has("2001:db9::1")).toBe(false);
    expect(AddressSet.fromText("10.0.0.0/8\nfc00::/7").has("fd00::1")).toBe(true);
  });
});

// --- CLI parsers ----------------------------------------------------------------

const IOS_VERSION = [
  "Cisco IOS XE Software, Version 17.09.04a",
  "Cisco IOS Software [Cupertino], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.9.4a, RELEASE SOFTWARE (fc3)",
  "access9 uptime is 3 weeks, 2 days, 4 hours, 1 minute",
  "cisco C9300-48P (X86) processor with 1419044K/6147K bytes of memory.",
  "Processor board ID LAB0000S001",
  "Model Number                       : C9300-48P",
  "System Serial Number               : LAB0000S001",
].join("\n");

const JUNOS_VERSION = ["Hostname: br-sw9", "Model: ex4300-48p", "Junos: 21.4R3-S5", "JUNOS OS Kernel 64-bit  [20230315.0b3fd7e_builder_stable_12_214]"].join("\n");

describe("CLI parsers", () => {
  it("read the platform, version, host name, model, and serial from version output", () => {
    expect(parseVersion(IOS_VERSION)).toMatchObject({ platform: "Cisco IOS-XE", vendor: "Cisco", hostname: "access9", model: "C9300-48P", serial: "LAB0000S001", osVersion: "17.09.04a" });
    expect(parseVersion(`${JUNOS_VERSION}\nChassis                                LAB0000S002      EX4300-48P`)).toMatchObject({
      platform: "Junos",
      vendor: "Juniper Networks",
      hostname: "br-sw9",
      model: "ex4300-48p",
      osVersion: "21.4R3-S5",
      serial: "LAB0000S002",
    });
    const eos = parseVersion("Arista DCS-7050SX3-48YC8\nHardware version: 11.00\nSerial number: LAB0000S003\n\nSoftware image version: 4.30.1F\n\nHostname: leaf9\nFQDN: leaf9.example.com");
    expect(eos).toMatchObject({ platform: "Arista EOS", model: "DCS-7050SX3-48YC8", serial: "LAB0000S003", osVersion: "4.30.1F", hostname: "leaf9" });
    const nxos = parseVersion("Cisco Nexus Operating System (NX-OS) Software\n  NXOS: version 10.2(5)\n  cisco Nexus9000 C93180YC-FX Chassis\n  Processor Board ID LAB0000S004\n  Device name: n9k9");
    expect(nxos).toMatchObject({ platform: "Cisco NX-OS", hostname: "n9k9", serial: "LAB0000S004", osVersion: "10.2(5)" });
    expect(parseVersion("Huawei Versatile Routing Platform Software\nVRP (R) software, Version 5.170 (S5720 V200R011C10SPC600)\n sysname agg9")).toMatchObject({ platform: "Huawei VRP", hostname: "agg9", osVersion: "5.170" });
    expect(parseVersion("H3C Comware Software, Version 7.1.070, Release 6616\nH3C S6850-56HF uptime is 1 week")).toMatchObject({ platform: "H3C Comware", model: "S6850-56HF" });
    expect(parseVersion("Linux bastion 6.1.0-18-amd64").platform).toBe("");
    expect(parseVersion("% Invalid input detected at '^' marker.").platform).toBe("");
  });

  it("read interfaces from show interfaces, Junos terse, and display ip interface brief", () => {
    const ios = parseShowInterfaces(
      [
        "GigabitEthernet1/0/1 is up, line protocol is up (connected)",
        "  Hardware is Gigabit Ethernet, address is 0200.0000.0901 (bia 0200.0000.0901)",
        "  Description: uplink to core",
        "  Internet address is 192.0.2.97/30",
        "  MTU 1500 bytes, BW 1000000 Kbit/sec, DLY 10 usec,",
        "GigabitEthernet1/0/2 is administratively down, line protocol is down (disabled)",
        "  Hardware is Gigabit Ethernet, address is 0200.0000.0902 (bia 0200.0000.0902)",
      ].join("\n"),
    );
    expect(ios).toEqual([
      expect.objectContaining({ name: "GigabitEthernet1/0/1", adminStatus: "up", operStatus: "up", mac: "02:00:00:00:09:01", alias: "uplink to core", mtu: 1500, speedMbps: 1000, ipv4: [{ address: "192.0.2.97", prefix: 30 }] }),
      expect.objectContaining({ name: "GigabitEthernet1/0/2", adminStatus: "down", operStatus: "down" }),
    ]);
    const nxos = parseShowInterfaces("Ethernet1/1 is up\nadmin state is up, Dedicated Interface\n  Hardware: 100/1000/10000 Ethernet, address: 0200.0000.0a01 (bia 0200.0000.0a01)\n  Internet Address is 198.51.100.5/31\n");
    expect(nxos[0]).toMatchObject({ name: "Ethernet1/1", adminStatus: "up", mac: "02:00:00:00:0a:01", ipv4: [{ address: "198.51.100.5", prefix: 31 }] });
    const junos = parseJunosTerse(
      [
        "Interface               Admin Link Proto    Local                 Remote",
        "ge-0/0/1                up    up",
        "ge-0/0/1.0              up    up   inet     198.51.100.33/30",
        "                                   inet6    2001:db8:33::1/64",
        "                                            fe80::1/64",
        "lo0                     up    up",
        "lo0.0                   up    up   inet     192.0.2.199         --> 0/0",
      ].join("\n"),
    );
    expect(junos.find((item) => item.name === "ge-0/0/1")).toMatchObject({
      ipv4: [{ address: "198.51.100.33", prefix: 30 }],
      ipv6: [{ address: "2001:db8:33::1", prefix: 64 }],
    });
    expect(junos.find((item) => item.name === "lo0")?.ipv4).toEqual([{ address: "192.0.2.199", prefix: 32 }]);
    const display = parseDisplayIpBrief("Interface                         IP Address/Mask      Physical   Protocol\nVlanif10                          192.0.2.129/25       up         up\nGigabitEthernet0/0/1              unassigned           up         down");
    expect(display).toEqual([expect.objectContaining({ name: "Vlanif10", operStatus: "up", ipv4: [{ address: "192.0.2.129", prefix: 25 }] })]);
  });

  it("read ARP tables in any column order", () => {
    expect(parseArp("Protocol  Address          Age (min)  Hardware Addr   Type   Interface\nInternet  192.0.2.11              5   0200.0000.0b01  ARPA   Vlan10")).toEqual([
      { ip: "192.0.2.11", mac: "02:00:00:00:0b:01", interface: "Vlan10" },
    ]);
    expect(parseArp("MAC Address       Address         Interface         Flags\n02:00:00:00:0b:02 198.51.100.9    ge-0/0/1.0        none")[0]).toMatchObject({ ip: "198.51.100.9", mac: "02:00:00:00:0b:02" });
    expect(parseArp("IP ADDRESS      MAC ADDRESS     EXPIRE(M) TYPE INTERFACE\n192.0.2.130     0200-0000-0b03  20        D-0  GE0/0/1")[0]).toMatchObject({ ip: "192.0.2.130", mac: "02:00:00:00:0b:03", interface: "GE0/0/1" });
  });

  it("read OSPF neighbors and BGP peers from Cisco, Arista, and Junos output", () => {
    const cisco = parseOspfNeighbors("Neighbor ID     Pri   State           Dead Time   Address         Interface\n192.0.2.202       1   FULL/DR         00:00:33    198.51.100.42   GigabitEthernet0/1\n192.0.2.203       1   INIT/DROTHER    00:00:31    198.51.100.43   GigabitEthernet0/1");
    expect(cisco).toEqual([
      expect.objectContaining({ protocol: "ospf", remoteId: "192.0.2.202", remoteAddress: "198.51.100.42", localInterface: "GigabitEthernet0/1", state: "Full", up: true }),
      expect.objectContaining({ remoteAddress: "198.51.100.43", state: "Init", up: false }),
    ]);
    const junos = parseOspfNeighbors("Address          Interface              State     ID               Pri  Dead\n198.51.100.41    ge-0/0/1.0             Full      192.0.2.201      128    36");
    expect(junos[0]).toMatchObject({ remoteAddress: "198.51.100.41", remoteId: "192.0.2.201", localInterface: "ge-0/0/1.0", up: true });

    const ios = parseBgpSummary(
      [
        "BGP router identifier 192.0.2.201, local AS number 65001",
        "Neighbor        V           AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd",
        "203.0.113.45    4        64500    1234    1200       10    0    0 1d02h           42",
        "198.51.100.77   4        65002       0       0        1    0    0 never    Active",
      ].join("\n"),
    );
    expect(ios).toEqual([
      expect.objectContaining({ protocol: "bgp", remoteAddress: "203.0.113.45", remoteAs: 64500, state: "Established", up: true }),
      expect.objectContaining({ remoteAddress: "198.51.100.77", remoteAs: 65002, state: "Active", up: false }),
    ]);
    const eos = parseBgpSummary("  Neighbor         V  AS           MsgRcvd   MsgSent  InQ OutQ  Up/Down State   PfxRcd PfxAcc\n  198.51.100.46    4  65003            100       100    0    0    1d01h Estab   5      5");
    expect(eos[0]).toMatchObject({ remoteAs: 65003, state: "Established", up: true });
    const junosBgp = parseBgpSummary("Peer                     AS      InPkt     OutPkt    OutQ   Flaps Last Up/Dwn State|#Active/Received/Accepted/Damped...\n203.0.113.45          64500       1000       1000       0       0     1d 2:03:04 Establ\n  inet.0: 10/12/12/0\n2001:db8:45::1        64500          0          0       0       0        1:00 Idle");
    expect(junosBgp).toEqual([
      expect.objectContaining({ remoteAddress: "203.0.113.45", remoteAs: 64500, up: true }),
      expect.objectContaining({ remoteAddress: "2001:db8:45::1", state: "Idle", up: false }),
    ]);
  });

  it("read LLDP from Junos and from Huawei and H3C display output, and IPv6 management addresses", () => {
    const junos = parseJunosLldp(
      "Local Interface    Parent Interface    Chassis Id          Port info          System Name\nge-0/0/47          -                   02:00:00:00:0c:01   ge-0/0/1           br-rtr9\nxe-0/1/0           ae0                 02:00:00:00:0c:02   Ethernet49/1       spine9.example.com\n",
    );
    expect(junos).toEqual([
      expect.objectContaining({ localInterface: "ge-0/0/47", remoteChassisId: "02:00:00:00:0c:01", remoteInterface: "ge-0/0/1", remoteName: "br-rtr9", remoteIp: "" }),
      expect.objectContaining({ localInterface: "xe-0/1/0", remoteName: "spine9.example.com", remoteInterface: "Ethernet49/1" }),
    ]);
    const huawei = parseDisplayLldp(
      [
        "GigabitEthernet0/0/1 has 1 neighbor(s):",
        "",
        "Neighbor index :1",
        "Chassis type   :macAddress",
        "Chassisid      :0200-0000-0c03",
        "Port ID type   :interfaceName",
        "Portid         :GigabitEthernet0/0/2",
        "System name         :acc9",
        "System description  :Huawei Versatile Routing Platform Software",
        "System capabilities enabled     :bridge router",
        "Management address type  :ipv4",
        "Management address : 192.0.2.140",
      ].join("\n"),
    );
    expect(huawei).toEqual([expect.objectContaining({ localInterface: "GigabitEthernet0/0/1", remoteName: "acc9", remoteInterface: "GigabitEthernet0/0/2", remoteIp: "192.0.2.140", remoteChassisId: "02:00:00:00:0c:03" })]);
    const comware = parseDisplayLldp(
      [
        "LLDP neighbor-information of port 1[GigabitEthernet1/0/1]:",
        "  LLDP agent nearest-bridge:",
        "  LLDP neighbor index : 1",
        "  Chassis type        : MAC address",
        "  Chassis ID          : 0200-0000-0c04",
        "  Port ID type        : Interface name",
        "  Port ID             : GigabitEthernet1/0/2",
        "  System name         : sw9",
        "  Management address type           : IPv6",
        "  Management address                : 2001:DB8::9",
      ].join("\n"),
    );
    expect(comware[0]).toMatchObject({ localInterface: "GigabitEthernet1/0/1", remoteName: "sw9", remoteIp: "2001:db8::9" });
    expect(parseCdpDetail("Device ID: v6only.example.com\n  IPv6 address: 2001:DB8::21  (global unicast)\nInterface: Gi1/0/5,  Port ID (outgoing port): Gi0/1\n")[0]!.remoteIp).toBe("2001:db8::21");
    expect(parseLldpDetail("Local Intf: Gi1/0/6\nChassis id: 0200.0000.0c05\nPort id: Gi0/2\nSystem Name: v6sw.example.com\nManagement Addresses:\n    IPV6: 2001:DB8::22\n")[0]!.remoteIp).toBe("2001:db8::22");
  });

  it("pick a command set by platform", () => {
    expect(profileFor("Cisco IOS-XE").neighbors.map((item) => item.command)).toEqual(["show cdp neighbors detail", "show lldp neighbors detail"]);
    expect(profileFor("Cisco NX-OS").id).toBe("nxos");
    expect(profileFor("Arista EOS").neighbors.map((item) => item.command)).toEqual(["show lldp neighbors detail"]);
    expect(profileFor("Junos").neighbors.map((item) => item.command)).toEqual(["show lldp neighbors"]);
    expect(profileFor("Huawei VRP").neighbors.map((item) => item.command)).toEqual(["display lldp neighbor"]);
    expect(profileFor("H3C Comware").neighbors.map((item) => item.command)).toEqual(["display lldp neighbor-information verbose"]);
    expect(profileFor("FortiOS").id).toBe("fortios");
    expect(profileFor("PAN-OS").id).toBe("panos");
    expect(profileFor("MikroTik RouterOS").id).toBe("routeros");
    expect(profileFor("SonicOS").id).toBe("generic");
  });
});

// --- collectors -------------------------------------------------------------------

describe("SNMP collectors", () => {
  it("read IPv6 addresses, IPv6 management addresses, the ARP table, and BGP and OSPF neighbors", async () => {
    const agent = syntheticDevice({
      sysName: "rtr9.example.com",
      sysObjectId: "1.3.6.1.4.1.9.1.1",
      sysDescr: "Cisco IOS Software, ISR4000 Software, Version 17.6.5",
      interfaces: [
        { ifIndex: 1, name: "GigabitEthernet0/0/0", ip: "198.51.100.41", mask: "255.255.255.252", ipv6: "2001:db8:41::1/64" },
        { ifIndex: 2, name: "GigabitEthernet0/0/1", ip: "203.0.113.46", mask: "255.255.255.252" },
      ],
      lldp: [{ localPort: 1, remoteName: "v6peer.example.com", remotePort: "Ethernet1", remoteIp: "2001:db8:41::2" }],
      arp: [{ ifIndex: 1, ip: "198.51.100.42", mac: "02:00:00:00:0d:01" }],
      bgp: [{ remote: "203.0.113.45", as: 64500 }],
      ospf: [{ address: "198.51.100.42", routerId: "192.0.2.202" }],
      community: COMMUNITY,
    });
    const client = fakeSnmpFactory({ "198.51.100.41": agent })("198.51.100.41", { kind: "snmp_v2c", id: 1, name: "c", community: COMMUNITY }, { port: 161, retries: 0, timeoutMs: 100 });
    const device = await collectDevice(client, "198.51.100.41", await collectSystem(client), { arp: true });
    expect(device.interfaces[0]!.ipv6).toEqual([{ address: "2001:db8:41::1", prefix: 64 }]);
    expect(device.neighbors[0]!.remoteIp).toBe("2001:db8:41::2");
    expect(device.arp).toEqual([{ ip: "198.51.100.42", mac: "02:00:00:00:0d:01", interface: "GigabitEthernet0/0/0" }]);
    expect(device.routingPeers).toEqual([
      expect.objectContaining({ protocol: "bgp", remoteAddress: "203.0.113.45", remoteAs: 64500, state: "Established", up: true, localInterface: "GigabitEthernet0/0/1" }),
      expect.objectContaining({ protocol: "ospf", remoteAddress: "198.51.100.42", remoteId: "192.0.2.202", state: "Full", up: true, localInterface: "GigabitEthernet0/0/0" }),
    ]);
    const quiet = await collectDevice(client, "198.51.100.41", undefined, { arp: false });
    expect(quiet.arp).toEqual([]);
  });
});

// --- SSH-only discovery and command sets ----------------------------------------

/** A fake SSH runner: per address, the output of each command. Other addresses refuse the connection. */
function sshLab(devices: Record<string, Record<string, string>>, seen: { host: string; commands: string[]; connectTimeoutMs?: number }[] = []): SshRunner {
  return {
    async run(host, _port, _credential, commands, _known, _timeout, connectTimeoutMs) {
      seen.push({ host, commands, ...(connectTimeoutMs === undefined ? {} : { connectTimeoutMs }) });
      const device = devices[host];
      if (!device) throw Object.assign(new Error(`connect ECONNREFUSED ${host}:22`), { code: "ECONNREFUSED" });
      return { hostKey: `SHA256:placeholder-${host}`, outputs: Object.fromEntries(commands.map((command) => [command, device[command] ?? "% Invalid input detected at '^' marker."])) };
    },
  };
}

const SSH_ONLY_IOS: Record<string, string> = {
  [VERSION_COMMANDS.show]: IOS_VERSION,
  "show interfaces": "GigabitEthernet1/0/1 is up, line protocol is up (connected)\n  Hardware is Gigabit Ethernet, address is 0200.0000.0901 (bia 0200.0000.0901)\n  Internet address is 192.0.2.97/30\nVlan100 is up, line protocol is up\n  Internet address is 192.0.2.90/24\n",
  "show cdp neighbors detail": "Device ID: core1.example.com\n  IP address: 192.0.2.1\nPlatform: cisco C9500-48Y4C,  Capabilities: Router Switch\nInterface: GigabitEthernet1/0/1,  Port ID (outgoing port): TenGigabitEthernet1/0/9\n",
  "show lldp neighbors detail": "",
  "show ip ospf neighbor": "",
  "show ip bgp summary": "% BGP not active\n",
};

const SSH_ONLY_JUNOS: Record<string, string> = {
  [VERSION_COMMANDS.show]: JUNOS_VERSION,
  "show chassis hardware": "Hardware inventory:\nItem             Version  Part number  Serial number     Description\nChassis                                LAB0000S002      EX4300-48P",
  "show interfaces terse": "Interface               Admin Link Proto    Local                 Remote\nge-0/0/47               up    up\nirb.0                   up    up   inet     198.51.100.91/24",
  "show lldp neighbors": "Local Interface    Parent Interface    Chassis Id          Port info          System Name\nge-0/0/47          -                   02:00:00:00:0c:01   ge-0/0/1           br-rtr1\n",
};

describe("SSH discovery", () => {
  it("polls a device that answers only SSH, picking the command set from its version output", async () => {
    const seen: { host: string; commands: string[]; connectTimeoutMs?: number }[] = [];
    // Port 22 answers on the two SSH devices only (#108): the third address is never kept waiting for SSH.
    const tcpProbe = tableTcpProbe({ "192.0.2.90": { 22: "open" }, "198.51.100.91": { 22: "open" } });
    const { admin, sshId } = await setup({}, { sshRunner: sshLab({ "192.0.2.90": SSH_ONLY_IOS, "198.51.100.91": SSH_ONLY_JUNOS }, seen), tcpProbe });
    const { run, log, networkId } = await scan(admin, { targets: "192.0.2.90\n198.51.100.91\n198.51.100.92", sshCredentialIds: [sshId], sshDiscovery: true });
    expect(run).toMatchObject({ status: "completed", devicesFound: 2 });
    expect(log).toMatch(/Scanning 3 addresses with SSH discovery \(1 SSH credential\)/);
    expect(log).toMatch(/192\.0\.2\.90: no SNMP answer; signed in over SSH with Lab SSH and read it with the Cisco IOS and IOS-XE commands/);
    expect(log).toMatch(/198\.51\.100\.91: access9|198\.51\.100\.91: br-sw9, Junos, over SSH/);
    // An address with nothing on port 22 gets no log line of its own.
    expect(log).not.toMatch(/198\.51\.100\.92/);
    expect(seen.find((call) => call.host === "198.51.100.92")).toBeUndefined();
    expect(seen.find((call) => call.host === "192.0.2.90")?.connectTimeoutMs).toBeLessThanOrEqual(10000);

    const ios = await deviceByName(admin, "access9");
    expect(ios.device).toMatchObject({ polledVia: "ssh", platform: "Cisco IOS-XE", vendor: "Cisco", osVersion: "17.09.04a", model: "C9300-48P", serial: "LAB0000S001", snmpVersion: "" });
    expect(ios.interfaces.map((item: { name: string }) => item.name)).toEqual(["GigabitEthernet1/0/1", "Vlan100"]);
    expect(ios.neighbors[0]).toMatchObject({ source: "ssh", protocol: "cdp", remoteName: "core1.example.com", remoteIp: "192.0.2.1" });
    const iosCommands = seen.filter((call) => call.host === "192.0.2.90").flatMap((call) => call.commands);
    expect(iosCommands).toEqual(["show version", "show interfaces", "show cdp neighbors detail", "show lldp neighbors detail", "show ap summary", "show crypto ipsec sa", "show crypto ikev2 sa", "show crypto isakmp sa", "show ip ospf neighbor", "show ip bgp summary", "show ipv6 ospf neighbor", "show bgp ipv6 unicast summary", "show ip bgp vpnv4 all neighbors | include BGP neighbor is|remote router ID|BGP state|Local host:", "show bgp vpnv6 unicast all neighbors | include BGP neighbor is|remote router ID|BGP state|Local host:", "show etherchannel summary", "show ip vrf interfaces", "show vlan brief", "show interfaces trunk"]);
    // Read-only: every command shows, displays, gets, or prints.
    for (const call of seen) for (const command of call.commands) expect(command).toMatch(READ_ONLY);

    const junos = await deviceByName(admin, "br-sw9");
    expect(junos.device).toMatchObject({ polledVia: "ssh", platform: "Junos", vendor: "Juniper Networks", serial: "LAB0000S002" });
    expect(junos.neighbors[0]).toMatchObject({ localInterface: "ge-0/0/47", remoteName: "br-rtr1", remoteInterface: "ge-0/0/1" });
    expect(junos.device.sshHostKey).toBe("SHA256:placeholder-198.51.100.91");

    // Rescanning matches the same devices instead of adding new ones.
    await admin.post(`/api/networks/${networkId}/scan`).send();
    await test!.ctx.discovery.idle();
    expect((await admin.get("/api/devices")).body.total).toBe(2);
  });

  it("falls back to display version, and skips an SSH host that is not a known network operating system", async () => {
    const seen: { host: string; commands: string[] }[] = [];
    const vrp = {
      [VERSION_COMMANDS.display]: "Huawei Versatile Routing Platform Software\nVRP (R) software, Version 5.170 (S5720 V200R011C10SPC600)\nHUAWEI S5720-28X-SI-AC Routing Switch uptime is 1 week",
      "display current-configuration | include sysname": " sysname agg9",
      "display ip interface brief": "Interface    IP Address/Mask   Physical  Protocol\nVlanif10     192.0.2.140/25    up        up",
      "display lldp neighbor": "",
    };
    const { admin, snmpId, sshId } = await setup({}, { sshRunner: sshLab({ "192.0.2.140": vrp, "192.0.2.141": { [VERSION_COMMANDS.show]: "Linux bastion 6.1.0-18-amd64" } }, seen) });
    const { run, log } = await scan(admin, { targets: "192.0.2.140-141", snmpCredentialIds: [snmpId], sshCredentialIds: [sshId], sshDiscovery: true });
    expect(run.devicesFound).toBe(1);
    expect(seen.filter((call) => call.host === "192.0.2.140").map((call) => call.commands[0])).toEqual(["show version", "display version", "display current-configuration | include sysname"]);
    expect(log).toMatch(
      /192\.0\.2\.141: signed in over SSH with Lab SSH, but no version command \(show version, display version, show system info, get system status, \/system resource print\) names a network operating system NerdPoll knows\. Skipped\./,
    );
    // Each version command is tried in turn, then nothing else is sent.
    expect(seen.filter((call) => call.host === "192.0.2.141").map((call) => call.commands)).toEqual([["show version"], ["display version"], ["show system info"], ["get system status"], ["/system resource print"]]);
    const agg = await deviceByName(admin, "agg9");
    expect(agg.device).toMatchObject({ platform: "Huawei VRP", polledVia: "ssh" });
    expect(agg.interfaces[0]).toMatchObject({ name: "Vlanif10", ipv4: [{ address: "192.0.2.140", prefix: 25 }] });
  });

  it("uses the vendor's own neighbor command when SSH adds neighbors to an SNMP device", async () => {
    const seen: { host: string; commands: string[] }[] = [];
    const junos = syntheticDevice({
      sysName: "br-sw8.example.com",
      sysObjectId: "1.3.6.1.4.1.2636.1.1.1.2.29",
      sysDescr: "Juniper Networks, Inc. ex4300-48p Ethernet Switch, kernel JUNOS 21.4R3-S5",
      interfaces: [{ ifIndex: 547, name: "ge-0/0/47", ip: "198.51.100.92" }],
      community: COMMUNITY,
    });
    const { admin, snmpId, sshId } = await setup({ "198.51.100.92": junos }, { sshRunner: sshLab({ "198.51.100.92": SSH_ONLY_JUNOS }, seen) });
    const { log } = await scan(admin, { targets: "198.51.100.92", snmpCredentialIds: [snmpId], sshCredentialIds: [sshId], sshMode: "fallback" });
    expect(seen.map((call) => call.commands)).toEqual([["show lldp neighbors", "show security ipsec security-associations detail", "show security ike security-associations detail"]]);
    expect(log).toMatch(/SSH with Lab SSH \(Juniper Junos commands\) found 1 neighbor/);
    const device = await deviceByName(admin, "br-sw8.example.com");
    expect(device.device.polledVia).toBe("snmp");
    expect(device.neighbors[0]).toMatchObject({ source: "ssh", remoteName: "br-rtr1" });
  });

  it("validates SSH discovery settings", async () => {
    const { admin, sshId } = await setup({});
    const bad = async (body: Record<string, unknown>) => (await admin.post("/api/networks").send({ name: "N", targets: "192.0.2.0/30", ...body })).body.error as string;
    expect(await bad({})).toMatch(/at least one SNMP credential, or turn on SSH discovery/);
    expect(await bad({ sshDiscovery: true })).toMatch(/Choose an SSH credential, or turn SSH discovery off/);
    expect(await bad({ sshDiscovery: "yes", sshCredentialIds: [sshId] })).toMatch(/sshDiscovery/);
    const ok = await admin.post("/api/networks").send({ name: "N", targets: "192.0.2.0/30", sshDiscovery: true, sshCredentialIds: [sshId] });
    expect(ok.status).toBe(201);
    expect(ok.body.network).toMatchObject({ sshDiscovery: true, snmpCredentialIds: [] });
  });
});

// --- neighbors without an address ----------------------------------------------

describe("neighbors that report no management address", () => {
  it("finds the address in the ARP table, then in DNS, and crawls to it", async () => {
    const core = syntheticDevice({
      sysName: "core9.example.com",
      sysObjectId: "1.3.6.1.4.1.9.1.2494",
      sysDescr: "Cisco IOS Software, IOS-XE Software, Version 17.9.4a",
      interfaces: [
        { ifIndex: 1, name: "TenGigabitEthernet1/0/1" },
        { ifIndex: 2, name: "TenGigabitEthernet1/0/2" },
        { ifIndex: 3, name: "TenGigabitEthernet1/0/3" },
        { ifIndex: 10, name: "Vlan10", ip: "192.0.2.1" },
      ],
      lldp: [
        { localPort: 1, remoteName: "acc-arp.example.com", remotePort: "Gi1/1/1", chassisMac: "02:00:00:00:0e:01" },
        { localPort: 2, remoteName: "acc-dns.example.com", remotePort: "Gi1/1/1", chassisMac: "02:00:00:00:0e:02" },
        { localPort: 3, remoteName: "acc-none.example.com", remotePort: "Gi1/1/1", chassisMac: "02:00:00:00:0e:03" },
      ],
      arp: [{ ifIndex: 10, ip: "192.0.2.31", mac: "02:00:00:00:0e:01" }],
      community: COMMUNITY,
    });
    const access = (name: string, ip: string) =>
      syntheticDevice({ sysName: name, sysObjectId: "1.3.6.1.4.1.9.1.2588", sysDescr: "Cisco IOS Software, IOS-XE Software, Version 17.6.5", interfaces: [{ ifIndex: 1, name: "Vlan100", ip }], community: COMMUNITY });
    const { admin, snmpId } = await setup(
      { "192.0.2.1": core, "192.0.2.31": access("acc-arp.example.com", "192.0.2.31"), "192.0.2.32": access("acc-dns.example.com", "192.0.2.32") },
      { resolver: { "acc-dns.example.com": ["192.0.2.32"] } },
    );
    const { run, log } = await scan(admin, { targets: "192.0.2.1", snmpCredentialIds: [snmpId], crawlNeighbors: true, crawlScope: "192.0.2.0/24" });
    expect(run).toMatchObject({ status: "completed", devicesFound: 3 });
    expect(log).toContain("LLDP neighbor acc-arp.example.com reports no management address; its MAC 02:00:00:00:0e:01 is 192.0.2.31 in the ARP table.");
    expect(log).toContain("LLDP neighbor acc-dns.example.com reports no management address; DNS gives 192.0.2.32.");
    expect(log).toContain("LLDP neighbor acc-none.example.com reports no management address, is not in the ARP table, and does not resolve.");
    expect(log).toMatch(/following LLDP neighbor acc-arp\.example\.com at 192\.0\.2\.31/);
    const detail = await deviceByName(admin, "core9.example.com");
    const sources = Object.fromEntries(detail.neighbors.map((item: { remoteName: string; remoteIpSource: string }) => [item.remoteName, item.remoteIpSource]));
    expect(sources).toEqual({ "acc-arp.example.com": "arp", "acc-dns.example.com": "dns", "acc-none.example.com": "" });
  });
});

// --- IPv6 and host names with several addresses ----------------------------------

describe("IPv6 and host names", () => {
  it("tries every address a name resolves to, polls IPv6 targets, and crawls IPv6 neighbors in scope", async () => {
    const dual = syntheticDevice({
      sysName: "dual9.example.com",
      sysObjectId: "1.3.6.1.4.1.30065.1.3011",
      sysDescr: "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8",
      interfaces: [
        { ifIndex: 1, name: "Ethernet1" },
        { ifIndex: 999001, name: "Management1", ipv6: "2001:db8:9::10/64" },
      ],
      lldp: [{ localPort: 1, remoteName: "v6leaf.example.com", remotePort: "Ethernet49/1", remoteIp: "2001:db8:9::11" }],
      community: COMMUNITY,
    });
    const leaf = syntheticDevice({
      sysName: "v6leaf.example.com",
      sysObjectId: "1.3.6.1.4.1.30065.1.3011",
      sysDescr: "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8",
      interfaces: [
        { ifIndex: 49001, name: "Ethernet49/1" },
        { ifIndex: 999001, name: "Management1", ipv6: "2001:db8:9::11/64" },
      ],
      lldp: [{ localPort: 49001, remoteName: "dual9.example.com", remotePort: "Ethernet1", remoteIp: "2001:db8:9::10" }],
      community: COMMUNITY,
    });
    // The name's IPv4 address is silent; its IPv6 address answers.
    const { admin, calls, snmpId } = await setup({ "2001:db8:9::10": dual, "2001:db8:9::11": leaf }, { resolver: { "dual9.example.com": ["192.0.2.240", "2001:DB8:9::10"] } });
    const { run, log, networkId } = await scan(admin, { targets: "dual9.example.com", snmpCredentialIds: [snmpId], crawlNeighbors: true, crawlScope: "2001:db8::/32" });
    expect(run).toMatchObject({ status: "completed", devicesFound: 2 });
    expect(log).toContain("dual9.example.com: resolves to 192.0.2.240, 2001:db8:9::10; trying each until one answers.");
    expect(log).toMatch(/following LLDP neighbor v6leaf\.example\.com at 2001:db8:9::11/);
    expect(calls.slice(0, 2)).toEqual(["192.0.2.240", "2001:db8:9::10"]);
    const detail = await deviceByName(admin, "dual9.example.com");
    expect(detail.device.managementIp).toBe("2001:db8:9::10");
    expect(detail.interfaces.find((item: { name: string }) => item.name === "Management1").ipv6).toEqual([{ address: "2001:db8:9::10", prefix: 64 }]);
    const json = buildNetworkJson(test!.ctx.devices.forNetwork(networkId));
    expectValidNetworkJson(json);
    expect(json.links).toHaveLength(1);
    expect(json.interfaces).toEqual(expect.arrayContaining([expect.objectContaining({ device: "dual9", name: "Management1", ipv6: [{ address: "2001:db8:9::10", prefix: 64 }] })]));

    const none = await scan(admin, { name: "Missing", targets: "nowhere.example.com", snmpCredentialIds: [snmpId] });
    expect(none.log).toContain("nowhere.example.com: the name did not resolve, or every address it resolves to is excluded.");
  });
});

// --- links CDP and LLDP do not show --------------------------------------------------

describe("routed links", () => {
  it("collects OSPF and BGP neighbors, crawls OSPF neighbors, and draws OSPF, BGP, and subnet links", async () => {
    const rtrA = syntheticDevice({
      sysName: "wan-a.example.com",
      sysObjectId: "1.3.6.1.4.1.9.1.1",
      sysDescr: "Cisco IOS Software, ISR4000 Software, Version 17.6.5",
      interfaces: [
        { ifIndex: 1, name: "GigabitEthernet0/0/0", ip: "198.51.100.41", mask: "255.255.255.252" },
        { ifIndex: 2, name: "GigabitEthernet0/0/1", ip: "203.0.113.46", mask: "255.255.255.252" },
        { ifIndex: 3, name: "GigabitEthernet0/0/2", ip: "198.51.100.49", mask: "255.255.255.252" },
        { ifIndex: 9, name: "Loopback0", ip: "192.0.2.201", mask: "255.255.255.255" },
      ],
      ospf: [{ address: "198.51.100.42", routerId: "192.0.2.202" }],
      bgp: [
        { remote: "203.0.113.45", as: 64500 },
        { remote: "198.51.100.77", as: 65002, state: 3 },
      ],
      community: COMMUNITY,
    });
    const rtrB = syntheticDevice({
      sysName: "wan-b.example.com",
      sysObjectId: "1.3.6.1.4.1.9.1.1",
      sysDescr: "Cisco IOS Software, ISR4000 Software, Version 17.6.5",
      interfaces: [
        { ifIndex: 1, name: "GigabitEthernet0/0/0", ip: "198.51.100.42", mask: "255.255.255.252" },
        { ifIndex: 9, name: "Loopback0", ip: "192.0.2.202", mask: "255.255.255.255" },
      ],
      ospf: [{ address: "198.51.100.41", routerId: "192.0.2.201" }],
      community: COMMUNITY,
    });
    const fw = syntheticDevice({
      sysName: "fw9.example.com",
      sysObjectId: "1.3.6.1.4.1.12356.101.1.1004",
      sysDescr: "FortiGate-100F v7.2.8,build1639,240313 (GA.M)",
      interfaces: [{ ifIndex: 1, name: "wan1", ip: "198.51.100.50", mask: "255.255.255.252" }],
      community: COMMUNITY,
    });
    const { admin, snmpId } = await setup({ "198.51.100.41": rtrA, "198.51.100.42": rtrB, "198.51.100.50": fw });
    const { run, log, networkId } = await scan(admin, { targets: "198.51.100.41\n198.51.100.50", snmpCredentialIds: [snmpId], crawlNeighbors: true, crawlScope: "198.51.100.0/24" });
    expect(run).toMatchObject({ status: "completed", devicesFound: 3 });
    expect(log).toMatch(/198\.51\.100\.41: wan-a\.example\.com, Cisco IOS-XE, 4 interfaces, 0 neighbors, 3 routing neighbors/);
    expect(log).toContain("198.51.100.41: following OSPF neighbor 198.51.100.42.");
    expect(log).toContain("198.51.100.41: not following 1 neighbor outside the crawl scope: 203.0.113.45.");
    // An idle BGP peer is not followed.
    expect(log).not.toContain("198.51.100.77.");

    const a = await deviceByName(admin, "wan-a.example.com");
    expect(a.routingPeers).toEqual([
      expect.objectContaining({ protocol: "bgp", remoteAddress: "198.51.100.77", state: "Active", up: false, knownDeviceId: null }),
      expect.objectContaining({ protocol: "bgp", remoteAddress: "203.0.113.45", remoteAs: 64500, state: "Established", up: true, localInterface: "GigabitEthernet0/0/1" }),
      expect.objectContaining({ protocol: "ospf", remoteAddress: "198.51.100.42", remoteId: "192.0.2.202", state: "Full", knownDeviceId: expect.any(Number) }),
    ]);
    expect(a.links).toEqual(
      expect.arrayContaining([
        { kind: "ospf", label: "OSPF", inferred: true, localInterface: "GigabitEthernet0/0/0", remoteDeviceId: expect.any(Number), remoteName: "wan-b.example.com", remoteInterface: "GigabitEthernet0/0/0", members: [], blocked: [] },
        { kind: "bgp", label: "BGP AS 64500", inferred: true, localInterface: "GigabitEthernet0/0/1", remoteDeviceId: null, remoteName: "203.0.113.45", remoteInterface: "203.0.113.45", members: [], blocked: [] },
        { kind: "subnet", label: "subnet 198.51.100.48/30", inferred: true, localInterface: "GigabitEthernet0/0/2", remoteDeviceId: expect.any(Number), remoteName: "fw9.example.com", remoteInterface: "wan1", members: [], blocked: [] },
      ]),
    );
    // The OSPF pair is not drawn twice (once from each end, once again as a subnet).
    expect(a.links).toHaveLength(3);

    const json = buildNetworkJson(test!.ctx.devices.forNetwork(networkId));
    expectValidNetworkJson(json);
    expect(json.links).toHaveLength(3);
    // Both routers are read at once: which was stored first, and so is end a of the subnet's link, is not decided.
    const fromWanA = json.links.map((link) => (link.b.device === "wan-a" ? { ...link, a: link.b, b: link.a } : link));
    expect(fromWanA).toEqual(
      expect.arrayContaining([
        { a: { device: "wan-a", interface: "GigabitEthernet0/0/0" }, b: { device: "wan-b", interface: "GigabitEthernet0/0/0" }, label: "OSPF", inferred: true },
        { a: { device: "wan-a", interface: "GigabitEthernet0/0/1" }, b: { device: "203.0.113.45", interface: "203.0.113.45" }, label: "BGP AS 64500", inferred: true },
        { a: { device: "wan-a", interface: "GigabitEthernet0/0/2" }, b: { device: "fw9", interface: "wan1" }, label: "subnet 198.51.100.48/30", inferred: true },
      ]),
    );
    expect(json.devices.find((device) => device.name === "203.0.113.45")).toEqual({ name: "203.0.113.45", platform: "BGP peer, AS 64500", role: "router", managementIp: "203.0.113.45" });
  });

  it("draws no subnet link for a LAN, a loopback, or a pair CDP or LLDP already joins", () => {
    const device = (id: number, name: string) => ({ id, sys_name: name, management_ip: `192.0.2.${id}`, hostname: "", platform: "", model: "", role: "", site: "" }) as never;
    const iface = (deviceId: number, name: string, ipv4: string) => ({ device_id: deviceId, name, descr: name, alias: "", speed_mbps: null, admin_status: "up", oper_status: "up", ipv4, ipv6: "[]" }) as never;
    const json = buildNetworkJson({
      devices: [device(1, "a"), device(2, "b"), device(3, "c")],
      interfaces: [
        iface(1, "Vlan10", JSON.stringify([{ address: "192.0.2.1", prefix: 24 }])),
        iface(2, "Vlan10", JSON.stringify([{ address: "192.0.2.2", prefix: 24 }])),
        iface(1, "Lo0", JSON.stringify([{ address: "192.0.2.101", prefix: 32 }])),
        iface(3, "Lo0", JSON.stringify([{ address: "192.0.2.101", prefix: 32 }])),
        iface(1, "Gi0/1", JSON.stringify([{ address: "198.51.100.1", prefix: 31 }])),
        iface(2, "Gi0/1", JSON.stringify([{ address: "198.51.100.0", prefix: 31 }])),
      ],
      neighbors: [
        { device_id: 1, protocol: "lldp", local_interface: "Gi0/1", remote_name: "b", remote_interface: "Gi0/1", remote_ip: "", remote_chassis_id: "", remote_platform: "", remote_capabilities: "" } as never,
      ],
    });
    expect(json.links).toEqual([{ a: { device: "a", interface: "Gi0/1" }, b: { device: "b", interface: "Gi0/1" } }]);
  });
});
