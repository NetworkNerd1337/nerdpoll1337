/**
 * Subnets, VLANs, and duplicate addresses in use (#274), without a plan: worked out from what discovery stored, and
 * nothing is asked of a device. Kept until something stored changes (Database.revision).
 *
 * - A subnet is what the interfaces with an address in it say: one for each network, VRF, and prefix. A host route
 *   (/32, /128) and a link-local address make none.
 * - A device's address is in the subnet of its own interface. A host nobody polls is in the smallest subnet of its
 *   network that holds its address, and in none when two VRFs have that subnet: its VRF is not known.
 * - What was not seen in use may still be: a host that was off, or that nothing told NerdPoll about.
 */
import { foundHosts, type FoundHost } from "../ai/unknown.js";
import { vrfKey } from "../consumers/nerdgramPlans.js";
import { CONTROLLER_SQL } from "../controllers/products.js";
import type { Database } from "../db/database.js";
import { intToIpv4, ipFamily, ipv4ToInt, ipv6ToBigInt, isLocalOnly, subnetOf } from "../discovery/ip.js";
import { storedSwitchport } from "../discovery/vlans.js";
import { nameSql } from "./addresses.js";

export type SubnetDevice = { id: number; name: string; interface: string };

export type Subnet = {
  networkId: number;
  networkName: string;
  /** "" is the global table. A cloud network's is the VPC's name. */
  vrf: string;
  cidr: string;
  family: 4 | 6;
  /** Addresses seen in use: those devices have on an interface, and those of hosts. */
  used: number;
  devices: number;
  hosts: number;
  /** How many addresses a host can have, or null for IPv6. */
  usable: number | null;
  /** used of usable in percent, to one decimal; null for IPv6. */
  share: number | null;
  /** The devices with an address here and in another subnet of the VRF: those that can route between them. */
  gateways: SubnetDevice[];
  /** The VLANs of the VLAN interfaces with an address here, and of the ports hosts here are on. */
  vlans: number[];
  /** The smallest other subnet of the same VRF that holds this one, or null. */
  inside: string | null;
};

export type SubnetAddress = {
  address: string;
  /** The devices with this address: more than one is a duplicate. Empty for a host. */
  devices: SubnetDevice[];
  /** For a host nobody polls: what is known of it. */
  host: { mac: string; foundBy: FoundHost["foundBy"]; connectedTo: { deviceId: number; device: string; interface: string; vlan: number | null } | null } | null;
};

export type AddressGap = { from: string; to: string; count: number };

export type VlanUse = {
  networkId: number;
  networkName: string;
  vlan: number;
  /** The names switches give it, the most used first. A name made of the number alone (VLAN0010) is no name. */
  names: { name: string; switches: number }[];
  switches: number;
  /** Ports, as Interfaces lists them for the VLAN: a trunk that names no VLANs carries every one. */
  accessPorts: number;
  trunks: number;
  hosts: number;
  subnets: string[];
};

export type DuplicateAddress = { networkId: number; networkName: string; vrf: string; address: string; devices: SubnetDevice[] };

/** Addresses whose subnet is not known: no interface is in one, or two VRFs have it. */
export type Unplaced = { networkId: number; outside: number; ambiguous: number };

type Built = Subnet & { sites: Set<string>; key: string; addresses: Map<string, SubnetAddress>; search: string };
type BuiltVlan = VlanUse & { sites: Set<string> };
type BuiltDuplicate = DuplicateAddress & { sites: Set<string> };
export type Addressing = { subnets: Built[]; vlans: BuiltVlan[]; duplicates: BuiltDuplicate[]; unplaced: Unplaced[] };

type AddressRow = { network_id: number; network_name: string; device_id: number; device: string; site: string; interface: string; vrf: string; address: string | null; prefix: number | null };

/**
 * The routing domain of an interface: its VRF, or a cloud network's VPC. The sites a controller manages (#305) can use the
 * same addresses, so when its network has several, each is a domain of its own.
 */
