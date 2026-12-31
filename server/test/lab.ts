// The acceptance lab: the real NerdPoll app with synthetic devices behind the
// SNMP and SSH seams, a fake AWS account, a fake Azure tenant, and a fake GCP
// service account behind the cloud seams, TLS servers on loopback for crypto
// scans, and a fake NerdGram (also a webhook endpoint) on loopback.
// Nothing is sent on the network: SNMP, SSH, AWS, Azure, and GCP are answered in memory, and the NerdGram listens on 127.0.0.1 only. The browser suite in e2e/ runs docs/acceptance.md against it.
//
//   npm run build --prefix client
//   npm run lab --prefix server
//
// Open http://127.0.0.1:8795 and sign in as admin with Placeholder-Lab-Pass-1.
// Data lives in a temporary folder that is removed on exit, unless LAB_DATA
// names a folder to keep. LAB_PORT changes the port, LAB_NERDGRAM_PORT the
// fake NerdGram's (8796).
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { httpAiFactory } from "../src/ai/http.js";
import { CryptoScanService } from "../src/crypto/service.js";
import { openDataDatabase } from "../src/db/database.js";
import { startDueCryptoScans, startScheduler } from "../src/scheduler.js";
import { SSH_COMMANDS } from "../src/discovery/poller.js";
import { DiscoveryService } from "../src/discovery/service.js";
import { tableResolver } from "../src/discovery/resolve.js";
import { tableTcpProbe, type TcpProbe } from "../src/discovery/tcp.js";
import { SnmpTimeoutError, type SnmpClientFactory } from "../src/discovery/snmp.js";
import { HostKeyMismatchError, type SshRunner } from "../src/discovery/ssh.js";
import { SecretBox } from "../src/security/secretBox.js";
import { fakeAwsFactory, labAwsAccount } from "./fakeAws.js";
import { fakeAzureFactory, labAzureGovTenant, labAzureTenant } from "./fakeAzure.js";
import { fakeControllers } from "./fakeControllers.js";
import { fakeGcpFactory, labGcpAccount } from "./fakeGcp.js";
import { careful, FakeAi } from "./fakeAi.js";
import { startCryptoLab } from "./cryptoLab.js";
import { startGnmiLab } from "./gnmiLab.js";
import { createFakeNerdgram, type FakeCable, type FakeDiagnostic } from "./fakeNerdgram.js";
import { createFakeNetbox } from "./fakeNetbox.js";
import { FakeOidc, type FakeOidcMode, type FakeOidcUser } from "./fakeOidc.js";
import { depthDevices } from "./depthLab.js";
import { fakeSnmpFactory, syntheticDevice, type FakeAgent } from "./helpers.js";
import { PLATFORM_DEVICES } from "./platformLab.js";
import { SSH_DEPTH_DEVICES } from "./sshDepthLab.js";

/** The lab's SNMPv2c community. Any SNMPv3 user and passphrases also answer. */
export const LAB_COMMUNITY = "placeholder-lab";
/** The built-in admin's first password in the lab. A placeholder, like every test password. */
export const LAB_ADMIN_PASSWORD = "Placeholder-Lab-Pass-1";
/** Tokens the fake NerdGram accepts: one that can write diagrams, one that can only read. */
export const LAB_NERDGRAM_TOKEN = "placeholder-lab-token";
export const LAB_NERDGRAM_READONLY_TOKEN = "placeholder-lab-readonly";
/** Tokens the lab's fake NetBox accepts: one that can write, one that can only read. */
export const LAB_NETBOX_TOKEN = "placeholder-lab-netbox-token";
/** The key the fake Anthropic, OpenAI, and xAI take (#199). */
export const LAB_AI_KEY = "placeholder-lab-ai-key";
export const LAB_NETBOX_READONLY_TOKEN = "placeholder-lab-netbox-readonly";

type Spec = Parameters<typeof syntheticDevice>[0];
const agents: Record<string, FakeAgent> = {};
const add = (ip: string, spec: Omit<Spec, "community">) => (agents[ip] = syntheticDevice({ ...spec, community: LAB_COMMUNITY }));
const IOSXE = (version: string) => `Cisco IOS Software, Catalyst L3 Switch Software (CAT9K_IOSXE), IOS-XE Software, Version ${version}`;
const EOS = "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8";

const HQ_VLANS = [
  { id: 1, name: "default" },
  { id: 10, name: "USERS" },
  { id: 20, name: "VOICE" },
  { id: 100, name: "MGMT" },
];

// HQ: a core, two distribution switches, two access switches, a firewall, and a UPS.
add("192.0.2.1", {
  sysName: "core1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.2494", sysDescr: IOSXE("17.9.4a"), model: "C9500-48Y4C", serial: "LAB0000A001",
  interfaces: [
    { ifIndex: 1, name: "TenGigabitEthernet1/0/1" },
    { ifIndex: 2, name: "TenGigabitEthernet1/0/2" },
    { ifIndex: 3, name: "TenGigabitEthernet1/0/3" },
    { ifIndex: 10, name: "Vlan10", ip: "192.0.2.1" },
  ],
  lldp: [
    { localPort: 1, remoteName: "dist1.example.com", remotePort: "Ethernet49/1", remoteIp: "192.0.2.11" },
    { localPort: 2, remoteName: "dist2.example.com", remotePort: "Ethernet49/1", remoteIp: "192.0.2.12" },
  ],
  // Outside the HQ targets and outside a default crawl scope.
  cdp: [{ ifIndex: 3, remoteName: "isp-edge.example.net", remotePort: "GigabitEthernet0/0/0", remoteIp: "203.0.113.1", platform: "cisco ASR1001-X" }],
  // The gateway of VLAN 10: its ARP table names the hosts on access1 (endpoints, #34).
  arp: [
    { ifIndex: 10, ip: "192.0.2.161", mac: "02:00:00:a1:00:01" },
    { ifIndex: 10, ip: "192.0.2.162", mac: "02:00:00:a1:00:02" },
  ],
});
// dist1 and dist2 are joined by Port-Channel2000 (Ethernet47 and Ethernet48), with LLDP on each member.
// dist1 reports the bundle in IEEE8023-LAG-MIB, as a LAG type; dist2 only in ifStackTable, as propVirtual (53).
for (const n of [1, 2]) {
  const peer = n === 1 ? 2 : 1;
  add(`192.0.2.1${n}`, {
    sysName: `dist${n}.example.com`, sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48", sysDescr: EOS, model: "DCS-7050SX3-48YC8", serial: `LAB0000B00${n}`,
    interfaces: [
      { ifIndex: 49001, name: "Ethernet49/1" },
      { ifIndex: 1, name: "Ethernet1" },
      { ifIndex: 47, name: "Ethernet47" },
      { ifIndex: 48, name: "Ethernet48" },
      { ifIndex: 1002000, name: "Port-Channel2000", type: n === 1 ? 161 : 53 },
      { ifIndex: 999001, name: "Management1", ip: `192.0.2.1${n}` },
    ],
    bundles: [{ ifIndex: 1002000, members: [47, 48], via: n === 1 ? "lag" : "stack" }],
    // VLANs in Q-BRIDGE-MIB: the port-channel tags every VLAN; Ethernet1 tags the three the access switch uses and sends default untagged.
    vlans: {
      list: HQ_VLANS,
      ports: [
        { ifIndex: 1002000 },
        { ifIndex: 1, trunk: [10, 20, 100], native: 1 },
      ],
    },
    lldp: [
      { localPort: 49001, remoteName: "core1.example.com", remotePort: `TenGigabitEthernet1/0/${n}`, remoteIp: "192.0.2.1" },
      { localPort: 1, remoteName: `access${n}.example.com`, remotePort: "GigabitEthernet1/1/1", remoteIp: `192.0.2.2${n}` },
      { localPort: 47, remoteName: `dist${peer}.example.com`, remotePort: "Ethernet47", remoteIp: `192.0.2.1${peer}` },
      { localPort: 48, remoteName: `dist${peer}.example.com`, remotePort: "Ethernet48", remoteIp: `192.0.2.1${peer}` },
    ],
  });
  add(`192.0.2.2${n}`, {
    sysName: `access${n}.example.com`, sysObjectId: "1.3.6.1.4.1.9.1.2588", sysDescr: IOSXE("17.6.5"), model: "C9300-48P", serial: `LAB0000C00${n}`,
    interfaces: [
      { ifIndex: 1, name: "GigabitEthernet1/1/1" },
      { ifIndex: 5, name: "GigabitEthernet1/0/5" },
      { ifIndex: 100, name: "Vlan100", ip: `192.0.2.2${n}` },
    ],
    // VLANs in CISCO-VTP-MIB and CISCO-VLAN-MEMBERSHIP-MIB, as a Catalyst reports them.
    vlans: {
      mib: "cisco",
      list: [...HQ_VLANS, { id: 1002, name: "fddi-default" }],
      ports: [
        { ifIndex: 1, trunk: [10, 20, 100], native: 1 },
        { ifIndex: 5, access: 10 },
      ],
    },
    lldp: [{ localPort: 1, remoteName: `dist${n}.example.com`, remotePort: "Ethernet1", remoteIp: `192.0.2.1${n}` }],
    // access1's forwarding table, per VLAN as on a Catalyst: two hosts on Gi1/0/5, one with no ARP entry,
    // and a MAC behind the uplink that endpoint collection leaves out.
    ...(n === 1
      ? {
          fdb: {
            mib: "cisco" as const,
            entries: [
              { ifIndex: 5, mac: "02:00:00:a1:00:01", vlan: 10 },
              { ifIndex: 5, mac: "02:00:00:a1:00:03", vlan: 10 },
              { ifIndex: 1, mac: "02:00:00:a1:00:99", vlan: 10 },
            ],
          },
        }
      : {}),
  });
}
add("192.0.2.254", {
  sysName: "fw1.example.com", sysObjectId: "1.3.6.1.4.1.12356.101.1.1004", sysDescr: "FortiGate-100F v7.2.8,build1639,240313 (GA.M)", model: "FG-100F", serial: "LAB0000D001",
  interfaces: [
    { ifIndex: 1, name: "port1", ip: "192.0.2.254" },
    { ifIndex: 2, name: "wan1", ip: "203.0.113.2", mask: "255.255.255.252" },
  ],
});
add("192.0.2.250", {
  sysName: "ups1.example.com", sysObjectId: "1.3.6.1.4.1.318.1.3.27", sysDescr: "APC Web/SNMP Management Card (MB:v4.1.0 PF:v6.9.6 PN:apc_hw05_aos_696.bin)", model: "SMT3000RMI2U", serial: "LAB0000D002",
  interfaces: [{ ifIndex: 1, name: "eth0", ip: "192.0.2.250" }],
});

