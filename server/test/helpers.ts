import type { ControllerGet, ControllerSignIn } from "../src/controllers/http.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import type { InstallerTimings } from "../src/agent/installer.js";
import type { AgentPackage } from "../src/agent/package.js";
import type { DeviceAccess } from "../src/agent/session.js";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import type { AiApiFactory } from "../src/ai/api.js";
import { httpAiFactory } from "../src/ai/http.js";
import { createContext, type AppContext } from "../src/context.js";
import { redirectCryptoProbe, type CryptoProbe } from "../src/crypto/probe.js";
import { openDataDatabase } from "../src/db/database.js";
import { OID } from "../src/discovery/collect.js";
import { ipv4ToInt, ipv6ToBigInt } from "../src/discovery/ip.js";
import type { SnmpClient, SnmpClientFactory, SnmpValue, SnmpVarbind } from "../src/discovery/snmp.js";
import { SnmpIncompleteError, SnmpTimeoutError } from "../src/discovery/snmp.js";
import { tableResolver, type Resolver } from "../src/discovery/resolve.js";
import { tableTcpProbe, type TcpProbe } from "../src/discovery/tcp.js";
import type { SshRunner } from "../src/discovery/ssh.js";
import { SecretBox } from "../src/security/secretBox.js";
import { totp, TOTP_STEP_SECONDS } from "../src/security/totp.js";
import type { MessageTimings } from "../src/messages/service.js";
import type { ClusterTimings } from "../src/cluster/service.js";
import type { AwsApiFactory } from "../src/cloud/aws/api.js";
import type { AzureApiFactory } from "../src/cloud/azure/api.js";
import { fakeAwsFactory } from "./fakeAws.js";
import { fakeAzureFactory } from "./fakeAzure.js";
import type { GcpApiFactory } from "../src/cloud/gcp/api.js";
import { fakeGcpFactory } from "./fakeGcp.js";
import { redirectGnmiFactory, type GnmiClientFactory } from "../src/discovery/gnmi.js";

/** A placeholder admin password. Tests only. */
export const ADMIN_PASSWORD = "Placeholder-Root-Pass-1";
export const NEW_ADMIN_PASSWORD = "Placeholder-Root-Pass-2";

// --- fake SNMP agents -----------------------------------------------------------

/** Compare dotted OIDs numerically. */
export function compareOids(a: string, b: string): number {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const left = x[i];
    const right = y[i];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    if (left !== right) return left - right;
  }
  return 0;
}

/** vlanViews: what a Cisco switch answers for community@vlan, or the SNMPv3 context vlan-N. */
export type FakeAgent = {
  community: string;
  values: Map<string, SnmpValue>;
  vlanViews?: Map<number, Map<string, SnmpValue>>;
  /** What the agent answers in each of its SNMPv3 contexts. With it, a context that is not here is silent. */
  contextViews?: Map<string, Map<string, SnmpValue>>;
  /** A busy device (#107): after `rows` rows of the table under `oid`, it stops answering anything for the rest of that poll. */
  quietAfter?: { oid: string; rows: number };
  /** Tables the agent never answers for, while it still answers the rest (an agent that lacks them and drops the request). */
  silentTables?: string[];
};

