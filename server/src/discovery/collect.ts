import { bytesToIpv6, inSubnet, ipFamily, isLocalOnly } from "./ip.js";
import { asIp, asMac, asNumber, asText, indexOf, SnmpTimeoutError, type SnmpClient, type SnmpVarbind } from "./snmp.js";
import { isVlanId, mergeVlans, normalizeVlanList, setBits, type Switchport, type VlanSnapshot } from "./vlans.js";

/**
 * What one SNMP poll learns about a device. Standard MIBs only, so it works
 * on any vendor: SNMPv2-MIB system group, IF-MIB, IP-MIB (ipAddrTable for
 * IPv4, ipAddressTable for IPv6, ipNetToMediaTable for ARP), LLDP-MIB,
 * CISCO-CDP-MIB, ENTITY-MIB for the model and serial number, BGP4-MIB
 * and OSPF-MIB for routing neighbors, IF-MIB ifStackTable and
 * IEEE8023-LAG-MIB for the members of port-channels, MPLS-L3VPN-STD-MIB
 * for the VRF of each interface, and Q-BRIDGE-MIB for VLANs, with
 * CISCO-VTP-MIB and CISCO-VLAN-MEMBERSHIP-MIB on Cisco switches that do not
 * implement Q-BRIDGE-MIB.
 */

