import { canonicalInterface } from "../devices/links.js";
import {
  parseArp,
  parseBgpNeighbors,
  parseBgpSummary,
  parseComwareAggregation,
  parseComwareBrief,
  parseComwareVpnColumn,
  parseDisplayIpBrief,
  parseDisplayOspfPeer,
  parseEosPortChannel,
  parseEtherchannelSummary,
  parseEthTrunk,
  parseIosVrfInterfaces,
  parseJunosInstances,
  parseJunosLacp,
  parseJunosTerse,
  parseNxosVrfInterface,
  parseOspfNeighbors,
  parseOspfv3Neighbors,
  parseShowInterfaces,
  parseVersion,
  parseVpnInstance,
  parseVrfTable,
  type BundleMember,
  type VersionFacts,
  type VrfMember,
} from "./cli.js";
import {
  parseFortiAggregates,
  parseFortiInterfaces,
  parseFortiLldp,
  parseFortiSettings,
  parseFortiVlans,
  parseFortiVrfs,
  parsePanosAggregates,
  parsePanosBgpSummary,
  parsePanosInterfaces,
  parsePanosLldp,
  parsePanosOspf,
  parsePanosVirtualRouters,
  parseRouterOsAddresses,
  parseRouterOsBgpPeers,
  parseRouterOsBgpSessions,
  parseRouterOsBonds,
  parseRouterOsInterfaces,
  parseRouterOsNeighbors,
  parseRouterOsOspf,
  parseRouterOsVlans,
  parseRouterOsVrfs,
} from "./cliPlatforms.js";
import { forwardingEntries, interfaceNamed as findInterface, parseApSummary, parseEosMlag, parseIpv6Neighbors, parseJunosMacTable, parseMacTable, parseRouterOsHosts, refused, type MacRow } from "./cliTables.js";
import { interfaceFacing, type DeviceSnapshot, type InterfaceSnapshot, type NeighborSnapshot, type RoutingPeerSnapshot } from "./collect.js";
import { parseCdpDetail, parseDisplayLldp, parseJunosLldp, parseLldpDetail } from "./neighborText.js";
import type { AccessPointSnapshot } from "./accessPoints.js";
import { mergeTunnels, parseFortiIpsec, parseIosIpsec, parseJunosIpsec, parsePanosIpsec, type IpsecTunnelSnapshot } from "./ipsec.js";
import type { RedundancySnapshot } from "./redundancy.js";
import { parseCiscoStyleVlans, parseComwareVlans, parseDisplayVlan, parseJunosVlans } from "./vlanText.js";
import type { PortVlans, VlanReading } from "./vlans.js";

/**
 * Command sets per network operating system. NerdPoll picks one from the
 * platform SNMP identified, or, for a device that answers only SSH, from its
 * version output. Every command is read-only: show, display, get, or a
 * RouterOS print (READ_ONLY).
 */

/**
 * The only command forms NerdPoll sends: show, display, get, or a RouterOS menu's print; for configuration
 * backups (#134) also FortiOS's bare `show` and RouterOS's `/export terse`, which print the configuration. FortiOS lists its LLDP
 * neighbors only under `diagnose` (#336): those two commands, word for word, and no other of that menu.
 */
export const READ_ONLY = /^(?:show|(?:show|display|get) [\w ./|:-]+|\/[a-z][a-z0-9 /-]* print(?: terse| detail| status)?|\/export terse|diagnose lldp(?:rx| rx) neighbor details)$/;

/** A command that lists routing peers, and the parser for its output. */
export type RoutingCommand = { command: string; parse: (text: string) => RoutingPeerSnapshot[] };