/** A synthetic device: system group, interfaces with IPv4, optional LLDP and CDP neighbors. */
export function syntheticDevice(spec: {
  sysName: string;
  sysObjectId: string;
  sysDescr: string;
  community?: string;
  /** ipv6 is "address/prefix". vrf puts the interface in a VRF in MPLS-L3VPN-STD-MIB. */
  interfaces: { ifIndex: number; name: string; alias?: string; ip?: string; mask?: string; mac?: string; ipv6?: string; type?: number; vrf?: string }[];
  /** Port-channels: members by ifIndex, reported in IEEE8023-LAG-MIB ("lag"), IF-MIB ifStackTable ("stack"), or both (the default). */
  bundles?: { ifIndex: number; members: number[]; via?: "lag" | "stack" | "both" }[];
  /** Extra ifStackTable rows, higher layer over lower layer, such as a sub-interface over its port. */
  stack?: [number, number][];
  /** remoteIp may be IPv4 or IPv6; chassisMac replaces the generated chassis ID. */
  lldp?: { localPort: number; remoteName: string; remotePort: string; remoteIp?: string; chassisMac?: string }[];
  cdp?: { ifIndex: number; remoteName: string; remotePort: string; remoteIp?: string; platform?: string }[];
  arp?: { ifIndex: number; ip: string; mac: string }[];
  /** state 6 is established. */
  bgp?: { remote: string; as: number; state?: number; local?: string; id?: string }[];
  /** state 8 is full. */
  ospf?: { address: string; routerId: string; state?: number }[];
  /** OSPFV3-MIB neighbors on an interface, by router ID, at a link-local address. state 8 is full. */
  ospfv3?: { ifIndex: number; routerId: string; address?: string; state?: number }[];
  /** Sessions in a vendor's BGP peer table (CISCO-BGP4-MIB, BGP4-V2-MIB-JUNIPER, ARISTA-BGP4V2-MIB). instance is the routing instance (Juniper, Arista). */
  vendorBgp?: { mib: "cisco" | "juniper" | "arista"; remote: string; as: number; state?: number; local?: string; id?: string; localId?: string; instance?: number }[];
  /** The device's own router IDs: ospfRouterId, ospfv3RouterId, bgpIdentifier. */
  routerIds?: { ospf?: string; ospfv3?: string; bgp?: string };
  model?: string;
  serial?: string;
  /**
   * More ENTITY-MIB entries (#132), after the chassis at index 1 that model and serial make. class is
   * entPhysicalClass (6 power supply, 9 module, 10 port, 5 container, 8 sensor); parent is the index it is in.
   */
  components?: {
    index: number;
    parent: number;
    class: number;
    name: string;
    descr?: string;
    model?: string;
    serial?: string;
    hardwareRev?: string;
    firmwareRev?: string;
    softwareRev?: string;
    manufacturer?: string;
    fru?: boolean;
    position?: number;
  }[];
  /** VLANs and switch ports, reported in Q-BRIDGE-MIB (the default) or in CISCO-VTP-MIB and CISCO-VLAN-MEMBERSHIP-MIB ("cisco"). trunk undefined is every VLAN. */
  vlans?: {
    mib?: "qbridge" | "cisco";
    list: { id: number; name: string }[];
    ports: { ifIndex: number; access?: number; trunk?: number[]; native?: number }[];
  };
  /**
   * The bridge forwarding table, in Q-BRIDGE-MIB (FdbId = VLAN), BRIDGE-MIB (no VLAN), or per VLAN
   * ("cisco": BRIDGE-MIB in each VLAN's view, with its own bridge port numbers). status 3 is learned.
   */
  fdb?: { mib: "qbridge" | "bridge" | "cisco"; entries: { ifIndex: number; mac: string; vlan?: number; status?: number }[] };
}): FakeAgent {
  const macBytes = (mac: string) => Buffer.from(mac.split(":").map((part) => Number.parseInt(part, 16)));
  const ipBytes = (ip: string) => (ip.includes(":") ? v6Bytes(ip) : Buffer.from(ip.split(".").map(Number)));
  const values = new Map<string, SnmpValue>();
  values.set(OID.sysDescr, Buffer.from(spec.sysDescr));
  values.set(OID.sysObjectID, spec.sysObjectId);
  values.set(OID.sysUpTime, 123400);
  values.set(OID.sysContact, Buffer.from("noc@example.com"));
  values.set(OID.sysName, Buffer.from(spec.sysName));
  values.set(OID.sysLocation, Buffer.from("Lab"));
  values.set(OID.sysServices, 6);
  for (const item of spec.interfaces) {
    values.set(`${OID.ifDescr}.${item.ifIndex}`, Buffer.from(item.name));
    values.set(`${OID.ifType}.${item.ifIndex}`, item.type ?? 6);
    values.set(`${OID.ifMtu}.${item.ifIndex}`, 1500);
    values.set(`${OID.ifSpeed}.${item.ifIndex}`, 1_000_000_000);
    values.set(`${OID.ifHighSpeed}.${item.ifIndex}`, 1000);
    values.set(`${OID.ifPhysAddress}.${item.ifIndex}`, Buffer.from((item.mac ?? "02:00:00:00:00:01").split(":").map((part) => Number.parseInt(part, 16))));
    values.set(`${OID.ifAdminStatus}.${item.ifIndex}`, 1);
    values.set(`${OID.ifOperStatus}.${item.ifIndex}`, 1);
    values.set(`${OID.ifName}.${item.ifIndex}`, Buffer.from(item.name));
    values.set(`${OID.ifAlias}.${item.ifIndex}`, Buffer.from(item.alias ?? ""));
    if (item.ip) {
      values.set(`${OID.ipAdEntIfIndex}.${item.ip}`, item.ifIndex);
      values.set(`${OID.ipAdEntNetMask}.${item.ip}`, Buffer.from((item.mask ?? "255.255.255.0").split(".").map(Number)));
    }
    if (item.vrf) {
      const name = [...Buffer.from(item.vrf)].join(".");
      values.set(`${OID.mplsL3VpnIfConfRowStatus}.${Buffer.byteLength(item.vrf)}.${name}.${item.ifIndex}`, 1);
    }
    if (item.ipv6) {
      const [address = "", prefix = "64"] = item.ipv6.split("/");
      const arcs = [...v6Bytes(address)].join(".");
      values.set(`${OID.ipAddressIfIndex}.2.16.${arcs}`, item.ifIndex);
      values.set(`${OID.ipAddressPrefix}.2.16.${arcs}`, `1.3.6.1.2.1.4.32.1.5.${item.ifIndex}.2.16.${arcs}.${prefix}`);
    }
  }
  for (const bundle of spec.bundles ?? []) {
    for (const member of bundle.members) {
      if (bundle.via !== "stack") values.set(`${OID.dot3adAggPortAttachedAggID}.${member}`, bundle.ifIndex);
      if (bundle.via !== "lag") values.set(`${OID.ifStackStatus}.${bundle.ifIndex}.${member}`, 1);
    }
  }
  if (spec.vlans) setVlans(values, spec.vlans);
  for (const [higher, lower] of spec.stack ?? []) values.set(`${OID.ifStackStatus}.${higher}.${lower}`, 1);
  for (const entry of spec.arp ?? []) values.set(`${OID.ipNetToMediaPhysAddress}.${entry.ifIndex}.${entry.ip}`, macBytes(entry.mac));
  for (const peer of spec.bgp ?? []) {
    values.set(`${OID.bgpPeerState}.${peer.remote}`, peer.state ?? 6);
    values.set(`${OID.bgpPeerRemoteAddr}.${peer.remote}`, ipBytes(peer.remote));
    values.set(`${OID.bgpPeerLocalAddr}.${peer.remote}`, ipBytes(peer.local ?? "0.0.0.0"));
    values.set(`${OID.bgpPeerRemoteAs}.${peer.remote}`, peer.as);
    values.set(`${OID.bgpPeerIdentifier}.${peer.remote}`, ipBytes(peer.id ?? peer.remote));
  }
  for (const neighbor of spec.ospf ?? []) {
    values.set(`${OID.ospfNbrIpAddr}.${neighbor.address}.0`, ipBytes(neighbor.address));
    values.set(`${OID.ospfNbrRtrId}.${neighbor.address}.0`, ipBytes(neighbor.routerId));
    values.set(`${OID.ospfNbrState}.${neighbor.address}.0`, neighbor.state ?? 8);
  }
  for (const neighbor of spec.ospfv3 ?? []) {
    const key = `${neighbor.ifIndex}.0.${ipv4ToInt(neighbor.routerId)}`;
    values.set(`${OID.ospfv3NbrState}.${key}`, neighbor.state ?? 8);
    if (neighbor.address) values.set(`${OID.ospfv3NbrAddress}.${key}`, ipBytes(neighbor.address));
  }
  const inet = (ip: string) => {
    const bytes = [...ipBytes(ip)];
    return `${ip.includes(":") ? 2 : 1}.${bytes.length}.${bytes.join(".")}`;
  };
  for (const peer of spec.vendorBgp ?? []) {
    const local = peer.local ?? (peer.remote.includes(":") ? "::" : "0.0.0.0");
    const id = ipBytes(peer.id ?? (peer.remote.includes(":") ? "0.0.0.0" : peer.remote));
    if (peer.mib === "cisco") {
      const key = inet(peer.remote);
      values.set(`${OID.cbgpPeer2State}.${key}`, peer.state ?? 6);
      values.set(`${OID.cbgpPeer2LocalAddr}.${key}`, ipBytes(local));
      values.set(`${OID.cbgpPeer2RemoteAs}.${key}`, peer.as);
      values.set(`${OID.cbgpPeer2RemoteIdentifier}.${key}`, id);
      if (peer.localId) values.set(`${OID.cbgpPeer2LocalIdentifier}.${key}`, ipBytes(peer.localId));
    } else if (peer.mib === "juniper") {
      const key = `${peer.instance ?? 0}.${inet(local)}.${inet(peer.remote)}`;
      values.set(`${OID.jnxBgpM2PeerState}.${key}`, peer.state ?? 6);
      values.set(`${OID.jnxBgpM2PeerLocalAddr}.${key}`, ipBytes(local));
      values.set(`${OID.jnxBgpM2PeerRemoteAs}.${key}`, peer.as);
      values.set(`${OID.jnxBgpM2PeerIdentifier}.${key}`, id);
    } else {
      const key = `${peer.instance ?? 1}.${inet(peer.remote)}`;
      values.set(`${OID.aristaBgp4V2PeerState}.${key}`, peer.state ?? 6);
      values.set(`${OID.aristaBgp4V2PeerLocalAddr}.${key}`, ipBytes(local));
      values.set(`${OID.aristaBgp4V2PeerRemoteAs}.${key}`, peer.as);
      values.set(`${OID.aristaBgp4V2PeerRemoteIdentifier}.${key}`, id);
      if (peer.localId) values.set(`${OID.aristaBgp4V2PeerLocalIdentifier}.${key}`, ipBytes(peer.localId));
    }
  }
  if (spec.routerIds?.ospf) values.set(OID.ospfRouterId, ipBytes(spec.routerIds.ospf));
  if (spec.routerIds?.ospfv3) values.set(OID.ospfv3RouterId, ipv4ToInt(spec.routerIds.ospfv3)!);
  if (spec.routerIds?.bgp) values.set(OID.bgpIdentifier, ipBytes(spec.routerIds.bgp));
  (spec.lldp ?? []).forEach((neighbor, i) => {
    const key = `0.${neighbor.localPort}.${i + 1}`;
    values.set(`${OID.lldpRemChassisIdSubtype}.${key}`, 4);
    values.set(`${OID.lldpRemChassisId}.${key}`, neighbor.chassisMac ? macBytes(neighbor.chassisMac) : Buffer.from([2, 0, 0, 0, 0, i + 10]));
    values.set(`${OID.lldpRemPortIdSubtype}.${key}`, 5);
    values.set(`${OID.lldpRemPortId}.${key}`, Buffer.from(neighbor.remotePort));
    values.set(`${OID.lldpRemPortDesc}.${key}`, Buffer.from(neighbor.remotePort));
    values.set(`${OID.lldpRemSysName}.${key}`, Buffer.from(neighbor.remoteName));
    values.set(`${OID.lldpRemSysDesc}.${key}`, Buffer.from("Synthetic switch"));
    values.set(`${OID.lldpRemSysCapEnabled}.${key}`, Buffer.from([0x28, 0x00]));
    if (neighbor.remoteIp?.includes(":")) values.set(`${OID.lldpRemManAddrIfSubtype}.${key}.2.16.${[...v6Bytes(neighbor.remoteIp)].join(".")}`, 2);
    else if (neighbor.remoteIp) values.set(`${OID.lldpRemManAddrIfSubtype}.${key}.1.4.${neighbor.remoteIp}`, 2);
    values.set(`${OID.lldpLocPortId}.${neighbor.localPort}`, Buffer.from(spec.interfaces.find((item) => item.ifIndex === neighbor.localPort)?.name ?? ""));
  });
  (spec.cdp ?? []).forEach((neighbor, i) => {
    const key = `${neighbor.ifIndex}.${i + 1}`;
    values.set(`${OID.cdpCacheDeviceId}.${key}`, Buffer.from(neighbor.remoteName));
    values.set(`${OID.cdpCacheDevicePort}.${key}`, Buffer.from(neighbor.remotePort));
    values.set(`${OID.cdpCachePlatform}.${key}`, Buffer.from(neighbor.platform ?? "cisco C9300-48P"));
    values.set(`${OID.cdpCacheCapabilities}.${key}`, Buffer.from([0, 0, 0, 0x28]));
    if (neighbor.remoteIp) {
      values.set(`${OID.cdpCacheAddressType}.${key}`, neighbor.remoteIp.includes(":") ? 20 : 1);
      values.set(`${OID.cdpCacheAddress}.${key}`, ipBytes(neighbor.remoteIp));
    }
  });
  if (spec.model) {
    values.set(`${OID.entPhysicalClass}.1`, 3);
    values.set(`${OID.entPhysicalModelName}.1`, Buffer.from(spec.model));
    values.set(`${OID.entPhysicalSerialNum}.1`, Buffer.from(spec.serial ?? ""));
  }
  for (const part of spec.components ?? []) {
    const at = (oid: string) => `${oid}.${part.index}`;
    values.set(at(OID.entPhysicalClass), part.class);
    values.set(at(OID.entPhysicalContainedIn), part.parent);
    values.set(at(OID.entPhysicalName), Buffer.from(part.name));
    values.set(at(OID.entPhysicalDescr), Buffer.from(part.descr ?? part.name));
    values.set(at(OID.entPhysicalModelName), Buffer.from(part.model ?? ""));
    values.set(at(OID.entPhysicalSerialNum), Buffer.from(part.serial ?? ""));
    values.set(at(OID.entPhysicalHardwareRev), Buffer.from(part.hardwareRev ?? ""));
    values.set(at(OID.entPhysicalFirmwareRev), Buffer.from(part.firmwareRev ?? ""));
    values.set(at(OID.entPhysicalSoftwareRev), Buffer.from(part.softwareRev ?? ""));
    values.set(at(OID.entPhysicalMfgName), Buffer.from(part.manufacturer ?? ""));
    values.set(at(OID.entPhysicalParentRelPos), part.position ?? -1);
    if (part.fru !== undefined) values.set(at(OID.entPhysicalIsFRU), part.fru ? 1 : 2);
  }
  const vlanViews = spec.fdb ? setFdb(values, spec.fdb) : undefined;
  return { community: spec.community ?? "placeholder-community", values, ...(vlanViews ? { vlanViews } : {}) };
}

