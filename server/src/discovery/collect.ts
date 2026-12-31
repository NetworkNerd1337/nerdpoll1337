import { identify } from "../mibs/vendors.js";
import { bytesToIpv6, inSubnet, ipFamily, isLocalOnly } from "./ip.js";
import type { VirtualMachineSnapshot } from "../devices/virtualMachines.js";
import { collectAccessPoints, type AccessPointSnapshot } from "./accessPoints.js";
import { collectIpsec, type IpsecTunnelSnapshot } from "./ipsec.js";
import { collectRedundancy, type RedundancyRead } from "./redundancy.js";
import { collectSpanningTree, type SpanningTreeSnapshot } from "./spanningTree.js";
import { asIp, asMac, asNumber, asText, indexOf, SnmpIncompleteError, SnmpTimeoutError, type SnmpClient, type SnmpValue, type SnmpVarbind } from "./snmp.js";
import { collectVendorFacts, realSerial, type VendorFacts } from "./vendorFacts.js";
import { isVlanId, mergeVlans, normalizeVlanList, setBits, type Switchport, type VlanSnapshot } from "./vlans.js";

/**
 * What one SNMP poll learns about a device. Standard MIBs only, so it works
 * on any vendor: SNMPv2-MIB system group, IF-MIB, IP-MIB (ipAddrTable for
 * IPv4, ipAddressTable for IPv6, ipNetToMediaTable for ARP,
 * ipNetToPhysicalTable for IPv6 neighbors), LLDP-MIB,
 * CISCO-CDP-MIB, ENTITY-MIB for the model and serial number, BGP4-MIB,
 * OSPF-MIB, and OSPFV3-MIB for routing neighbors, with CISCO-BGP4-MIB,
 * BGP4-V2-MIB-JUNIPER, and ARISTA-BGP4V2-MIB for IPv6 BGP sessions, IF-MIB ifStackTable and
 * IEEE8023-LAG-MIB for the members of port-channels, MPLS-L3VPN-STD-MIB
 * for the VRF of each interface, and Q-BRIDGE-MIB for VLANs, with
 * CISCO-VTP-MIB and CISCO-VLAN-MEMBERSHIP-MIB on Cisco switches that do not
 * implement Q-BRIDGE-MIB. IS-IS neighbors come from ISIS-MIB, or
 * CISCO-IETF-ISIS-MIB; on Cisco, EIGRP neighbors from CISCO-EIGRP-MIB, and
 * VRFs from CISCO-VRF-MIB or the MPLS-VPN draft when the standard MIB has
 * none (#297). redundancy.ts, accessPoints.ts, and spanningTree.ts read
 * gateway groups, firewall and MLAG pairs, a wireless controller's access
 * points, and the spanning tree. A model, OS version, or serial number the
 * standard MIBs lack comes from the vendor's own (vendorFacts.ts).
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
  /** CISCO-VRF-MIB (#297): cvVrfName by VRF index, and cvVrfInterfaceType, index VRF index.ifIndex. */
  cvVrfName: "1.3.6.1.4.1.9.9.711.1.1.1.1.2",
  cvVrfInterfaceType: "1.3.6.1.4.1.9.9.711.1.2.1.1.2",
  /** The draft MPLS-VPN-MIB of older Cisco releases, mplsVpnInterfaceLabelEdgeType: index as in mplsL3VpnIfConfTable. */
  mplsVpnInterfaceLabelEdgeType: "1.3.6.1.3.118.1.2.1.1.2",
  /** BRIDGE-MIB: the ifIndex of each bridge port. Q-BRIDGE-MIB counts ports by bridge port. */
  dot1dBasePortIfIndex: "1.3.6.1.2.1.17.1.4.1.2",
  /** BRIDGE-MIB dot1dTpFdbTable, index the MAC's six bytes: the bridge port it was learned on, and how. */
  dot1dTpFdbPort: "1.3.6.1.2.1.17.4.3.1.2",
  dot1dTpFdbStatus: "1.3.6.1.2.1.17.4.3.1.3",
  /** Q-BRIDGE-MIB dot1qTpFdbTable, index FdbId then the MAC's six bytes. */
  dot1qTpFdbPort: "1.3.6.1.2.1.17.7.1.2.2.1.2",
  dot1qTpFdbStatus: "1.3.6.1.2.1.17.7.1.2.2.1.3",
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
  /** IP-MIB ipNetToPhysicalTable (#299): ARP and IPv6 neighbor discovery in one, index ifIndex.addressType.length.bytes. */
  ipNetToPhysicalPhysAddress: "1.3.6.1.2.1.4.35.1.4",
  ipNetToPhysicalType: "1.3.6.1.2.1.4.35.1.6",
  ipNetToPhysicalState: "1.3.6.1.2.1.4.35.1.7",
  /** CISCO-IETF-IP-MIB cInetNetToMediaTable: the same with the same index, on IOS releases without it. */
  cInetNetToMediaPhysAddress: "1.3.6.1.4.1.9.10.86.1.1.3.1.3",
  cInetNetToMediaType: "1.3.6.1.4.1.9.10.86.1.1.3.1.5",
  cInetNetToMediaState: "1.3.6.1.4.1.9.10.86.1.1.3.1.6",
  bgpLocalAs: "1.3.6.1.2.1.15.2.0",
  bgpPeerIdentifier: "1.3.6.1.2.1.15.3.1.1",
  bgpPeerState: "1.3.6.1.2.1.15.3.1.2",
  bgpPeerLocalAddr: "1.3.6.1.2.1.15.3.1.5",
  bgpPeerRemoteAddr: "1.3.6.1.2.1.15.3.1.7",
  bgpPeerRemoteAs: "1.3.6.1.2.1.15.3.1.9",
  ospfNbrIpAddr: "1.3.6.1.2.1.14.10.1.1",
  ospfNbrRtrId: "1.3.6.1.2.1.14.10.1.3",
  ospfNbrState: "1.3.6.1.2.1.14.10.1.6",
  /** CISCO-CONTEXT-MAPPING-MIB cContextMappingVrfName, index the SNMPv3 context. */
  contextVrfName: "1.3.6.1.4.1.9.9.468.1.1.1.2",
  /** The device's own router IDs: OSPF-MIB, OSPFV3-MIB (an Unsigned32), and BGP4-MIB. */
  ospfRouterId: "1.3.6.1.2.1.14.1.1.0",
  ospfv3RouterId: "1.3.6.1.2.1.191.1.1.1.0",
  bgpIdentifier: "1.3.6.1.2.1.15.4.0",
  /** OSPFV3-MIB (RFC 5643) ospfv3NbrTable, index ifIndex.ifInstId.rtrId: the neighbor's (usually link-local) address and state. */
  ospfv3NbrAddress: "1.3.6.1.2.1.191.1.9.1.5",
  ospfv3NbrState: "1.3.6.1.2.1.191.1.9.1.8",
  /** CISCO-BGP4-MIB cbgpPeer2Table, index type.length.remote-address: IPv4 and IPv6 sessions. */
  cbgpPeer2State: "1.3.6.1.4.1.9.9.187.1.2.5.1.3",
  cbgpPeer2LocalAddr: "1.3.6.1.4.1.9.9.187.1.2.5.1.6",
  cbgpPeer2LocalIdentifier: "1.3.6.1.4.1.9.9.187.1.2.5.1.9",
  cbgpPeer2RemoteAs: "1.3.6.1.4.1.9.9.187.1.2.5.1.11",
  cbgpPeer2RemoteIdentifier: "1.3.6.1.4.1.9.9.187.1.2.5.1.12",
  /** CISCO-BGP4-MIB cbgpPeer3Table (#297), index VRF ID.type.length.remote-address: the sessions of every VRF. */
  cbgpPeer3VrfName: "1.3.6.1.4.1.9.9.187.1.2.9.1.4",
  cbgpPeer3State: "1.3.6.1.4.1.9.9.187.1.2.9.1.5",
  cbgpPeer3LocalAddr: "1.3.6.1.4.1.9.9.187.1.2.9.1.8",
  cbgpPeer3LocalIdentifier: "1.3.6.1.4.1.9.9.187.1.2.9.1.11",
  cbgpPeer3RemoteAs: "1.3.6.1.4.1.9.9.187.1.2.9.1.13",
  cbgpPeer3RemoteIdentifier: "1.3.6.1.4.1.9.9.187.1.2.9.1.14",
  /** CISCO-EIGRP-MIB (#297): cEigrpVpnName by VPN ID, cEigrpAsRouterId by VPN ID.AS, and cEigrpPeerTable by VPN ID.AS.handle. */
  cEigrpVpnName: "1.3.6.1.4.1.9.9.449.1.1.1.1.2",
  cEigrpAsRouterId: "1.3.6.1.4.1.9.9.449.1.2.1.1.18",
  cEigrpPeerAddr: "1.3.6.1.4.1.9.9.449.1.4.1.1.3",
  cEigrpPeerIfIndex: "1.3.6.1.4.1.9.9.449.1.4.1.1.4",
  /** ISIS-MIB (RFC 4444, #297): the device's system ID, isisCircIfIndex by circuit, isisISAdjTable by circuit.adjacency, and its addresses. */
  isisSysID: "1.3.6.1.2.1.138.1.1.1.3.0",
  isisCircIfIndex: "1.3.6.1.2.1.138.1.3.2.1.2",
  isisISAdjState: "1.3.6.1.2.1.138.1.6.1.1.2",
  isisISAdjNeighSysID: "1.3.6.1.2.1.138.1.6.1.1.6",
  isisISAdjIPAddress: "1.3.6.1.2.1.138.1.6.3.1.3",
  /** CISCO-IETF-ISIS-MIB: the same, from the draft ISIS-MIB. */
  ciiSysID: "1.3.6.1.4.1.9.10.118.1.1.1.3.0",
  ciiCircIfIndex: "1.3.6.1.4.1.9.10.118.1.3.2.1.2",
  ciiISAdjState: "1.3.6.1.4.1.9.10.118.1.6.1.1.2",
  ciiISAdjNeighSysID: "1.3.6.1.4.1.9.10.118.1.6.1.1.6",
  ciiISAdjIPAddress: "1.3.6.1.4.1.9.10.118.1.6.3.1.3",
  /** BGP4-V2-MIB-JUNIPER jnxBgpM2PeerTable, index instance.type.length.local-address.type.length.remote-address. */
  jnxBgpM2PeerIdentifier: "1.3.6.1.4.1.2636.5.1.1.2.1.1.1.1",
  jnxBgpM2PeerState: "1.3.6.1.4.1.2636.5.1.1.2.1.1.1.2",
  jnxBgpM2PeerLocalAddr: "1.3.6.1.4.1.2636.5.1.1.2.1.1.1.7",
  jnxBgpM2PeerRemoteAs: "1.3.6.1.4.1.2636.5.1.1.2.1.1.1.13",
  /** ARISTA-BGP4V2-MIB aristaBgp4V2PeerTable, index instance.type.length.remote-address. */
  aristaBgp4V2PeerLocalAddr: "1.3.6.1.4.1.30065.4.1.1.2.1.3",
  aristaBgp4V2PeerLocalIdentifier: "1.3.6.1.4.1.30065.4.1.1.2.1.8",
  aristaBgp4V2PeerRemoteAs: "1.3.6.1.4.1.30065.4.1.1.2.1.10",
  aristaBgp4V2PeerRemoteIdentifier: "1.3.6.1.4.1.30065.4.1.1.2.1.11",
  aristaBgp4V2PeerState: "1.3.6.1.4.1.30065.4.1.1.2.1.13",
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
  entPhysicalDescr: "1.3.6.1.2.1.47.1.1.1.1.2",
  entPhysicalContainedIn: "1.3.6.1.2.1.47.1.1.1.1.4",
  entPhysicalClass: "1.3.6.1.2.1.47.1.1.1.1.5",
  entPhysicalParentRelPos: "1.3.6.1.2.1.47.1.1.1.1.6",
  entPhysicalName: "1.3.6.1.2.1.47.1.1.1.1.7",
  entPhysicalHardwareRev: "1.3.6.1.2.1.47.1.1.1.1.8",
  entPhysicalFirmwareRev: "1.3.6.1.2.1.47.1.1.1.1.9",
  entPhysicalSoftwareRev: "1.3.6.1.2.1.47.1.1.1.1.10",
  entPhysicalSerialNum: "1.3.6.1.2.1.47.1.1.1.1.11",
  entPhysicalMfgName: "1.3.6.1.2.1.47.1.1.1.1.12",
  entPhysicalModelName: "1.3.6.1.2.1.47.1.1.1.1.13",
  entPhysicalIsFRU: "1.3.6.1.2.1.47.1.1.1.1.16",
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
  source: "snmp" | "ssh" | "gnmi" | "controller";
  localInterface: string;
  remoteName: string;
  remoteInterface: string;
  remotePlatform: string;
  remoteIp: string;
  remoteChassisId: string;
  remoteCapabilities: string;
  /** How remoteIp was learned: "" when the neighbor reported it, "arp" or "dns" when NerdPoll found it. */
  remoteIpSource?: "" | "arp" | "dns";
  /** The neighbor's own ID, when the controller that named it manages it too (#305). */
  remoteControllerId?: string;
};