export const OID = {
  sysDescr: "1.3.6.1.2.1.1.1.0",
  sysObjectID: "1.3.6.1.2.1.1.2.0",
  sysUpTime: "1.3.6.1.2.1.1.3.0",
  sysContact: "1.3.6.1.2.1.1.4.0",
  sysName: "1.3.6.1.2.1.1.5.0",
  sysLocation: "1.3.6.1.2.1.1.6.0",
  sysServices: "1.3.6.1.2.1.1.7.0",
  ifDescr: "1.3.6.1.2.1.2.2.1.2",
  ifType: "1.3.6.1.2.1.2.2.1.3",
  ifMtu: "1.3.6.1.2.1.2.2.1.4",
  ifSpeed: "1.3.6.1.2.1.2.2.1.5",
  ifPhysAddress: "1.3.6.1.2.1.2.2.1.6",
  ifAdminStatus: "1.3.6.1.2.1.2.2.1.7",
  ifOperStatus: "1.3.6.1.2.1.2.2.1.8",
  ifName: "1.3.6.1.2.1.31.1.1.1.1",
  ifHighSpeed: "1.3.6.1.2.1.31.1.1.1.15",
  ifAlias: "1.3.6.1.2.1.31.1.1.1.18",
  ifStackStatus: "1.3.6.1.2.1.31.1.2.1.3",
  dot3adAggPortAttachedAggID: "1.2.840.10006.300.43.1.2.1.1.13",
  /** MPLS-L3VPN-STD-MIB mplsL3VpnIfConfRowStatus: index is the VRF name (length, then its bytes) and the ifIndex. */
  mplsL3VpnIfConfRowStatus: "1.3.6.1.2.1.10.166.11.1.2.1.1.5",
  /** BRIDGE-MIB: the ifIndex of each bridge port. Q-BRIDGE-MIB counts ports by bridge port. */
  dot1dBasePortIfIndex: "1.3.6.1.2.1.17.1.4.1.2",
  /** Q-BRIDGE-MIB dot1qVlanCurrentTable, index TimeMark.VlanIndex: PortList bitmaps. */
  dot1qVlanCurrentEgressPorts: "1.3.6.1.2.1.17.7.1.4.2.1.4",
  dot1qVlanCurrentUntaggedPorts: "1.3.6.1.2.1.17.7.1.4.2.1.5",
  /** Q-BRIDGE-MIB dot1qVlanStaticTable, index VlanIndex. */
  dot1qVlanStaticName: "1.3.6.1.2.1.17.7.1.4.3.1.1",
  /** Q-BRIDGE-MIB dot1qPortVlanTable, index bridge port: the port's untagged VLAN. */
  dot1qPvid: "1.3.6.1.2.1.17.7.1.4.5.1.1",
  /** CISCO-VTP-MIB vtpVlanTable, index managementDomainIndex.vtpVlanIndex. */
  vtpVlanName: "1.3.6.1.4.1.9.9.46.1.3.1.1.4",
  /** CISCO-VTP-MIB vlanTrunkPortTable, index ifIndex. VlansEnabled covers VLANs 0-1023, 2k 1024-2047, 3k 2048-3071, 4k 3072-4095. */
  vlanTrunkPortVlansEnabled: "1.3.6.1.4.1.9.9.46.1.6.1.1.4",
  vlanTrunkPortNativeVlan: "1.3.6.1.4.1.9.9.46.1.6.1.1.5",
  vlanTrunkPortDynamicStatus: "1.3.6.1.4.1.9.9.46.1.6.1.1.14",
  vlanTrunkPortVlansEnabled2k: "1.3.6.1.4.1.9.9.46.1.6.1.1.17",
  vlanTrunkPortVlansEnabled3k: "1.3.6.1.4.1.9.9.46.1.6.1.1.18",
  vlanTrunkPortVlansEnabled4k: "1.3.6.1.4.1.9.9.46.1.6.1.1.19",
  /** CISCO-VLAN-MEMBERSHIP-MIB vmMembershipTable, index ifIndex: an access port's VLAN. */
  vmVlan: "1.3.6.1.4.1.9.9.68.1.2.2.1.2",
  ipAdEntIfIndex: "1.3.6.1.2.1.4.20.1.2",
  ipAdEntNetMask: "1.3.6.1.2.1.4.20.1.3",
  ipAddressIfIndex: "1.3.6.1.2.1.4.34.1.3",
  ipAddressPrefix: "1.3.6.1.2.1.4.34.1.5",
  ipNetToMediaPhysAddress: "1.3.6.1.2.1.4.22.1.2",
  bgpLocalAs: "1.3.6.1.2.1.15.2.0",
  bgpPeerIdentifier: "1.3.6.1.2.1.15.3.1.1",
  bgpPeerState: "1.3.6.1.2.1.15.3.1.2",
  bgpPeerLocalAddr: "1.3.6.1.2.1.15.3.1.5",
  bgpPeerRemoteAddr: "1.3.6.1.2.1.15.3.1.7",
  bgpPeerRemoteAs: "1.3.6.1.2.1.15.3.1.9",
  ospfNbrIpAddr: "1.3.6.1.2.1.14.10.1.1",
  ospfNbrRtrId: "1.3.6.1.2.1.14.10.1.3",
  ospfNbrState: "1.3.6.1.2.1.14.10.1.6",
  lldpLocPortId: "1.0.8802.1.1.2.1.3.7.1.3",
  lldpLocPortDesc: "1.0.8802.1.1.2.1.3.7.1.4",
  lldpRemChassisIdSubtype: "1.0.8802.1.1.2.1.4.1.1.4",
  lldpRemChassisId: "1.0.8802.1.1.2.1.4.1.1.5",
  lldpRemPortIdSubtype: "1.0.8802.1.1.2.1.4.1.1.6",
  lldpRemPortId: "1.0.8802.1.1.2.1.4.1.1.7",
  lldpRemPortDesc: "1.0.8802.1.1.2.1.4.1.1.8",
  lldpRemSysName: "1.0.8802.1.1.2.1.4.1.1.9",
  lldpRemSysDesc: "1.0.8802.1.1.2.1.4.1.1.10",
  lldpRemSysCapEnabled: "1.0.8802.1.1.2.1.4.1.1.12",
  lldpRemManAddrIfSubtype: "1.0.8802.1.1.2.1.4.2.1.3",
  cdpCacheAddressType: "1.3.6.1.4.1.9.9.23.1.2.1.1.3",
  cdpCacheAddress: "1.3.6.1.4.1.9.9.23.1.2.1.1.4",
  cdpCacheDeviceId: "1.3.6.1.4.1.9.9.23.1.2.1.1.6",
  cdpCacheDevicePort: "1.3.6.1.4.1.9.9.23.1.2.1.1.7",
  cdpCachePlatform: "1.3.6.1.4.1.9.9.23.1.2.1.1.8",
  cdpCacheCapabilities: "1.3.6.1.4.1.9.9.23.1.2.1.1.9",
  entPhysicalClass: "1.3.6.1.2.1.47.1.1.1.1.5",
  entPhysicalSerialNum: "1.3.6.1.2.1.47.1.1.1.1.11",
  entPhysicalModelName: "1.3.6.1.2.1.47.1.1.1.1.13",
} as const;

export type Ipv4Address = { address: string; prefix: number };
export type IpAddressEntry = Ipv4Address;

export type InterfaceSnapshot = {
  ifIndex: number;
  name: string;
  descr: string;
  alias: string;
  type: number | null;
  mtu: number | null;
  speedMbps: number | null;
  mac: string;
  adminStatus: string;
  operStatus: string;
  ipv4: Ipv4Address[];
  ipv6: IpAddressEntry[];
  /** The name of the port-channel (LAG) this port is a member of, or empty. */
  memberOf?: string;
  /** The VRF the interface is in, or empty for the default table. */
  vrf?: string;
  /** An access port's VLAN, or a trunk's VLANs. Absent on a routed port or when the device does not say. */
  switchport?: Switchport;
};

export type NeighborSnapshot = {
  protocol: "cdp" | "lldp";
  source: "snmp" | "ssh";
  localInterface: string;
  remoteName: string;
  remoteInterface: string;
  remotePlatform: string;
  remoteIp: string;
  remoteChassisId: string;
  remoteCapabilities: string;
  /** How remoteIp was learned: "" when the neighbor reported it, "arp" or "dns" when NerdPoll found it. */
  remoteIpSource?: "" | "arp" | "dns";
};