/** The forwarding table. Returns the per-VLAN views for "cisco". */
function setFdb(values: Map<string, SnmpValue>, spec: NonNullable<Parameters<typeof syntheticDevice>[0]["fdb"]>): Map<number, Map<string, SnmpValue>> | undefined {
  const macArcs = (mac: string) => mac.split(":").map((part) => Number.parseInt(part, 16)).join(".");
  if (spec.mib === "cisco") {
    const views = new Map<number, Map<string, SnmpValue>>();
    for (const entry of spec.entries) {
      const view = views.get(entry.vlan ?? 1) ?? new Map<string, SnmpValue>();
      views.set(entry.vlan ?? 1, view);
      // Each VLAN's view numbers its bridge ports itself: here ifIndex + 100.
      view.set(`${OID.dot1dBasePortIfIndex}.${entry.ifIndex + 100}`, entry.ifIndex);
      view.set(`${OID.dot1dTpFdbPort}.${macArcs(entry.mac)}`, entry.ifIndex + 100);
      view.set(`${OID.dot1dTpFdbStatus}.${macArcs(entry.mac)}`, entry.status ?? 3);
    }
    return views;
  }
  // A port's bridge port number: the one the VLAN tables gave it, else ifIndex + 200.
  const bridgePort = (ifIndex: number) => {
    for (const [oid, value] of values) if (oid.startsWith(`${OID.dot1dBasePortIfIndex}.`) && value === ifIndex) return Number(oid.split(".").at(-1));
    values.set(`${OID.dot1dBasePortIfIndex}.${ifIndex + 200}`, ifIndex);
    return ifIndex + 200;
  };
  for (const entry of spec.entries) {
    const key = spec.mib === "qbridge" ? `${entry.vlan ?? 1}.${macArcs(entry.mac)}` : macArcs(entry.mac);
    const port = spec.mib === "qbridge" ? OID.dot1qTpFdbPort : OID.dot1dTpFdbPort;
    const status = spec.mib === "qbridge" ? OID.dot1qTpFdbStatus : OID.dot1dTpFdbStatus;
    values.set(`${port}.${key}`, bridgePort(entry.ifIndex));
    values.set(`${status}.${key}`, entry.status ?? 3);
  }
  return undefined;
}