export type RoutingProtocol = "bgp" | "ospf" | "eigrp" | "isis";

/** Each protocol as it is spoken of. */
export const PROTOCOL_NAME: Record<RoutingProtocol, string> = { bgp: "BGP", ospf: "OSPF", eigrp: "EIGRP", isis: "IS-IS" };

export type RoutingPeerSnapshot = {
  protocol: RoutingProtocol;
  source: "snmp" | "ssh" | "gnmi";
  localInterface: string;
  localAddress: string;
  remoteAddress: string;
  /** BGP identifier, OSPF router ID, or IS-IS system ID. EIGRP gives none. */
  remoteId: string;
  /** The device's own BGP identifier, router ID, or system ID for this session, or empty when the source does not say. */
  localId?: string;
  /** The peer's AS. For EIGRP, the AS number both routers share. */
  remoteAs: number | null;
  /** The protocol's own word for the state: Established, Active, Full, 2-Way, … */
  state: string;
  /** Established (BGP), Full / 2-Way (OSPF), or Up (IS-IS). An EIGRP neighbor is listed only while it is up. */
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
  /** What the vendor's own MIB says (#283). Absent for a device not read over SNMP, or that has none NerdPoll reads. */
  vendorFacts?: VendorFacts;
  /** The hardware ENTITY-MIB lists (#132): chassis, modules, power supplies, fans, optics. Absent for a device not read over SNMP. */
  components?: ComponentSnapshot[];
  interfaces: InterfaceSnapshot[];
  neighbors: NeighborSnapshot[];
  routingPeers: RoutingPeerSnapshot[];
  /** Gateway groups and firewall pairs (#296). Absent for a device not read over SNMP: what is stored stays. */
  redundancy?: RedundancyRead;
  /** The access points of a wireless controller (#295). Absent for any other device, and for one that did not answer for them. */
  accessPoints?: AccessPointSnapshot[];
  /** The device's IPsec tunnels (#334), or undefined when it did not say: what is stored of them stays. */
  ipsecTunnels?: IpsecTunnelSnapshot[];
  /** The virtual machines of a hypervisor host (#308). Absent for any other device. */
  virtualMachines?: VirtualMachineSnapshot[];
  /** The switch's place in its spanning tree (#300), or null for none. Absent when it was not read: what is stored stays. */
  spanningTree?: SpanningTreeSnapshot | null;
  /** The device's ARP table and IPv6 neighbors, read only when the scan crawls neighbors or collects endpoints. Not stored itself. */
  arp: ArpEntry[];
  /** The VLANs the device has, with their names. */
  vlans?: VlanSnapshot[];
  /** The bridge forwarding table, read only when the network collects endpoints. */
  fdb?: FdbEntry[];
};