export type RoutingPeerSnapshot = {
  protocol: "bgp" | "ospf";
  source: "snmp" | "ssh";
  localInterface: string;
  localAddress: string;
  remoteAddress: string;
  /** BGP identifier or OSPF router ID. */
  remoteId: string;
  remoteAs: number | null;
  /** The protocol's own word for the state: Established, Active, Full, 2-Way, … */
  state: string;
  /** Established (BGP) or Full / 2-Way (OSPF). */
  up: boolean;
  /** The VRF (routing instance) the session is in, or empty for the default table or when the source does not say. */
  vrf?: string;
};

export type ArpEntry = { ip: string; mac: string; interface: string };

export type DeviceSnapshot = {
  ip: string;
  sysName: string;
  sysDescr: string;
  sysObjectId: string;
  sysContact: string;
  sysLocation: string;
  sysServices: number | null;
  uptimeSeconds: number | null;
  model: string;
  serial: string;
  interfaces: InterfaceSnapshot[];
  neighbors: NeighborSnapshot[];
  routingPeers: RoutingPeerSnapshot[];
  /** The device's ARP table, read only when the scan crawls neighbors. Not stored. */
  arp: ArpEntry[];
  /** The VLANs the device has, with their names. */
  vlans?: VlanSnapshot[];
};

const STATUS: Record<number, string> = { 1: "up", 2: "down", 3: "testing", 4: "unknown", 5: "dormant", 6: "notPresent", 7: "lowerLayerDown" };

function maskToPrefix(mask: string): number {
  return mask
    .split(".")
    .map(Number)
    .reduce((bits, octet) => bits + (octet >>> 0).toString(2).replace(/0/g, "").length, 0);
}

/** Map a column walk to index -> value. */
function column(rows: SnmpVarbind[], oid: string): Map<string, SnmpVarbind["value"]> {
  const out = new Map<string, SnmpVarbind["value"]>();
  for (const row of rows) {
    const index = indexOf(row.oid, oid);
    if (index) out.set(index, row.value);
  }
  return out;
}

async function walkColumn(client: SnmpClient, oid: string, maxRows = 5000): Promise<Map<string, SnmpVarbind["value"]>> {
  try {
    return column(await client.walk(oid, maxRows), oid);
  } catch (error) {
    // A device that answered the system group but times out on one table still gives the rest.
    if (error instanceof SnmpTimeoutError) return new Map();
    throw error;
  }
}

/** LLDP-MIB LldpSystemCapabilitiesMap: BITS, most significant bit of the first octet is bit 0. */
export function lldpCapabilities(value: SnmpVarbind["value"]): string {
  if (!Buffer.isBuffer(value) || value.length === 0) return "";
  const names = ["Other", "Repeater", "Bridge", "WLAN Access Point", "Router", "Telephone", "DOCSIS Cable Device", "Station"];
  const first = value[0]!;
  return names.filter((_, bit) => first & (0x80 >> bit)).join(", ");
}

/** CISCO-CDP-MIB cdpCacheCapabilities: a 32-bit mask in four octets. */
export function cdpCapabilities(value: SnmpVarbind["value"]): string {
  if (!Buffer.isBuffer(value) || value.length < 4) return asText(value);
  const mask = value.readUInt32BE(0);
  const names: [number, string][] = [
    [0x01, "Router"],
    [0x02, "Trans-Bridge"],
    [0x04, "Source-Route-Bridge"],
    [0x08, "Switch"],
    [0x10, "Host"],
    [0x20, "IGMP"],
    [0x40, "Repeater"],
    [0x80, "Phone"],
  ];
  return names
    .filter(([bit]) => mask & bit)
    .map(([, name]) => name)
    .join(", ");
}

/** A chassis or port ID: MAC subtypes print as a MAC address, everything else as text. */
function lldpId(subtype: number | null, value: SnmpVarbind["value"], macSubtype: number): string {
  if (subtype === macSubtype && Buffer.isBuffer(value) && value.length === 6) return asMac(value);
  return asText(value);
}

export type SystemSnapshot = Omit<DeviceSnapshot, "ip" | "model" | "serial" | "interfaces" | "neighbors" | "routingPeers" | "arp">;

export async function collectSystem(client: SnmpClient): Promise<SystemSnapshot> {
  const values = await client.get([OID.sysDescr, OID.sysObjectID, OID.sysUpTime, OID.sysContact, OID.sysName, OID.sysLocation, OID.sysServices]);
  if (values.every((value) => value === null)) throw new SnmpTimeoutError();
  const ticks = asNumber(values[2]);
  return {
    sysDescr: asText(values[0]),
    sysObjectId: asText(values[1]).replace(/^\./, ""),
    uptimeSeconds: ticks === null ? null : Math.floor(ticks / 100),
    sysContact: asText(values[3]),
    sysName: asText(values[4]),
    sysLocation: asText(values[5]),
    sysServices: asNumber(values[6]),
  };
}