// Baseline site (#126): a router, and a switch that a browser test adds to the network's
// targets, so the scan after it finds an access point and changes the network's NerdGram diagram.
// No other test scans them.
add("203.0.113.50", {
  sysName: "bl-rtr1.example.com", sysObjectId: "1.3.6.1.4.1.2636.1.1.1.2.135", sysDescr: "Juniper Networks, Inc. srx345 internet router, kernel JUNOS 22.4R2-S2", model: "SRX345", serial: "LAB0000Q001",
  interfaces: [{ ifIndex: 502, name: "ge-0/0/1", ip: "203.0.113.50" }],
  lldp: [{ localPort: 502, remoteName: "bl-sw1.example.com", remotePort: "ge-0/0/47", remoteIp: "203.0.113.51" }],
});
add("203.0.113.51", {
  sysName: "bl-sw1.example.com", sysObjectId: "1.3.6.1.4.1.2636.1.1.1.2.29", sysDescr: "Juniper Networks, Inc. ex4300-48p Ethernet Switch, kernel JUNOS 21.4R3-S5", model: "EX4300-48P", serial: "LAB0000Q002",
  interfaces: [
    { ifIndex: 547, name: "ge-0/0/47" },
    { ifIndex: 548, name: "ge-0/0/46" },
    { ifIndex: 600, name: "irb.0", ip: "203.0.113.51" },
  ],
  lldp: [
    { localPort: 547, remoteName: "bl-rtr1.example.com", remotePort: "ge-0/0/1", remoteIp: "203.0.113.50" },
    // An access point only bl-sw1 sees: it joins the diagram when bl-sw1 is scanned.
    { localPort: 548, remoteName: "bl-ap1.example.com", remotePort: "eth0", remoteIp: "203.0.113.52" },
  ],
});

// Tag site (#127): one router whose facts a browser test sets as nerdpoll: tags on its diagram. No other test scans it.
add("203.0.113.53", {
  sysName: "tg-rtr1.example.com", sysObjectId: "1.3.6.1.4.1.2636.1.1.1.2.135", sysDescr: "Juniper Networks, Inc. srx345 internet router, kernel JUNOS 22.4R2-S2", model: "SRX345", serial: "LAB0000T001",
  interfaces: [{ ifIndex: 502, name: "ge-0/0/1", ip: "203.0.113.53" }],
});

// Cabling (#129): a switch whose CDP neighbors the e2e test compares with a NerdGram cable map. Gi1/0/1 matches the
// map, Gi1/0/2 sees another switch than the map records, Gi1/0/3 an access point the map does not record, and
// Gi1/0/4, cabled in the map, sees nothing. Its neighbors are outside every scan.
add("203.0.113.54", {
  sysName: "cb-sw1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.2588", sysDescr: IOSXE("17.9.4a"), model: "C9300-48P", serial: "LAB0000U001",
  interfaces: [
    { ifIndex: 1, name: "GigabitEthernet1/0/1" },
    { ifIndex: 2, name: "GigabitEthernet1/0/2" },
    { ifIndex: 3, name: "GigabitEthernet1/0/3" },
    { ifIndex: 4, name: "GigabitEthernet1/0/4" },
    { ifIndex: 100, name: "Vlan100", ip: "203.0.113.54" },
  ],
  cdp: [
    { ifIndex: 1, remoteName: "cb-sw2.example.com", remotePort: "GigabitEthernet0/1", platform: "cisco C9200L-24P-4G" },
    { ifIndex: 2, remoteName: "cb-sw3.example.com", remotePort: "GigabitEthernet0/1", platform: "cisco C9200L-24P-4G" },
    { ifIndex: 3, remoteName: "cb-ap1.example.com", remotePort: "GigabitEthernet0", platform: "cisco C9120AXI-B" },
  ],
});

// IP and VLAN plans (#130): a switch whose addresses and VLANs the e2e test compares with a NerdGram IP and VLAN plan.
// Vlan200 and its IPv6 address are as planned; Vlan100 is in the planned management subnet but is not its gateway;
// Gi1/0/48's transit address is in no planned subnet; VLAN 200 is named otherwise than planned, and VLAN 999 is not planned.
add("203.0.113.55", {
  sysName: "pl-sw1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.2588", sysDescr: IOSXE("17.9.4a"), model: "C9300-24T", serial: "LAB0000U002",
  interfaces: [
    { ifIndex: 1, name: "GigabitEthernet1/0/1" },
    { ifIndex: 48, name: "GigabitEthernet1/0/48", ip: "198.51.100.249", mask: "255.255.255.252" },
    { ifIndex: 100, name: "Vlan100", ip: "203.0.113.55", mask: "255.255.255.240" },
    { ifIndex: 200, name: "Vlan200", ip: "192.0.2.193", mask: "255.255.255.192", ipv6: "2001:db8:200::1/64" },
  ],
  vlans: {
    list: [
      { id: 1, name: "default" },
      { id: 100, name: "MGMT" },
      { id: 200, name: "STAFF" },
      { id: 999, name: "PARKING" },
    ],
    ports: [{ ifIndex: 1, access: 200 }],
  },
});

// NerdGram facts on device pages (#131): a core switch that a NerdGram rack elevation, cable map, and plan name.
// Its serial differs from the one the rack elevation records, so the device page flags it.
add("203.0.113.56", {
  sysName: "rk-core1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.2588", sysDescr: IOSXE("17.9.4a"), model: "C9500-24Y4C", serial: "LAB0000R001",
  interfaces: [
    { ifIndex: 1, name: "GigabitEthernet1/0/1" },
    { ifIndex: 100, name: "Vlan100", ip: "203.0.113.56", mask: "255.255.255.240" },
  ],
});

// The Checks page and the Map's Plans overlay (#257): two linked switches, one wired otherwise than the cable map says
// and with an address its IP plan does not have.
add("203.0.113.59", {
  sysName: "df-sw1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.2588", sysDescr: IOSXE("17.9.4a"), model: "C9300-48P", serial: "LAB0000D001",
  interfaces: [
    { ifIndex: 1, name: "GigabitEthernet1/0/1" },
    { ifIndex: 2, name: "GigabitEthernet1/0/2" },
    { ifIndex: 4, name: "GigabitEthernet1/0/4" },
    { ifIndex: 48, name: "GigabitEthernet1/0/48", ip: "198.51.100.253", mask: "255.255.255.252" },
    { ifIndex: 100, name: "Vlan100", ip: "203.0.113.59", mask: "255.255.255.240" },
  ],
  cdp: [
    { ifIndex: 1, remoteName: "df-sw2.example.com", remotePort: "GigabitEthernet1/0/1", remoteIp: "203.0.113.60", platform: "cisco C9300-48P" },
    { ifIndex: 2, remoteName: "df-ap1.example.com", remotePort: "GigabitEthernet0", platform: "cisco C9120AXI-B" },
  ],
});
add("203.0.113.60", {
  sysName: "df-sw2.example.com", sysObjectId: "1.3.6.1.4.1.9.1.2588", sysDescr: IOSXE("17.9.4a"), model: "C9300-48P", serial: "LAB0000D002",
  interfaces: [
    { ifIndex: 1, name: "GigabitEthernet1/0/1" },
    { ifIndex: 100, name: "Vlan100", ip: "203.0.113.60", mask: "255.255.255.240" },
  ],
});