export type SshProfile = {
  id: "ios" | "nxos" | "eos" | "junos" | "vrp" | "comware" | "fortios" | "panos" | "routeros" | "generic";
  label: string;
  /** Commands that print the version, host name, model, and serial number. */
  identity: string[];
  /** The command that prints the running configuration, for configuration backups (#134); null where NerdPoll has none. */
  config: string | null;
  interfaces: { command: string; parse: (text: string) => InterfaceSnapshot[] } | null;
  /** A second command, for the interfaces the first one leaves out: those with no address, or that are no physical port. */
  more?: { command: string; parse: (text: string) => InterfaceSnapshot[] };
  neighbors: { command: string; parse: (text: string) => NeighborSnapshot[] }[];
  arp: string | null;
  /** The command that prints the IPv6 neighbor table. */
  arpv6?: string;
  /** The command that prints the MAC address table (#302). */
  macs?: { command: string; parse: (text: string) => MacRow[] };
  /** The command that lists a wireless controller's access points (#302), and the platforms it is sent to. */
  accessPoints?: { command: string; platform: RegExp; parse: (text: string) => AccessPointSnapshot[] | undefined };
  /** The commands that say which switch this one acts as one with (#301), where no MIB does. */
  mlag?: { commands: string[]; parse: (outputs: string[], interfaces: InterfaceSnapshot[], neighbors: NeighborSnapshot[]) => RedundancySnapshot[] | null };
  /** The commands that list IPsec tunnels (#334). None of them prints a key. */
  ipsec?: { commands: string[]; parse: (outputs: (string | undefined)[]) => IpsecTunnelSnapshot[] | undefined };
  ospf: RoutingCommand | null;
  bgp: RoutingCommand | null;
  /** OSPFv3 neighbors, and the IPv6 BGP summary where the IPv4 one does not list IPv6 sessions. */
  ospfv3: RoutingCommand | null;
  bgpv6: RoutingCommand | null;
  /** BGP sessions the first command leaves out: IOS's inside a VRF (#329), and RouterOS 6's. */
  bgpVrfs?: RoutingCommand[];
  /** The command that lists port-channel (LAG) members. */
  bundles: { command: string; parse: (text: string) => BundleMember[] } | null;
  /** The command that lists the interfaces in each VRF. */
  vrfs: { command: string; parse: (text: string) => VrfMember[] } | null;
  /** The commands that list VLANs and each switch port's VLANs, and how to read their outputs together. */
  vlans: { commands: string[]; parse: (outputs: string[]) => VlanReading } | null;
};

export const VERSION_COMMANDS = {
  show: "show version",
  display: "display version",
  panos: "show system info",
  fortios: "get system status",
  routeros: "/system resource print",
} as const;

/** The order an SSH-only device is asked for its version: the first output that names a platform picks the command set. */
export const VERSION_PROBES = [VERSION_COMMANDS.show, VERSION_COMMANDS.display, VERSION_COMMANDS.panos, VERSION_COMMANDS.fortios, VERSION_COMMANDS.routeros];

const ospf = (command: string): RoutingCommand => ({ command, parse: parseOspfNeighbors });
const bgp = (command: string): RoutingCommand => ({ command, parse: parseBgpSummary });
const ospfv3 = (command: string): RoutingCommand => ({ command, parse: parseOspfv3Neighbors });

const CDP_DETAIL = { command: "show cdp neighbors detail", parse: parseCdpDetail };
const LLDP_DETAIL = { command: "show lldp neighbors detail", parse: parseLldpDetail };
const ciscoVlans = (trunk: string) => ({ commands: ["show vlan brief", trunk], parse: ([brief, trunks]: string[]) => parseCiscoStyleVlans(brief ?? "", trunks ?? "") });

/** The lines of IOS's neighbor details that name a session: the whole output has about 80 for each. */
const IOS_BGP_LINES = "| include BGP neighbor is|remote router ID|BGP state|Local host:";

/** Comware's one list of every port, routed or switched. */
const COMWARE_BRIEF = "display interface brief";
/** FortiOS's settings of every interface: its only read-only command that says a VLAN's number, a VRF, or an aggregate's ports. */
const FORTI_SETTINGS = "show system interface";