/** IANAifType ieee8023adLag. */
const LAG_TYPE = 161;
const AGGREGATE_NAME = /^(port-?channel|po(?=\d)|ae(?=\d)|bond(?=\d)|eth-trunk|bridge-aggregation|bagg(?=\d)|lag(?=\d)|trk(?=\d))/i;

/** A port-channel by its type or, for agents that give it another type (Cisco uses propVirtual), its name. */
export function isAggregate(item: { type: number | null; name: string }): boolean {
  return item.type === LAG_TYPE || AGGREGATE_NAME.test(item.name.trim());
}

/**
 * Bundle membership: IEEE8023-LAG-MIB's attached aggregator for each port, then
 * IF-MIB ifStackTable rows whose higher layer is a port-channel. ifStackTable
 * also stacks sub-interfaces and VLAN interfaces on ports; those are not members.
 */
function applyBundles(interfaces: InterfaceSnapshot[], attached: Map<string, SnmpVarbind["value"]>, stack: Map<string, SnmpVarbind["value"]>): void {
  const byIndex = new Map(interfaces.map((item) => [item.ifIndex, item]));
  const memberOf = new Map<number, number>();
  for (const [index, value] of attached) {
    const port = Number(index);
    const aggregate = asNumber(value);
    if (!aggregate || aggregate === port || !byIndex.has(aggregate) || !byIndex.has(port)) continue;
    memberOf.set(port, aggregate);
  }
  for (const [index, value] of stack) {
    const [higher, lower] = index.split(".").map(Number) as [number, number];
    // Row 0 is the top or bottom of the stack; only active(1) rows count.
    if (!higher || !lower || memberOf.has(lower) || asNumber(value) !== 1) continue;
    const parent = byIndex.get(higher);
    const port = byIndex.get(lower);
    if (!parent || !port || !isAggregate(parent) || isAggregate(port)) continue;
    memberOf.set(lower, higher);
  }
  for (const [port, aggregate] of memberOf) byIndex.get(port)!.memberOf = byIndex.get(aggregate)!.name;
}

/** A VRF name as stored: the default table, under any vendor's name for it, is "". */
export function vrfName(name: string): string {
  const trimmed = name.trim();
  return /^(default|global|master|inet\.0|-|--|<not set>)$/i.test(trimmed) ? "" : trimmed.slice(0, 100);
}

/** MPLS-L3VPN-STD-MIB mplsL3VpnIfConfTable rows: index vrfNameLength.vrfNameBytes.ifIndex. */
function applyVrfs(interfaces: InterfaceSnapshot[], rows: Map<string, SnmpVarbind["value"]>): void {
  const byIndex = new Map(interfaces.map((item) => [item.ifIndex, item]));
  for (const index of rows.keys()) {
    const parts = index.split(".").map(Number);
    const length = parts[0] ?? -1;
    if (length < 0 || parts.length !== length + 2) continue;
    const bytes = parts.slice(1, length + 1);
    if (bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) continue;
    const item = byIndex.get(parts[length + 1]!);
    if (item) item.vrf = vrfName(Buffer.from(bytes).toString("utf8"));
  }
}