// Hardware inventory (#132): a switch whose ENTITY-MIB lists a line card in a slot, two power supplies, a fan tray, a
// sensor (left out), and two optics. POST /lab/hardware {swapped: true} swaps the second optic and pulls power supply 2.
const HARDWARE = "203.0.113.57";
const hwSw = (swapped: boolean): FakeAgent =>
  syntheticDevice({
    sysName: "hw-sw1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.2494", sysDescr: IOSXE("17.9.4a"), community: LAB_COMMUNITY, model: "C9500-24Y4C", serial: "LAB0000W001",
    interfaces: [
      { ifIndex: 1, name: "TenGigabitEthernet1/1/1" },
      { ifIndex: 2, name: "TenGigabitEthernet1/1/2" },
      { ifIndex: 100, name: "Vlan100", ip: HARDWARE, mask: "255.255.255.240" },
    ],
    components: [
      { index: 1000, parent: 1, class: 5, name: "Slot 1", position: 1 },
      { index: 1001, parent: 1000, class: 9, name: "Network Module 1", descr: "8-port 10G network module", model: "C9500-NM-8X", serial: "LAB0000W101", hardwareRev: "V02", manufacturer: "Cisco", fru: true },
      { index: 2001, parent: 1, class: 6, name: "Power Supply 1", model: "C9K-PWR-650WAC-R", serial: "LAB0000W201", fru: true, position: 1 },
      ...(swapped ? [] : [{ index: 2002, parent: 1, class: 6, name: "Power Supply 2", model: "C9K-PWR-650WAC-R", serial: "LAB0000W202", fru: true, position: 2 }]),
      { index: 3001, parent: 1, class: 7, name: "Fan Tray 1", fru: true },
      { index: 4001, parent: 1, class: 8, name: "Inlet Temp Sensor" },
      { index: 10001, parent: 1001, class: 10, name: "TenGigabitEthernet1/1/1", model: "SFP-10G-LR", serial: "LAB0000W301", manufacturer: "Example Optics", firmwareRev: "1.2", fru: true },
      { index: 10002, parent: 1001, class: 10, name: "TenGigabitEthernet1/1/2", model: "SFP-10G-SR", serial: swapped ? "LAB0000W309" : "LAB0000W302", fru: true },
    ],
  });
agents[HARDWARE] = hwSw(false);

// Access points, redundancy, EIGRP, IS-IS, VRFs, and Cisco's other products (#294 to #301): depthLab.ts. POST /lab/depth
// {failover: true} makes the other gateway and firewall active, {gone: true} takes an access point and a neighbor away,
// {switched: true} makes the other vPC switch the primary and the root of the spanning tree.
Object.assign(agents, depthDevices(LAB_COMMUNITY));

// Device messages (#309): two switches side by side. POST /lab/message {down: true, protocol, text} takes mg-sw1's uplink down and mg-sw2 off
// the network, and has NerdPoll receive the message from mg-sw1's address. {} puts both back, and sends nothing.
function messageDevices(down: boolean): void {
  add("203.0.113.35", {
    sysName: "mg-sw1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.2588", sysDescr: IOSXE("17.9.4a"), model: "C9300-48P", serial: "LAB0000V001",
    interfaces: [{ ifIndex: 1, name: "GigabitEthernet1/0/1" }, { ifIndex: 100, name: "Vlan100", ip: "203.0.113.35" }],
    lldp: down ? [] : [{ localPort: 1, remoteName: "mg-sw2.example.com", remotePort: "GigabitEthernet1/0/1", remoteIp: "203.0.113.36" }],
  });
  if (down) delete agents["203.0.113.36"];
  else {
    add("203.0.113.36", {
      sysName: "mg-sw2.example.com", sysObjectId: "1.3.6.1.4.1.9.1.2588", sysDescr: IOSXE("17.9.4a"), model: "C9300-48P", serial: "LAB0000V002",
      interfaces: [{ ifIndex: 1, name: "GigabitEthernet1/0/1" }, { ifIndex: 100, name: "Vlan100", ip: "203.0.113.36" }],
    });
  }
}
messageDevices(false);

// Makers' own agents (#282 to #284): devices that sysObjectID and sysDescr alone name wrongly or not in full. Each has
// its model, version, or serial number in its maker's MIB only.
const MAKERS = "1.3.6.1.4.1";
const maker = (last: number, sysName: string, sysObjectId: string, sysDescr: string, facts: Record<string, string | number>) => {
  const ip = `203.0.113.${last}`;
  const agent = add(ip, { sysName: `${sysName}.example.com`, sysObjectId: `${MAKERS}.${sysObjectId}`, sysDescr, interfaces: [{ ifIndex: 1, name: "port1", ip, mask: "255.255.255.240" }] });
  for (const [oid, value] of Object.entries(facts)) agent.values.set(`${MAKERS}.${oid}`, typeof value === "number" ? value : Buffer.from(value));
};
maker(177, "mk-usw1", "8072.3.2.10", "Linux UBNT 4.4.153 #0 mips", {});
maker(178, "mk-ap1", "8072.3.2.10", "Linux mk-ap1 5.4.164 #0 SMP PREEMPT aarch64", { "41112.1.6.3.3.0": "U6-Pro", "41112.1.6.3.6.0": "6.6.55.15189" });
maker(179, "mk-fw1", "12356.101.1.644", "", { "12356.101.4.1.1.0": "v7.4.3,build2573,240201 (GA.F)", "12356.100.1.1.1.0": "LAB0000M003" });
maker(180, "mk-sw1", "11.2.3.7.11.181", "Aruba JL253A 2930F-24G-4SFP+ Switch, revision WC.16.10.0009, ROM WC.16.01.0006", { "11.2.36.1.1.2.9.0": "LAB0000M004" });
maker(181, "mk-zy1", "890.1.15", "XGS4600-32F", { "890.1.15.3.1.6.0": "V4.70(ABBI.2) | 12/17/2021", "890.1.15.3.1.11.0": "XGS4600-32F", "890.1.15.3.1.12.0": "LAB0000M005" });
maker(182, "mk-bmc1", "21317", "Linux (none) 3.18.0 #1 armv6l", { "21317.1.5.1.0": 1, "21317.1.5.2.0": 74, "21317.1.5.7.0": 11, "21317.1.16.3.4.0": "SYS-1019P-WTR", "21317.1.16.3.6.0": "LAB0000M006" });
// A maker NerdPoll does not know (#286): only a MIB someone imports names it and its models.
maker(183, "odd-sw1", "99986.1.48", "Edge switch, release 3.2", {});
maker(184, "odd-sw2", "99986.1.24", "Edge switch, release 3.2", {});
// A Nexus and a Catalyst that report no model (#291): NerdPoll knows it by their sysObjectID.
maker(185, "mn-nx1", "9.12.3.1.3.2193", "Cisco NX-OS(tm) n9000, Software (n9000-dk9), Version 9.3(5), RELEASE SOFTWARE", {});
maker(186, "mn-cat1", "9.1.2440", "Cisco IOS Software [Cupertino], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.9.4a, RELEASE SOFTWARE (fc3)", {});

// Branch: a router, a switch, and an access point that stops answering.
add("198.51.100.1", {
  sysName: "br-rtr1.example.com", sysObjectId: "1.3.6.1.4.1.2636.1.1.1.2.135", sysDescr: "Juniper Networks, Inc. srx345 internet router, kernel JUNOS 22.4R2-S2", model: "SRX345", serial: "LAB0000E001",
  interfaces: [{ ifIndex: 502, name: "ge-0/0/1", ip: "198.51.100.1" }],
  lldp: [{ localPort: 502, remoteName: "br-sw1.example.com", remotePort: "ge-0/0/47", remoteIp: "198.51.100.2" }],
  // BGP to the fake Azure VPN gateway, whose local network gateway is this router's 198.51.100.1.
  bgp: [{ remote: "203.0.113.142", as: 65515, local: "198.51.100.1" }],
});
add("198.51.100.2", {
  sysName: "br-sw1.example.com", sysObjectId: "1.3.6.1.4.1.2636.1.1.1.2.29", sysDescr: "Juniper Networks, Inc. ex4300-48p Ethernet Switch, kernel JUNOS 21.4R3-S5", model: "EX4300-48P", serial: "LAB0000E002",
  interfaces: [
    { ifIndex: 547, name: "ge-0/0/47" },
    { ifIndex: 600, name: "irb.0", ip: "198.51.100.2" },
  ],
  lldp: [{ localPort: 547, remoteName: "br-rtr1.example.com", remotePort: "ge-0/0/1", remoteIp: "198.51.100.1" }],
});
// leaf2 answers SNMP here and gNMI on 57400 (gnmiLab.ts): a network's gNMI mode decides which reads it (#157).
add("198.51.100.233", {
  sysName: "leaf2.example.com", sysObjectId: "1.3.6.1.4.1.6527.1.20.27", sysDescr: "SRLinux-v24.10.1 7220 IXR-D2L Copyright (c) 2000-2024 Nokia.", model: "7220 IXR-D2L", serial: "LAB0000N233",
  interfaces: [
    { ifIndex: 1, name: "mgmt0", ip: "198.51.100.233" },
    { ifIndex: 16382, name: "ethernet-1/1" },
  ],
  lldp: [{ localPort: 16382, remoteName: "br-sw1.example.com", remotePort: "ge-0/0/46", remoteIp: "198.51.100.2" }],
});
const FLAKY = "198.51.100.20";
add(FLAKY, {
  sysName: "br-ap1.example.com", sysObjectId: "1.3.6.1.4.1.14823.1.2.111", sysDescr: "ArubaOS (MODEL: 535), Version 8.10.0.6", model: "AP-535", serial: "LAB0000E003",
  interfaces: [{ ifIndex: 1, name: "bond0", ip: FLAKY }],
});