export const PROFILES: Record<SshProfile["id"], SshProfile> = {
  ios: {
    id: "ios",
    label: "Cisco IOS and IOS-XE",
    config: "show running-config",
    identity: [VERSION_COMMANDS.show],
    interfaces: { command: "show interfaces", parse: parseShowInterfaces },
    neighbors: [CDP_DETAIL, LLDP_DETAIL],
    arp: "show ip arp",
    arpv6: "show ipv6 neighbors",
    macs: { command: "show mac address-table", parse: parseMacTable },
    accessPoints: { command: "show ap summary", platform: /IOS-XE/i, parse: parseApSummary },
    ipsec: { commands: ["show crypto ipsec sa", "show crypto ikev2 sa", "show crypto isakmp sa"], parse: parseIosIpsec },
    ospf: ospf("show ip ospf neighbor"),
    bgp: bgp("show ip bgp summary"),
    ospfv3: ospfv3("show ipv6 ospf neighbor"),
    bgpv6: bgp("show bgp ipv6 unicast summary"),
    bgpVrfs: ["show ip bgp vpnv4 all neighbors", "show bgp vpnv6 unicast all neighbors"].map((command) => ({ command: `${command} ${IOS_BGP_LINES}`, parse: parseBgpNeighbors })),
    bundles: { command: "show etherchannel summary", parse: parseEtherchannelSummary },
    vrfs: { command: "show ip vrf interfaces", parse: parseIosVrfInterfaces },
    vlans: ciscoVlans("show interfaces trunk"),
  },
  nxos: {
    id: "nxos",
    label: "Cisco NX-OS",
    config: "show running-config",
    identity: [VERSION_COMMANDS.show],
    interfaces: { command: "show interface", parse: parseShowInterfaces },
    neighbors: [CDP_DETAIL, LLDP_DETAIL],
    arp: "show ip arp",
    arpv6: "show ipv6 neighbor vrf all",
    macs: { command: "show mac address-table", parse: parseMacTable },
    ospf: ospf("show ip ospf neighbors"),
    bgp: bgp("show ip bgp summary vrf all"),
    ospfv3: ospfv3("show ospfv3 neighbors vrf all"),
    bgpv6: bgp("show bgp ipv6 unicast summary vrf all"),
    bundles: { command: "show port-channel summary", parse: parseEtherchannelSummary },
    vrfs: { command: "show vrf interface", parse: parseNxosVrfInterface },
    vlans: ciscoVlans("show interface trunk"),
  },
  eos: {
    id: "eos",
    label: "Arista EOS",
    config: "show running-config",
    identity: [VERSION_COMMANDS.show, "show hostname"],
    interfaces: { command: "show interfaces", parse: parseShowInterfaces },
    neighbors: [LLDP_DETAIL],
    arp: "show ip arp",
    arpv6: "show ipv6 neighbors",
    macs: { command: "show mac address-table", parse: parseMacTable },
    mlag: { commands: ["show mlag detail", "show mlag interfaces"], parse: parseEosMlag },
    ospf: ospf("show ip ospf neighbor"),
    bgp: bgp("show ip bgp summary vrf all"),
    ospfv3: ospfv3("show ipv6 ospf neighbor"),
    bgpv6: bgp("show ipv6 bgp summary vrf all"),
    bundles: { command: "show port-channel", parse: parseEosPortChannel },
    vrfs: { command: "show vrf", parse: parseVrfTable },
    vlans: ciscoVlans("show interfaces trunk"),
  },
  junos: {
    id: "junos",
    label: "Juniper Junos",
    config: "show configuration | display set",
    identity: [VERSION_COMMANDS.show, "show chassis hardware"],
    interfaces: { command: "show interfaces terse", parse: parseJunosTerse },
    neighbors: [{ command: "show lldp neighbors", parse: parseJunosLldp }],
    arp: "show arp no-resolve",
    arpv6: "show ipv6 neighbors",
    macs: { command: "show ethernet-switching table", parse: parseJunosMacTable },
    ipsec: { commands: ["show security ipsec security-associations detail", "show security ike security-associations detail"], parse: parseJunosIpsec },
    ospf: ospf("show ospf neighbor"),
    bgp: bgp("show bgp summary"),
    ospfv3: ospfv3("show ospf3 neighbor"),
    bgpv6: null,
    bundles: { command: "show lacp interfaces", parse: parseJunosLacp },
    vrfs: { command: "show route instance detail", parse: parseJunosInstances },
    vlans: { commands: ["show vlans extensive"], parse: ([text]: string[]) => parseJunosVlans(text ?? "") },
  },
  vrp: {
    id: "vrp",
    label: "Huawei VRP",
    config: "display current-configuration",
    identity: [VERSION_COMMANDS.display, "display current-configuration | include sysname"],
    interfaces: { command: "display ip interface brief", parse: parseDisplayIpBrief },
    neighbors: [{ command: "display lldp neighbor", parse: parseDisplayLldp }],
    arp: "display arp",
    arpv6: "display ipv6 neighbors",
    macs: { command: "display mac-address", parse: parseMacTable },
    ospf: { command: "display ospf peer", parse: parseDisplayOspfPeer },
    bgp: bgp("display bgp peer"),
    ospfv3: null,
    bgpv6: null,
    bundles: { command: "display eth-trunk", parse: parseEthTrunk },
    vrfs: { command: "display ip vpn-instance verbose", parse: parseVpnInstance },
    vlans: { commands: ["display vlan"], parse: ([text]: string[]) => parseDisplayVlan(text ?? "") },
  },
  comware: {
    id: "comware",
    label: "H3C and HPE Comware",
    config: "display current-configuration",
    identity: [VERSION_COMMANDS.display, "display current-configuration | include sysname"],
    interfaces: { command: "display ip interface brief", parse: parseDisplayIpBrief },
    more: { command: COMWARE_BRIEF, parse: (text) => parseComwareBrief(text).interfaces },
    neighbors: [{ command: "display lldp neighbor-information verbose", parse: parseDisplayLldp }],
    arp: "display arp",
    arpv6: "display ipv6 neighbors all",
    macs: { command: "display mac-address", parse: parseMacTable },
    ospf: { command: "display ospf peer", parse: parseDisplayOspfPeer },
    bgp: bgp("display bgp peer ipv4"),
    ospfv3: null,
    bgpv6: null,
    bundles: { command: "display link-aggregation verbose", parse: parseComwareAggregation },
    vrfs: { command: "display ip interface brief", parse: parseComwareVpnColumn },
    vlans: {
      commands: ["display vlan brief", COMWARE_BRIEF, "display port trunk", "display port hybrid"],
      parse: ([names, brief, trunk, hybrid]: string[]) => parseComwareVlans(names ?? "", brief ?? "", trunk ?? "", hybrid ?? ""),
    },
  },
  fortios: {
    id: "fortios",
    label: "Fortinet FortiOS",
    config: "show",
    identity: [VERSION_COMMANDS.fortios],
    interfaces: { command: "get system interface physical", parse: parseFortiInterfaces },
    more: { command: FORTI_SETTINGS, parse: parseFortiSettings },
    // The second is the first's name from FortiOS 7.6.3 on. Each release refuses the other one.
    neighbors: ["diagnose lldprx neighbor details", "diagnose lldp rx neighbor details"].map((command) => ({ command, parse: parseFortiLldp })),
    arp: "get system arp",
    ipsec: { commands: ["get vpn ipsec tunnel summary"], parse: parseFortiIpsec },
    ospf: ospf("get router info ospf neighbor"),
    bgp: bgp("get router info bgp summary"),
    ospfv3: null,
    bgpv6: null,
    bundles: { command: FORTI_SETTINGS, parse: parseFortiAggregates },
    vrfs: { command: FORTI_SETTINGS, parse: parseFortiVrfs },
    vlans: { commands: [FORTI_SETTINGS], parse: ([text]: string[]) => parseFortiVlans(text ?? "") },
  },
  panos: {
    id: "panos",
    label: "Palo Alto Networks PAN-OS",
    config: "show config running",
    identity: [VERSION_COMMANDS.panos],
    interfaces: { command: "show interface all", parse: parsePanosInterfaces },
    neighbors: [{ command: "show lldp neighbors all", parse: parsePanosLldp }],
    arp: "show arp all",
    ipsec: { commands: ["show vpn ipsec-sa", "show vpn ike-sa"], parse: parsePanosIpsec },
    ospf: { command: "show routing protocol ospf neighbor", parse: parsePanosOspf },
    bgp: { command: "show routing protocol bgp summary", parse: parsePanosBgpSummary },
    ospfv3: null,
    bgpv6: null,
    bundles: { command: "show interface all", parse: parsePanosAggregates },
    vrfs: { command: "show interface all", parse: parsePanosVirtualRouters },
    vlans: null,
  },
  routeros: {
    id: "routeros",
    label: "MikroTik RouterOS",
    config: "/export terse",
    identity: [VERSION_COMMANDS.routeros, "/system identity print", "/system routerboard print"],
    interfaces: { command: "/ip address print terse", parse: parseRouterOsAddresses },
    more: { command: "/interface print terse", parse: parseRouterOsInterfaces },
    neighbors: [{ command: "/ip neighbor print detail", parse: parseRouterOsNeighbors }],
    arp: "/ip arp print terse",
    arpv6: "/ipv6 neighbor print terse",
    macs: { command: "/interface bridge host print terse", parse: parseRouterOsHosts },
    ospf: { command: "/routing ospf neighbor print", parse: parseRouterOsOspf },
    bgp: { command: "/routing bgp session print", parse: parseRouterOsBgpSessions },
    // RouterOS 6's sessions (#336).
    bgpVrfs: [{ command: "/routing bgp peer print status", parse: parseRouterOsBgpPeers }],
    ospfv3: null,
    bgpv6: null,
    bundles: { command: "/interface bonding print terse", parse: parseRouterOsBonds },
    vrfs: { command: "/ip vrf print terse", parse: parseRouterOsVrfs },
    vlans: { commands: ["/interface bridge print terse", "/interface bridge vlan print terse", "/interface bridge port print terse", "/interface vlan print terse"], parse: parseRouterOsVlans },
  },
  // Anything else: the Cisco-style neighbor commands many platforms accept.
  generic: {
    id: "generic",
    label: "Other (Cisco-style commands)",
    config: null,
    identity: [VERSION_COMMANDS.show],
    interfaces: null,
    neighbors: [CDP_DETAIL, LLDP_DETAIL],
    arp: null,
    ospf: null,
    bgp: null,
    ospfv3: null,
    bgpv6: null,
    bundles: null,
    vrfs: null,
    vlans: null,
  },
};