/** Set bits, most significant first: bit n of the result is position n - first. */
function bitmap(positions: number[], first: number, bytes: number): Buffer {
  const out = Buffer.alloc(bytes);
  for (const position of positions) {
    const offset = position - first;
    if (offset >= 0 && offset < bytes * 8) out[offset >> 3]! |= 0x80 >> (offset & 7);
  }
  return out;
}

function setVlans(values: Map<string, SnmpValue>, spec: NonNullable<Parameters<typeof syntheticDevice>[0]["vlans"]>): void {
  if (spec.mib === "cisco") {
    for (const vlan of spec.list) values.set(`${OID.vtpVlanName}.1.${vlan.id}`, Buffer.from(vlan.name));
    for (const port of spec.ports) {
      if (port.access !== undefined) {
        values.set(`${OID.vmVlan}.${port.ifIndex}`, port.access);
        values.set(`${OID.vlanTrunkPortDynamicStatus}.${port.ifIndex}`, 2);
        continue;
      }
      const allowed = port.trunk ?? Array.from({ length: 4094 }, (_, index) => index + 1);
      values.set(`${OID.vlanTrunkPortDynamicStatus}.${port.ifIndex}`, 1);
      values.set(`${OID.vlanTrunkPortNativeVlan}.${port.ifIndex}`, port.native ?? 1);
      values.set(`${OID.vlanTrunkPortVlansEnabled}.${port.ifIndex}`, bitmap(allowed, 0, 128));
      values.set(`${OID.vlanTrunkPortVlansEnabled2k}.${port.ifIndex}`, bitmap(allowed, 1024, 128));
      values.set(`${OID.vlanTrunkPortVlansEnabled3k}.${port.ifIndex}`, bitmap(allowed, 2048, 128));
      values.set(`${OID.vlanTrunkPortVlansEnabled4k}.${port.ifIndex}`, bitmap(allowed, 3072, 128));
    }
    return;
  }
  // Q-BRIDGE-MIB counts bridge ports 1, 2, 3, … in the order given; BRIDGE-MIB maps each to its ifIndex.
  const egress = new Map<number, number[]>();
  const untagged = new Map<number, number[]>();
  const add = (map: Map<number, number[]>, vlan: number, port: number) => map.set(vlan, [...(map.get(vlan) ?? []), port]);
  spec.ports.forEach((port, index) => {
    const bridgePort = index + 1;
    values.set(`${OID.dot1dBasePortIfIndex}.${bridgePort}`, port.ifIndex);
    const pvid = port.access ?? port.native ?? 1;
    values.set(`${OID.dot1qPvid}.${bridgePort}`, pvid);
    if (port.access !== undefined) {
      add(egress, port.access, bridgePort);
      add(untagged, port.access, bridgePort);
      return;
    }
    for (const vlan of port.trunk ?? spec.list.map((item) => item.id)) add(egress, vlan, bridgePort);
    if (port.native !== undefined) {
      add(egress, port.native, bridgePort);
      add(untagged, port.native, bridgePort);
    }
  });
  for (const vlan of spec.list) values.set(`${OID.dot1qVlanStaticName}.${vlan.id}`, Buffer.from(vlan.name));
  for (const [vlan, ports] of egress) values.set(`${OID.dot1qVlanCurrentEgressPorts}.0.${vlan}`, bitmap(ports, 1, 8));
  for (const [vlan, ports] of untagged) values.set(`${OID.dot1qVlanCurrentUntaggedPorts}.0.${vlan}`, bitmap(ports, 1, 8));
}