// Edge: a router that reports no neighbors over SNMP. SSH (any login) adds its
// upstream neighbor and pins a host key, for SSH fallback and Forget host key.
const EDGE = "203.0.113.10";
add(EDGE, {
  sysName: "edge1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, ISR4000 Software, Version 17.6.5", model: "ISR4331", serial: "LAB0000F001",
  interfaces: [{ ifIndex: 1, name: "GigabitEthernet0/0/0", ip: EDGE }],
});
// Locked: lock-sw1 answers SNMP and answers TCP on 22 and 830. A scan with a
// community it does not know gets no SNMP answer, so the TCP probe marks it
// "no management access". 198.51.100.202 answers TCP only (22 refused), and
// 198.51.100.203 answers nothing.
const LOCKED = "198.51.100.201";
add(LOCKED, {
  sysName: "lock-sw1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.2588", sysDescr: "Cisco IOS Software, Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.9.4a", model: "C9300-24T", serial: "LAB0000L001",
  interfaces: [{ ifIndex: 1, name: "Vlan1", ip: LOCKED }],
});
// Hosts nobody polls, as discovery finds them (#238): floor-sw1 reports a NAS over CDP, and learned a printer and a
// phone on its access ports; 198.51.100.60 answers TCP and nothing else.
add("198.51.100.56", {
  sysName: "floor-sw1.example.com", sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48", sysDescr: EOS, model: "DCS-7050SX3-48YC8", serial: "LAB0000N001",
  interfaces: [
    { ifIndex: 1, name: "Ethernet1", alias: "File storage" },
    { ifIndex: 2, name: "Ethernet2", alias: "Lobby printer" },
    { ifIndex: 3, name: "Ethernet3" },
    { ifIndex: 100, name: "Vlan100", ip: "198.51.100.56", mask: "255.255.255.240", mac: "02:00:00:00:56:01" },
  ],
  cdp: [{ ifIndex: 1, remoteName: "files.example.com", remotePort: "eth0", remoteIp: "198.51.100.57", platform: "Synology DS923+" }],
  vlans: {
    list: HQ_VLANS,
    ports: [
      { ifIndex: 2, access: 10 },
      { ifIndex: 3, access: 20 },
    ],
  },
  fdb: {
    mib: "qbridge",
    entries: [
      { ifIndex: 2, mac: "00:00:5e:00:53:58", vlan: 10 },
      { ifIndex: 3, mac: "02:00:00:00:56:59", vlan: 20 },
    ],
  },
  arp: [
    { ifIndex: 100, ip: "198.51.100.58", mac: "00:00:5e:00:53:58" },
    { ifIndex: 100, ip: "198.51.100.59", mac: "02:00:00:00:56:59" },
  ],
});
// Changes: chg-sw1 is upgraded between its first and second poll. The second
// poll sees a new OS version, a new port Ethernet2, and an LLDP neighbor on it,
// chg-ap1, that NerdPoll does not poll: change history logs each.
const CHANGING = "198.51.100.211";
const chgSw = (version: string, upgraded: boolean): FakeAgent =>
  syntheticDevice({
    sysName: "chg-sw1.example.com", sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48", community: LAB_COMMUNITY,
    sysDescr: `Arista Networks EOS version ${version} running on an Arista Networks DCS-7050SX3-48YC8`, model: "DCS-7050SX3-48YC8", serial: "LAB0000X001",
    interfaces: [
      { ifIndex: 1, name: "Ethernet1" },
      ...(upgraded ? [{ ifIndex: 2, name: "Ethernet2" }] : []),
      { ifIndex: 999001, name: "Management1", ip: CHANGING },
    ],
    lldp: upgraded ? [{ localPort: 2, remoteName: "chg-ap1.example.com", remotePort: "eth0" }] : [],
  });
agents[CHANGING] = chgSw("4.30.1F", false);
let changingPolls = 0;
// Stale devices (#40): age-sw1 answers until NerdPoll holds it, then never
// again, and each later scan of its network finds it last seen 45 days
// further back: 45 days after one completed scan (stale at 30), 90 after two
// (removed at 60). age-sw2 always answers.
// A router with a loopback, and two switches that share a gateway address (#252, #253). TLS answers on 198.51.100.182 and .185 (cryptoLab.ts).
add("198.51.100.181", {
  sysName: "lo-rtr1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, ISR4000 Software, Version 17.6.5",
  interfaces: [
    { ifIndex: 1, name: "GigabitEthernet0/0/0", ip: "198.51.100.181", mac: "02:00:00:00:41:01" },
    { ifIndex: 2, name: "GigabitEthernet0/0/1", alias: "Example Carrier circuit EC-4711" },
    { ifIndex: 3, name: "GigabitEthernet0/0/2", alias: "Example Carrier backup EC-4712" },
    { ifIndex: 9, name: "Loopback0", ip: "198.51.100.182", mask: "255.255.255.255" },
  ],
});
for (const [n, ip] of [[1, "198.51.100.183"], [2, "198.51.100.184"]] as const) {
  add(ip, {
    sysName: `lo-gw${n}.example.com`, sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48", sysDescr: "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8",
    interfaces: [{ ifIndex: 1, name: "Management1", ip }, { ifIndex: 2, name: "Vlan70", ip: "198.51.100.185" }],
  });
}
const AGEING = "198.51.100.221";
add(AGEING, {
  sysName: "age-sw1.example.com", sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48", sysDescr: "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8",
  interfaces: [{ ifIndex: 1, name: "Management1", ip: AGEING }],
});
add("198.51.100.222", {
  sysName: "age-sw2.example.com", sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48", sysDescr: "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8",
  interfaces: [{ ifIndex: 1, name: "Management1", ip: "198.51.100.222" }],
});
function ageAgeing(): void {
  const held = db.get<{ network_id: number | null }>("SELECT network_id FROM devices WHERE management_ip = ?", [AGEING]);
  if (!held) return;
  delete agents[AGEING];
  const scans = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM scan_runs WHERE network_id = ? AND status = 'completed'", [held.network_id])?.n ?? 0;
  db.run("UPDATE devices SET last_seen_at = ? WHERE management_ip = ?", [new Date(Date.now() - scans * 45 * 86_400_000).toISOString(), AGEING]);
}

// Port 22 answers on the devices discovery reaches over SSH alone: SSH discovery tries only those (#108). The
// table is read when a probe runs, so the SSH devices declared below are in it by then.
const tcpTable: Record<string, Record<number, "open" | "refused">> = {
  [LOCKED]: { 22: "open", 830: "open" },
  "198.51.100.202": { 22: "refused" },
  "198.51.100.60": { 22: "open", 443: "open" },
};
const tableProbe = tableTcpProbe(tcpTable);
const tcpProbe: TcpProbe = (address, port, timeoutMs) =>
  port === 22 && !tcpTable[address] && (SSH_DEVICES[address] || PLATFORM_DEVICES[address] || SSH_DEPTH_DEVICES[address]) ? Promise.resolve("open") : tableProbe(address, port, timeoutMs);