/** The command set for a platform name as NerdPoll's vendor identification spells it. */
export function profileFor(platform: string): SshProfile {
  if (/NX-OS/i.test(platform)) return PROFILES.nxos;
  if (/Cisco IOS/i.test(platform)) return PROFILES.ios;
  if (/Arista EOS/i.test(platform)) return PROFILES.eos;
  if (/Junos/i.test(platform)) return PROFILES.junos;
  if (/Huawei VRP/i.test(platform)) return PROFILES.vrp;
  if (/Comware/i.test(platform)) return PROFILES.comware;
  if (/FortiOS/i.test(platform)) return PROFILES.fortios;
  if (/PAN-OS/i.test(platform)) return PROFILES.panos;
  if (/RouterOS/i.test(platform)) return PROFILES.routeros;
  return PROFILES.generic;
}

/** The commands that read neighbors only, for a device SNMP already polled. */
export function neighborCommands(profile: SshProfile): string[] {
  return profile.neighbors.map((item) => item.command);
}

export function parseNeighbors(profile: SshProfile, outputs: Record<string, string>): NeighborSnapshot[] {
  return profile.neighbors.flatMap((item) => item.parse(outputs[item.command] ?? ""));
}

/**
 * What the commands say of the switch this one acts as one with, added to a snapshot (#301). When the device refused
 * them, what is stored of an earlier scan stays.
 */
