import { isIP } from "node:net";
import { canonicalInterface } from "../devices/links.js";
import type { AccessPointSnapshot } from "./accessPoints.js";
import { lines, MAC_TOKEN } from "./cli.js";
import { routerOsItems } from "./cliPlatforms.js";
import type { ArpEntry, FdbEntry, InterfaceSnapshot, NeighborSnapshot } from "./collect.js";
import { canonicalIp, isLocalOnly, normalizeMac } from "./ip.js";
import { peerLinkNeighbor, type RedundancySnapshot } from "./redundancy.js";
import { isVlanId, type VlanSnapshot } from "./vlans.js";

/**
 * Parsers for what NerdPoll reads over SSH of the hosts and access points
 * behind a device (#302): the MAC address table, the IPv6 neighbor table, and
 * a wireless controller's access points. And Arista's MLAG pair (#301), which
 * no public MIB has. A line they do not recognize is skipped, never guessed.
 */

/** A row of a MAC address table. Junos names the VLAN; the others number it (0 when the row has none). */
export type MacRow = { mac: string; interface: string; vlan: number; vlanName?: string };

/** A port as a MAC address table prints it: Gi1/0/5, Eth1/5, Et5, GE0/0/5, BAGG1. */
const PORT = /^[A-Za-z][\w\-./:]*\d$/;

/** Whether a device refused a command: a short answer that is an error, or nothing at all. */
export function refused(text: string): boolean {
  const clean = text.trim();
  return clean === "" || (clean.length < 600 && /^\s*(?:%|\^|error\b|syntax error|invalid|unknown (?:command|action)|unrecognized|bad command|command (?:fail|parse|not)|too many parameters|incomplete command|wrong parameter|expected )/im.test(clean));
}

/**
 * The MAC addresses a switch learned. Cisco IOS and NX-OS and Arista EOS
 * `show mac address-table` print the VLAN before the MAC address; Huawei VRP
 * and Comware `display mac-address` after it, VRP as "10/-/-". A row counts
 * only when it says dynamic or learned: static ones are the switch's own.
 */
export function parseMacTable(text: string): MacRow[] {
  const out: MacRow[] = [];
  for (const line of lines(text)) {
    const tokens = line.trim().split(/\s+/);
    const at = tokens.findIndex((token) => MAC_TOKEN.test(token));
    if (at < 0) continue;
    const rest = tokens.slice(at + 1);
    if (!rest.some((token) => /^(?:dynamic|learned|learnt)$/i.test(token))) continue;
    const port = rest.find((token) => PORT.test(token));
    if (!port) continue;
    const vlan = Number(/^\d{1,4}$/.exec(tokens[at - 1] ?? "")?.[0] ?? /^(\d{1,4})(?:\/.*)?$/.exec(rest[0] ?? "")?.[1] ?? 0);
    out.push({ mac: normalizeMac(tokens[at]!), interface: port, vlan: isVlanId(vlan) ? vlan : 0 });
  }
  return out;
}

/**
 * Junos `show ethernet-switching table`: the VLAN's name, the MAC address,
 * its flags (D for learned) or the word Learn on older EX switches, and the
 * logical interface.
 */
export function parseJunosMacTable(text: string): MacRow[] {
  const out: MacRow[] = [];
  for (const line of lines(text)) {
    const tokens = line.trim().split(/\s+/);
    const at = tokens.findIndex((token) => MAC_TOKEN.test(token));
    if (at < 1) continue;
    const kind = tokens[at + 1] ?? "";
    if (!/^(?:D(?:,[A-Z]+)*|Learn)$/.test(kind)) continue;
    const port = tokens.slice(at + 2).find((token) => /^[a-z]+(?:-\d+\/\d+\/\d+(?::\d+)?|\d+)\.\d+$/.test(token));
    if (port) out.push({ mac: normalizeMac(tokens[at]!), interface: port, vlan: 0, vlanName: tokens[at - 1]! });
  }
  return out;
}