/** An IPv6 address as 16 bytes. */
export function v6Bytes(address: string): Buffer {
  const value = ipv6ToBigInt(address);
  if (value === null) throw new Error(`not an IPv6 address: ${address}`);
  const out = Buffer.alloc(16);
  for (let i = 15, rest = value; i >= 0; i -= 1, rest >>= 8n) out[i] = Number(rest & 0xffn);
  return out;
}

/** A client over a fake agent. Hosts with no agent, or a wrong community, time out. */
export function fakeSnmpFactory(agents: Record<string, FakeAgent>, calls: string[] = []): SnmpClientFactory {
  return (host, credential) => {
    calls.push(host);
    const found = agents[host];
    // community@vlan (v2c) or the context vlan-N (v3) reads one VLAN's view, where the agent has one.
    const vlanName = credential.kind === "snmp_v3" ? /^vlan-(\d+)$/.exec(credential.context ?? "")?.[1] : found && credential.community.startsWith(`${found.community}@`) ? credential.community.slice(found.community.length + 1) : undefined;
    const context = credential.kind === "snmp_v3" && vlanName === undefined ? (credential.context ?? "") : "";
    const values = context && found?.contextViews ? found.contextViews.get(context) : vlanName === undefined ? found?.values : found?.vlanViews?.get(Number(vlanName));
    const allowed = found !== undefined && values !== undefined && (credential.kind === "snmp_v3" || vlanName !== undefined || credential.community === found.community);
    const agent = { values: values ?? new Map<string, SnmpValue>() };
    const sorted = [...agent.values.keys()].sort(compareOids);
    let quiet = false;
    const client: SnmpClient = {
      async get(oids) {
        if (!allowed || quiet) throw new SnmpTimeoutError();
        return oids.map((oid) => agent.values.get(oid) ?? null);
      },
      async walk(oid, maxRows = 5000) {
        if (!allowed || quiet) throw new SnmpTimeoutError();
        if (found?.silentTables?.includes(oid)) throw new SnmpTimeoutError();
        const rows: SnmpVarbind[] = [];
        for (const key of sorted) {
          if (key.startsWith(`${oid}.`)) rows.push({ oid: key, value: agent.values.get(key) ?? null });
          if (rows.length >= maxRows) break;
        }
        const stall = found?.quietAfter;
        if (stall && stall.oid === oid && rows.length > stall.rows) {
          quiet = true;
          if (stall.rows === 0) throw new SnmpTimeoutError();
          throw new SnmpIncompleteError(oid, rows.slice(0, stall.rows));
        }
        return rows;
      },
      close() {},
    };
    return client;
  };
}