const DOMAIN_SQL = `CASE WHEN d.controller_site <> '' AND d.polled_via IN ${CONTROLLER_SQL}
  AND (SELECT COUNT(DISTINCT s.controller_scope) FROM devices s WHERE s.network_id = d.network_id AND s.polled_via = d.polled_via) > 1
  THEN d.controller_site || CASE WHEN i.vrf = '' THEN '' ELSE ' / ' || i.vrf END ELSE i.vrf END`;

const SVI = /^(?:vlan|vlanif|vlan-interface|irb)[\s.]*(\d+)$/i;

/** The VLAN a VLAN interface is of, by its name: `Vlan10`, `irb.10`. */
export function vlanOfInterface(name: string): number | null {
  const id = Number(SVI.exec(name.trim())?.[1]);
  return Number.isInteger(id) && id >= 1 && id <= 4094 ? id : null;
}

/** Whether a VLAN's name says more than its number. */
const isName = (name: string, id: number) => name.trim() !== "" && !new RegExp(`^vlan[\\s_-]*0*${id}$`, "i").test(name.trim()) && !(id === 1 && /^default$/i.test(name.trim()));

/** How many hosts an IPv4 subnet can have: both ends of a /31 are hosts. */
export function usableOf(prefix: number): number {
  return prefix >= 31 ? 2 ** (32 - prefix) : 2 ** (32 - prefix) - 2;
}

const compareAddress = (a: string, b: string): number => {
  const [left, right] = [ipFamily(a), ipFamily(b)];
  if (left !== right) return left - right;
  if (left === 4) return ipv4ToInt(a)! - ipv4ToInt(b)!;
  const [x, y] = [ipv6ToBigInt(a) ?? 0n, ipv6ToBigInt(b) ?? 0n];
  return x < y ? -1 : x > y ? 1 : 0;
};

export const compareCidr = (a: string, b: string): number => {
  const [left, right] = [a.split("/"), b.split("/")];
  return compareAddress(left[0]!, right[0]!) || Number(left[1]) - Number(right[1]);
};