/** RouterOS `/interface bridge host print terse`: mac-address=, on-interface= (interface= before 6.41), and vid=. L marks the router's own. */
export function parseRouterOsHosts(text: string): MacRow[] {
  return routerOsItems(text).flatMap(({ flags, fields }) => {
    const mac = normalizeMac(fields["mac-address"] ?? "");
    const port = fields["on-interface"] ?? fields["interface"] ?? "";
    if (!mac || !port || !flags.includes("D") || /[LXI]/.test(flags)) return [];
    const vlan = Number(fields["vid"] ?? 0);
    return [{ mac, interface: port, vlan: isVlanId(vlan) ? vlan : 0 }];
  });
}

/** An interface by the name a table prints. Junos's unit 0 is the port itself. */
export function interfaceNamed(interfaces: InterfaceSnapshot[], name: string): InterfaceSnapshot | undefined {
  const find = (wanted: string) => interfaces.find((own) => canonicalInterface(own.name) === canonicalInterface(wanted));
  return find(name) ?? (name.endsWith(".0") ? find(name.slice(0, -2)) : undefined);
}

/** Interfaces a host is never on: a VLAN's own, a tunnel's, and the like. */
const NOT_A_PORT = /^(?:vlan|vxlan|vx\d|nve|loopback|lo\d|cpu|mgmt|management|tunnel|sup-)/i;

/** The rows as the neutral model has them: the device's own interface names and VLAN numbers. A port the device does not list is left out. */
export function forwardingEntries(rows: MacRow[], interfaces: InterfaceSnapshot[], vlans: VlanSnapshot[]): FdbEntry[] {
  const names = new Map<string, string>();
  const ids = new Map(vlans.map((vlan) => [vlan.name, vlan.id]));
  return rows.flatMap((row) => {
    let name = names.get(row.interface);
    if (name === undefined) names.set(row.interface, (name = NOT_A_PORT.test(row.interface) ? "" : (interfaceNamed(interfaces, row.interface)?.name ?? "")));
    return name ? [{ mac: row.mac, interface: name, vlan: row.vlanName !== undefined ? (ids.get(row.vlanName) ?? 0) : row.vlan }] : [];
  });
}

/**
 * Any IPv6 neighbor table: each entry has an IPv6 and a MAC address, on one
 * line in any column order or as key=value, or on lines of their own: a long
 * address wraps on Cisco, and Huawei VRP prints a block for each. An entry
 * with no MAC address yet is left out, and so are link-local addresses.
 */
export function parseIpv6Neighbors(text: string): ArpEntry[] {
  const out: ArpEntry[] = [];
  let address = "";
  let last: ArpEntry | null = null;
  for (const line of lines(text)) {
    const named = /^\s*Interface\s*:\s*(\S+)/i.exec(line);
    if (named && last) {
      last.interface ||= named[1]!;
      continue;
    }
    if (!line.trim()) {
      address = "";
      last = null;
      continue;
    }
    const tokens = line
      .trim()
      .split(/[\s,]+/)
      .map((token) => token.replace(/^[a-z][\w-]*=/, "").replace(/^"|"$/g, ""));
    const own = tokens.find((token) => isIP(token) === 6);
    if (own) address = canonicalIp(own);
    const mac = tokens.find((token) => MAC_TOKEN.test(token));
    if (!mac || !address) continue;
    last = null;
    if (!isLocalOnly(address) && !/^ff/i.test(address)) {
      const port = tokens.toReversed().find((token) => token !== mac && token !== own && /^[A-Za-z]/.test(token) && /\d/.test(token) && !/^icmpv6$/i.test(token));
      last = { ip: address, mac: normalizeMac(mac), interface: port ?? "" };
      out.push(last);
    }
    address = "";
  }
  return out;
}

const MAC = "[0-9a-f]{4}\\.[0-9a-f]{4}\\.[0-9a-f]{4}";
const AP_ROW = new RegExp(`^(\\S.*?)\\s+\\d+\\s+(\\S+)\\s+(${MAC})\\s+(${MAC})\\s+(.*)$`, "i");

