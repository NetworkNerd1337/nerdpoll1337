import { canonicalInterface } from "../devices/links.js";
import {
  parseArp,
  parseBgpSummary,
  parseDisplayIpBrief,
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
import { interfaceFacing, type DeviceSnapshot, type InterfaceSnapshot, type NeighborSnapshot, type RoutingPeerSnapshot } from "./collect.js";
import { parseCdpDetail, parseDisplayLldp, parseJunosLldp, parseLldpDetail } from "./neighborText.js";
import { parseCiscoStyleVlans, parseDisplayVlan, parseJunosVlans } from "./vlanText.js";
import type { PortVlans, VlanReading } from "./vlans.js";

/**
 * Command sets per network operating system. NerdPoll picks one from the
 * platform SNMP identified, or, for a device that answers only SSH, from its
 * version output. Every command is read-only (show or display).
 */

export type SshProfile = {
  id: "ios" | "nxos" | "eos" | "junos" | "vrp" | "comware" | "generic";
  label: string;
  /** Commands that print the version, host name, model, and serial number. */
  identity: string[];
  interfaces: { command: string; parse: (text: string) => InterfaceSnapshot[] } | null;
  neighbors: { command: string; parse: (text: string) => NeighborSnapshot[] }[];
  arp: string | null;
  ospf: string | null;
  bgp: string | null;
  /** OSPFv3 neighbors, and the IPv6 BGP summary where the IPv4 one does not list IPv6 sessions. */
  ospfv3: string | null;
  bgpv6: string | null;
  /** The command that lists port-channel (LAG) members. */
  bundles: { command: string; parse: (text: string) => BundleMember[] } | null;
  /** The command that lists the interfaces in each VRF. */
  vrfs: { command: string; parse: (text: string) => VrfMember[] } | null;
  /** The commands that list VLANs and each switch port's VLANs, and how to read their outputs together. */
  vlans: { commands: string[]; parse: (outputs: string[]) => VlanReading } | null;
};

export const VERSION_COMMANDS = { show: "show version", display: "display version" } as const;

const CDP_DETAIL = { command: "show cdp neighbors detail", parse: parseCdpDetail };
const LLDP_DETAIL = { command: "show lldp neighbors detail", parse: parseLldpDetail };
const ciscoVlans = (trunk: string) => ({ commands: ["show vlan brief", trunk], parse: ([brief, trunks]: string[]) => parseCiscoStyleVlans(brief ?? "", trunks ?? "") });

export const PROFILES: Record<SshProfile["id"], SshProfile> = {
  ios: {
    id: "ios",
    label: "Cisco IOS and IOS-XE",
    identity: [VERSION_COMMANDS.show],
    interfaces: { command: "show interfaces", parse: parseShowInterfaces },
    neighbors: [CDP_DETAIL, LLDP_DETAIL],
    arp: "show ip arp",
    ospf: "show ip ospf neighbor",
    bgp: "show ip bgp summary",
    ospfv3: "show ipv6 ospf neighbor",
    bgpv6: "show bgp ipv6 unicast summary",
    bundles: { command: "show etherchannel summary", parse: parseEtherchannelSummary },
    vrfs: { command: "show ip vrf interfaces", parse: parseIosVrfInterfaces },
    vlans: ciscoVlans("show interfaces trunk"),
  },
  nxos: {
    id: "nxos",
    label: "Cisco NX-OS",
    identity: [VERSION_COMMANDS.show],
    interfaces: { command: "show interface", parse: parseShowInterfaces },
    neighbors: [CDP_DETAIL, LLDP_DETAIL],
    arp: "show ip arp",
    ospf: "show ip ospf neighbors",
    bgp: "show ip bgp summary vrf all",
    ospfv3: "show ospfv3 neighbors vrf all",
    bgpv6: "show bgp ipv6 unicast summary vrf all",
    bundles: { command: "show port-channel summary", parse: parseEtherchannelSummary },
    vrfs: { command: "show vrf interface", parse: parseNxosVrfInterface },
    vlans: ciscoVlans("show interface trunk"),
  },
  eos: {
    id: "eos",
    label: "Arista EOS",
    identity: [VERSION_COMMANDS.show, "show hostname"],
    interfaces: { command: "show interfaces", parse: parseShowInterfaces },
    neighbors: [LLDP_DETAIL],
    arp: "show ip arp",
    ospf: "show ip ospf neighbor",
    bgp: "show ip bgp summary vrf all",
    ospfv3: "show ipv6 ospf neighbor",
    bgpv6: "show ipv6 bgp summary vrf all",
    bundles: { command: "show port-channel", parse: parseEosPortChannel },
    vrfs: { command: "show vrf", parse: parseVrfTable },
    vlans: ciscoVlans("show interfaces trunk"),
  },
  junos: {
    id: "junos",
    label: "Juniper Junos",
    identity: [VERSION_COMMANDS.show, "show chassis hardware"],
    interfaces: { command: "show interfaces terse", parse: parseJunosTerse },
    neighbors: [{ command: "show lldp neighbors", parse: parseJunosLldp }],
    arp: "show arp no-resolve",
    ospf: "show ospf neighbor",
    bgp: "show bgp summary",
    ospfv3: "show ospf3 neighbor",
    bgpv6: null,
    bundles: { command: "show lacp interfaces", parse: parseJunosLacp },
    vrfs: { command: "show route instance detail", parse: parseJunosInstances },
    vlans: { commands: ["show vlans extensive"], parse: ([text]: string[]) => parseJunosVlans(text ?? "") },
  },
  vrp: {
    id: "vrp",
    label: "Huawei VRP",
    identity: [VERSION_COMMANDS.display, "display current-configuration | include sysname"],
    interfaces: { command: "display ip interface brief", parse: parseDisplayIpBrief },
    neighbors: [{ command: "display lldp neighbor", parse: parseDisplayLldp }],
    arp: "display arp",
    ospf: null,
    bgp: null,
    ospfv3: null,
    bgpv6: null,
    bundles: { command: "display eth-trunk", parse: parseEthTrunk },
    vrfs: { command: "display ip vpn-instance verbose", parse: parseVpnInstance },
    vlans: { commands: ["display vlan"], parse: ([text]: string[]) => parseDisplayVlan(text ?? "") },
  },
  comware: {
    id: "comware",
    label: "H3C and HPE Comware",
    identity: [VERSION_COMMANDS.display, "display current-configuration | include sysname"],
    interfaces: { command: "display ip interface brief", parse: parseDisplayIpBrief },
    neighbors: [{ command: "display lldp neighbor-information verbose", parse: parseDisplayLldp }],
    arp: "display arp",
    ospf: null,
    bgp: null,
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
    ...(profile.ospf ? [profile.ospf] : []),
    ...(profile.bgp ? [profile.bgp] : []),
    ...(profile.ospfv3 ? [profile.ospfv3] : []),
    ...(profile.bgpv6 ? [profile.bgpv6] : []),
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
  const routingPeers = placePeers(interfaces, [
    ...(profile.ospf ? parseOspfNeighbors(outputs[profile.ospf] ?? "") : []),
    ...(profile.bgp ? parseBgpSummary(outputs[profile.bgp] ?? "") : []),
    ...(profile.ospfv3 ? parseOspfv3Neighbors(outputs[profile.ospfv3] ?? "") : []),
    ...(profile.bgpv6 ? parseBgpSummary(outputs[profile.bgpv6] ?? "") : []),
  ]);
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