export function buildAddressing(db: Database): Addressing {
  const addressesOf = (column: "ipv4" | "ipv6") =>
    `SELECT d.network_id, n.name AS network_name, d.id AS device_id, ${nameSql("d")} AS device, COALESCE(d.site, '') AS site, i.name AS interface, ${DOMAIN_SQL} AS vrf, i.if_index,
        json_extract(a.value, '$.address') AS address, json_extract(a.value, '$.prefix') AS prefix
       FROM interfaces i JOIN devices d ON d.id = i.device_id JOIN networks n ON n.id = d.network_id, json_each(CASE WHEN json_valid(i.${column}) THEN i.${column} ELSE '[]' END) a
      WHERE i.${column} NOT IN ('', '[]') AND a.type = 'object'`;
  const rows = db.all<AddressRow>(`${addressesOf("ipv4")} UNION ALL ${addressesOf("ipv6")} ORDER BY device_id, if_index`);
  const subnets = new Map<string, Built>();
  // Every address of the devices of a network's VRF, host routes too, for the duplicates.
  const held = new Map<string, BuiltDuplicate>();
  // Which subnets of a VRF each device is in, to tell what routes between them.
  const routed = new Map<string, Set<string>>();
  for (const row of rows) {
    const { address, prefix } = row;
    if (!address || isLocalOnly(address) || ipFamily(address) === 0) continue;
    const vrf = vrfKey(row.vrf);
    const table = `${row.network_id}\n${vrf}`;
    const device: SubnetDevice = { id: row.device_id, name: row.device, interface: row.interface };
    const heldKey = `${table}\n${address}`;
    const holder = held.get(heldKey) ?? { networkId: row.network_id, networkName: row.network_name, vrf: vrf ? row.vrf.trim() : "", address, devices: [], sites: new Set<string>() };
    if (!holder.devices.some((item) => item.id === device.id)) holder.devices.push(device);
    holder.sites.add(row.site);
    held.set(heldKey, holder);

    const family = ipFamily(address) as 4 | 6;
    if (prefix === null || prefix < 1 || prefix >= (family === 4 ? 32 : 128)) continue;
    const cidr = subnetOf(address, prefix);
    if (!cidr) continue;
    const key = `${table}\n${cidr}`;
    let subnet = subnets.get(key);
    if (!subnet) {
      const usable = family === 4 ? usableOf(prefix) : null;
      subnet = { key, networkId: row.network_id, networkName: row.network_name, vrf: vrf ? row.vrf.trim() : "", cidr, family, used: 0, devices: 0, hosts: 0, usable, share: null, gateways: [], vlans: [], inside: null, sites: new Set(), addresses: new Map(), search: "" };
      subnets.set(key, subnet);
    }
    subnet.sites.add(row.site);
    const kept = subnet.addresses.get(address);
    if (kept) kept.devices.push(device);
    else subnet.addresses.set(address, { address, devices: [device], host: null });
    const vlan = vlanOfInterface(row.interface);
    if (vlan !== null && !subnet.vlans.includes(vlan)) subnet.vlans.push(vlan);
    const at = `${table}\n${row.device_id}`;
    const places = routed.get(at) ?? new Set<string>();
    places.add(cidr);
    routed.set(at, places);
  }

  // For an address without a VRF, and for the subnet a subnet is inside: the prefix lengths in use, the longest first.
  const byNetwork = new Map<number, { lengths: Set<string>; at: Map<string, Built[]> }>();
  for (const subnet of subnets.values()) {
    const network = byNetwork.get(subnet.networkId) ?? { lengths: new Set<string>(), at: new Map<string, Built[]>() };
    byNetwork.set(subnet.networkId, network);
    network.lengths.add(`${subnet.family}/${subnet.cidr.split("/")[1]}`);
    network.at.set(subnet.cidr, [...(network.at.get(subnet.cidr) ?? []), subnet]);
  }
  const lengths = new Map(
    [...byNetwork].map(([id, network]) => [
      id,
      [...network.lengths].map((text) => text.split("/").map(Number) as [number, number]).sort((a, b) => b[1] - a[1]),
    ]),
  );
  const unplaced = new Map<number, Unplaced>();
  /** The smallest subnet of a network that holds an address: undefined, and counted, when none does or two VRFs have it. */
  const placeOf = (networkId: number, address: string): Built | undefined => {
    const family = ipFamily(address);
    let found: Built[] = [];
    for (const [of, prefix] of lengths.get(networkId) ?? []) {
      if (of !== family) continue;
      found = byNetwork.get(networkId)!.at.get(subnetOf(address, prefix)) ?? [];
      if (found.length > 0) break;
    }
    if (found.length === 1) return found[0];
    const count = unplaced.get(networkId) ?? { networkId, outside: 0, ambiguous: 0 };
    count[found.length === 0 ? "outside" : "ambiguous"] += 1;
    unplaced.set(networkId, count);
    return undefined;
  };
  // A device that gave NerdPoll no interface with its address, such as one that only answers TCP.
  for (const row of db.all<{ id: number; network_id: number; name: string; address: string }>(
    `SELECT d.id, d.network_id, ${nameSql("d")} AS name, d.management_ip AS address FROM devices d
      WHERE d.management_ip <> '' AND d.network_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM device_addresses a WHERE a.device_id = d.id AND a.address = d.management_ip)`,
  )) {
    if (isLocalOnly(row.address) || ipFamily(row.address) === 0) continue;
    const subnet = placeOf(row.network_id, row.address);
    if (!subnet) continue;
    const device: SubnetDevice = { id: row.id, name: row.name, interface: "" };
    const kept = subnet.addresses.get(row.address);
    if (kept) kept.devices.push(device);
    else subnet.addresses.set(row.address, { address: row.address, devices: [device], host: null });
  }
  for (const host of foundHosts(db, { includeNames: false, includeLabels: false })) {
    // A polled device's own address, found again by a crypto scan.
    if (host.device || host.heldBy.length > 0) continue;
    const subnet = placeOf(host.networkId, host.address);
    if (!subnet || subnet.addresses.has(host.address)) continue;
    subnet.addresses.set(host.address, { address: host.address, devices: [], host: { mac: host.mac, foundBy: host.foundBy, connectedTo: host.connectedTo } });
    const vlan = host.connectedTo?.vlan;
    if (vlan && !subnet.vlans.includes(vlan)) subnet.vlans.push(vlan);
  }

  for (const subnet of subnets.values()) {
    const table = subnet.key.slice(0, subnet.key.lastIndexOf("\n"));
    const [first, length] = subnet.cidr.split("/") as [string, string];
    const all = [...subnet.addresses.values()];
    subnet.hosts = all.filter((item) => item.host).length;
    subnet.devices = new Set(all.flatMap((item) => item.devices.map((device) => device.id))).size;
    subnet.used = all.length;
    subnet.share = subnet.usable === null ? null : Math.min(100, Math.round((subnet.used / subnet.usable) * 1000) / 10);
    subnet.vlans.sort((a, b) => a - b);
    const gateways = new Map<number, SubnetDevice>();
    for (const device of all.flatMap((item) => item.devices)) if ((routed.get(`${table}\n${device.id}`)?.size ?? 0) > 1 && !gateways.has(device.id)) gateways.set(device.id, device);
    subnet.gateways = [...gateways.values()].sort((a, b) => a.name.localeCompare(b.name));
    for (const [family, prefix] of lengths.get(subnet.networkId)!) {
      if (family !== subnet.family || prefix >= Number(length)) continue;
      const around = subnetOf(first, prefix);
      if (subnets.has(`${table}\n${around}`)) {
        subnet.inside = around;
        break;
      }
    }
    subnet.search = [subnet.cidr, subnet.vrf, ...all.flatMap((item) => item.devices.map((device) => device.name))].join("\n").toLowerCase();
  }
  // The members of a gateway group share its address on purpose (#296).
  const shared = new Set(
    db
      .all<{ device_id: number; address: string }>("SELECT r.device_id, a.value AS address FROM redundancy r, json_each(r.addresses) a WHERE a.type = 'text'")
      .map((row) => `${row.device_id} ${row.address}`),
  );
  const onPurpose = (item: BuiltDuplicate) => item.devices.every((device) => shared.has(`${device.id} ${item.address}`));
  return {
    subnets: [...subnets.values()].sort((a, b) => compareCidr(a.cidr, b.cidr) || a.networkName.localeCompare(b.networkName) || a.vrf.localeCompare(b.vrf)),
    vlans: vlansInUse(db, subnets.values()),
    duplicates: [...held.values()].filter((item) => item.devices.length > 1 && !onPurpose(item)).sort((a, b) => compareAddress(a.address, b.address) || a.networkName.localeCompare(b.networkName) || a.vrf.localeCompare(b.vrf)),
    unplaced: [...unplaced.values()],
  };
}