/** A TCP probe where every address listens on port 22 and nothing else answers: SSH discovery tries SSH only where port 22 answers (#108). */
export const sshPortProbe: TcpProbe = async (_address, port) => (port === 22 ? "open" : "silent");

/** No AI provider: a call fails as when nothing listens. Tests that ask one put fakeAi.ts behind the seam. */
export const noAi: AiApiFactory = httpAiFactory({ hosts: { anthropic: "http://127.0.0.1:9", openai: "http://127.0.0.1:9", xai: "http://127.0.0.1:9" }, sleep: () => Promise.resolve() });

export const noSsh: SshRunner = {
  async run() {
    throw new Error("SSH is not used in this test.");
  },
};

/** No controller answers unless a test gives one. */
const noController: ControllerGet = () => Promise.reject(new Error("No controller is used in this test."));

/** No device to install a polling agent on. */
const noDevice: DeviceAccess = {
  open: () => Promise.reject(new Error("No device is used in this test.")),
  copy: () => Promise.reject(new Error("No device is used in this test.")),
};

// --- app harness ---------------------------------------------------------------------

export type TestApp = {
  ctx: AppContext;
  app: ReturnType<typeof createApp>;
  dataDir: string;
  /** The built-in admin's unused recovery codes, once adminAgent has set up its two-factor sign-in. */
  adminRecoveryCodes: string[];
  /** The built-in admin's authenticator secret, once adminAgent has set it up. */
  adminTotpSecret: string;
  /**
   * Stop as NerdPoll stops on SIGTERM, then start again on the same database
   * (#110): a new context and app, and the scans left queued or running go on.
   * Agents made before keep the old app; its stores read the same database.
   */
  restart: () => Promise<void>;
  close: () => Promise<void>;
};