export function applyMlag(snapshot: DeviceSnapshot, profile: SshProfile, outputs: Record<string, string>): void {
  if (!profile.mlag) return;
  const items = profile.mlag.parse(profile.mlag.commands.map((command) => outputs[command] ?? ""), snapshot.interfaces, snapshot.neighbors);
  const read = (snapshot.redundancy ??= { items: [], unanswered: ["hsrp", "vrrp", "ha"] });
  if (items) read.items.push(...items);
  else read.unanswered.push("mlag");
}

/** Add the IPsec tunnels the commands list to what SNMP read (#334). */
export function applyIpsec(snapshot: DeviceSnapshot, profile: SshProfile, outputs: Record<string, string>): void {
  if (!profile.ipsec) return;
  const tunnels = mergeTunnels(snapshot.ipsecTunnels, profile.ipsec.parse(profile.ipsec.commands.map((command) => outputs[command])));
  if (tunnels) snapshot.ipsecTunnels = tunnels;
}

/** What a full poll over SSH asks for beside what it always does. platform is what the version output named. */
export type PollReads = { arp: boolean; fdb?: boolean; platform?: string };

/** Every command that lists routing peers, in the order they are sent and read. */
function routingCommands(profile: SshProfile): RoutingCommand[] {
  return [profile.ospf, profile.bgp, profile.ospfv3, profile.bgpv6, ...(profile.bgpVrfs ?? [])].filter((item) => item !== null);
}