/** A MAC address a switch learned on a port. vlan is 0 when the table does not say. */
export type FdbEntry = { mac: string; interface: string; vlan: number };

/** Opens a client for one VLAN's view of BRIDGE-MIB (Cisco: community@vlan, or SNMPv3 context vlan-N). */
export type VlanClientFactory = (vlan: number) => SnmpClient;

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
    // Cut short (#107): the rows read so far. The poll is marked incomplete, so they replace nothing stored.
    if (error instanceof SnmpIncompleteError) return column(error.read, oid);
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

/**
 * The VRFs of a Cisco device whose agent leaves MPLS-L3VPN-STD-MIB empty
 * (#297): CISCO-VRF-MIB, then the draft MPLS-VPN-MIB older releases have.
 */
async function applyCiscoVrfs(client: SnmpClient, interfaces: InterfaceSnapshot[]): Promise<void> {
  const [names, members] = await Promise.all([walkColumn(client, OID.cvVrfName), walkColumn(client, OID.cvVrfInterfaceType)]);
  const byIndex = new Map(interfaces.map((item) => [item.ifIndex, item]));
  for (const index of members.keys()) {
    const [vrf, ifIndex] = index.split(".");
    const item = byIndex.get(Number(ifIndex));
    const name = asText(names.get(vrf ?? "") ?? null);
    // IOS-XE lists VRFs of its own, such as __Platform_iVRF:_ID00_.
    if (item && name && !name.startsWith("__")) item.vrf = vrfName(name);
  }
  if (names.size === 0) applyVrfs(interfaces, await walkColumn(client, OID.mplsVpnInterfaceLabelEdgeType));
}