// WAN: two routers with OSPF between them and BGP to an ISP, a third reached
// by IPv6 BGP and OSPFv3 over link-local addresses, a firewall on a
// shared /30, switches that report no management address over LLDP (one is in
// the router's ARP table, one is in DNS), an IPv6-only switch, a name with an
// IPv4 address that does not answer and an IPv6 one that does, and a Junos
// switch that answers only SSH.
const IOS_ISR = "Cisco IOS Software, ISR4000 Software (X86_64_LINUX_IOSD-UNIVERSALK9-M), Version 17.6.5";
add("198.51.100.65", {
  sysName: "wan-rtr1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: IOS_ISR, model: "ISR4451-X", serial: "LAB0000G001",
  interfaces: [
    { ifIndex: 1, name: "GigabitEthernet0/0/0", ip: "198.51.100.69", mask: "255.255.255.252" },
    { ifIndex: 2, name: "GigabitEthernet0/0/1", ip: "203.0.113.46", mask: "255.255.255.252" },
    { ifIndex: 3, name: "GigabitEthernet0/0/2", ip: "198.51.100.73", mask: "255.255.255.252" },
    { ifIndex: 4, name: "GigabitEthernet0/0/3" },
    { ifIndex: 5, name: "GigabitEthernet0/0/4" },
    { ifIndex: 6, name: "Vlan80", ip: "198.51.100.78", mask: "255.255.255.240" },
    // OSPFv3 to wan-rtr3 over link-local addresses only: the routers know each other by router ID.
    { ifIndex: 7, name: "GigabitEthernet0/0/5" },
    { ifIndex: 9, name: "Loopback0", ip: "198.51.100.65", mask: "255.255.255.255" },
    // IPsec tunnels from 203.0.113.46, the fake AWS account's customer gateway, with BGP inside each.
    { ifIndex: 11, name: "Tunnel1", ip: "169.254.11.2", mask: "255.255.255.252" },
    { ifIndex: 12, name: "Tunnel2", ip: "169.254.10.2", mask: "255.255.255.252" },
  ],
  lldp: [
    { localPort: 4, remoteName: "wan-sw1.example.com", remotePort: "Ethernet1", chassisMac: "02:00:00:00:51:01" },
    { localPort: 5, remoteName: "wan-sw2.example.com", remotePort: "Ethernet1", chassisMac: "02:00:00:00:51:02" },
  ],
  arp: [{ ifIndex: 6, ip: "198.51.100.81", mac: "02:00:00:00:51:01" }],
  ospf: [{ address: "198.51.100.70", routerId: "198.51.100.66" }],
  ospfv3: [{ ifIndex: 7, routerId: "198.51.100.67", address: "fe80::67" }],
  routerIds: { ospf: "198.51.100.65", ospfv3: "198.51.100.65", bgp: "198.51.100.65" },
  // 169.254.11.1 is AWS tunnel 1. 169.254.10.1 in AS 64512 is both AWS tunnel 2 and the GCP Cloud
  // Router's session over a tunnel from the same address: a match NerdPoll logs and does not draw.
  bgp: [
    { remote: "203.0.113.45", as: 64500 },
    { remote: "169.254.11.1", as: 64512, local: "169.254.11.2" },
    { remote: "169.254.10.1", as: 64512, local: "169.254.10.2" },
  ],
});
// wan-rtr2 is found through its OSPF neighbor address; wan-rtr1 also answers on its side of that link.
add("198.51.100.70", {
  sysName: "wan-rtr2.example.com", sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: IOS_ISR, model: "ISR4451-X", serial: "LAB0000G002",
  interfaces: [
    { ifIndex: 1, name: "GigabitEthernet0/0/0", ip: "198.51.100.70", mask: "255.255.255.252" },
    { ifIndex: 2, name: "GigabitEthernet0/0/1" },
    // VRFs: GUEST meets wan-sw1's GUEST in 203.0.113.200/30, which wan-sw2 reuses in LAB; LAB here and
    // GUEST on wan-sw2 reuse 203.0.113.204/30. Only the GUEST pair is a link.
    { ifIndex: 3, name: "GigabitEthernet0/0/2", ip: "203.0.113.201", mask: "255.255.255.252", vrf: "GUEST" },
    { ifIndex: 4, name: "GigabitEthernet0/0/3", ip: "203.0.113.205", mask: "255.255.255.252", vrf: "LAB" },
    // IPv6 BGP to wan-rtr3, read from CISCO-BGP4-MIB: BGP4-MIB has no IPv6 sessions.
    { ifIndex: 5, name: "GigabitEthernet0/0/4", ipv6: "2001:db8:66::a0/127" },
    { ifIndex: 9, name: "Loopback0", ip: "198.51.100.66", mask: "255.255.255.255" },
  ],
  lldp: [{ localPort: 2, remoteName: "v6-sw1.example.com", remotePort: "Ethernet1", remoteIp: "2001:db8:66::10" }],
  ospf: [{ address: "198.51.100.69", routerId: "198.51.100.65" }],
  vendorBgp: [{ mib: "cisco", remote: "2001:db8:66::a1", as: 65003, local: "2001:db8:66::a0", id: "198.51.100.67", localId: "198.51.100.66" }],
  routerIds: { ospf: "198.51.100.66", bgp: "198.51.100.66" },
});
agents["198.51.100.69"] = agents["198.51.100.65"]!;
agents["2001:db8:66::a0"] = agents["198.51.100.70"]!;
// wan-rtr3 is found through wan-rtr2's IPv6 BGP peer address. Its sessions are in ARISTA-BGP4V2-MIB and
// OSPFV3-MIB; its OSPFv3 neighbor wan-rtr1 is on Ethernet2 at a link-local address.
add("2001:db8:66::a1", {
  sysName: "wan-rtr3.example.com", sysObjectId: "1.3.6.1.4.1.30065.1.3011.7280.3740.32", sysDescr: EOS.replace("DCS-7050SX3-48YC8", "DCS-7280SR3-48YC8"), model: "DCS-7280SR3-48YC8", serial: "LAB0000G009",
  interfaces: [
    { ifIndex: 1, name: "Ethernet1", ipv6: "2001:db8:66::a1/127" },
    { ifIndex: 2, name: "Ethernet2" },
    { ifIndex: 5000, name: "Loopback0", ip: "198.51.100.67", mask: "255.255.255.255" },
  ],
  vendorBgp: [{ mib: "arista", remote: "2001:db8:66::a0", as: 65002, local: "2001:db8:66::a1", id: "198.51.100.66", localId: "198.51.100.67" }],
  ospfv3: [{ ifIndex: 2, routerId: "198.51.100.65", address: "fe80::65" }],
  routerIds: { ospfv3: "198.51.100.67", bgp: "198.51.100.67" },
});
add("198.51.100.74", {
  sysName: "wan-fw1.example.com", sysObjectId: "1.3.6.1.4.1.12356.101.1.1004", sysDescr: "FortiGate-100F v7.2.8,build1639,240313 (GA.M)", model: "FG-100F", serial: "LAB0000G003",
  interfaces: [{ ifIndex: 1, name: "wan1", ip: "198.51.100.74", mask: "255.255.255.252" }],
});
for (const [n, ip] of [[1, "198.51.100.81"], [2, "198.51.100.82"]] as const) {
  add(ip, {
    sysName: `wan-sw${n}.example.com`, sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48", sysDescr: EOS, model: "DCS-7050SX3-48YC8", serial: `LAB0000G00${n + 3}`,
    interfaces: [
      { ifIndex: 1, name: "Ethernet1" },
      ...(n === 1
        ? [{ ifIndex: 2, name: "Ethernet2", ip: "203.0.113.202", mask: "255.255.255.252", vrf: "GUEST" }]
        : [
            { ifIndex: 4, name: "Ethernet4", ip: "203.0.113.201", mask: "255.255.255.252", vrf: "LAB" },
            { ifIndex: 5, name: "Ethernet5", ip: "203.0.113.206", mask: "255.255.255.252", vrf: "GUEST" },
          ]),
      { ifIndex: 999001, name: "Management1", ip, mask: "255.255.255.240" },
    ],
  });
}
const v6Switch = (name: string, address: string, serial: string) =>
  add(address, {
    sysName: name, sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48", sysDescr: EOS, model: "DCS-7050SX3-48YC8", serial,
    interfaces: [
      { ifIndex: 1, name: "Ethernet1" },
      { ifIndex: 999001, name: "Management1", ipv6: `${address}/64` },
    ],
  });
v6Switch("v6-sw1.example.com", "2001:db8:66::10", "LAB0000G006");
v6Switch("wan-dual.example.com", "2001:db8:66::20", "LAB0000G007");

const WAN_SSH_ONLY = "198.51.100.83";
// Configuration backups (#134): cfg-rtr1 answers SNMP and, over SSH, prints a running configuration whose secrets
// are LABSECRET placeholders. POST /lab/config {edited: true} changes its configuration: a new description, an
// ACL line moved, a secret changed; a second scan then keeps a new backup and records the change.
const CONFIG = "203.0.113.58";
agents[CONFIG] = syntheticDevice({
  sysName: "cfg-rtr1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.2494", sysDescr: IOSXE("17.9.4a"), community: LAB_COMMUNITY, model: "C8300-1N1S-6T", serial: "LAB0000K001",
  interfaces: [
    { ifIndex: 1, name: "GigabitEthernet0/0/0", ip: CONFIG, mask: "255.255.255.240" },
    { ifIndex: 2, name: "GigabitEthernet0/0/1" },
  ],
});
let configEdited = false;
const runningConfig = () =>
  [
    "Building configuration...",
    "",
    "Current configuration : 1840 bytes",
    "!",
    "version 17.9",
    "service timestamps log datetime msec",
    "service password-encryption",
    "!",
    "hostname cfg-rtr1",
    "!",
    "enable secret 9 $9$LABSECRETenable0000000000000000000",
    "!",
    "username netops privilege 15 secret 9 $9$LABSECRETnetops000000000000000000",
    "username audit privilege 1 password 7 LABSECRET0822455D0A16",
    "!",
    "aaa new-model",
    "aaa authentication login default group tacacs+ local",
    "!",
    "tacacs server TAC1",
    " address ipv4 192.0.2.40",
    configEdited ? " key 7 LABSECRETtacacsRotated" : " key 7 LABSECRETtacacs",
    "!",
    "interface GigabitEthernet0/0/0",
    configEdited ? " description uplink to isp-a.example.net (circuit LAB-0042)" : " description uplink to isp-a.example.net",
    ` ip address ${CONFIG} 255.255.255.240`,
    " ip ospf message-digest-key 1 md5 7 LABSECRETospf",
    " negotiation auto",
    "!",
    "interface GigabitEthernet0/0/1",
    " description users",
    " ip address 198.51.100.1 255.255.255.0",
    " ip access-group USERS-IN in",
    "!",
    "router bgp 64512",
    " neighbor 192.0.2.9 remote-as 64500",
    " neighbor 192.0.2.9 password 7 LABSECRETbgp",
    "!",
    "ip access-list extended USERS-IN",
    ...(configEdited ? [" 10 permit tcp 198.51.100.0 0.0.0.255 any eq 443", " 20 deny ip any any log"] : [" 10 permit ip 198.51.100.0 0.0.0.255 any", " 20 deny ip any any"]),
    "!",
    "snmp-server community LABSECRETcommunity RO",
    "snmp-server location Lab rack 4",
    "ntp authentication-key 1 md5 LABSECRETntp 7",
    "ntp server 192.0.2.123 key 1",
    "!",
    "crypto isakmp key LABSECRETike address 192.0.2.200",
    "!",
    "line vty 0 4",
    " password 7 LABSECRETvty",
    " transport input ssh",
    "!",
    "end",
    "",
  ].join("\n");