function vlansInUse(db: Database, subnets: Iterable<Built>): BuiltVlan[] {
  type Counting = BuiltVlan & { on: Set<number>; named: Map<string, { name: string; switches: number }> };
  const found = new Map<string, Counting>();
  const inNetwork = new Map<number, Counting[]>();
  const at = (row: { network_id: number; network_name: string; site: string; device_id: number }, vlan: number): Counting => {
    const key = `${row.network_id}/${vlan}`;
    let entry = found.get(key);
    if (!entry) {
      entry = { networkId: row.network_id, networkName: row.network_name, vlan, names: [], switches: 0, accessPorts: 0, trunks: 0, hosts: 0, subnets: [], sites: new Set(), on: new Set(), named: new Map() };
      found.set(key, entry);
      inNetwork.set(row.network_id, [...(inNetwork.get(row.network_id) ?? []), entry]);
    }
    entry.sites.add(row.site);
    entry.on.add(row.device_id);
    return entry;
  };
  const from = "JOIN devices d ON d.id = x.device_id JOIN networks n ON n.id = d.network_id";
  const place = "d.network_id, n.name AS network_name, COALESCE(d.site, '') AS site, d.id AS device_id";
  type Place = { network_id: number; network_name: string; site: string; device_id: number };
  for (const row of db.all<Place & { vlan_id: number; name: string }>(`SELECT ${place}, x.vlan_id, x.name FROM vlans x ${from}`)) {
    const entry = at(row, row.vlan_id);
    if (!isName(row.name, row.vlan_id)) continue;
    const key = row.name.trim().toLowerCase();
    const named = entry.named.get(key) ?? { name: row.name.trim(), switches: 0 };
    named.switches += 1;
    entry.named.set(key, named);
  }
  for (const row of db.all<Place & { access_vlan: number; ports: number }>(`SELECT ${place}, x.access_vlan, COUNT(*) AS ports FROM interfaces x ${from} WHERE x.switchport_mode = 'access' AND x.access_vlan BETWEEN 1 AND 4094 GROUP BY d.id, x.access_vlan`)) {
    at(row, row.access_vlan).accessPorts += row.ports;
  }
  for (const row of db.all<Place & { vlan: number; hosts: number }>(`SELECT ${place}, x.vlan, COUNT(*) AS hosts FROM endpoints x ${from} WHERE x.vlan BETWEEN 1 AND 4094 GROUP BY d.id, x.vlan`)) at(row, row.vlan).hosts += row.hosts;
  // A trunk alone makes no VLAN: many carry 1-4094, whatever there is.
  for (const row of db.all<{ network_id: number; native_vlan: number | null; trunk_vlans: string | null; ports: number }>(
    `SELECT d.network_id, x.native_vlan, x.trunk_vlans, COUNT(*) AS ports FROM interfaces x ${from} WHERE x.switchport_mode = 'trunk' GROUP BY d.network_id, x.native_vlan, x.trunk_vlans`,
  )) {
    const carried = storedSwitchport({ switchport_mode: "trunk", native_vlan: row.native_vlan, trunk_vlans: row.trunk_vlans })?.trunkVlans ?? null;
    const ids = carried && new Set(carried);
    for (const entry of inNetwork.get(row.network_id) ?? []) if (!ids || ids.has(entry.vlan) || row.native_vlan === entry.vlan) entry.trunks += row.ports;
  }
  for (const subnet of subnets) for (const vlan of subnet.vlans) found.get(`${subnet.networkId}/${vlan}`)?.subnets.push(subnet.cidr);
  return [...found.values()]
    .map(({ on, named, ...entry }) => ({
      ...entry,
      switches: on.size,
      names: [...named.values()].sort((a, b) => b.switches - a.switches || a.name.localeCompare(b.name)),
      subnets: [...new Set(entry.subnets)].sort(compareCidr),
    }))
    .sort((a, b) => a.vlan - b.vlan || a.networkName.localeCompare(b.networkName));
}