export async function collectInterfaces(client: SnmpClient): Promise<InterfaceSnapshot[]> {
  const [descr, type, mtu, speed, phys, admin, oper, name, highSpeed, alias, ipIndex, ipMask, inetIndex, inetPrefix, stack, attached, vrfRows] = await Promise.all([
    walkColumn(client, OID.ifDescr),
    walkColumn(client, OID.ifType),
    walkColumn(client, OID.ifMtu),
    walkColumn(client, OID.ifSpeed),
    walkColumn(client, OID.ifPhysAddress),
    walkColumn(client, OID.ifAdminStatus),
    walkColumn(client, OID.ifOperStatus),
    walkColumn(client, OID.ifName),
    walkColumn(client, OID.ifHighSpeed),
    walkColumn(client, OID.ifAlias),
    walkColumn(client, OID.ipAdEntIfIndex),
    walkColumn(client, OID.ipAdEntNetMask),
    walkColumn(client, OID.ipAddressIfIndex),
    walkColumn(client, OID.ipAddressPrefix),
    walkColumn(client, OID.ifStackStatus),
    walkColumn(client, OID.dot3adAggPortAttachedAggID),
    walkColumn(client, OID.mplsL3VpnIfConfRowStatus),
  ]);
  const addresses = new Map<number, Ipv4Address[]>();
  for (const [address, ifIndexValue] of ipIndex) {
    const ifIndex = asNumber(ifIndexValue);
    if (ifIndex === null) continue;
    const mask = asIp(ipMask.get(address) ?? null);
    const list = addresses.get(ifIndex) ?? [];
    list.push({ address, prefix: mask ? maskToPrefix(mask) : 32 });
    addresses.set(ifIndex, list);
  }
  // ipAddressTable index: addrType.length.bytes. Type 2 is IPv6; its prefix is the last arc of the ipAddressPrefix row pointer.
  const v6 = new Map<number, IpAddressEntry[]>();
  for (const [index, ifIndexValue] of inetIndex) {
    const parts = index.split(".").map(Number);
    const ifIndex = asNumber(ifIndexValue);
    if (parts[0] !== 2 || parts[1] !== 16 || parts.length !== 18 || ifIndex === null) continue;
    const address = bytesToIpv6(parts.slice(2));
    if (isLocalOnly(address)) continue;
    const pointer = asText(inetPrefix.get(index) ?? null);
    const last = Number(pointer.split(".").at(-1));
    const prefix = Number.isInteger(last) && last >= 1 && last <= 128 && pointer.includes(".") ? last : 128;
    const list = v6.get(ifIndex) ?? [];
    list.push({ address, prefix });
    v6.set(ifIndex, list);
  }
  const indexes = new Set<string>([...descr.keys(), ...name.keys()]);
  const interfaces: InterfaceSnapshot[] = [...indexes]
    .map((index) => {
      const ifIndex = Number(index);
      const high = asNumber(highSpeed.get(index));
      const low = asNumber(speed.get(index));
      return {
        ifIndex,
        name: asText(name.get(index)) || asText(descr.get(index)),
        descr: asText(descr.get(index)),
        alias: asText(alias.get(index)),
        type: asNumber(type.get(index)),
        mtu: asNumber(mtu.get(index)),
        speedMbps: high ? high : low !== null ? Math.round(low / 1_000_000) : null,
        mac: asMac(phys.get(index)),
        adminStatus: STATUS[asNumber(admin.get(index)) ?? 0] ?? "",
        operStatus: STATUS[asNumber(oper.get(index)) ?? 0] ?? "",
        ipv4: addresses.get(ifIndex) ?? [],
        ipv6: v6.get(ifIndex) ?? [],
      };
    })
    .filter((item) => Number.isInteger(item.ifIndex))
    .sort((a, b) => a.ifIndex - b.ifIndex);
  applyBundles(interfaces, attached, stack);
  applyVrfs(interfaces, vrfRows);
  return interfaces;
}

const lastArc = (index: string): number => Number(index.split(".").at(-1));
const bytesOf = (value: SnmpVarbind["value"] | undefined): Buffer => (Buffer.isBuffer(value) ? value : Buffer.alloc(0));

/**
 * Q-BRIDGE-MIB: each VLAN's egress and untagged ports. A port that sends a
 * VLAN tagged is a trunk carrying every VLAN it sends, with its untagged
 * VLAN (its PVID) as the native VLAN; a port that sends only untagged is an
 * access port in its PVID. A port in no VLAN is left as it is.
 */
async function collectQBridge(client: SnmpClient, interfaces: InterfaceSnapshot[]): Promise<VlanSnapshot[]> {
  const [names, egress, untagged, pvid, basePorts] = await Promise.all([
    walkColumn(client, OID.dot1qVlanStaticName),
    walkColumn(client, OID.dot1qVlanCurrentEgressPorts),
    walkColumn(client, OID.dot1qVlanCurrentUntaggedPorts),
    walkColumn(client, OID.dot1qPvid),
    walkColumn(client, OID.dot1dBasePortIfIndex),
  ]);
  const vlans: VlanSnapshot[] = [];
  for (const [index, value] of names) vlans.push({ id: Number(index), name: asText(value) });
  const carried = new Map<number, Set<number>>();
  const plain = new Map<number, Set<number>>();
  const add = (map: Map<number, Set<number>>, port: number, vlan: number) => map.set(port, (map.get(port) ?? new Set()).add(vlan));
  for (const [index, value] of egress) {
    const vlan = lastArc(index);
    if (!isVlanId(vlan)) continue;
    vlans.push({ id: vlan, name: "" });
    for (const port of setBits(bytesOf(value), 1)) add(carried, port, vlan);
  }
  for (const [index, value] of untagged) {
    const vlan = lastArc(index);
    if (!isVlanId(vlan)) continue;
    for (const port of setBits(bytesOf(value), 1)) add(plain, port, vlan);
  }
  const byIndex = new Map(interfaces.map((item) => [item.ifIndex, item]));
  for (const [port, members] of carried) {
    const item = byIndex.get(asNumber(basePorts.get(String(port))) ?? -1);
    if (!item) continue;
    const untaggedHere = plain.get(port) ?? new Set<number>();
    const own = asNumber(pvid.get(String(port)));
    const native = own !== null && untaggedHere.has(own) ? own : untaggedHere.size === 1 ? [...untaggedHere][0]! : null;
    const tagged = [...members].filter((vlan) => !untaggedHere.has(vlan));
    item.switchport =
      tagged.length > 0
        ? { mode: "trunk", accessVlan: null, nativeVlan: native, trunkVlans: normalizeVlanList(members) }
        : { mode: "access", accessVlan: native ?? [...members][0]!, nativeVlan: null, trunkVlans: null };
  }
  return mergeVlans(vlans);
}