const SSH_DEVICES: Record<string, { hostKey: string; outputs: Record<string, string> }> = {
  [EDGE]: {
    hostKey: "SHA256:LabEdge1HostKeyPlaceholder0000000000000000000",
    outputs: {
      [SSH_COMMANDS.cdp]:
        "Device ID: upstream.example.net\n  IP address: 203.0.113.9\nPlatform: cisco ASR1001-X,  Capabilities: Router\nInterface: GigabitEthernet0/0/0,  Port ID (outgoing port): TenGigabitEthernet0/1/0\n",
      [SSH_COMMANDS.lldp]: "",
    },
  },
  [WAN_SSH_ONLY]: {
    hostKey: "SHA256:LabWanSw3HostKeyPlaceholder000000000000000000",
    outputs: {
      "show version": "Hostname: wan-sw3\nModel: ex4300-48p\nJunos: 21.4R3-S5\nJUNOS OS Kernel 64-bit  [20230315.0b3fd7e_builder_stable_12_214]",
      "show chassis hardware": "Hardware inventory:\nItem             Version  Part number  Serial number     Description\nChassis                                LAB0000G008      EX4300-48P",
      "show interfaces terse":
        "Interface               Admin Link Proto    Local                 Remote\nge-0/0/1                up    up\nge-0/0/1.0              up    up   eth-switch\nge-0/0/46               up    up\nge-0/0/46.0             up    up   inet     203.0.113.209/30\nge-0/0/47               up    up\nge-0/0/47.0             up    up   eth-switch\nirb                     up    up\nirb.0                   up    up   inet     198.51.100.83/28",
      "show lldp neighbors": "Local Interface    Parent Interface    Chassis Id          Port info          System Name\nge-0/0/47          -                   02:00:00:00:51:02   Ethernet2          wan-sw2.example.com\n",
      "show ospf neighbor": "",
      // A BGP session in the routing instance GUEST, to a router NerdPoll does not poll.
      "show route instance detail": "master:\n  Type: forwarding        State: Active\nGUEST:\n  Type: virtual-router    State: Active\n  Interfaces:\n    ge-0/0/46.0\n  Tables:\n    GUEST.inet.0           : 3 routes (3 active, 0 holddown, 0 hidden)",
      // VLANs: ge-0/0/1 is an access port in SERVERS; the uplink to wan-sw2 tags SERVERS and sends default untagged.
      "show vlans extensive":
        "Routing instance: default-switch\n  VLAN Name: SERVERS                        State: Active\n  Tag: 80\n  Interfaces:\n    ge-0/0/1.0*,untagged,access\n    ge-0/0/47.0*,tagged,trunk\n\nRouting instance: default-switch\n  VLAN Name: default                        State: Active\n  Tag: 1\n  Interfaces:\n    ge-0/0/47.0*,untagged,trunk",
      "show bgp summary":
        "Groups: 1 Peers: 1 Down peers: 0\nPeer                     AS      InPkt     OutPkt    OutQ   Flaps Last Up/Dwn State|#Active/Received/Accepted/Damped...\n203.0.113.210         64999         10         12       0       0        4:01 Establ\n  GUEST.inet.0: 2/2/2/0",
    },
  },
  // Its outputs are filled in by the runner, so a change takes effect at once.
  [CONFIG]: { hostKey: "SHA256:LabCfgRtr1HostKeyPlaceholder00000000000000000", outputs: {} },
};
/** edge1's other host key, while POST /lab/hostkey {changed: true} has it present one (#254). */
let edgeKeyChanged = false;
const EDGE_OTHER_KEY = "SHA256:LabEdge1OtherHostKeyPlaceholder00000000000000";

const sshRunner: SshRunner = {
  async run(host, _port, _credential, commands, knownHostKey) {
    await new Promise((done) => setTimeout(done, 50));
    // The edge platforms (FortiOS, PAN-OS, RouterOS) refuse an unknown command in their own words.
    const device: { hostKey: string; refusal?: string; outputs: Record<string, string> } | undefined =
      SSH_DEVICES[host] ?? PLATFORM_DEVICES[host] ?? SSH_DEPTH_DEVICES[host];
    if (!device) throw Object.assign(new Error(`connect ECONNREFUSED ${host}:22`), { code: "ECONNREFUSED" });
    if (host === CONFIG) device.outputs["show running-config"] = runningConfig();
    const hostKey = host === EDGE && edgeKeyChanged ? EDGE_OTHER_KEY : device.hostKey;
    // As the real runner does: it never signs in to a device whose key is not the stored one.
    if (knownHostKey && knownHostKey !== hostKey) throw new HostKeyMismatchError();
    const refusal = device.refusal ?? "% Invalid input detected at '^' marker.";
    return {
      hostKey,
      outputs: Object.fromEntries(commands.map((command) => [command, device.outputs[command] ?? refusal])),
    };
  },
};

// The lab's DNS: a fixed table, so the lab never asks a real resolver.
const resolver = tableResolver({
  "wan-sw2.example.com": ["198.51.100.82"],
  "wan-dual.example.com": ["198.51.100.90", "2001:db8:66::20"],
});

// Timing like a real network: a device answers each request after a short
// delay, and an address with no device, or a wrong community, is silent for
// the network's SNMP timeout. A /24 with the defaults takes about 15 seconds,
// long enough to watch a scan and cancel it.
// br-ap1 answers for 5 seconds after it is first polled, then goes silent, so a
// second scan of the branch marks it unreachable.
const inner = fakeSnmpFactory(agents);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
let flakyTimer: NodeJS.Timeout | undefined;
const snmpFactory: SnmpClientFactory = (host, credential, options) => {
  // Each poll of chg-sw1 opens one client; from the second on it answers as upgraded.
  if (host === CHANGING && (changingPolls += 1) === 2) agents[CHANGING] = chgSw("4.31.2F", true);
  if (host === AGEING) ageAgeing();
  if (host === FLAKY && !flakyTimer && agents[FLAKY]) {
    flakyTimer = setTimeout(() => {
      delete agents[FLAKY];
      console.log(`lab: ${FLAKY} (br-ap1) stopped answering.`);
    }, 5000);
  }
  const agent = agents[host];
  // A Catalyst answers community@vlan for a VLAN it has (endpoints read BRIDGE-MIB per VLAN), and is silent for another.
  const vlan = credential.kind === "snmp_v2c" && agent && credential.community.startsWith(`${agent.community}@`) ? Number(credential.community.slice(agent.community.length + 1)) : null;
  const answers = agent !== undefined && (credential.kind === "snmp_v3" || credential.community === agent.community || (vlan !== null && agent.vlanViews?.has(vlan) === true));
  const client = inner(host, credential, options);
  const wait = async () => {
    if (!answers) {
      await sleep(options.timeoutMs);
      throw new SnmpTimeoutError();
    }
    await sleep(15);
  };
  return {
    get: async (oids) => (await wait(), client.get(oids)),
    walk: async (oid, maxRows) => (await wait(), client.walk(oid, maxRows)),
    close: () => client.close(),
  };
};

const keep = process.env.LAB_DATA;
const dataDir = keep ? resolve(keep) : mkdtempSync(join(tmpdir(), "nerdpoll-lab-"));
mkdirSync(dataDir, { recursive: true });
const port = Number(process.env.LAB_PORT ?? 8795);
const config = loadConfig({ NERDPOLL_DATA_DIR: dataDir, NERDPOLL_ADMIN_PASSWORD: LAB_ADMIN_PASSWORD }, "0.0.0-lab");
const db = openDataDatabase(dataDir);
// AWS: one account (see fakeAws.ts). us-east-1 reads; eu-west-1 refuses.
const awsApi = fakeAwsFactory([labAwsAccount()]);
// Azure: one tenant (see fakeAzure.ts). lab-connectivity reads; lab-locked refuses.
const azureApi = fakeAzureFactory([labAzureTenant(), labAzureGovTenant()]);
// GCP: one service account (see fakeGcp.ts), which signs in with any RSA key. lab-network-01 reads; lab-locked-01 refuses.
const gcpApi = fakeGcpFactory([labGcpAccount()]);
// A UniFi console, the Meraki dashboard, Mist, Aruba Central, Catalyst Center, vCenter, and Proxmox VE (see fakeControllers.ts).
const { get: controllerGet, signIn: controllerSignIn } = fakeControllers();
// Crypto scans (#88): TLS servers on 127.0.0.1 answer for HQ's devices (see cryptoLab.ts); every other address answers nothing.
const cryptoLab = await startCryptoLab();
// gNMI (#155): fake gNMI devices on 127.0.0.1 answer for 198.51.100.231 (TLS) and 198.51.100.232 (plain text); see gnmiLab.ts.
const gnmiLab = await startGnmiLab();
// AI identification (#199): the fake providers of fakeAi.ts answer on the fake NerdGram's port, so no question leaves this computer.
const LAB_AI = `http://127.0.0.1:${process.env.LAB_NERDGRAM_PORT ?? 8796}`;
const fakeAi = new FakeAi({ anthropic: LAB_AI_KEY, openai: LAB_AI_KEY, xai: LAB_AI_KEY });
let aiDelayMs = 0;
const AI_DELAY_MAX_MS = 30_000;
fakeAi.answer = async (question) => {
  if (aiDelayMs > 0) await new Promise((done) => setTimeout(done, aiDelayMs));
  return careful(question);
};
const ctx = createContext(config, db, new SecretBox(Buffer.alloc(32, 11)), {
  snmpFactory,
  sshRunner,
  resolver,
  tcpProbe,
  cryptoProbe: cryptoLab.probe,
  gnmiFactory: gnmiLab.factory,
  awsApi,
  azureApi,
  gcpApi,
  controllerGet,
  controllerSignIn,
  aiApi: httpAiFactory({ hosts: { anthropic: `${LAB_AI}/ai-cloud/anthropic`, openai: `${LAB_AI}/ai-cloud/openai`, xai: `${LAB_AI}/ai-cloud/xai` } }),
  // A browser test does not wait 15 seconds for a device to finish talking, or minutes for its next scan.
  messageTimings: { settleMs: 1500, minuteMs: 1000 },
});
await ctx.users.ensureBuiltinAdmin(dataDir, LAB_ADMIN_PASSWORD);
const stopScheduler = startScheduler(ctx);

