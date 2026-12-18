import { parseArp, parseBgpSummary, parseDisplayIpBrief, parseJunosTerse, parseOspfNeighbors, parseShowInterfaces, parseVersion, type VersionFacts } from "./cli.js";
import { interfaceFacing, type DeviceSnapshot, type InterfaceSnapshot, type NeighborSnapshot } from "./collect.js";
import { parseCdpDetail, parseDisplayLldp, parseJunosLldp, parseLldpDetail } from "./neighborText.js";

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
};

export const VERSION_COMMANDS = { show: "show version", display: "display version" } as const;

const CDP_DETAIL = { command: "show cdp neighbors detail", parse: parseCdpDetail };
const LLDP_DETAIL = { command: "show lldp neighbors detail", parse: parseLldpDetail };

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
  },
  nxos: {
    id: "nxos",
    label: "Cisco NX-OS",
    identity: [VERSION_COMMANDS.show],
    interfaces: { command: "show interface", parse: parseShowInterfaces },
    neighbors: [CDP_DETAIL, LLDP_DETAIL],
    arp: "show ip arp",
    ospf: "show ip ospf neighbors",
    bgp: "show ip bgp summary",
  },
  eos: {
    id: "eos",
    label: "Arista EOS",
    identity: [VERSION_COMMANDS.show, "show hostname"],
    interfaces: { command: "show interfaces", parse: parseShowInterfaces },
    neighbors: [LLDP_DETAIL],
    arp: "show ip arp",
    ospf: "show ip ospf neighbor",
    bgp: "show ip bgp summary",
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
  ];
  return [...new Set(commands)];
}

/** Build a device snapshot from SSH output alone. sysObjectId stays empty: there is none without SNMP. */
export function snapshotFromSsh(ip: string, profile: SshProfile, versionText: string, outputs: Record<string, string>): { snapshot: DeviceSnapshot; facts: VersionFacts } {
  const facts = parseVersion([versionText, ...profile.identity.slice(1).map((command) => outputs[command] ?? "")].join("\n"));
  const interfaces = profile.interfaces ? profile.interfaces.parse(outputs[profile.interfaces.command] ?? "") : [];
  const routingPeers = [
    ...(profile.ospf ? parseOspfNeighbors(outputs[profile.ospf] ?? "") : []),
    ...(profile.bgp ? parseBgpSummary(outputs[profile.bgp] ?? "") : []),
  ].map((peer) => ({ ...peer, localInterface: peer.localInterface || (interfaceFacing(interfaces, peer.remoteAddress)?.name ?? "") }));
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
    },
  };
}