/** A BGP session two commands list, once: the first one's, with what only the other says. */
function oncePerSession(peers: RoutingPeerSnapshot[]): RoutingPeerSnapshot[] {
  const sessions = new Map<string, RoutingPeerSnapshot>();
  return peers.filter((peer) => {
    if (peer.protocol !== "bgp") return true;
    const key = `${peer.vrf ?? ""} ${peer.remoteAddress}`;
    const known = sessions.get(key);
    if (!known) {
      sessions.set(key, peer);
      return true;
    }
    known.remoteId ||= peer.remoteId;
    known.localAddress ||= peer.localAddress;
    known.localId ||= peer.localId;
    return false;
  });
}

/** The commands for a full poll over SSH, after the version command picked the profile. */
export function pollCommands(profile: SshProfile, options: PollReads): string[] {
  const commands = [
    ...profile.identity.slice(1),
    ...(profile.interfaces ? [profile.interfaces.command] : []),
    ...(profile.more ? [profile.more.command] : []),
    ...neighborCommands(profile),
    ...(options.arp && profile.arp ? [profile.arp] : []),
    ...(options.arp && profile.arpv6 ? [profile.arpv6] : []),
    ...(options.fdb && profile.macs ? [profile.macs.command] : []),
    ...(profile.accessPoints?.platform.test(options.platform ?? "") ? [profile.accessPoints.command] : []),
    ...(profile.mlag?.commands ?? []),
    ...(profile.ipsec?.commands ?? []),
    ...routingCommands(profile).map((item) => item.command),
    ...(profile.bundles ? [profile.bundles.command] : []),
    ...(profile.vrfs ? [profile.vrfs.command] : []),
    ...(profile.vlans ? profile.vlans.commands : []),
  ];
  return [...new Set(commands)];
}

/** Add the interfaces a second command lists. One the first command has too gets only what that one did not say. */
export function addInterfaces(interfaces: InterfaceSnapshot[], more: InterfaceSnapshot[]): void {
  for (const item of more) {
    const known = findInterface(interfaces, item.name);
    if (!known) {
      interfaces.push({ ...item, ifIndex: interfaces.length + 1 });
      continue;
    }
    known.alias ||= item.alias;
    known.mac ||= item.mac;
    known.adminStatus ||= item.adminStatus;
    known.operStatus ||= item.operStatus;
    known.type ??= item.type;
    known.mtu ??= item.mtu;
    known.speedMbps ??= item.speedMbps;
    if (known.ipv4.length === 0) known.ipv4 = item.ipv4;
    if (known.ipv6.length === 0) known.ipv6 = item.ipv6;
  }
}

/**
 * Mark each bundle's members. A member or bundle the interface command did not
 * list (VRP's lists only interfaces with an address) is added, so the
 * membership is kept.
 */
export function applyBundleMembers(interfaces: InterfaceSnapshot[], members: BundleMember[]): void {
  const find = (name: string) => interfaces.find((item) => canonicalInterface(item.name) === canonicalInterface(name));
  const ensure = (name: string) => {
    const found = find(name);
    if (found) return found;
    const item: InterfaceSnapshot = { ifIndex: interfaces.length + 1, name, descr: name, alias: "", type: null, mtu: null, speedMbps: null, mac: "", adminStatus: "", operStatus: "", ipv4: [], ipv6: [] };
    interfaces.push(item);
    return item;
  };
  for (const { bundle, member } of members) ensure(member).memberOf = ensure(bundle).name;
}

/** Put each interface in its VRF. An interface the VRF command names but the interface command did not list is skipped: it has no address. */
export function applyVrfMembers(interfaces: InterfaceSnapshot[], members: VrfMember[]): void {
  for (const { vrf, interface: name } of members) {
    const item = findInterface(interfaces, name);
    if (item) item.vrf = vrf;
  }
}