/**
 * Cisco switches that do not implement Q-BRIDGE-MIB: CISCO-VTP-MIB for the
 * VLAN names and each trunk's allowed VLANs and native VLAN, and
 * CISCO-VLAN-MEMBERSHIP-MIB for each access port's VLAN.
 */
async function collectCiscoVlans(client: SnmpClient, interfaces: InterfaceSnapshot[]): Promise<VlanSnapshot[]> {
  const [names, status, native, enabled1k, enabled2k, enabled3k, enabled4k, member] = await Promise.all([
    walkColumn(client, OID.vtpVlanName),
    walkColumn(client, OID.vlanTrunkPortDynamicStatus),
    walkColumn(client, OID.vlanTrunkPortNativeVlan),
    walkColumn(client, OID.vlanTrunkPortVlansEnabled),
    walkColumn(client, OID.vlanTrunkPortVlansEnabled2k),
    walkColumn(client, OID.vlanTrunkPortVlansEnabled3k),
    walkColumn(client, OID.vlanTrunkPortVlansEnabled4k),
    walkColumn(client, OID.vmVlan),
  ]);
  const vlans = [...names].map(([index, value]) => ({ id: lastArc(index), name: asText(value) }));
  const byIndex = new Map(interfaces.map((item) => [item.ifIndex, item]));
  for (const [index, value] of status) {
    const item = byIndex.get(Number(index));
    // vlanTrunkPortDynamicStatus: trunking(1), notTrunking(2).
    if (!item || asNumber(value) !== 1) continue;
    const maps = [enabled1k, enabled2k, enabled3k, enabled4k].map((map) => map.get(index));
    const allowed = maps.some((map) => map !== undefined)
      ? normalizeVlanList(maps.flatMap((map, block) => setBits(bytesOf(map), block * 1024)))
      : null;
    const nativeVlan = asNumber(native.get(index));
    item.switchport = { mode: "trunk", accessVlan: null, nativeVlan: isVlanId(nativeVlan) ? nativeVlan : null, trunkVlans: allowed };
  }
  for (const [index, value] of member) {
    const item = byIndex.get(Number(index));
    const vlan = asNumber(value);
    if (!item || item.switchport || !isVlanId(vlan)) continue;
    item.switchport = { mode: "access", accessVlan: vlan, nativeVlan: null, trunkVlans: null };
  }
  return mergeVlans(vlans);
}

/** The device's VLANs, and each switch port's. Q-BRIDGE-MIB first; the Cisco MIBs only when it has no VLANs. */
export async function collectVlans(client: SnmpClient, interfaces: InterfaceSnapshot[]): Promise<VlanSnapshot[]> {
  const standard = await collectQBridge(client, interfaces);
  if (standard.length > 0 || interfaces.some((item) => item.switchport)) return standard;
  return collectCiscoVlans(client, interfaces);
}