// A fake NerdGram: whoami and generate/upsert, as NerdGram's automation API answers them.
// Under /hook/ it is also a webhook endpoint (#42): POST /hook/ok… answers 204,
// /hook/fail 500, /hook/redirect 302; GET /hook/received lists what it got.
// Under /feed/ it is also an HTTP feed receiver (#73): POST /feed/ok… answers 204 and
// /feed/fail 500; GET /feed/received lists what it got, each body decompressed, with
// its signature header, so a browser test can check the signature itself.
// GET /lab/diagrams lists the diagrams it was sent, newest last, with their layout (#117), so a browser test can read what NerdGram got (#54);
// files, the paths it holds now; and renamed, each POST /api/v1/diagrams/rename it took (#118), which answers as NerdGram does:
// 404 not_found for a path it does not hold, 409 collision for one it does; baselines, the names of each file's NerdGram baselines (#126);
// and tags, each file's tags by ref, from its `%% nerdgram:tag` lines (#127). POST /lab/nerdgram/lint {path, diagnostics}, POST /lab/nerdgram/cablemap {path, cables, linkedFrom} (#129),
// POST /lab/nerdgram/ipplan {path, plan, linkedFrom} (#130), POST /lab/nerdgram/racks {path, document, impacts} (#131),
// POST /lab/hardware {swapped} (#132), POST /lab/config {edited} (#134), POST /lab/hostkey {changed} (#254)
// gives a diagram diagnostics that NerdGram's checks then report, as if someone had edited it there (#128).
// Under /netbox/ it is also a fake NetBox 4.7 (#75, fakeNetbox.ts): its address is http://127.0.0.1:<port>/netbox.
// Under /oidc/ it is also an OpenID Connect provider (#135, fakeOidc.ts), issuer http://127.0.0.1:<port>/oidc, client nerdpoll,
// whose keys are made when the lab starts. It signs in whoever POST /lab/oidc {user, mode} names, without asking.
// Under /ai/ it is also Ollama and an OpenAI-compatible server (#199, fakeAi.ts): their address is http://127.0.0.1:<port>/ai. Under /ai-cloud/ it is
// Anthropic, OpenAI, and xAI, which take LAB_AI_KEY. GET /lab/ai lists what they were asked; POST /lab/ai {delayMs} makes each answer take that long.
const nerdgramPort = Number(process.env.LAB_NERDGRAM_PORT ?? 8796);
const received: { path: string; event: string; signed: boolean; body: unknown }[] = [];
const feedReceived: { path: string; event: string; delivery: string; signature: string; gzip: boolean; text: string }[] = [];
// NerdGram's automation API is fakeNerdgram.ts, shared with the server tests: it keeps each diagram's text, revisions, and baselines (#126).
const fakeNerdgram = createFakeNerdgram({ tokens: { [LAB_NERDGRAM_TOKEN]: "read-write", [LAB_NERDGRAM_READONLY_TOKEN]: "read" } });
const netbox = createFakeNetbox({ tokens: { [LAB_NETBOX_TOKEN]: "write", [LAB_NETBOX_READONLY_TOKEN]: "read" } });
// Sites to import networks from (#133), tagged nerdpoll-import: East has a prefix scoped to it and an IPv6 /64 too large to scan,
// West a prefix of an older NetBox's site field, and Depot no prefix at all. Their addresses are in no lab network.
{
  const tag = netbox.state.seed("extras/tags", { name: "NerdPoll import", slug: "nerdpoll-import" });
  const site = (name: string, slug: string, description: string) => netbox.state.seed("dcim/sites", { name, slug, status: "active", description, tags: [tag.id] });
  const east = site("Import East", "import-east", "East campus");
  const west = site("Import West", "import-west", "");
  site("Import Depot", "import-depot", "");
  netbox.state.seed("ipam/prefixes", { prefix: "203.0.113.96/28", status: "active", scope_type: "dcim.site", scope_id: east.id });
  netbox.state.seed("ipam/prefixes", { prefix: "2001:db8:77::/64", status: "active", scope_type: "dcim.site", scope_id: east.id });
  netbox.state.seed("ipam/prefixes", { prefix: "203.0.113.112/29", status: "active", site: west.id });
}
const oidc = new FakeOidc(() => `http://127.0.0.1:${nerdgramPort}/oidc`);
const nerdgram = createServer((req, res) => {
  if ((req.url ?? "").startsWith("/oidc/")) {
    void oidc.handle(req, res, (req.url ?? "").slice("/oidc".length)).then((handled) => {
      if (!handled) res.writeHead(404).end();
    });
    if (oidc.requests.length > 1000) oidc.requests.splice(0, 500);
    return;
  }
  if ((req.url ?? "").startsWith("/netbox/")) {
    netbox.handle(req, res, "/netbox");
    if (netbox.state.requests.length > 2000) netbox.state.requests.splice(0, 1000);
    return;
  }
  const ai = /^\/(?:ai|ai-cloud\/(anthropic|openai|xai))(\/.*)$/.exec(req.url ?? "");
  if (ai) {
    void fakeAi.handle(req, res, (ai[1] as "anthropic" | undefined) ?? "local", ai[2]!).catch(() => res.destroy());
    return;
  }
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    res.setHeader("Content-Type", "application/json");
    const url = req.url ?? "";
    if (req.method === "GET" && url === "/lab/diagrams") {
      const { uploads, files, renamed, baselines, tags } = fakeNerdgram.state;
      const paths = [...files.keys()].sort();
      res.end(
        JSON.stringify({
          items: uploads,
          files: paths,
          renamed,
          baselines: Object.fromEntries(paths.map((path) => [path, baselines(path)])),
          tags: Object.fromEntries(paths.map((path) => [path, Object.fromEntries(tags(path))])),
        }),
      );
      return;
    }
    if (url === "/lab/ai") {
      if (req.method === "POST") {
        const { delayMs = 0 } = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { delayMs?: number };
        if (!(delayMs >= 0 && delayMs <= AI_DELAY_MAX_MS)) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: `delayMs goes from 0 to ${AI_DELAY_MAX_MS}.` }));
          return;
        }
        aiDelayMs = delayMs;
      }
      res.end(JSON.stringify({ items: fakeAi.questions().map(({ provider, path, body }) => ({ provider, path, body })) }));
      return;
    }
    // NerdGram's checks (#128): diagnostics lint adds for a diagram, as if someone edited it in NerdGram.
    // Cabling (#129): a cable map, and the diagrams that link it.
    if (req.method === "POST" && url === "/lab/nerdgram/cablemap") {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { path?: string; cables?: FakeCable[]; linkedFrom?: string[] };
      if (body.path) {
        fakeNerdgram.state.cableMaps.set(body.path, body.cables ?? []);
        for (const diagram of body.linkedFrom ?? []) {
          const linked = fakeNerdgram.state.linkedMaps.get(diagram) ?? [];
          if (!linked.includes(body.path)) fakeNerdgram.state.linkedMaps.set(diagram, [...linked, body.path]);
        }
      }
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    // IP and VLAN plans (#130): a plan, and the diagrams that link it.
    if (req.method === "POST" && url === "/lab/nerdgram/ipplan") {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { path?: string; plan?: Record<string, unknown>; linkedFrom?: string[] };
      if (body.path) {
        if (body.plan) fakeNerdgram.state.ipPlans.set(body.path, body.plan);
        else fakeNerdgram.state.ipPlans.delete(body.path);
        for (const diagram of body.linkedFrom ?? []) {
          const linked = fakeNerdgram.state.linkedPlans.get(diagram) ?? [];
          if (!linked.includes(body.path)) fakeNerdgram.state.linkedPlans.set(diagram, [...linked, body.path]);
        }
      }
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    // Rack elevations (#131): a document, and the impact report NerdGram gives for each of its device rows.
    if (req.method === "POST" && url === "/lab/nerdgram/racks") {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { path?: string; document?: Record<string, unknown>; impacts?: Record<string, Record<string, unknown>> };
      if (body.path) {
        if (body.document) fakeNerdgram.state.racks.set(body.path, body.document);
        else fakeNerdgram.state.racks.delete(body.path);
        for (const key of fakeNerdgram.state.impacts.keys()) if (key.startsWith(`${body.path}#`)) fakeNerdgram.state.impacts.delete(key);
        for (const [row, report] of Object.entries(body.impacts ?? {})) fakeNerdgram.state.impacts.set(`${body.path}#${row}`, report);
      }
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    // Hardware inventory (#132): swap the second optic and pull power supply 2 on hw-sw1, or put them back.
    if (req.method === "POST" && url === "/lab/config") {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { edited?: boolean };
      configEdited = body.edited === true;
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    // edge1 presents another SSH host key (#254), or its own again.
    if (req.method === "POST" && url === "/lab/hostkey") {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { changed?: boolean };
      edgeKeyChanged = body.changed === true;
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    // Single sign-on (#135): who the lab's provider signs in next, and how its ID token is wrong, if at all.
    if (req.method === "POST" && url === "/lab/oidc") {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { user?: FakeOidcUser; mode?: FakeOidcMode };
      if (body.user) oidc.user = body.user;
      oidc.mode = body.mode ?? "ok";
      res.end(JSON.stringify({ ok: true, issuer: oidc.issuer, clientId: oidc.clientId }));
      return;
    }
    if (req.method === "POST" && url === "/lab/hardware") {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { swapped?: boolean };
      agents[HARDWARE] = hwSw(body.swapped === true);
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === "POST" && url === "/lab/depth") {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { failover?: boolean; gone?: boolean; switched?: boolean };
      Object.assign(agents, depthDevices(LAB_COMMUNITY, { failover: body.failover === true, gone: body.gone === true, switched: body.switched === true }));
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === "POST" && url === "/lab/message") {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { down?: boolean; protocol?: "trap" | "syslog"; text?: string };
      messageDevices(body.down === true);
      const result = body.text ? ctx.messages.receive(body.protocol ?? "syslog", "203.0.113.35", Buffer.from(body.text)) : null;
      res.end(JSON.stringify({ ok: true, result }));
      return;
    }
    if (req.method === "POST" && url === "/lab/nerdgram/lint") {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { path?: string; diagnostics?: FakeDiagnostic[] };
      if (body.path) fakeNerdgram.state.lint.set(body.path, body.diagnostics ?? []);
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    // Crypto scans (#92): app1 changes between two crypto scans, and a network's crypto scan schedule comes due now,
    // so the browser suite need not wait for the clock. The scan itself starts through the product's scheduler code.
    // gNMI (#155): the CA that signs the lab's gNMI device certificate, made when the lab started.
    if (req.method === "GET" && url === "/lab/gnmi/ca") {
      res.setHeader("content-type", "application/x-pem-file");
      res.end(gnmiLab.ca);
      return;
    }
    if (req.method === "GET" && url === "/lab/gnmi/other-ca") {
      res.setHeader("content-type", "application/x-pem-file");
      res.end(gnmiLab.otherCa);
      return;
    }
    if (req.method === "POST" && url === "/lab/crypto/change-app") {
      cryptoLab.changeApp();
      res.end("{}");
      return;
    }
    if (req.method === "POST" && url === "/lab/crypto/undo-app") {
      cryptoLab.undoApp();
      res.end("{}");
      return;
    }
    if (req.method === "POST" && url.startsWith("/lab/crypto/due?network=")) {
      const name = decodeURIComponent(url.slice("/lab/crypto/due?network=".length));
      ctx.db.run("UPDATE networks SET crypto_next_run_at = ? WHERE name = ? AND crypto_schedule_enabled = 1", [new Date(Date.now() - 1000).toISOString(), name]);
      res.end(JSON.stringify({ started: startDueCryptoScans(ctx) }));
      return;
    }
    // Restarts (#110): stop the scan services as NerdPoll stops on SIGTERM, then start new ones, as NerdPoll
    // does on its next start: a scan left running resumes from its checkpoint. The lab itself keeps running.
    if (req.method === "POST" && url === "/lab/restart-scans") {
      void (async () => {
        const discoveryDeps = Reflect.get(ctx.discovery, "deps") as ConstructorParameters<typeof DiscoveryService>[0];
        const cryptoDeps = Reflect.get(ctx.cryptoScans, "deps") as ConstructorParameters<typeof CryptoScanService>[0];
        await ctx.discovery.stop();
        await ctx.cryptoScans.stop();
        ctx.discovery = new DiscoveryService(discoveryDeps);
        ctx.cryptoScans = new CryptoScanService(cryptoDeps);
        const resumed = ctx.discovery.resumeInterrupted() + ctx.cryptoScans.resumeInterrupted();
        console.log(`lab: scan services restarted; ${resumed} scan(s) resumed.`);
        res.end(JSON.stringify({ resumed }));
      })();
      return;
    }
    // Scan logs (#109): a long log, as a large scan writes, through the product's own appendLog: `lines` lines
    // naming the addresses of 198.51.100.0/24 in turn, every 25th one a refused credential.
    if (req.method === "POST" && url.startsWith("/lab/scan-log?")) {
      const ask = new URLSearchParams(url.slice(url.indexOf("?") + 1));
      const run = Number(ask.get("run"));
      const count = Math.min(5000, Number(ask.get("lines") ?? 0));
      const lines = Array.from({ length: count }, (_, index) => {
        const address = `198.51.100.${(index % 254) + 1}`;
        return index % 25 === 24 ? `${address}: Lab v2c: authentication failed.` : `${address}: no SNMP answer; nothing on port 22.`;
      });
      ctx.scans.appendLog(run, lines);
      res.end(JSON.stringify({ added: count }));
      return;
    }
    if (url.startsWith("/feed/")) {
      if (req.method === "GET" && url === "/feed/received") {
        res.end(JSON.stringify({ items: feedReceived }));
        return;
      }
      const raw = Buffer.concat(chunks);
      const gzip = req.headers["content-encoding"] === "gzip";
      feedReceived.push({
        path: url,
        event: String(req.headers["x-nerdpoll-event"] ?? ""),
        delivery: String(req.headers["x-nerdpoll-delivery"] ?? ""),
        signature: String(req.headers["x-nerdpoll-signature"] ?? ""),
        gzip,
        text: (gzip ? gunzipSync(raw) : raw).toString("utf8"),
      });
      if (feedReceived.length > 200) feedReceived.shift();
      if (url.startsWith("/feed/ok")) res.writeHead(204).end();
      else res.writeHead(500).end(JSON.stringify({ error: "The lab's feed receiver fails on purpose." }));
      return;
    }
    if (url.startsWith("/hook/")) {
      if (req.method === "GET" && url === "/hook/received") {
        res.end(JSON.stringify({ items: received }));
        return;
      }
      let body: unknown = null;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        body = null;
      }
      received.push({ path: url, event: String(req.headers["x-nerdpoll-event"] ?? ""), signed: typeof req.headers["x-nerdpoll-signature"] === "string", body });
      if (url.startsWith("/hook/ok")) res.writeHead(204).end();
      else if (url === "/hook/redirect") res.writeHead(302, { Location: "https://hooks.example.com/elsewhere" }).end();
      else res.writeHead(500).end(JSON.stringify({ error: "The lab's endpoint fails on purpose." }));
      return;
    }
    if (!fakeNerdgram.handle(req, res, Buffer.concat(chunks))) {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "Not found" }));
    }
  });
});
nerdgram.listen(nerdgramPort, "127.0.0.1");
nerdgram.on("error", (error) => {
  console.error(`The lab's NerdGram cannot listen on 127.0.0.1:${nerdgramPort}: ${(error as NodeJS.ErrnoException).code ?? "error"}. Set LAB_NERDGRAM_PORT.`);
  process.exit(1);
});
const server = createApp(ctx).listen(port, "127.0.0.1", () => {
  console.log(`NerdPoll lab on http://127.0.0.1:${port} (synthetic devices only; nothing is sent on the network).`);
  console.log(`Sign in as admin. The first password is in server/test/lab.ts and docs/acceptance.md.`);
  console.log(`SNMP targets: 192.0.2.0/24 (HQ), 198.51.100.0/28 and 198.51.100.20 (branch), 203.0.113.10 (edge, SSH), 198.51.100.64/26 and wan-dual.example.com (WAN), 198.51.100.201-203 (locked), 198.51.100.211 (changes), 198.51.100.221-222 (ageing). Credentials: see docs/acceptance.md.`);
  console.log(`AWS: a fake account; regions us-east-1 (reads) and eu-west-1 (refuses). Access key: see docs/acceptance.md.`);
  console.log(`Azure: a fake tenant; subscriptions lab-connectivity (reads) and lab-locked (refuses). Service principal: see docs/acceptance.md.`);
  console.log(`GCP: a fake service account; projects lab-network-01 (reads) and lab-locked-01 (refuses). Key file: see docs/acceptance.md.`);
  console.log(`Controllers: a fake UniFi console at https://unifi.example.com, and the Meraki dashboard. API keys: see docs/acceptance.md.`);
  console.log(`Crypto scans: TLS on HQ's core1, dist1, access1, fw1, and ups1, and on app1 (198.51.100.40) on a default, an extended, and a custom port (local TLS servers; see server/test/cryptoLab.ts).`);
  console.log(`gNMI: 198.51.100.231:9339 over TLS (its CA at /lab/gnmi/ca on the fake NerdGram) 198.51.100.232:57400 in plain text, and 198.51.100.233:57400 over TLS, which answers SNMP too (local gNMI servers; see server/test/gnmiLab.ts).`);
  console.log(`Fake NerdGram on http://127.0.0.1:${nerdgramPort}, a webhook endpoint at /hook/ok (204), /hook/fail (500), /hook/redirect (302), a feed receiver at /feed/ok (204), /feed/fail (500), a fake NetBox at /netbox, and an OpenID Connect provider at /oidc.`);
});
server.on("error", (error) => {
  console.error(`The lab cannot listen on 127.0.0.1:${port}: ${(error as NodeJS.ErrnoException).code ?? "error"}. Set LAB_PORT.`);
  process.exit(1);
});

function stop() {
  stopScheduler();
  server.close();
  nerdgram.close();
  ctx.feeds.stop();
  ctx.webhooks.stop();
  void Promise.all([ctx.discovery.stop(), ctx.cryptoScans.stop(), cryptoLab.close(), gnmiLab.close()]).finally(() => {
    db.close();
    if (!keep) rmSync(dataDir, { recursive: true, force: true });
    process.exit(0);
  });
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