/**
 * Give each switch port its VLANs. A port the interface command did not list
 * (VRP's lists only interfaces with an address) is added, so its VLANs are kept.
 */
export function applyPortVlans(interfaces: InterfaceSnapshot[], ports: PortVlans[]): void {
  for (const { interface: name, ...switchport } of ports) {
    let item = findInterface(interfaces, name);
    if (!item) {
      item = { ifIndex: interfaces.length + 1, name, descr: name, alias: "", type: null, mtu: null, speedMbps: null, mac: "", adminStatus: "", operStatus: "", ipv4: [], ipv6: [] };
      interfaces.push(item);
    }
    item.switchport = switchport;
  }
}

/**
 * A routing peer's VRF: the one its output names (a BGP instance), else the
 * VRF of the local interface the device names for it (OSPF neighbor output
 * lists every instance's neighbors with their interface), else the default table.
 */
export function placePeers(interfaces: InterfaceSnapshot[], peers: RoutingPeerSnapshot[]): RoutingPeerSnapshot[] {
  return peers.map((peer) => {
    const named = peer.localInterface ? findInterface(interfaces, peer.localInterface) : undefined;
    const vrf = peer.vrf || named?.vrf || "";
    return { ...peer, vrf, localInterface: peer.localInterface || (interfaceFacing(interfaces, peer.remoteAddress, vrf)?.name ?? "") };
  });
}

/** Build a device snapshot from SSH output alone. sysObjectId stays empty: there is none without SNMP. */
export function snapshotFromSsh(ip: string, profile: SshProfile, versionText: string, outputs: Record<string, string>): { snapshot: DeviceSnapshot; facts: VersionFacts } {
  const facts = parseVersion([versionText, ...profile.identity.slice(1).map((command) => outputs[command] ?? "")].join("\n"));
  const interfaces = profile.interfaces ? profile.interfaces.parse(outputs[profile.interfaces.command] ?? "") : [];
  if (profile.more) addInterfaces(interfaces, profile.more.parse(outputs[profile.more.command] ?? ""));
  if (profile.bundles) applyBundleMembers(interfaces, profile.bundles.parse(outputs[profile.bundles.command] ?? ""));
  if (profile.vrfs) applyVrfMembers(interfaces, profile.vrfs.parse(outputs[profile.vrfs.command] ?? ""));
  const vlanReading = profile.vlans ? profile.vlans.parse(profile.vlans.commands.map((command) => outputs[command] ?? "")) : { vlans: [], ports: [] };
  applyPortVlans(interfaces, vlanReading.ports);
  const routingPeers = placePeers(
    interfaces,
    oncePerSession(routingCommands(profile).flatMap((item) => item.parse(outputs[item.command] ?? ""))),
  );
  const descr = versionText
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(" ");
  const neighbors = parseNeighbors(profile, outputs);
  const macs = profile.macs ? outputs[profile.macs.command] : undefined;
  const accessPoints = profile.accessPoints?.parse(outputs[profile.accessPoints.command] ?? "");
  const snapshot: DeviceSnapshot = {
    ip,
    sysName: facts.hostname,
    sysDescr: descr,
    sysObjectId: "",
    sysContact: "",
    sysLocation: "",
    sysServices: null,
    uptimeSeconds: null,
    model: facts.model,
    serial: facts.serial,
    interfaces,
    neighbors,
    routingPeers,
    arp: [...(profile.arp ? parseArp(outputs[profile.arp] ?? "") : []), ...(profile.arpv6 ? parseIpv6Neighbors(outputs[profile.arpv6] ?? "") : [])],
    vlans: vlanReading.vlans,
    // A device that refused the command, or was not asked, says nothing of its hosts: what is stored of them stays.
    ...(profile.macs && macs !== undefined && !refused(macs) ? { fdb: forwardingEntries(profile.macs.parse(macs), interfaces, vlanReading.vlans) } : {}),
    ...(accessPoints ? { accessPoints } : {}),
  };
  applyMlag(snapshot, profile, outputs);
  applyIpsec(snapshot, profile, outputs);
  return { facts, snapshot };
}
