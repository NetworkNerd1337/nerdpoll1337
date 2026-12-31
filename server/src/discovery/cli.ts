import { isIP } from "node:net";
import { vrfName, type ArpEntry, type InterfaceSnapshot, type RoutingPeerSnapshot } from "./collect.js";
import { canonicalIp, isLocalOnly, normalizeMac } from "./ip.js";

/**
 * Parsers for the CLI output NerdPoll reads over SSH when a device answers
 * SSH but not SNMP, or to add routing neighbors. Each parser keeps what it
 * recognizes and ignores the rest, so extra columns or lines in a newer
 * release do not break it. Parsers never throw on odd input.
 */

export const MAC_TOKEN = /^(?:[0-9a-f]{4}[.-][0-9a-f]{4}[.-][0-9a-f]{4}|(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2})$/i;

export function lines(text: string): string[] {
  return text.replace(/\r/g, "").split("\n");
}

export function blankInterface(ifIndex: number, name: string): InterfaceSnapshot {
  return { ifIndex, name, descr: name, alias: "", type: null, mtu: null, speedMbps: null, mac: "", adminStatus: "", operStatus: "", ipv4: [], ipv6: [] };
}

export function addAddress(item: InterfaceSnapshot, text: string): void {
  const match = /^([0-9a-fA-F:.]+)(?:\/(\d{1,3}))?$/.exec(text.trim());
  if (!match) return;
  const family = isIP(match[1]!);
  if (family === 0) return;
  const address = family === 6 ? canonicalIp(match[1]!) : match[1]!;
  if (isLocalOnly(address)) return;
  const prefix = match[2] ? Number(match[2]) : family === 4 ? 32 : 128;
  const list = family === 4 ? item.ipv4 : item.ipv6;
  if (!list.some((own) => own.address === address)) list.push({ address, prefix });
}

/**
 * Cisco IOS, IOS-XE, and Arista EOS `show interfaces`; Cisco NX-OS `show interface`.
 * A block starts at an unindented "<name> is <status>" line.
 */
export function parseShowInterfaces(text: string): InterfaceSnapshot[] {
  const out: InterfaceSnapshot[] = [];
  let current: InterfaceSnapshot | null = null;
  for (const line of lines(text)) {
    const head = /^(\S+) is (administratively down|up|down|deleted)(?:,\s*line protocol is (\w+))?/i.exec(line);
    if (head) {
      current = blankInterface(out.length + 1, head[1]!);
      const status = head[2]!.toLowerCase();
      current.adminStatus = status === "administratively down" ? "down" : "up";
      current.operStatus = (head[3] ?? (status === "administratively down" ? "down" : status)).toLowerCase() === "up" ? "up" : "down";
      out.push(current);
      continue;
    }
    if (!current) continue;
    const admin = /^\s*admin state is (up|down)/i.exec(line);
    if (admin) current.adminStatus = admin[1]!.toLowerCase();
    const mac = /address(?: is|:)\s*([0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}|(?:[0-9a-f]{2}:){5}[0-9a-f]{2})/i.exec(line);
    if (mac && !current.mac) current.mac = normalizeMac(mac[1]!);
    const description = /^\s*Description:\s*(.+)$/.exec(line);
    if (description) current.alias = description[1]!.trim();
    const v4 = /Internet [Aa]ddress is ([\d.]+\/\d+)/.exec(line);
    if (v4) addAddress(current, v4[1]!);
    const mtu = /MTU (\d+) bytes/.exec(line);
    if (mtu) current.mtu = Number(mtu[1]);
    const bw = /BW (\d+) Kbit/.exec(line);
    if (bw) current.speedMbps = Math.round(Number(bw[1]) / 1000);
  }
  return out;
}

/** Junos `show interfaces terse`. Addresses on unit 0 are kept on the physical port, which LLDP names. */
export function parseJunosTerse(text: string): InterfaceSnapshot[] {
  const byName = new Map<string, InterfaceSnapshot>();
  let last: InterfaceSnapshot | null = null;
  for (const line of lines(text)) {
    if (!line.trim() || /^Interface\s+Admin/i.test(line)) continue;
    const tokens = line.trim().split(/\s+/);
    if (/^\s/.test(line)) {
      // A continuation line: "inet6 2001:db8::1/64" for the interface above.
      const address = tokens.find((token) => isIP(token.split("/")[0]!) !== 0);
      if (last && address) addAddress(last, address);
      continue;
    }
    const [name = "", admin = "", link = ""] = tokens;
    if (!/^(up|down)$/i.test(admin)) continue;
    const unit = /^(.+)\.0$/.exec(name);
    let item = byName.get(unit && byName.has(unit[1]!) ? unit[1]! : name);
    if (!item) {
      item = blankInterface(byName.size + 1, name);
      item.adminStatus = admin.toLowerCase();
      item.operStatus = link.toLowerCase() === "up" ? "up" : "down";
      byName.set(name, item);
    }
    last = item;
    // A LAG member's unit: "xe-0/0/0.0  up  up  aenet  --> ae0.0".
    const arrow = tokens.indexOf("-->");
    if (tokens[3] === "aenet" && arrow > 0 && tokens[arrow + 1]) {
      item.memberOf = tokens[arrow + 1]!.replace(/\.\d+$/, "");
      continue;
    }
    // The Local column; a loopback prints no prefix length.
    const address = tokens.slice(3).find((token) => isIP(token.split("/")[0]!) !== 0);
    if (address) addAddress(item, address);
  }
  return [...byName.values()];
}