/**
 * Tests never ask real DNS: names resolve from a table, empty unless a test gives one.
 * Tests never open a crypto scan's connection to an address: the crypto seam answers nothing unless a test gives it local TLS servers.
 * Tests never reach AWS: the AWS seam is a fake with no account unless a test gives one.
 * Tests never open a gNMI connection to an address: the gNMI seam refuses every one unless a test gives it a local server.
 */
export async function makeTestApp(
  seams: { snmpFactory?: SnmpClientFactory; sshRunner?: SshRunner; resolver?: Resolver; tcpProbe?: TcpProbe; gnmiFactory?: GnmiClientFactory; cryptoProbe?: CryptoProbe; awsApi?: AwsApiFactory; azureApi?: AzureApiFactory; gcpApi?: GcpApiFactory; controllerGet?: ControllerGet; controllerSignIn?: ControllerSignIn; aiApi?: AiApiFactory; clusterTimings?: ClusterTimings; agentFile?: AgentPackage; deviceAccess?: DeviceAccess; installerTimings?: InstallerTimings; nodeWaitMs?: number; messageTimings?: MessageTimings; env?: NodeJS.ProcessEnv; version?: string; key?: Buffer } = {},
): Promise<TestApp> {
  const dataDir = mkdtempSync(join(tmpdir(), "nerdpoll-test-"));
  const config = loadConfig({ NERDPOLL_DATA_DIR: dataDir, NERDPOLL_ADMIN_PASSWORD: ADMIN_PASSWORD, NERDPOLL_SCHEDULER: "off", ...seams.env }, seams.version ?? "0.0.0-test");
  config.clientDist = join(dataDir, "no-client");
  const box = new SecretBox(seams.key ?? Buffer.alloc(32, 7));
  const db = openDataDatabase(dataDir);
  const all = { snmpFactory: seams.snmpFactory ?? fakeSnmpFactory({}), sshRunner: seams.sshRunner ?? noSsh, resolver: seams.resolver ?? tableResolver({}), tcpProbe: seams.tcpProbe ?? tableTcpProbe({}), gnmiFactory: seams.gnmiFactory ?? redirectGnmiFactory({}), cryptoProbe: seams.cryptoProbe ?? redirectCryptoProbe({}), awsApi: seams.awsApi ?? fakeAwsFactory([]), azureApi: seams.azureApi ?? fakeAzureFactory([]), gcpApi: seams.gcpApi ?? fakeGcpFactory([]), controllerGet: seams.controllerGet ?? noController, controllerSignIn: seams.controllerSignIn ?? noController, aiApi: seams.aiApi ?? noAi, deviceAccess: seams.deviceAccess ?? noDevice, ...(seams.agentFile ? { agentFile: seams.agentFile } : {}), ...(seams.installerTimings ? { installerTimings: seams.installerTimings } : {}), ...(seams.clusterTimings ? { clusterTimings: seams.clusterTimings } : {}), ...(seams.nodeWaitMs === undefined ? {} : { nodeWaitMs: seams.nodeWaitMs }), ...(seams.messageTimings ? { messageTimings: seams.messageTimings } : {}) };
  const ctx = createContext(config, db, box, all);
  await ctx.users.ensureBuiltinAdmin(dataDir, ADMIN_PASSWORD);
  const app = createApp(ctx);
  const contexts = [ctx];
  const stop = async (each: AppContext) => {
    await each.messages.stop();
    await each.cluster.stop();
    await each.discovery.stop();
    await each.cryptoScans.stop();
    await each.ai.stop();
    await each.agents.stop();
    each.feeds.stop();
    await each.feeds.idle();
    each.webhooks.stop();
    await each.webhooks.idle();
    await each.netbox.idle();
  };
  const harness: TestApp = {
    ctx,
    app,
    dataDir,
    adminRecoveryCodes: [],
    adminTotpSecret: "",
    async restart() {
      await stop(harness.ctx);
      harness.ctx = createContext(config, db, box, all);
      harness.app = createApp(harness.ctx);
      contexts.push(harness.ctx);
      harness.ctx.discovery.resumeInterrupted();
      harness.ctx.aiStore.closeInterrupted();
      harness.ctx.agentInstalls.closeInterrupted();
      harness.ctx.cryptoScans.resumeInterrupted();
    },
    async close() {
      for (const each of contexts) await stop(each);
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
  return harness;
}

/** Sign in and return a cookie-keeping agent. */
export async function signIn(app: TestApp["app"], username: string, password: string) {
  const agent = request.agent(app);
  const res = await agent.post("/api/auth/login").send({ username, password });
  if (res.status !== 200) throw new Error(`sign-in failed: ${res.status} ${JSON.stringify(res.body)}`);
  return agent;
}

/** Milliseconds a step must still have left for the previous step's code to stay accepted. */
export const STEP_MARGIN_MS = 5_000;

/**
 * How long to wait before taking the previous step's code at `nowMs`: none,
 * or until the next step starts when this one has less than STEP_MARGIN_MS
 * left. Without the wait, a step that ends before the server checks the code
 * makes it two steps old, outside the one-step window, and the check fails.
 */
export function previousStepWait(nowMs: number): number {
  const stepMs = TOTP_STEP_SECONDS * 1000;
  const left = stepMs - (nowMs % stepMs);
  return left < STEP_MARGIN_MS ? left : 0;
}

/** The previous 30-second step's code, taken where the step it is checked in cannot end first. */
export async function previousStepCode(secret: string): Promise<string> {
  const wait = previousStepWait(Date.now());
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait + 50));
  return totp(secret, Date.now() - TOTP_STEP_SECONDS * 1000);
}