export async function collectLldp(client: SnmpClient, interfaces: InterfaceSnapshot[]): Promise<NeighborSnapshot[]> {
  const sysNames = await walkColumn(client, OID.lldpRemSysName);
  const chassis = await walkColumn(client, OID.lldpRemChassisId);
  if (sysNames.size === 0 && chassis.size === 0) return [];
  const [chassisSubtype, portSubtype, portId, portDesc, sysDesc, caps, manAddr, locPortId, locPortDesc] = await Promise.all([
    walkColumn(client, OID.lldpRemChassisIdSubtype),
    walkColumn(client, OID.lldpRemPortIdSubtype),
    walkColumn(client, OID.lldpRemPortId),
    walkColumn(client, OID.lldpRemPortDesc),
    walkColumn(client, OID.lldpRemSysDesc),
    walkColumn(client, OID.lldpRemSysCapEnabled),
    walkColumn(client, OID.lldpRemManAddrIfSubtype),
    walkColumn(client, OID.lldpLocPortId),
    walkColumn(client, OID.lldpLocPortDesc),
  ]);
  const byIfIndex = new Map(interfaces.map((item) => [item.ifIndex, item.name]));
  const byName = new Set(interfaces.flatMap((item) => [item.name.toLowerCase(), item.descr.toLowerCase()]));

  // lldpRemManAddrTable index: timeMark.localPort.remIndex.addrSubtype.addrLength.addr...
  // Subtype 1 is IPv4, 2 is IPv6. An IPv4 address wins when a neighbor reports both.
  const management = new Map<string, string>();
  for (const index of manAddr.keys()) {
    const parts = index.split(".").map(Number);
    const key = parts.slice(0, 3).join(".");
    const subtype = parts[3];
    if (subtype === 1 && parts[4] === 4 && parts.length >= 9 && ipFamily(management.get(key) ?? "") !== 4) {
      management.set(key, parts.slice(5, 9).join("."));
    } else if (subtype === 2 && parts[4] === 16 && parts.length >= 21 && !management.has(key)) {
      management.set(key, bytesToIpv6(parts.slice(5, 21)));
    }
  }

  const localName = (localPort: string): string => {
    for (const candidate of [asText(locPortDesc.get(localPort)), asText(locPortId.get(localPort))]) {
      if (candidate && byName.has(candidate.toLowerCase())) return candidate;
    }
    return byIfIndex.get(Number(localPort)) ?? (asText(locPortId.get(localPort)) || asText(locPortDesc.get(localPort)) || `port ${localPort}`);
  };

  const keys = new Set([...sysNames.keys(), ...chassis.keys()]);
  return [...keys].map((key) => {
    const [, localPort = ""] = key.split(".");
    const remotePortId = lldpId(asNumber(portSubtype.get(key)), portId.get(key) ?? null, 3);
    const remotePortDesc = asText(portDesc.get(key));
    const portIsMac = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(remotePortId);
    return {
      protocol: "lldp" as const,
      source: "snmp" as const,
      localInterface: localName(localPort),
      remoteName: asText(sysNames.get(key)),
      remoteInterface: portIsMac && remotePortDesc ? remotePortDesc : remotePortId,
      remotePlatform: asText(sysDesc.get(key)).split(/\r?\n/)[0]!.slice(0, 200),
      remoteIp: management.get(key) ?? "",
      remoteChassisId: lldpId(asNumber(chassisSubtype.get(key)), chassis.get(key) ?? null, 4),
      remoteCapabilities: lldpCapabilities(caps.get(key) ?? null),
    };
  });
}

export async function collectCdp(client: SnmpClient, interfaces: InterfaceSnapshot[]): Promise<NeighborSnapshot[]> {
  const deviceIds = await walkColumn(client, OID.cdpCacheDeviceId);
  if (deviceIds.size === 0) return [];
  const [addressType, address, port, platform, caps] = await Promise.all([
    walkColumn(client, OID.cdpCacheAddressType),
    walkColumn(client, OID.cdpCacheAddress),
    walkColumn(client, OID.cdpCacheDevicePort),
    walkColumn(client, OID.cdpCachePlatform),
    walkColumn(client, OID.cdpCacheCapabilities),
  ]);
  const byIfIndex = new Map(interfaces.map((item) => [item.ifIndex, item.name]));
  return [...deviceIds.keys()].map((key) => {
    const ifIndex = Number(key.split(".")[0]);
    const ipValue = address.get(key) ?? null;
    return {
      protocol: "cdp" as const,
      source: "snmp" as const,
      localInterface: byIfIndex.get(ifIndex) ?? `ifIndex ${ifIndex}`,
      remoteName: asText(deviceIds.get(key)),
      remoteInterface: asText(port.get(key)),
      remotePlatform: asText(platform.get(key)),
      // CiscoNetworkProtocol: ip(1), ipv6(20).
      remoteIp: [1, 20].includes(asNumber(addressType.get(key)) ?? 0) ? asIp(ipValue) : "",
      remoteChassisId: "",
      remoteCapabilities: cdpCapabilities(caps.get(key) ?? null),
    };
  });
}

export async function collectEntity(client: SnmpClient): Promise<{ model: string; serial: string }> {
  const [classes, models, serials] = await Promise.all([
    walkColumn(client, OID.entPhysicalClass, 2000),
    walkColumn(client, OID.entPhysicalModelName, 2000),
    walkColumn(client, OID.entPhysicalSerialNum, 2000),
  ]);
  const indexes = [...models.keys()].sort((a, b) => Number(a) - Number(b));
  // entPhysicalClass 3 is chassis.
  const chassis = indexes.find((index) => asNumber(classes.get(index)) === 3 && asText(models.get(index)));
  const pick = chassis ?? indexes.find((index) => asText(models.get(index)));
  if (!pick) return { model: "", serial: "" };
  return { model: asText(models.get(pick)), serial: asText(serials.get(pick)) };
}

const BGP_STATES = ["", "Idle", "Connect", "Active", "OpenSent", "OpenConfirm", "Established"];
const OSPF_STATES = ["", "Down", "Attempt", "Init", "2-Way", "ExStart", "Exchange", "Loading", "Full"];

/**
 * The local interface whose subnet holds the peer's address. Given the peer's
 * VRF ("" for the default table), an interface in that VRF comes first: the
 * same subnet can be reused in another VRF on the same device.
 */