/** Comware's words for a link: UP, DOWN, ADM (administratively down), Stby. */
function comwareLink(item: InterfaceSnapshot, word: string): void {
  item.adminStatus = /^(?:ADM|\*down)/i.test(word) ? "down" : "up";
  item.operStatus = /^UP/i.test(word) ? "up" : "down";
}

/** A port of Comware's `display interface brief` bridge-mode table. type is access, trunk, or hybrid. */
export type ComwarePort = { interface: string; type: "A" | "T" | "H"; pvid: number };

/**
 * H3C and HPE Comware `display interface brief`: one table of routed
 * interfaces (Interface, Link, Protocol, Primary IP, Description) and one of
 * switch ports (Interface, Link, Speed, Duplex, Type, PVID, Description).
 * Every port is in one of them, with or without an address.
 */
export function parseComwareBrief(text: string): { interfaces: InterfaceSnapshot[]; ports: ComwarePort[] } {
  const interfaces: InterfaceSnapshot[] = [];
  const ports: ComwarePort[] = [];
  let table: "route" | "bridge" | null = null;
  let description = -1;
  for (const line of lines(text)) {
    if (/^Interface\s+Link\s/i.test(line)) {
      table = /\bPVID\b/i.test(line) ? "bridge" : /\bProtocol\b/i.test(line) ? "route" : null;
      description = line.search(/Description/i);
      continue;
    }
    if (/^Brief information/i.test(line) || !line.trim()) {
      table = null;
      continue;
    }
    if (!table || /^\s/.test(line)) continue;
    const tokens = line.trim().split(/\s+/);
    if (tokens.length < 3 || !/\d$/.test(tokens[0]!) || !/^(?:UP|DOWN|ADM|Stby)/i.test(tokens[1]!)) continue;
    const item = blankInterface(interfaces.length + 1, tokens[0]!);
    comwareLink(item, tokens[1]!);
    if (description > 0) item.alias = line.slice(description).trim();
    if (table === "bridge") {
      const speed = /^(\d+(?:\.\d+)?)([MG])/i.exec(tokens[2]!);
      if (speed) item.speedMbps = Number(speed[1]) * (speed[2]!.toUpperCase() === "G" ? 1000 : 1);
      const type = tokens[4]?.toUpperCase();
      const pvid = Number(tokens[5]);
      if ((type === "A" || type === "T" || type === "H") && Number.isInteger(pvid)) ports.push({ interface: tokens[0]!, type, pvid });
    }
    interfaces.push(item);
  }
  return { interfaces, ports };
}

/** Comware `display link-aggregation verbose`: a block for each aggregate, whose ports are the rows under Local. */
export function parseComwareAggregation(text: string): BundleMember[] {
  const out: BundleMember[] = [];
  let bundle = "";
  for (const line of lines(text)) {
    const head = /^\s*Aggregat(?:e|ion) Interface:\s*(\S+)/i.exec(line);
    if (head) {
      bundle = head[1]!;
      continue;
    }
    // The ports under Remote are the same ones again, with what the far end says of them.
    if (/^\s*Remote\b/i.test(line)) bundle = "";
    const row = /^\s*(\S+?)(?:\([A-Z]+\))?\s+[SUI]\s/.exec(line);
    if (bundle && row && PORT_TOKEN.test(row[1]!)) out.push({ bundle, member: row[1]! });
  }
  return uniqueMembers(out);
}

/**
 * Comware 7 `display ip interface brief`, whose VPN instance column follows
 * the address. A release without the column says nothing of VPN instances.
 */
export function parseComwareVpnColumn(text: string): VrfMember[] {
  const out: VrfMember[] = [];
  let column = false;
  for (const line of lines(text)) {
    if (/^Interface\s/i.test(line)) {
      column = /\bVPN instance\b/i.test(line);
      continue;
    }
    const tokens = line.trim().split(/\s+/);
    if (!column || /^\s/.test(line) || tokens.length < 5 || !/^\*?(?:up|down)/i.test(tokens[1]!)) continue;
    const vrf = vrfName(tokens[4]!);
    if (!/^-+$/.test(tokens[4]!) && vrf) out.push({ vrf, interface: tokens[0]! });
  }
  return vrfMembers(out);
}

/**
 * Huawei VRP and H3C Comware `display ip interface brief`: a name, an address
 * (with /prefix on VRP), and Physical and Protocol states.
 */