/**
 * Sign in as the built-in admin and complete the first sign-in: the forced
 * password change, then the required two-factor setup. The recovery codes are
 * kept on `test` for signInAdmin.
 */
export async function adminAgent(test: TestApp) {
  const agent = await signIn(test.app, "admin", ADMIN_PASSWORD);
  const res = await agent.post("/api/profile/password").send({ currentPassword: ADMIN_PASSWORD, newPassword: NEW_ADMIN_PASSWORD });
  if (res.status !== 200) throw new Error(`password change failed: ${res.status} ${JSON.stringify(res.body)}`);
  const setup = await agent.post("/api/profile/mfa/setup").send({ password: NEW_ADMIN_PASSWORD });
  if (setup.status !== 200) throw new Error(`MFA setup failed: ${setup.status} ${JSON.stringify(setup.body)}`);
  // The previous step's code, so later sign-ins in this test cannot collide with it.
  const enable = await agent.post("/api/profile/mfa/enable").send({ code: await previousStepCode(setup.body.secret as string) });
  if (enable.status !== 200) throw new Error(`MFA enable failed: ${enable.status} ${JSON.stringify(enable.body)}`);
  test.adminRecoveryCodes = [...(enable.body.recoveryCodes as string[])];
  test.adminTotpSecret = setup.body.secret as string;
  return agent;
}

/**
 * A current authenticator code for the built-in admin that the server will
 * accept: forgets the last code used, as if the next 30-second step had come.
 */
export function adminCode(test: TestApp): string {
  test.ctx.db.run("UPDATE users SET mfa_last_counter = NULL WHERE username = 'admin'");
  return totp(test.adminTotpSecret);
}

/** Create an API token as the built-in admin and return the token itself. */
export async function apiToken(test: TestApp, admin: Awaited<ReturnType<typeof adminAgent>>, role: "viewer" | "scan" | "admin", name = `${role} token`) {
  const res = await admin.post("/api/tokens").send({ name, role, expiresInDays: 30, code: adminCode(test) });
  if (res.status !== 201) throw new Error(`create token failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { secret: res.body.secret as string, id: res.body.token.id as number };
}

/** Sign in again as the built-in admin set up by adminAgent, spending one recovery code. */
export async function signInAdmin(test: TestApp, password = NEW_ADMIN_PASSWORD) {
  const agent = request.agent(test.app);
  const login = await agent.post("/api/auth/login").send({ username: "admin", password });
  if (login.status !== 200 || !login.body.mfaRequired) throw new Error(`admin sign-in failed: ${login.status} ${JSON.stringify(login.body)}`);
  const code = test.adminRecoveryCodes.shift() ?? "";
  const mfa = await agent.post("/api/auth/mfa").send({ code });
  if (mfa.status !== 200) throw new Error(`admin second factor failed: ${mfa.status} ${JSON.stringify(mfa.body)}`);
  return agent;
}

/** Create a non-admin user with a known password and sign them in. */
export async function userAgent(test: TestApp, admin: Awaited<ReturnType<typeof adminAgent>>, username = "viewer", role: "user" | "operator" = "user") {
  const password = "Placeholder-User-Pass-1";
  const res = await admin.post("/api/users").send({ username, role, password, mustChangePassword: false, email: `${username}@example.com` });
  if (res.status !== 201) throw new Error(`create user failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { agent: await signIn(test.app, username, password), id: res.body.user.id as number, password };
}