export async function collectInterfaces(client: SnmpClient, options: { cisco?: boolean } = {}): Promise<InterfaceSnapshot[]> {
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
  if (options.cisco && vrfRows.size === 0) await applyCiscoVrfs(client, interfaces);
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

/** ENTITY-MIB PhysicalClass, by number. */
export const COMPONENT_CLASSES = {
  1: "other",
  2: "unknown",
  3: "chassis",
  4: "backplane",
  5: "container",
  6: "powerSupply",
  7: "fan",
  8: "sensor",
  9: "module",
  10: "port",
  11: "stack",
  12: "cpu",
  13: "energyObject",
  14: "battery",
  15: "storageDrive",
} as const;
export type ComponentClass = (typeof COMPONENT_CLASSES)[keyof typeof COMPONENT_CLASSES];

/** The classes kept even without a model or serial: what a team counts in a device. */
const ALWAYS_KEPT = new Set<ComponentClass>(["chassis", "module", "powerSupply", "fan", "stack"]);

/** The most ENTITY-MIB entries read from one device, as before (#132). */
export const MAX_COMPONENTS = 2000;

/**
 * One piece of hardware ENTITY-MIB lists. index is entPhysicalIndex; parent is
 * the index of the nearest component kept above it (0 for none), so a module
 * in a slot container hangs under the chassis. fru is null when the agent does
 * not say.
 */
export type ComponentSnapshot = {
  index: number;
  parent: number;
  class: ComponentClass;
  position: number | null;
  name: string;
  descr: string;
  model: string;
  serial: string;
  hardwareRev: string;
  firmwareRev: string;
  softwareRev: string;
  manufacturer: string;
  fru: boolean | null;
};

const clipText = (value: SnmpVarbind["value"] | undefined, max = 255) => asText(value ?? null).slice(0, max);

/**
 * The device's hardware from ENTITY-MIB (#132), and its model and serial as
 * before: the chassis, or the first entry with a model. Sensors are left out;
 * a container, port, or anything else is kept only when it has a model or a
 * serial number (a port with one is a transceiver). A device that does not
 * answer ENTITY-MIB gives an empty list.
 */
export async function collectEntity(client: SnmpClient): Promise<{ model: string; serial: string; components: ComponentSnapshot[] }> {
  const [classes, models, serials, descrs, parents, positions, names, hardware, firmware, software, makers, frus] = await Promise.all(
    [
      OID.entPhysicalClass,
      OID.entPhysicalModelName,
      OID.entPhysicalSerialNum,
      OID.entPhysicalDescr,
      OID.entPhysicalContainedIn,
      OID.entPhysicalParentRelPos,
      OID.entPhysicalName,
      OID.entPhysicalHardwareRev,
      OID.entPhysicalFirmwareRev,
      OID.entPhysicalSoftwareRev,
      OID.entPhysicalMfgName,
      OID.entPhysicalIsFRU,
    ].map((oid) => walkColumn(client, oid, MAX_COMPONENTS)),
  ) as Map<string, SnmpVarbind["value"]>[];
  const indexes = [...new Set([...classes!.keys(), ...models!.keys()])]
    .filter((index) => /^\d+$/.test(index))
    .sort((a, b) => Number(a) - Number(b))
    .slice(0, MAX_COMPONENTS);
  // entPhysicalClass 3 is chassis.
  const chassis = indexes.find((index) => asNumber(classes!.get(index) ?? null) === 3 && asText(models!.get(index) ?? null));
  const pick = chassis ?? indexes.find((index) => asText(models!.get(index) ?? null));

  const classOf = (index: string): ComponentClass => COMPONENT_CLASSES[asNumber(classes!.get(index) ?? null) as keyof typeof COMPONENT_CLASSES] ?? "unknown";
  const kept = new Set<string>();
  for (const index of indexes) {
    const kind = classOf(index);
    if (kind === "sensor") continue;
    if (ALWAYS_KEPT.has(kind) || asText(models!.get(index) ?? null) || asText(serials!.get(index) ?? null)) kept.add(index);
  }
  // The nearest kept component above an entry, through the containers left out. Guarded against loops.
  const parentOf = (index: string): number => {
    let at = index;
    for (let hops = 0; hops < 64; hops++) {
      const up = asNumber(parents!.get(at) ?? null);
      if (!up || up === Number(index)) return 0;
      at = String(up);
      if (kept.has(at)) return up;
    }
    return 0;
  };
  const components = indexes
    .filter((index) => kept.has(index))
    .map((index): ComponentSnapshot => {
      const fru = asNumber(frus!.get(index) ?? null);
      const position = asNumber(positions!.get(index) ?? null);
      return {
        index: Number(index),
        parent: parentOf(index),
        class: classOf(index),
        position: position !== null && position >= 0 ? position : null,
        name: clipText(names!.get(index)),
        descr: clipText(descrs!.get(index)),
        model: clipText(models!.get(index)),
        serial: clipText(serials!.get(index), 64),
        hardwareRev: clipText(hardware!.get(index), 64),
        firmwareRev: clipText(firmware!.get(index), 64),
        softwareRev: clipText(software!.get(index), 64),
        manufacturer: clipText(makers!.get(index), 64),
        fru: fru === 1 ? true : fru === 2 ? false : null,
      };
    });
  if (!pick) return { model: "", serial: "", components };
  return { model: asText(models!.get(pick) ?? null), serial: asText(serials!.get(pick) ?? null), components };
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

/** An Unsigned32 router ID (OSPFv3 writes it as a number) as a dotted quad, or "" for none. */
export function dottedId(value: number | null): string {
  if (value === null || !Number.isInteger(value) || value <= 0 || value > 0xffffffff) return "";
  return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
}

/**
 * An InetAddressType and InetAddress in a table index (type, length, then the
 * bytes), starting at arc `at`. The address is "" for a type NerdPoll does not
 * read (a zoned address); next is where the index goes on.
 */
export function inetFromIndex(parts: number[], at: number): { address: string; next: number } | null {
  const length = parts[at + 1];
  if (length === undefined || !Number.isInteger(length) || length < 0 || parts.length < at + 2 + length) return null;
  const bytes = parts.slice(at + 2, at + 2 + length);
  if (bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) return null;
  const address = length === 4 ? bytes.join(".") : length === 16 ? bytesToIpv6(bytes) : "";
  return { address, next: at + 2 + length };
}

/** An address column, with the unspecified address as "". */
function addressValue(value: SnmpVarbind["value"] | undefined): string {
  const address = asIp(value ?? null);
  return address === "0.0.0.0" || address === "::" ? "" : address;
}

/** A router ID column, with 0.0.0.0 as "". */
function idValue(value: SnmpVarbind["value"] | undefined): string {
  const id = asIp(value ?? null);
  return id === "0.0.0.0" ? "" : id;
}

type VendorBgpTable = {
  mib: string;
  state: string;
  localAddr: string;
  localId: string | null;
  remoteAs: string;
  remoteId: string;
  /** The column that names each session's VRF. With it, the sessions of every VRF are read. */
  vrf?: string;
  /** The routing instance and the peer's address from a row's index. */
  key: (parts: number[]) => { instance: number; remote: string } | null;
};

/**
 * The vendors' BGP peer tables, which carry IPv6 sessions BGP4-MIB cannot.
 * The Juniper and Arista tables index every routing instance by number with no
 * name: NerdPoll reads the lowest one, the default (master) instance. Cisco's
 * newer table names each session's VRF, so it is read whole. Its older one is
 * for the releases without that.
 */
const VENDOR_BGP: VendorBgpTable[] = [
  {
    mib: "CISCO-BGP4-MIB",
    state: OID.cbgpPeer3State,
    localAddr: OID.cbgpPeer3LocalAddr,
    localId: OID.cbgpPeer3LocalIdentifier,
    remoteAs: OID.cbgpPeer3RemoteAs,
    remoteId: OID.cbgpPeer3RemoteIdentifier,
    vrf: OID.cbgpPeer3VrfName,
    key: (parts) => {
      const remote = inetFromIndex(parts, 1);
      return remote && remote.next === parts.length ? { instance: parts[0]!, remote: remote.address } : null;
    },
  },
  {
    mib: "CISCO-BGP4-MIB",
    state: OID.cbgpPeer2State,
    localAddr: OID.cbgpPeer2LocalAddr,
    localId: OID.cbgpPeer2LocalIdentifier,
    remoteAs: OID.cbgpPeer2RemoteAs,
    remoteId: OID.cbgpPeer2RemoteIdentifier,
    key: (parts) => {
      const remote = inetFromIndex(parts, 0);
      return remote && remote.next === parts.length ? { instance: 0, remote: remote.address } : null;
    },
  },
  {
    mib: "BGP4-V2-MIB-JUNIPER",
    state: OID.jnxBgpM2PeerState,
    localAddr: OID.jnxBgpM2PeerLocalAddr,
    localId: null,
    remoteAs: OID.jnxBgpM2PeerRemoteAs,
    remoteId: OID.jnxBgpM2PeerIdentifier,
    key: (parts) => {
      const local = inetFromIndex(parts, 1);
      const remote = local ? inetFromIndex(parts, local.next) : null;
      return remote && remote.next === parts.length ? { instance: parts[0]!, remote: remote.address } : null;
    },
  },
  {
    mib: "ARISTA-BGP4V2-MIB",
    state: OID.aristaBgp4V2PeerState,
    localAddr: OID.aristaBgp4V2PeerLocalAddr,
    localId: OID.aristaBgp4V2PeerLocalIdentifier,
    remoteAs: OID.aristaBgp4V2PeerRemoteAs,
    remoteId: OID.aristaBgp4V2PeerRemoteIdentifier,
    key: (parts) => {
      const remote = inetFromIndex(parts, 1);
      return remote && remote.next === parts.length ? { instance: parts[0]!, remote: remote.address } : null;
    },
  },
];

/** The device's own router IDs. An agent without the object answers with nothing. */
async function collectRouterIds(client: SnmpClient): Promise<{ ospf: string; ospfv3: string; bgp: string }> {
  try {
    const [ospf, ospfv3, bgp] = await client.get([OID.ospfRouterId, OID.ospfv3RouterId, OID.bgpIdentifier]);
    return { ospf: idValue(ospf), ospfv3: dottedId(asNumber(ospfv3 ?? null)), bgp: idValue(bgp) };
  } catch (error) {
    if (error instanceof SnmpTimeoutError) return { ospf: "", ospfv3: "", bgp: "" };
    throw error;
  }
}

/** The sessions in one vendor's BGP peer table, or none when the agent does not have it. */
async function collectVendorBgp(client: SnmpClient, table: VendorBgpTable, interfaces: InterfaceSnapshot[], bgpId: string): Promise<RoutingPeerSnapshot[]> {
  const states = await walkColumn(client, table.state, 2000);
  if (states.size === 0) return [];
  const none = Promise.resolve(new Map<string, SnmpVarbind["value"]>());
  const [localAddr, localId, remoteAs, remoteId, vrfs] = await Promise.all([
    walkColumn(client, table.localAddr, 2000),
    table.localId ? walkColumn(client, table.localId, 2000) : none,
    walkColumn(client, table.remoteAs, 2000),
    walkColumn(client, table.remoteId, 2000),
    table.vrf ? walkColumn(client, table.vrf, 2000) : none,
  ]);
  const rows = [...states].flatMap(([index, value]) => {
    const key = table.key(index.split(".").map(Number));
    return key?.remote ? [{ index, value, ...key }] : [];
  });
  const lowest = Math.min(...rows.map((row) => row.instance));
  return rows
    // An instance without a name could be any VRF: only the lowest is known to be the default one.
    .filter((row) => row.instance === lowest || asText(vrfs.get(row.index) ?? null) !== "")
    .map((row) => {
      const vrf = vrfName(asText(vrfs.get(row.index) ?? null));
      const state = asNumber(row.value) ?? 0;
      return {
        protocol: "bgp" as const,
        source: "snmp" as const,
        localInterface: interfaceFacing(interfaces, row.remote, vrf)?.name ?? "",
        localAddress: addressValue(localAddr.get(row.index)),
        remoteAddress: row.remote,
        remoteId: idValue(remoteId.get(row.index)),
        localId: idValue(localId.get(row.index)) || bgpId,
        remoteAs: asNumber(remoteAs.get(row.index) ?? null),
        state: BGP_STATES[state] ?? String(state),
        up: state === 6,
        vrf,
      };
    });
}

/** EIGRP neighbors in every VRF, from CISCO-EIGRP-MIB (#297). An agent lists a neighbor only while the adjacency is up. */
async function collectEigrp(client: SnmpClient, interfaces: InterfaceSnapshot[]): Promise<RoutingPeerSnapshot[]> {
  const addresses = await walkColumn(client, OID.cEigrpPeerAddr, 2000);
  if (addresses.size === 0) return [];
  const [ifIndexes, vrfs, routerIds] = await Promise.all([
    walkColumn(client, OID.cEigrpPeerIfIndex, 2000),
    walkColumn(client, OID.cEigrpVpnName),
    walkColumn(client, OID.cEigrpAsRouterId),
  ]);
  const byIfIndex = new Map(interfaces.map((item) => [item.ifIndex, item]));
  return [...addresses].flatMap(([index, value]) => {
    const [vpn = "", as = ""] = index.split(".");
    const remoteAddress = addressValue(value);
    if (!remoteAddress) return [];
    const own = byIfIndex.get(asNumber(ifIndexes.get(index) ?? null) ?? -1);
    const vrf = own?.vrf || vrfName(asText(vrfs.get(vpn) ?? null));
    return [
      {
        protocol: "eigrp" as const,
        source: "snmp" as const,
        localInterface: (own ?? interfaceFacing(interfaces, remoteAddress, vrf))?.name ?? "",
        localAddress: "",
        remoteAddress,
        remoteId: "",
        localId: idValue(routerIds.get(`${vpn}.${as}`)),
        remoteAs: Number(as) || null,
        state: "Up",
        up: true,
        vrf,
      },
    ];
  });
}

const ISIS_STATES = ["", "Down", "Initializing", "Up", "Failed"];

/** An IS-IS system ID as it is written: 1921.6800.1001. */
function systemId(value: SnmpVarbind["value"] | undefined): string {
  if (!Buffer.isBuffer(value) || value.length !== 6 || value.every((byte) => byte === 0)) return "";
  return value.toString("hex").match(/.{4}/g)!.join(".");
}

const ISIS_TABLES = [
  { sysId: OID.isisSysID, circuits: OID.isisCircIfIndex, state: OID.isisISAdjState, neighbor: OID.isisISAdjNeighSysID, address: OID.isisISAdjIPAddress },
  { sysId: OID.ciiSysID, circuits: OID.ciiCircIfIndex, state: OID.ciiISAdjState, neighbor: OID.ciiISAdjNeighSysID, address: OID.ciiISAdjIPAddress },
];

async function collectSystemId(client: SnmpClient, oid: string): Promise<string> {
  try {
    return systemId((await client.get([oid]))[0]);
  } catch (error) {
    if (error instanceof SnmpTimeoutError) return "";
    throw error;
  }
}

/** IS-IS adjacencies from ISIS-MIB, or on Cisco from CISCO-IETF-ISIS-MIB when that is empty (#297). */
async function collectIsis(client: SnmpClient, interfaces: InterfaceSnapshot[], cisco: boolean): Promise<RoutingPeerSnapshot[]> {
  for (const table of cisco ? ISIS_TABLES : ISIS_TABLES.slice(0, 1)) {
    const states = await walkColumn(client, table.state, 2000);
    if (states.size === 0) continue;
    const [circuits, neighbors, addressRows, own] = await Promise.all([
      walkColumn(client, table.circuits, 2000),
      walkColumn(client, table.neighbor, 2000),
      walkColumn(client, table.address, 4000),
      collectSystemId(client, table.sysId),
    ]);
    // A neighbor has several addresses when both families run. Its IPv4 one is the likelier to name a device.
    const addresses = new Map<string, string>();
    for (const [index, value] of addressRows) {
      const key = index.split(".").slice(0, 2).join(".");
      const address = addressValue(value);
      if (address && ipFamily(addresses.get(key) ?? "") !== 4) addresses.set(key, address);
    }
    const byIfIndex = new Map(interfaces.map((item) => [item.ifIndex, item]));
    const peers = new Map<string, RoutingPeerSnapshot>();
    for (const [index, value] of states) {
      const state = asNumber(value) ?? 0;
      const remoteId = systemId(neighbors.get(index));
      const remoteAddress = addresses.get(index) ?? "";
      if (!remoteId && !remoteAddress) continue;
      const circuit = byIfIndex.get(asNumber(circuits.get(index.split(".")[0]!) ?? null) ?? -1);
      const item = circuit ?? (remoteAddress ? interfaceFacing(interfaces, remoteAddress, "") : undefined);
      // Level 1 and level 2 on one circuit are two adjacencies with the same router.
      const key = `${item?.name} ${remoteId || remoteAddress}`;
      if (peers.get(key)?.up) continue;
      peers.set(key, {
        protocol: "isis",
        source: "snmp",
        localInterface: item?.name ?? "",
        localAddress: "",
        remoteAddress,
        remoteId,
        localId: own,
        remoteAs: null,
        state: ISIS_STATES[state] ?? String(state),
        up: state === 3,
        vrf: item?.vrf ?? "",
      });
    }
    return [...peers.values()];
  }
  return [];
}

/**
 * BGP4-MIB bgpPeerTable, OSPF-MIB ospfNbrTable, OSPFV3-MIB ospfv3NbrTable,
 * and the vendors' BGP peer tables for IPv6 sessions. Agents without them
 * answer with nothing. A session a vendor table and BGP4-MIB both list is
 * taken from the vendor table. All but Cisco's newer BGP table describe the
 * default routing table only, so these peers have no VRF, and the interface
 * facing them is looked for there first. Then IS-IS, and EIGRP on Cisco.
 */
/** The rows of ospfNbrTable, in the VRF the table was read for. */
function ospfPeers(rows: Record<"address" | "id" | "state", Map<string, SnmpValue>>, interfaces: InterfaceSnapshot[], localId: string, vrf: string): RoutingPeerSnapshot[] {
  return [...rows.state].map(([index, value]) => {
    const state = asNumber(value) ?? 0;
    const remoteAddress = asIp(rows.address.get(index) ?? null) || index.split(".").slice(0, 4).join(".");
    return {
      protocol: "ospf",
      source: "snmp",
      localInterface: interfaceFacing(interfaces, remoteAddress, vrf)?.name ?? "",
      localAddress: "",
      remoteAddress,
      remoteId: asIp(rows.id.get(index) ?? null),
      localId,
      remoteAs: null,
      state: OSPF_STATES[state] ?? String(state),
      up: state === 8 || state === 4,
      vrf,
    };
  });
}

/** Opens a client that reads one SNMPv3 context of the device. */
export type ContextClientFactory = (context: string) => SnmpClient;

/** More contexts than this are not read: each is three tables of its own. */
const MAX_CONTEXTS = 256;

/**
 * OSPF neighbors inside a VRF (#335). OSPF-MIB shows one instance: IOS and NX-OS show a VRF's through an SNMPv3 context,
 * and CISCO-CONTEXT-MAPPING-MIB says which context is which VRF. A context the credential may not read is skipped.
 */
export async function collectContextOspf(client: SnmpClient, interfaces: InterfaceSnapshot[], contextClient: ContextClientFactory): Promise<RoutingPeerSnapshot[]> {
  const contexts = new Map<string, string>();
  for (const [index, value] of await walkColumn(client, OID.contextVrfName, 2000)) {
    // The index is the context's name: its length, then its characters.
    const parts = index.split(".").map(Number);
    const name = String.fromCharCode(...parts.slice(1));
    const vrf = asText(value).trim();
    if (vrf && name && parts[0] === name.length && ![...contexts.values()].includes(vrf)) contexts.set(name, vrf);
  }
  const out: RoutingPeerSnapshot[] = [];
  let silent = 0;
  for (const [name, vrf] of [...contexts].slice(0, MAX_CONTEXTS)) {
    if (silent > 2) break;
    const inside = contextClient(name);
    try {
      const state = await walkColumn(inside, OID.ospfNbrState, 2000);
      if (state.size === 0) continue;
      const [address, id, own] = await Promise.all([walkColumn(inside, OID.ospfNbrIpAddr, 2000), walkColumn(inside, OID.ospfNbrRtrId, 2000), collectRouterIds(inside)]);
      out.push(...ospfPeers({ address, id, state }, interfaces, own.ospf, vrf));
    } catch (error) {
      // No view of this context, or no such context: the rest are read. An agent that is silent about it is not asked forever.
      if (error instanceof SnmpTimeoutError) silent += 1;
    } finally {
      inside.close();
    }
  }
  return out;
}

export async function collectRoutingPeers(client: SnmpClient, interfaces: InterfaceSnapshot[], options: { cisco?: boolean } = {}): Promise<RoutingPeerSnapshot[]> {
  const [bgpState, bgpRemote, bgpLocal, bgpAs, bgpId, ospfAddr, ospfId, ospfState, v3Address, v3State, ids] = await Promise.all([
    walkColumn(client, OID.bgpPeerState, 2000),
    walkColumn(client, OID.bgpPeerRemoteAddr, 2000),
    walkColumn(client, OID.bgpPeerLocalAddr, 2000),
    walkColumn(client, OID.bgpPeerRemoteAs, 2000),
    walkColumn(client, OID.bgpPeerIdentifier, 2000),
    walkColumn(client, OID.ospfNbrIpAddr, 2000),
    walkColumn(client, OID.ospfNbrRtrId, 2000),
    walkColumn(client, OID.ospfNbrState, 2000),
    walkColumn(client, OID.ospfv3NbrAddress, 2000),
    walkColumn(client, OID.ospfv3NbrState, 2000),
    collectRouterIds(client),
  ]);
  const vendor: RoutingPeerSnapshot[] = [];
  // In order: a session Cisco's newer table has is not taken again from its older one, which has no VRF.
  for (const sessions of await Promise.all(VENDOR_BGP.map((table) => collectVendorBgp(client, table, interfaces, ids.bgp)))) {
    const before = new Set(vendor.map((peer) => peer.remoteAddress));
    vendor.push(...sessions.filter((peer) => !before.has(peer.remoteAddress)));
  }
  const vendorAddresses = new Set(vendor.map((peer) => peer.remoteAddress.toLowerCase()));
  const peers: RoutingPeerSnapshot[] = [];
  for (const [index, stateValue] of bgpState) {
    const state = asNumber(stateValue) ?? 0;
    const remoteAddress = asIp(bgpRemote.get(index) ?? null) || index;
    if (vendorAddresses.has(remoteAddress.toLowerCase())) continue;
    peers.push({
      protocol: "bgp",
      source: "snmp",
      localInterface: interfaceFacing(interfaces, remoteAddress, "")?.name ?? "",
      localAddress: addressValue(bgpLocal.get(index)),
      remoteAddress,
      remoteId: idValue(bgpId.get(index)),
      localId: ids.bgp,
      remoteAs: asNumber(bgpAs.get(index) ?? null),
      state: BGP_STATES[state] ?? String(state),
      up: state === 6,
      vrf: "",
    });
  }
  peers.push(...vendor, ...ospfPeers({ address: ospfAddr, id: ospfId, state: ospfState }, interfaces, ids.ospf, ""));
  // OSPFv3 neighbors are on the link by a link-local address: the interface comes from the index.
  const byIfIndex = new Map(interfaces.map((item) => [item.ifIndex, item.name]));
  for (const [index, stateValue] of v3State) {
    const parts = index.split(".").map(Number);
    if (parts.length !== 3) continue;
    const state = asNumber(stateValue) ?? 0;
    const remoteAddress = addressValue(v3Address.get(index));
    peers.push({
      protocol: "ospf",
      source: "snmp",
      localInterface: byIfIndex.get(parts[0]!) ?? (remoteAddress ? (interfaceFacing(interfaces, remoteAddress, "")?.name ?? "") : ""),
      localAddress: "",
      remoteAddress,
      remoteId: dottedId(parts[2]!),
      localId: ids.ospfv3,
      remoteAs: null,
      state: OSPF_STATES[state] ?? String(state),
      up: state === 8 || state === 4,
      vrf: "",
    });
  }
  const [isis, eigrp] = await Promise.all([collectIsis(client, interfaces, options.cisco === true), options.cisco ? collectEigrp(client, interfaces) : []]);
  return [...peers, ...isis, ...eigrp];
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

/** ipNetToPhysicalType and cInetNetToMediaType: an entry taken back, and the device's own address. */
const NEIGHBOR_TYPES_LEFT_OUT = [2, 5];
/** ipNetToPhysicalState: invalid(5) and incomplete(7), an address nobody answered for. */
const NEIGHBOR_STATES_LEFT_OUT = [5, 7];

/** The IPv6 neighbors a device knows (#299), and with `ipv4` its ARP entries from the same table. Link-local addresses name no host outside their link. */
async function readNeighborTable(client: SnmpClient, oids: { mac: string; type: string; state: string }, interfaces: InterfaceSnapshot[], ipv4: boolean): Promise<ArpEntry[]> {
  const macs = await walkColumn(client, oids.mac, 20000);
  if (macs.size === 0) return [];
  const [types, states] = await Promise.all([walkColumn(client, oids.type, 20000), walkColumn(client, oids.state, 20000)]);
  const byIfIndex = new Map(interfaces.map((item) => [item.ifIndex, item.name]));
  const out: ArpEntry[] = [];
  for (const [index, value] of macs) {
    if (NEIGHBOR_TYPES_LEFT_OUT.includes(asNumber(types.get(index)) ?? 0) || NEIGHBOR_STATES_LEFT_OUT.includes(asNumber(states.get(index)) ?? 0)) continue;
    const parts = index.split(".").map(Number);
    const ip = inetFromIndex(parts, 1)?.address ?? "";
    const mac = asMac(value);
    if (!mac || !ip || isLocalOnly(ip) || (!ipv4 && !ip.includes(":")) || ip.startsWith("ff")) continue;
    out.push({ ip, mac, interface: byIfIndex.get(parts[0]!) ?? "" });
  }
  return out;
}

/** Which MAC address has which address: the ARP table, then the IPv6 neighbors. */
export async function collectAddressTables(client: SnmpClient, interfaces: InterfaceSnapshot[], options: { cisco?: boolean } = {}): Promise<ArpEntry[]> {
  const arp = await collectArp(client, interfaces);
  // An agent that has retired ipNetToMediaTable has its ARP entries in the newer one only.
  const read = (mac: string, type: string, state: string) => readNeighborTable(client, { mac, type, state }, interfaces, arp.length === 0);
  let rest = await read(OID.ipNetToPhysicalPhysAddress, OID.ipNetToPhysicalType, OID.ipNetToPhysicalState);
  if (options.cisco && !rest.some((entry) => entry.ip.includes(":"))) rest = [...rest, ...(await read(OID.cInetNetToMediaPhysAddress, OID.cInetNetToMediaType, OID.cInetNetToMediaState)).filter((entry) => entry.ip.includes(":"))];
  return [...arp, ...rest];
}

/** The most rows read from one forwarding table, so one large switch cannot stall a scan. */
const FDB_MAX_ROWS = 50000;
/** dot1dTpFdbStatus and dot1qTpFdbStatus: learned(3). other(1), invalid(2), self(4), and mgmt(5) are not end hosts. */
const FDB_LEARNED = 3;

/** One forwarding table: rows keyed by index, the MAC in the last six arcs. vlanOf reads the VLAN from the index's head. */
async function readFdb(
  client: SnmpClient,
  oids: { port: string; status: string },
  interfaces: InterfaceSnapshot[],
  vlanOf: (head: string[]) => number,
): Promise<FdbEntry[]> {
  const [ports, status, basePorts] = await Promise.all([
    walkColumn(client, oids.port, FDB_MAX_ROWS),
    walkColumn(client, oids.status, FDB_MAX_ROWS),
    walkColumn(client, OID.dot1dBasePortIfIndex),
  ]);
  const byIndex = new Map(interfaces.map((item) => [item.ifIndex, item.name]));
  const out: FdbEntry[] = [];
  for (const [index, value] of ports) {
    const arcs = index.split(".");
    if (arcs.length < 6) continue;
    const learned = asNumber(status.get(index));
    if (learned !== null && learned !== FDB_LEARNED) continue;
    const mac = asMac(Buffer.from(arcs.slice(-6).map(Number)));
    const name = byIndex.get(asNumber(basePorts.get(String(asNumber(value)))) ?? -1);
    if (!mac || !name) continue;
    out.push({ mac, interface: name, vlan: vlanOf(arcs.slice(0, -6)) });
  }
  return out;
}

/** sysObjectID of a Cisco device: enterprise 9. */
const CISCO_PREFIX = "1.3.6.1.4.1.9.";

/**
 * The bridge forwarding table: Q-BRIDGE-MIB dot1qTpFdbTable (its FdbId taken
 * as the VLAN). Without it: for a switch that indexes BRIDGE-MIB per VLAN
 * (Cisco; the caller passes vlanClient), dot1dTpFdbTable in each VLAN that
 * has an access port; else the one BRIDGE-MIB dot1dTpFdbTable, with no VLAN.
 */
export async function collectFdb(client: SnmpClient, interfaces: InterfaceSnapshot[], vlanClient?: VlanClientFactory): Promise<FdbEntry[]> {
  const qbridge = await readFdb(client, { port: OID.dot1qTpFdbPort, status: OID.dot1qTpFdbStatus }, interfaces, (head) => {
    const vlan = Number(head.at(-1));
    return isVlanId(vlan) ? vlan : 0;
  });
  if (qbridge.length > 0) return qbridge;
  // On Cisco the plain community sees VLAN 1 alone, so it is not read: each access VLAN is, VLAN 1 included.
  if (!vlanClient) return readFdb(client, { port: OID.dot1dTpFdbPort, status: OID.dot1dTpFdbStatus }, interfaces, () => 0);
  const vlans = [...new Set(interfaces.flatMap((item) => (item.switchport?.mode === "access" && item.switchport.accessVlan ? [item.switchport.accessVlan] : [])))].sort(
    (a, b) => a - b,
  );
  const out: FdbEntry[] = [];
  for (const vlan of vlans) {
    const perVlan = vlanClient(vlan);
    try {
      out.push(...(await readFdb(perVlan, { port: OID.dot1dTpFdbPort, status: OID.dot1dTpFdbStatus }, interfaces, () => vlan)));
    } catch (error) {
      // A VLAN with no view (an unknown community@vlan is silent) is skipped; the rest are kept.
      if (!(error instanceof SnmpTimeoutError)) throw error;
    } finally {
      perVlan.close();
    }
  }
  return out;
}

/** Poll one device fully. Throws SnmpTimeoutError when the system group does not answer. The ARP and forwarding tables are read only when asked. */
export async function collectDevice(
  client: SnmpClient,
  ip: string,
  known?: SystemSnapshot,
  options: { arp?: boolean; fdb?: boolean; vlanClient?: VlanClientFactory; contextClient?: ContextClientFactory } = {},
): Promise<DeviceSnapshot> {
  const system = known ?? (await collectSystem(client));
  // Cisco is enterprise 9.
  const cisco = system.sysObjectId.startsWith(CISCO_PREFIX);
  const interfaces = await collectInterfaces(client, { cisco });
  const [lldp, cdp, entity, routingPeers, arp, vlans] = await Promise.all([
    collectLldp(client, interfaces),
    collectCdp(client, interfaces),
    collectEntity(client),
    collectRoutingPeers(client, interfaces, { cisco }),
    options.arp ? collectAddressTables(client, interfaces, { cisco }) : Promise.resolve([]),
    collectVlans(client, interfaces),
  ]);
  // After the VLANs: the per-VLAN read needs each port's access VLAN.
  // Cisco (enterprise 9) indexes BRIDGE-MIB per VLAN: community@vlan, or the SNMPv3 context vlan-N.
  const perVlan = cisco ? options.vlanClient : undefined;
  const fdb = options.fdb ? await collectFdb(client, interfaces, perVlan) : undefined;
  if (cisco && options.contextClient) {
    // A device that shows a VRF's neighbors in its plain view too has them once.
    const inside = await collectContextOspf(client, interfaces, options.contextClient);
    const same = (a: RoutingPeerSnapshot, b: RoutingPeerSnapshot) => a.remoteAddress === b.remoteAddress && a.remoteId === b.remoteId;
    const plain = routingPeers.filter((peer) => peer.protocol !== "ospf" || !inside.some((other) => same(peer, other)));
    routingPeers.splice(0, routingPeers.length, ...plain, ...inside);
  }
  const vendorFacts = await collectVendorFacts(client, system);
  const model = entity.model || vendorFacts?.model || identify(system.sysObjectId, system.sysDescr).model || "";
  const serial = realSerial(entity.serial) || vendorFacts?.serial || "";
  const neighbors = [...lldp, ...cdp];
  const [redundancy, accessPoints, spanningTree, ipsecTunnels] = await Promise.all([
    collectRedundancy(client, system, interfaces, serial, neighbors),
    collectAccessPoints(client, system),
    collectSpanningTree(client, interfaces),
    collectIpsec(client, system),
  ]);
  return {
    ip, ...system, ...entity, model, serial, interfaces, neighbors, routingPeers, arp, vlans, redundancy,
    ...(accessPoints ? { accessPoints } : {}), ...(ipsecTunnels ? { ipsecTunnels } : {}), ...(spanningTree !== undefined ? { spanningTree } : {}), ...(fdb ? { fdb } : {}), ...(vendorFacts ? { vendorFacts } : {}),
  };
}