export function parseDisplayIpBrief(text: string): InterfaceSnapshot[] {
  const out: InterfaceSnapshot[] = [];
  for (const line of lines(text)) {
    const tokens = line.trim().split(/\s+/);
    if (tokens.length < 3 || /^Interface$/i.test(tokens[0]!)) continue;
    const address = tokens.find((token) => isIP(token.split("/")[0]!) === 4);
    const states = tokens.filter((token) => /^\*?(up|down)(\(s\))?$/i.test(token)).map((token) => (/up/i.test(token) ? "up" : "down"));
    if (!address || states.length === 0) continue;
    const item = blankInterface(out.length + 1, tokens[0]!);
    item.adminStatus = /\*down/i.test(line) ? "down" : "up";
    item.operStatus = states[states.length > 1 ? 1 : 0]!;
    addAddress(item, address);
    out.push(item);
  }
  return out;
}

/** One port in a bundle, as a bundle command prints them. */
export type BundleMember = { bundle: string; member: string };

const PORT_TOKEN = /^[A-Za-z][A-Za-z-]*\d[\w/.:-]*$/;

export function uniqueMembers(list: BundleMember[]): BundleMember[] {
  const seen = new Set<string>();
  return list.filter((item) => {
    const key = `${item.bundle.toLowerCase()}|${item.member.toLowerCase()}`;
    if (seen.has(key) || item.bundle.toLowerCase() === item.member.toLowerCase()) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Cisco IOS `show etherchannel summary` and NX-OS `show port-channel summary`:
 * below the dashed rule, a group line names the bundle and its ports, each
 * with a flag in parentheses ("1  Po1(SU)  LACP  Gi1/0/1(P)  Gi1/0/2(P)");
 * an indented line continues the ports of the group above.
 */
export function parseEtherchannelSummary(text: string): BundleMember[] {
  const out: BundleMember[] = [];
  let table = false;
  let bundle = "";
  for (const line of lines(text)) {
    if (/^\s*-{10,}/.test(line.replace(/\+/g, "-"))) {
      table = true;
      continue;
    }
    if (!table || !line.trim()) continue;
    const ports = [...line.matchAll(/([A-Za-z][\w/.:-]*\d)\(([A-Za-z]+)\)/g)].map((match) => match[1]!);
    if (/^\s*\d+\s/.test(line)) {
      bundle = ports.shift() ?? "";
    } else if (!/^\s/.test(line)) {
      bundle = "";
    }
    if (!bundle) continue;
    for (const member of ports) out.push({ bundle, member });
  }
  return uniqueMembers(out);
}

/**
 * Arista EOS `show port-channel`: "Port Channel Port-Channel10:" starts a
 * bundle; "Active Ports:" lists ports on the same line, and the inactive-ports
 * table lists one per line.
 */
export function parseEosPortChannel(text: string): BundleMember[] {
  const out: BundleMember[] = [];
  let bundle = "";
  for (const line of lines(text)) {
    const head = /^Port Channel (\S+?):?\s*$/i.exec(line.trim());
    if (head) {
      bundle = head[1]!;
      continue;
    }
    if (!bundle) continue;
    const active = /^\s*Active Ports:\s*(.*)$/i.exec(line);
    const tokens = (active ? active[1]! : line).trim().split(/\s+/);
    const ports = active ? tokens.filter((token) => PORT_TOKEN.test(token)) : PORT_TOKEN.test(tokens[0] ?? "") && /^(Ethernet|Et)\d/i.test(tokens[0]!) ? [tokens[0]!] : [];
    for (const member of ports) out.push({ bundle, member });
  }
  return uniqueMembers(out);
}

/** Junos `show lacp interfaces`: "Aggregated interface: ae0", then rows that start with a member port. */
export function parseJunosLacp(text: string): BundleMember[] {
  const out: BundleMember[] = [];
  let bundle = "";
  for (const line of lines(text)) {
    const head = /^\s*Aggregated interface:\s*(\S+)/i.exec(line);
    if (head) {
      bundle = head[1]!;
      continue;
    }
    const port = /^\s+([a-z]{2,3}-\d+\/\d+\/\d+(?::\d+)?)\s/.exec(line);
    if (bundle && port) out.push({ bundle, member: port[1]! });
  }
  return uniqueMembers(out);
}

/**
 * Huawei VRP `display eth-trunk`: "Eth-Trunk1's state information is:", then
 * port rows under a "PortName" or "ActorPortName" header. A LACP trunk prints
 * its ports twice, for the actor and the partner.
 */
export function parseEthTrunk(text: string): BundleMember[] {
  const out: BundleMember[] = [];
  let bundle = "";
  let rows = false;
  for (const line of lines(text)) {
    const head = /^\s*(Eth-Trunk\d+)'s state information/i.exec(line);
    if (head) {
      bundle = head[1]!;
      rows = false;
      continue;
    }
    if (/^\s*(Actor)?PortName\b/i.test(line)) {
      rows = true;
      continue;
    }
    const token = line.trim().split(/\s+/)[0] ?? "";
    if (!token || /^Partner/i.test(token)) {
      rows = /^Partner/i.test(token) ? false : rows;
      continue;
    }
    if (bundle && rows && PORT_TOKEN.test(token) && /\d\/\d/.test(token)) out.push({ bundle, member: token });
  }
  return uniqueMembers(out);
}

/** An interface in a VRF. vrf is "" for the default table. */
export type VrfMember = { vrf: string; interface: string };

export function vrfMembers(list: VrfMember[]): VrfMember[] {
  const seen = new Set<string>();
  return list.filter((entry) => {
    if (!entry.interface || seen.has(entry.interface)) return false;
    seen.add(entry.interface);
    return true;
  });
}

/** Interface names from a comma or space separated list. */
function portList(text: string): string[] {
  return text
    .split(/[,\s]+/)
    .map((token) => token.trim())
    .filter((token) => PORT_TOKEN.test(token));
}

/**
 * Cisco IOS and IOS-XE `show ip vrf interfaces`: Interface, IP-Address, VRF,
 * Protocol. Only interfaces in a VRF are listed.
 */
export function parseIosVrfInterfaces(text: string): VrfMember[] {
  const out: VrfMember[] = [];
  for (const line of lines(text)) {
    const tokens = line.trim().split(/\s+/);
    if (tokens.length < 3 || !PORT_TOKEN.test(tokens[0]!) || /^Interface$/i.test(tokens[0]!)) continue;
    // The address column reads "unassigned" when the interface has none.
    if (isIP(tokens[1]!) === 0 && !/^unassigned$/i.test(tokens[1]!)) continue;
    out.push({ vrf: vrfName(tokens[2]!), interface: tokens[0]! });
  }
  return vrfMembers(out);
}

/** Cisco NX-OS `show vrf interface`: Interface, VRF-Name, VRF-ID, Site-of-Origin. */
export function parseNxosVrfInterface(text: string): VrfMember[] {
  const out: VrfMember[] = [];
  for (const line of lines(text)) {
    const tokens = line.trim().split(/\s+/);
    if (tokens.length < 3 || !PORT_TOKEN.test(tokens[0]!) || !/^\d+$/.test(tokens[2]!)) continue;
    out.push({ vrf: vrfName(tokens[1]!), interface: tokens[0]! });
  }
  return vrfMembers(out);
}

/**
 * Arista EOS `show vrf`, and any table with the VRF name first and an
 * Interfaces column last. A row names the VRF; a line with nothing before the
 * Interfaces column continues the row above.
 */
export function parseVrfTable(text: string): VrfMember[] {
  const out: VrfMember[] = [];
  let column = -1;
  /** Where the header's second column starts: a VRF name sits before it. */
  let nameEnd = -1;
  let current: string | null = null;
  for (const line of lines(text)) {
    const header = /\bInterfaces\b/.exec(line);
    if (header && /\bVRF\b|\bName\b/i.test(line)) {
      column = header.index;
      nameEnd = /^\s*\S+\s+/.exec(line)?.[0].length ?? column;
      current = null;
      continue;
    }
    if (column < 0 || /^[\s-]*$/.test(line)) continue;
    // A name longer than its column runs on into the next one: take the whole first word.
    if (line.slice(0, nameEnd).trim()) current = vrfName(line.trim().split(/\s+/)[0]!);
    if (current === null) continue;
    for (const name of portList(line.slice(Math.max(0, column - 1)))) out.push({ vrf: current, interface: name });
  }
  return vrfMembers(out);
}

/**
 * Juniper Junos `show route instance detail`: a block per instance, its
 * interfaces listed under "Interfaces:". Junos's own private instances are skipped.
 */
export function parseJunosInstances(text: string): VrfMember[] {
  const out: VrfMember[] = [];
  let instance: string | null = null;
  let listing = false;
  for (const line of lines(text)) {
    const head = /^(\S+):\s*$/.exec(line);
    if (head) {
      instance = head[1]!.startsWith("__") ? null : vrfName(head[1]!);
      listing = false;
      continue;
    }
    if (/^\s{1,3}Interfaces:\s*$/.test(line)) {
      listing = true;
      continue;
    }
    if (/^\s{1,3}\S.*:/.test(line)) {
      listing = false;
      continue;
    }
    const name = line.trim();
    if (listing && instance !== null && PORT_TOKEN.test(name)) out.push({ vrf: instance, interface: name });
  }
  return vrfMembers(out);
}

/** Huawei VRP `display ip vpn-instance verbose`: "VPN-Instance Name and ID : NAME, 1", then "Interfaces : a, b" (continued on the next lines). */
export function parseVpnInstance(text: string): VrfMember[] {
  const out: VrfMember[] = [];
  let instance: string | null = null;
  let listing = false;
  for (const line of lines(text)) {
    const head = /VPN-Instance Name(?: and ID)?\s*:\s*([^,\s]+)/i.exec(line);
    if (head) {
      instance = vrfName(head[1]!);
      listing = false;
      continue;
    }
    const list = /^\s*Interfaces?\s*:\s*(.*)$/i.exec(line);
    if (list && instance !== null) {
      listing = true;
      for (const name of portList(list[1]!)) out.push({ vrf: instance, interface: name });
      continue;
    }
    // A continued list holds interface names only; "Address family ipv4" ends it.
    const tokens = line.split(/[,\s]+/).filter(Boolean);
    if (listing && instance !== null && tokens.length > 0 && tokens.every((token) => PORT_TOKEN.test(token))) {
      for (const name of tokens) out.push({ vrf: instance, interface: name });
      continue;
    }
    listing = false;
  }
  return vrfMembers(out);
}


/** Any ARP table: each line with an IPv4 address and a MAC address is one entry, in whatever column order or key=value form. */
export function parseArp(text: string): ArpEntry[] {
  const out: ArpEntry[] = [];
  for (const line of lines(text)) {
    // RouterOS terse output prints key=value pairs: keep the values.
    const tokens = line
      .trim()
      .split(/[\s,]+/)
      .map((token) => token.replace(/^[a-z][\w.-]*=/, "").replace(/^"|"$/g, ""));
    const ip = tokens.find((token) => isIP(token) === 4);
    const macToken = tokens.find((token) => MAC_TOKEN.test(token));
    if (!ip || !macToken) continue;
    const iface = tokens
      .toReversed()
      .find((token) => token !== ip && token !== macToken && /[A-Za-z]/.test(token) && /\d/.test(token) && !/^\d+:\d+/.test(token) && !/^(ARPA|D-\d+)$/i.test(token));
    out.push({ ip, mac: normalizeMac(macToken), interface: iface ?? "" });
  }
  return out;
}

export const OSPF_STATE = /^(FULL|2WAY|2-WAY|INIT|EXSTART|EXCHANGE|LOADING|DOWN|ATTEMPT)/i;

/**
 * Cisco and Arista `show ip ospf neighbor` (Neighbor ID first, then Address)
 * and Junos `show ospf neighbor` (Address first, then ID).
 */
export function parseOspfNeighbors(text: string): RoutingPeerSnapshot[] {
  const out: RoutingPeerSnapshot[] = [];
  let addressFirst = false;
  for (const line of lines(text)) {
    if (/^\s*Address\s+Interface\s+State/i.test(line)) addressFirst = true;
    const tokens = line.trim().split(/\s+/);
    const ips = tokens.filter((token) => isIP(token) === 4);
    const stateToken = tokens.find((token) => OSPF_STATE.test(token));
    if (ips.length < 2 || !stateToken) continue;
    const [firstIp, secondIp] = ips as [string, string];
    const iface = ospfInterface(tokens);
    const state = stateToken.split("/")[0]!;
    out.push({
      protocol: "ospf",
      source: "ssh",
      localInterface: iface,
      localAddress: "",
      remoteAddress: addressFirst ? firstIp : secondIp,
      remoteId: addressFirst ? secondIp : firstIp,
      remoteAs: null,
      state: ospfStateWord(state),
      up: /^(FULL|2WAY|2-WAY)/i.test(state),
    });
  }
  return out;
}

/** The interface on an OSPF neighbor line: the last token with letters and digits that is not an address or a state. */
function ospfInterface(tokens: string[]): string {
  return tokens.toReversed().find((token) => isIP(token) === 0 && /[A-Za-z]/.test(token) && /\d/.test(token) && !OSPF_STATE.test(token)) ?? "";
}

/** FULL, 2WAY, or Init as OSPF-MIB words: Full, 2-Way, Init. */
export function ospfStateWord(state: string): string {
  return /^2-?WAY$/i.test(state) ? "2-Way" : state[0]!.toUpperCase() + state.slice(1).toLowerCase();
}

/**
 * OSPFv3 neighbors: Cisco IOS and Arista EOS `show ipv6 ospf neighbor`, NX-OS
 * `show ospfv3 neighbors`, and Junos `show ospf3 neighbor`. A neighbor line
 * starts with the neighbor's router ID. Its address is a link-local one that
 * NX-OS and Junos print on the next line and IOS and EOS do not print at all,
 * so the router ID is what the neighbor is known by. The process header gives
 * the device's own router ID (IOS, EOS) and the VRF (NX-OS, EOS).
 */
export function parseOspfv3Neighbors(text: string): RoutingPeerSnapshot[] {
  const out: RoutingPeerSnapshot[] = [];
  let localId = "";
  let vrf = "";
  let last: RoutingPeerSnapshot | null = null;
  for (const line of lines(text)) {
    if (/Process|Routing|Router with/i.test(line) && !/^\s*\d+\.\d+\.\d+\.\d+\s/.test(line)) {
      localId = /with ID \(?(\d+\.\d+\.\d+\.\d+)\)?/i.exec(line)?.[1] ?? localId;
      const named = /\bVRF:?\s+(\S+)/i.exec(line)?.[1];
      if (named) vrf = vrfName(named.replace(/["(),]/g, ""));
      last = null;
      continue;
    }
    const address = /Neighbor[- ]address:?\s+(\S+)/i.exec(line)?.[1];
    if (address && last && isIP(address) !== 0) {
      last.remoteAddress = canonicalIp(address);
      continue;
    }
    const tokens = line.trim().split(/\s+/);
    const stateToken = tokens.find((token) => OSPF_STATE.test(token));
    if (isIP(tokens[0] ?? "") !== 4 || !stateToken) continue;
    const state = stateToken.split("/")[0]!;
    last = {
      protocol: "ospf",
      source: "ssh",
      localInterface: ospfInterface(tokens.slice(1)),
      localAddress: "",
      remoteAddress: "",
      remoteId: tokens[0]!,
      localId,
      remoteAs: null,
      state: ospfStateWord(state),
      up: /^(FULL|2WAY|2-WAY)/i.test(state),
      vrf,
    };
    out.push(last);
  }
  return out;
}

/**
 * Huawei VRP and H3C Comware `display ospf peer`. VRP prints a block per
 * neighbor: an "Area A interface X(Name)'s neighbors" line, then "Router ID: R
 * Address: N" and "State: Full". Comware 7 prints a table instead: Router ID,
 * Address, Pri, Dead-Time, State, Interface. The process header gives the
 * device's own router ID.
 */
export function parseDisplayOspfPeer(text: string): RoutingPeerSnapshot[] {
  const out: RoutingPeerSnapshot[] = [];
  let localId = "";
  let iface = "";
  let last: RoutingPeerSnapshot | null = null;
  const peer = (remoteId: string, remoteAddress: string, localInterface: string, state: string): RoutingPeerSnapshot => ({
    protocol: "ospf",
    source: "ssh",
    localInterface,
    localAddress: "",
    remoteAddress,
    remoteId,
    localId,
    remoteAs: null,
    state: state ? ospfStateWord(state) : "",
    up: /^(FULL|2WAY|2-WAY)/i.test(state),
  });
  for (const line of lines(text)) {
    const header = /Process \d+ with Router ID (\d+\.\d+\.\d+\.\d+)/i.exec(line);
    if (header) {
      localId = header[1]!;
      last = null;
      continue;
    }
    const area = /interface\s+([\d.]+)\(([^)]+)\)'s neighbors/i.exec(line);
    if (area) {
      iface = area[2]!.trim();
      last = null;
      continue;
    }
    const block = /Router ID:\s*(\d+\.\d+\.\d+\.\d+)\s+Address:\s*(\d+\.\d+\.\d+\.\d+)/i.exec(line);
    if (block) {
      last = peer(block[1]!, block[2]!, iface, "");
      out.push(last);
      continue;
    }
    const state = /^\s*State:\s*([\w-]+)/i.exec(line);
    if (state && last && !last.state) {
      last.state = ospfStateWord(state[1]!);
      last.up = /^(FULL|2WAY|2-WAY)/i.test(state[1]!);
      continue;
    }
    // Comware's table row: Router ID first, then Address, a state such as Full/DR, and the interface last.
    const tokens = line.trim().split(/\s+/);
    const stateToken = tokens.find((token) => OSPF_STATE.test(token));
    if (tokens.length >= 4 && isIP(tokens[0]!) === 4 && isIP(tokens[1]!) === 4 && stateToken) {
      out.push(peer(tokens[0]!, tokens[1]!, ospfInterface(tokens.slice(2)), stateToken.split("/")[0]!));
      last = null;
    }
  }
  return out;
}

const BGP_STATE = /^(Established|Establ|Estab|Idle|Active|Connect|OpenSent|OpenConfirm)/i;

/** A BGP AS number, plain or in asdot form ("65000.10" is 65000 * 65536 + 10, as Huawei VRP prints 4-byte numbers). */
export function asNumber(token: string): number | null {
  const plain = /^\d+$/.test(token) ? Number(token) : null;
  if (plain !== null) return plain > 0 && plain <= 4294967295 ? plain : null;
  const dot = /^(\d+)\.(\d+)$/.exec(token);
  if (!dot) return null;
  const high = Number(dot[1]);
  const low = Number(dot[2]);
  return high <= 65535 && low <= 65535 && high * 65536 + low > 0 ? high * 65536 + low : null;
}

/**
 * Cisco IOS, IOS-XE, NX-OS, and Arista EOS `show ip bgp summary` and their IPv6
 * summaries (`show bgp ipv6 unicast summary`, `show ipv6 bgp summary`); Junos `show bgp summary`;
 * FortiOS `get router info bgp summary` (Cisco's layout); Huawei VRP `display bgp peer`
 * and H3C Comware `display bgp peer ipv4` (a version column on VRP, none on Comware, the state last).
 * A peer line starts with the peer's address. Cisco prints a prefix count
 * where Junos and EOS print the state, so a number in the last column means Established.
 */
export function parseBgpSummary(text: string): RoutingPeerSnapshot[] {
  const out: RoutingPeerSnapshot[] = [];
  /** The VRF a "vrf all" header names (NX-OS, EOS), or null where the output has none. */
  let vrf: string | null = null;
  let last: RoutingPeerSnapshot | null = null;
  /** The device's own BGP identifier: "BGP router identifier X, local AS number N" (IOS, NX-OS, FortiOS), "Router identifier X" (EOS), "BGP local router ID : X" (VRP, Comware). */
  let localId = "";
  /** IOS prints a long IPv6 address on a line of its own and the rest of the peer's line under it. */
  let wrapped = "";
  for (const raw of lines(text)) {
    const header = /BGP summary information for VRF ([^\s,]+)/i.exec(raw);
    if (header) {
      vrf = vrfName(header[1]!);
      last = null;
      wrapped = "";
      continue;
    }
    const own = /router identifier (\d+\.\d+\.\d+\.\d+)|local router ID\s*:\s*(\d+\.\d+\.\d+\.\d+)/i.exec(raw);
    if (own) {
      localId = (own[1] ?? own[2])!;
      continue;
    }
    const alone = raw.trim();
    if (alone && !/\s/.test(alone) && isIP(alone) === 6) {
      wrapped = alone;
      continue;
    }
    const line = wrapped && /^\s/.test(raw) ? `${wrapped} ${alone}` : raw;
    wrapped = "";
    // Junos lists each peer's tables under it: "  CUST-A.inet.0: 2/2/2/0" is the instance CUST-A.
    const table = /^\s+(\S+?)\.inet6?\.\d+:/.exec(line);
    if (table && last && !last.vrf) {
      last.vrf = vrfName(table[1]!);
      continue;
    }
    // Comware marks a dynamically created peer with "*" before its address.
    const tokens = line.trim().replace(/^\*\s*/, "").split(/\s+/);
    if (tokens.length < 3 || isIP(tokens[0]!) === 0) continue;
    const ciscoStyle = tokens[1] === "4" && tokens.length >= 9;
    const as = asNumber((ciscoStyle ? tokens[2] : tokens[1])!);
    if (as === null) continue;
    const stateToken = tokens.slice(3).find((token) => BGP_STATE.test(token));
    const lastNumeric = /^\d+$/.test(tokens.at(-1) ?? "");
    let state = stateToken ?? (ciscoStyle && lastNumeric ? "Established" : (tokens.at(-1) ?? ""));
    if (/^Estab/i.test(state)) state = "Established";
    const address = isIP(tokens[0]!) === 6 ? canonicalIp(tokens[0]!) : tokens[0]!;
    last = { protocol: "bgp", source: "ssh", localInterface: "", localAddress: "", remoteAddress: address, remoteId: "", localId, remoteAs: as, state, up: state === "Established", vrf: vrf ?? "" };
    out.push(last);
  }
  return out;
}

/**
 * Cisco IOS and IOS-XE `show ip bgp vpnv4 all neighbors` and `show bgp vpnv6 unicast all neighbors` (#329),
 * whole or cut to the lines read here. These are the sessions IOS's summaries leave out: those inside a VRF
 * ("BGP neighbor is 203.0.113.2,  vrf CUST-A,  remote AS 64500, external link"). One with no VRF is a session of the
 * default table that carries VPN routes. A dynamic neighbor has "*" before its address.
 */
export function parseBgpNeighbors(text: string): RoutingPeerSnapshot[] {
  const out: RoutingPeerSnapshot[] = [];
  let last: RoutingPeerSnapshot | null = null;
  for (const line of lines(text)) {
    const head = /^\s*BGP neighbor is \*?([^\s,]+),(?:\s*vrf ([^\s,]+),)?\s*remote AS ([\d.]+)/i.exec(line);
    if (head || /^\s*BGP neighbor is /i.test(line)) {
      last = null;
      const as = head ? asNumber(head[3]!) : null;
      if (!head || isIP(head[1]!) === 0 || as === null) continue;
      const address = isIP(head[1]!) === 6 ? canonicalIp(head[1]!) : head[1]!;
      last = { protocol: "bgp", source: "ssh", localInterface: "", localAddress: "", remoteAddress: address, remoteId: "", localId: "", remoteAs: as, state: "", up: false, vrf: vrfName(head[2] ?? "") };
      out.push(last);
      continue;
    }
    if (!last) continue;
    const id = /remote router ID (\d+\.\d+\.\d+\.\d+)/i.exec(line);
    // A session that is not up has the router ID 0.0.0.0.
    if (id && id[1] !== "0.0.0.0") last.remoteId = id[1]!;
    const state = /BGP state = (\w+)/i.exec(line);
    if (state) {
      last.state = state[1]!;
      last.up = /^Established$/i.test(state[1]!);
    }
    const local = /^\s*Local host: ([^\s,]+)/i.exec(line);
    if (local && isIP(local[1]!) !== 0) last.localAddress = isIP(local[1]!) === 6 ? canonicalIp(local[1]!) : local[1]!;
  }
  return out;
}

/** What a version command says. role is set where the platform says what the device is (a firewall), else "". */
export type VersionFacts = { platform: string; vendor: string; osVersion: string; hostname: string; model: string; serial: string; role: string };

const PLATFORMS: { pattern: RegExp; platform: string; vendor: string; role?: string }[] = [
  { pattern: /Cisco Nexus|NX-OS/i, platform: "Cisco NX-OS", vendor: "Cisco" },
  { pattern: /Cisco IOS XR|IOS-XR/i, platform: "Cisco IOS-XR", vendor: "Cisco" },
  { pattern: /IOS[ -]XE|IOSXE/i, platform: "Cisco IOS-XE", vendor: "Cisco" },
  { pattern: /Cisco IOS Software|Internetwork Operating System/i, platform: "Cisco IOS", vendor: "Cisco" },
  { pattern: /^Arista |Arista Networks EOS|Software image version/im, platform: "Arista EOS", vendor: "Arista Networks" },
  { pattern: /^Junos:|JUNOS/m, platform: "Junos", vendor: "Juniper Networks" },
  { pattern: /Comware/i, platform: "H3C Comware", vendor: "H3C" },
  { pattern: /Huawei Versatile Routing Platform|VRP \(R\) software/i, platform: "Huawei VRP", vendor: "Huawei" },
  // FortiOS `get system status`: "Version: FortiGate-60F v7.4.3,build2573,240201 (GA.F)".
  { pattern: /^Version:\s*Forti\S+ v\d/m, platform: "FortiOS", vendor: "Fortinet", role: "firewall" },
  // PAN-OS `show system info`: "key: value" lines with sw-version.
  { pattern: /^sw-version:\s*\d/m, platform: "PAN-OS", vendor: "Palo Alto Networks", role: "firewall" },
  // RouterOS `/system resource print`: "platform: MikroTik".
  { pattern: /^\s*platform:\s*MikroTik/im, platform: "MikroTik RouterOS", vendor: "MikroTik", role: "router" },
];

function first(text: string, patterns: RegExp[]): string {
  for (const pattern of patterns) {
    const value = pattern.exec(text)?.[1]?.trim();
    if (value) return value.replace(/,$/, "");
  }
  return "";
}

/** Platform, version, host name, model, and serial number from version output (plus any extra identity output). Empty platform when unknown. */
export function parseVersion(text: string): VersionFacts {
  const clean = text.replace(/\r/g, "");
  const known = PLATFORMS.find((entry) => entry.pattern.test(clean));
  const facts: VersionFacts = { platform: known?.platform ?? "", vendor: known?.vendor ?? "", osVersion: "", hostname: "", model: "", serial: "", role: known?.role ?? "" };
  if (known?.platform === "FortiOS") {
    const version = /^Version:\s*(Forti\S+) v(\d+\.\d+\.\d+)(?:,build(\d+))?/m.exec(clean);
    return {
      ...facts,
      model: version?.[1] ?? "",
      osVersion: version ? `${version[2]}${version[3] ? ` build ${version[3]}` : ""}` : "",
      hostname: first(clean, [/^Hostname:\s*(\S+)/m]),
      serial: first(clean, [/^Serial-Number:\s*(\S+)/m]),
    };
  }
  if (known?.platform === "PAN-OS") {
    const serial = first(clean, [/^serial:\s*(\S+)/m]);
    return {
      ...facts,
      model: first(clean, [/^model:\s*(\S+)/m]),
      osVersion: first(clean, [/^sw-version:\s*(\S+)/m]),
      hostname: first(clean, [/^hostname:\s*(\S+)/m]),
      serial: /^unknown$/i.test(serial) ? "" : serial,
    };
  }
  if (known?.platform === "MikroTik RouterOS") {
    // /system resource print, /system identity print ("name: R1"), and /system routerboard print.
    return {
      ...facts,
      model: first(clean, [/^\s*model:\s*(.+?)\s*$/m, /^\s*board-name:\s*(.+?)\s*$/m]),
      osVersion: first(clean, [/^\s*version:\s*(\S+)/m]),
      hostname: first(clean, [/^\s*name:\s*(.+?)\s*$/m]).replace(/^"|"$/g, ""),
      serial: first(clean, [/^\s*serial-number:\s*(\S+)/m]),
    };
  }
  facts.hostname = first(clean, [/^(\S+) uptime is /m, /^\s*Device name:\s*(\S+)/m, /^Hostname:\s*(\S+)/m, /^FQDN:\s*(\S+)/m, /^\s*sysname\s+(\S+)/m]);
  facts.osVersion = first(clean, [
    /^Junos:\s*(\S+)/m,
    /Software image version:\s*(\S+)/,
    /NXOS:\s*version\s+(\S+)/i,
    /system:\s+version\s+(\S+)/i,
    /Comware Software, Version ([\w.]+)/i,
    /VRP \(R\) software, Version ([\w.]+)/i,
    /Version\s+([\w.()-]+)/,
  ]);
  facts.model = first(clean, [
    /^Model:\s*(\S+)/m,
    /^Arista (\S+)/m,
    /^\s*Model [Nn]umber\s*:\s*(\S+)/m,
    /cisco (Nexus\S*\s\S+|N\dK-\S+) [Cc]hassis/,
    /^[Cc]isco (\S+) \(.+\) processor/m,
    /^(?:HUAWEI|H3C) (?!Comware|Versatile)(\S+)/m,
  ]);
  facts.serial = first(clean, [
    /^\s*System [Ss]erial [Nn]umber\s*:\s*(\S+)/m,
    /^Serial number:\s*(\S+)/m,
    /Processor [Bb]oard ID (\S+)/,
    /^Chassis\s+(?:REV \S+\s+\S+\s+)?([A-Z0-9]{6,})\s/m,
  ]);
  return facts;
}