/**
 * The access points of a Cisco Catalyst 9800, or a Catalyst switch with the
 * controller in it, from `show ap summary`: AP Name, Slots, AP Model,
 * Ethernet MAC, Radio MAC, Location, Country, IP Address, State. Undefined
 * when the device is no controller. The summary has no serial number.
 */
export function parseApSummary(text: string): AccessPointSnapshot[] | undefined {
  if (!/^\s*Number of APs\s*:/im.test(text)) return undefined;
  const out = new Map<string, AccessPointSnapshot>();
  for (const line of lines(text)) {
    const row = AP_ROW.exec(line);
    if (!row) continue;
    const mac = normalizeMac(row[4]!);
    const tail = /^(.*?)\s*(\S+)\s+(Registered|Not Registered|Registering|\S+)\s*$/i.exec(row[5]!);
    const ip = tail && isIP(tail[2]!) ? canonicalIp(tail[2]!) : "";
    out.set(mac, {
      mac,
      ethernetMac: normalizeMac(row[3]!),
      name: row[1]!,
      model: row[2]!,
      serial: "",
      ip,
      osVersion: "",
      // The location ends at its column's edge: two spaces, or the two-letter country that follows it.
      location: (tail?.[1] ?? "").split(/\s{2,}/)[0]!.replace(/\s+[A-Z]{2}$/, "").trim().slice(0, 200),
      status: !tail ? "" : /^registered$/i.test(tail[3]!) ? "up" : "down",
    });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }) || a.mac.localeCompare(b.mac));
}

/**
 * Arista EOS `show mlag detail` and `show mlag interfaces`: the domain, the
 * peer link and address, which switch is the primary, and the port-channels
 * both share. Null when the device refused the command; empty when it runs no MLAG.
 */
export function parseEosMlag([detail = "", shared = ""]: string[], interfaces: InterfaceSnapshot[], neighbors: NeighborSnapshot[]): RedundancySnapshot[] | null {
  if (refused(detail)) return null;
  const value = (name: string) => new RegExp(`^\\s*${name}\\s*:[ \\t]*(\\S.*?)?[ \\t]*$`, "im").exec(detail.replace(/\r/g, ""))?.[1] ?? "";
  const domain = value("domain-id");
  const named = value("peer-link");
  if (!domain && !named) return [];
  // "state" is Active, Inactive, or Disabled; "State" in the detailed status is the switch's part in the pair.
  const parts = [...detail.replace(/\r/g, "").matchAll(/^\s*(Peer State|State)\s*:[ \t]*(primary|secondary)[ \t]*$/gim)];
  const word = (label: string) => {
    const found = parts.find((part) => part[1]!.toLowerCase() === label)?.[2] ?? "";
    return found && found[0]!.toUpperCase() + found.slice(1).toLowerCase();
  };
  const peerLink = named ? (interfaceNamed(interfaces, named)?.name ?? named) : "";
  const address = isIP(value("peer-address")) ? canonicalIp(value("peer-address")) : "";
  const name = peerLinkNeighbor(interfaces, neighbors, peerLink);
  const ports = lines(shared).flatMap((line) => {
    const port = /^\s*\d+\s.*?\s((?:Po|Port-Channel)\d+)\s+(?:(?:Po|Port-Channel)\d+|-)\s+\S+/i.exec(line)?.[1];
    return port ? [interfaceNamed(interfaces, port)?.name ?? port] : [];
  });
  return [
    {
      kind: "mlag",
      interface: peerLink,
      group: null,
      addresses: [],
      role: "",
      state: word("state") || (/^disabled$|^inactive$/i.test(value("state")) ? "Inactive" : ""),
      priority: null,
      unit: "",
      mode: domain ? `domain ${domain.slice(0, 64)}` : "",
      peers: name || address ? [{ name, serial: "", address: address === "0.0.0.0" ? "" : address, state: word("peer state") }] : [],
      ports: [...new Set(ports)],
    },
  ];
}