/** The ranges of an IPv4 subnet's usable addresses that nothing was seen in. None for IPv6: there is no end to them. */
export function gapsOf(cidr: string, used: Iterable<string>): AddressGap[] {
  const [first, length] = cidr.split("/") as [string, string];
  const start = ipv4ToInt(first);
  if (start === null) return [];
  const prefix = Number(length);
  const edge = prefix >= 31 ? 0 : 1;
  const end = start + 2 ** (32 - prefix) - 1 - edge;
  const taken = [...used].map((address) => ipv4ToInt(address)!).sort((a, b) => a - b);
  const gaps: AddressGap[] = [];
  let next = start + edge;
  const add = (to: number) => {
    if (to >= next) gaps.push({ from: intToIpv4(next), to: intToIpv4(to), count: to - next + 1 });
  };
  for (const value of taken) {
    add(Math.min(value - 1, end));
    next = Math.max(next, value + 1);
  }
  add(end);
  return gaps;
}

export const sortedAddresses = (subnet: { addresses: Map<string, SubnetAddress> }): SubnetAddress[] => [...subnet.addresses.values()].sort((a, b) => compareAddress(a.address, b.address));

/** Keeps what was worked out until something stored changes. */
export class AddressingService {
  #kept: { revision: number; value: Addressing } | null = null;

  constructor(private readonly db: Database) {}

  read(): Addressing {
    const revision = this.db.revision();
    if (this.#kept?.revision !== revision) this.#kept = { revision, value: buildAddressing(this.db) };
    return this.#kept.value;
  }
}