export function interfaceFacing(interfaces: InterfaceSnapshot[], address: string, vrf?: string): InterfaceSnapshot | undefined {
  const facing = interfaces.filter((item) => [...item.ipv4, ...item.ipv6].some((own) => own.prefix < (ipFamily(address) === 4 ? 32 : 128) && inSubnet(address, own.address, own.prefix)));
  return (vrf === undefined ? undefined : facing.find((item) => (item.vrf ?? "") === vrf)) ?? facing[0];
}

/**
 * BGP4-MIB bgpPeerTable and OSPF-MIB ospfNbrTable. Agents without them answer
 * with nothing. Both describe the default routing table only, so these peers
 * have no VRF, and the interface facing them is looked for there first.
 */
export async function collectRoutingPeers(client: SnmpClient, interfaces: InterfaceSnapshot[]): Promise<RoutingPeerSnapshot[]> {
  const [bgpState, bgpRemote, bgpLocal, bgpAs, bgpId, ospfAddr, ospfId, ospfState] = await Promise.all([
    walkColumn(client, OID.bgpPeerState, 2000),
    walkColumn(client, OID.bgpPeerRemoteAddr, 2000),
    walkColumn(client, OID.bgpPeerLocalAddr, 2000),
    walkColumn(client, OID.bgpPeerRemoteAs, 2000),
    walkColumn(client, OID.bgpPeerIdentifier, 2000),
    walkColumn(client, OID.ospfNbrIpAddr, 2000),
    walkColumn(client, OID.ospfNbrRtrId, 2000),
    walkColumn(client, OID.ospfNbrState, 2000),
  ]);
  const peers: RoutingPeerSnapshot[] = [];
  for (const [index, stateValue] of bgpState) {
    const state = asNumber(stateValue) ?? 0;
    const remoteAddress = asIp(bgpRemote.get(index) ?? null) || index;
    const localAddress = asIp(bgpLocal.get(index) ?? null);
    peers.push({
      protocol: "bgp",
      source: "snmp",
      localInterface: interfaceFacing(interfaces, remoteAddress, "")?.name ?? "",
      localAddress: localAddress === "0.0.0.0" ? "" : localAddress,
      remoteAddress,
      remoteId: asIp(bgpId.get(index) ?? null).replace(/^0\.0\.0\.0$/, ""),
      remoteAs: asNumber(bgpAs.get(index) ?? null),
      state: BGP_STATES[state] ?? String(state),
      up: state === 6,
      vrf: "",
    });
  }
  for (const [index, stateValue] of ospfState) {
    const state = asNumber(stateValue) ?? 0;
    const remoteAddress = asIp(ospfAddr.get(index) ?? null) || index.split(".").slice(0, 4).join(".");
    peers.push({
      protocol: "ospf",
      source: "snmp",
      localInterface: interfaceFacing(interfaces, remoteAddress, "")?.name ?? "",
      localAddress: "",
      remoteAddress,
      remoteId: asIp(ospfId.get(index) ?? null),
      remoteAs: null,
      state: OSPF_STATES[state] ?? String(state),
      up: state === 8 || state === 4,
      vrf: "",
    });
  }
  return peers;
}

/** IP-MIB ipNetToMediaTable: index ifIndex.a.b.c.d, value the MAC address. */
export async function collectArp(client: SnmpClient, interfaces: InterfaceSnapshot[]): Promise<ArpEntry[]> {
  const rows = await walkColumn(client, OID.ipNetToMediaPhysAddress, 20000);
  const byIfIndex = new Map(interfaces.map((item) => [item.ifIndex, item.name]));
  const out: ArpEntry[] = [];
  for (const [index, value] of rows) {
    const parts = index.split(".");
    if (parts.length !== 5) continue;
    const mac = asMac(value);
    if (!mac) continue;
    out.push({ ip: parts.slice(1).join("."), mac, interface: byIfIndex.get(Number(parts[0])) ?? "" });
  }
  return out;
}

/** Poll one device fully. Throws SnmpTimeoutError when the system group does not answer. The ARP table is read only when asked. */
export async function collectDevice(client: SnmpClient, ip: string, known?: SystemSnapshot, options: { arp?: boolean } = {}): Promise<DeviceSnapshot> {
  const system = known ?? (await collectSystem(client));
  const interfaces = await collectInterfaces(client);
  const [lldp, cdp, entity, routingPeers, arp, vlans] = await Promise.all([
    collectLldp(client, interfaces),
    collectCdp(client, interfaces),
    collectEntity(client),
    collectRoutingPeers(client, interfaces),
    options.arp ? collectArp(client, interfaces) : Promise.resolve([]),
    collectVlans(client, interfaces),
  ]);
  return { ip, ...system, ...entity, interfaces, neighbors: [...lldp, ...cdp], routingPeers, arp, vlans };
}
