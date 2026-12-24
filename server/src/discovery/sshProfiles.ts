import { canonicalInterface } from "../devices/links.js";
import {
  parseArp,
  parseBgpSummary,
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
  parseFortiInterfaces,
  parsePanosAggregates,
  parsePanosBgpSummary,
  parsePanosInterfaces,
  parsePanosLldp,
  parsePanosVirtualRouters,
  parseRouterOsAddresses,
  parseRouterOsBgpSessions,
  parseRouterOsNeighbors,
  parseRouterOsOspf,
} from "./cliPlatforms.js";
import { interfaceFacing, type DeviceSnapshot, type InterfaceSnapshot, type NeighborSnapshot, type RoutingPeerSnapshot } from "./collect.js";
import { parseCdpDetail, parseDisplayLldp, parseJunosLldp, parseLldpDetail } from "./neighborText.js";
import { parseCiscoStyleVlans, parseDisplayVlan, parseJunosVlans } from "./vlanText.js";
import type { PortVlans, VlanReading } from "./vlans.js";

/**
 * Command sets per network operating system. NerdPoll picks one from the
 * platform SNMP identified, or, for a device that answers only SSH, from its
 * version output. Every command is read-only: show, display, get, or a
 * RouterOS print (READ_ONLY).
 */

/**
 * The only command forms NerdPoll sends: show, display, get, or a RouterOS menu's print; for configuration
 * backups (#134) also FortiOS's bare `show` and RouterOS's `/export terse`, which print the configuration.
 */
export const READ_ONLY = /^(?:show|(?:show|display|get) [\w ./|:-]+|\/[a-z][a-z0-9 /-]* print(?: terse| detail)?|\/export terse)$/;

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
  neighbors: { command: string; parse: (text: string) => NeighborSnapshot[] }[];
  arp: string | null;
  ospf: RoutingCommand | null;
  bgp: RoutingCommand | null;
  /** OSPFv3 neighbors, and the IPv6 BGP summary where the IPv4 one does not list IPv6 sessions. */
  ospfv3: RoutingCommand | null;
  bgpv6: RoutingCommand | null;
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

export const PROFILES: Record<SshProfile["id"], SshProfile> = {
  ios: {
    id: "ios",
    label: "Cisco IOS and IOS-XE",
    config: "show running-config",
    identity: [VERSION_COMMANDS.show],
    interfaces: { command: "show interfaces", parse: parseShowInterfaces },
    neighbors: [CDP_DETAIL, LLDP_DETAIL],
    arp: "show ip arp",
    ospf: ospf("show ip ospf neighbor"),
    bgp: bgp("show ip bgp summary"),
    ospfv3: ospfv3("show ipv6 ospf neighbor"),
    bgpv6: bgp("show bgp ipv6 unicast summary"),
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
    neighbors: [{ command: "display lldp neighbor-information verbose", parse: parseDisplayLldp }],
    arp: "display arp",
    ospf: { command: "display ospf peer", parse: parseDisplayOspfPeer },
    bgp: bgp("display bgp peer ipv4"),
    ospfv3: null,
    bgpv6: null,
    bundles: null,
    vrfs: null,
    vlans: null,
  },
  fortios: {
    id: "fortios",
    label: "Fortinet FortiOS",
    config: "show",
    identity: [VERSION_COMMANDS.fortios],
    interfaces: { command: "get system interface physical", parse: parseFortiInterfaces },
    neighbors: [],
    arp: "get system arp",
    ospf: ospf("get router info ospf neighbor"),
    bgp: bgp("get router info bgp summary"),
    ospfv3: null,
    bgpv6: null,
    bundles: null,
    vrfs: null,
    vlans: null,
  },
  panos: {
    id: "panos",
    label: "Palo Alto Networks PAN-OS",
    config: "show config running",
    identity: [VERSION_COMMANDS.panos],
    interfaces: { command: "show interface all", parse: parsePanosInterfaces },
    neighbors: [{ command: "show lldp neighbors all", parse: parsePanosLldp }],
    arp: "show arp all",
    ospf: null,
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
    neighbors: [{ command: "/ip neighbor print detail", parse: parseRouterOsNeighbors }],
    arp: "/ip arp print terse",
    ospf: { command: "/routing ospf neighbor print", parse: parseRouterOsOspf },
    bgp: { command: "/routing bgp session print", parse: parseRouterOsBgpSessions },
    ospfv3: null,
    bgpv6: null,
    bundles: null,
    vrfs: null,
    vlans: null,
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

/** The commands for a full poll over SSH, after the version command picked the profile. */
export function pollCommands(profile: SshProfile, options: { arp: boolean }): string[] {
  const commands = [
    ...profile.identity.slice(1),
    ...(profile.interfaces ? [profile.interfaces.command] : []),
    ...neighborCommands(profile),
    ...(options.arp && profile.arp ? [profile.arp] : []),
    ...[profile.ospf, profile.bgp, profile.ospfv3, profile.bgpv6].flatMap((item) => (item ? [item.command] : [])),
    ...(profile.bundles ? [profile.bundles.command] : []),
    ...(profile.vrfs ? [profile.vrfs.command] : []),
    ...(profile.vlans ? profile.vlans.commands : []),
  ];
  return [...new Set(commands)];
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

/** An interface by name. Junos keeps unit 0's address on the physical port, so ge-0/0/1.0 is also ge-0/0/1. */
function findInterface(interfaces: InterfaceSnapshot[], name: string): InterfaceSnapshot | undefined {
  const find = (wanted: string) => interfaces.find((own) => canonicalInterface(own.name) === canonicalInterface(wanted));
  return find(name) ?? (name.endsWith(".0") ? find(name.slice(0, -2)) : undefined);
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
  if (profile.bundles) applyBundleMembers(interfaces, profile.bundles.parse(outputs[profile.bundles.command] ?? ""));
  if (profile.vrfs) applyVrfMembers(interfaces, profile.vrfs.parse(outputs[profile.vrfs.command] ?? ""));
  const vlanReading = profile.vlans ? profile.vlans.parse(profile.vlans.commands.map((command) => outputs[command] ?? "")) : { vlans: [], ports: [] };
  applyPortVlans(interfaces, vlanReading.ports);
  const routingPeers = placePeers(
    interfaces,
    [profile.ospf, profile.bgp, profile.ospfv3, profile.bgpv6].flatMap((item) => (item ? item.parse(outputs[item.command] ?? "") : [])),
  );
  const descr = versionText
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(" ");
  return {
    facts,
    snapshot: {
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
      neighbors: parseNeighbors(profile, outputs),
      routingPeers,
      arp: profile.arp ? parseArp(outputs[profile.arp] ?? "") : [],
      vlans: vlanReading.vlans,
    },
  };
}
