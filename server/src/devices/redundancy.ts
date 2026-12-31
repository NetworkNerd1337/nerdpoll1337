/**
 * Redundancy (#296) from stored data: which devices share a gateway address
 * (HSRP, VRRP), make up a firewall pair, or act as one switch (MLAG), and what each does in it. Worked
 * out when it is read. What a device does not say is not guessed.
 */
import { inSubnet } from "../discovery/ip.js";
import type { RedundancyKind, RedundancyPeer, RedundancySnapshot } from "../discovery/redundancy.js";
import { addressesOf, shortName, vrfCompatible } from "./links.js";
import type { DeviceRow, InterfaceRow } from "./store.js";

export type RedundancyRow = {
  id: number;
  device_id: number;
  kind: RedundancyKind;
  interface: string;
  group_id: number | null;
  /** JSON: string[]. */
  addresses: string;
  role: RedundancySnapshot["role"];
  state: string;
  priority: number | null;
  unit: RedundancySnapshot["unit"];
  mode: string;
  /** JSON: RedundancyPeer[]. */
  peers: string;
  /** JSON: string[], the port-channels an MLAG pair shares. */
  ports: string;
};

/** One device's place in a group. */
export type RedundancyMember = { deviceId: number; name: string; interface: string; role: RedundancySnapshot["role"]; state: string; priority: number | null; unit: RedundancySnapshot["unit"]; ports: string[] };

export type RedundancyGroup = {
  kind: RedundancyKind;
  group: number | null;
  addresses: string[];
  mode: string;
  /** The devices NerdPoll polls. */
  members: RedundancyMember[];
  /** What the members say of others NerdPoll holds no device for. */
  others: RedundancyPeer[];
};

/** Several groups of one device: a row of its page. */
export type DeviceRedundancy = Omit<RedundancySnapshot, "peers" | "ports"> & { ports: string[]; members: Omit<RedundancyMember, "unit" | "priority" | "ports">[]; others: RedundancyPeer[] };

export const REDUNDANCY_NAME: Record<RedundancyKind, string> = { hsrp: "HSRP", vrrp: "VRRP", ha: "HA", mlag: "MLAG" };

function parse<T>(text: string): T[] {
  try {
    const value = JSON.parse(text) as unknown;
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
}
export const sharedAddresses = (row: RedundancyRow): string[] => parse<string>(row.addresses);

/** What one row says of its device: active, standby, or the state in the protocol's own word. */
export const roleText = (row: Pick<RedundancyRow, "role" | "state">): string => row.role || row.state.toLowerCase() || "unknown";

/** What a failover changes: the role, or in an MLAG pair, where both switches forward, which of them is the primary. */
export const redundancyRole = (row: Pick<RedundancyRow, "kind" | "role" | "state">): string => (row.kind === "mlag" ? row.state : row.role);

/** A group or pair as a change names it: `HSRP group 10 on Vlan10 (192.0.2.1)`, `HA pair`, `MLAG domain 10`. Arista names the domain. */
export function redundancySubject(row: RedundancyRow): string {
  if (row.kind === "ha") return "HA pair";
  if (row.kind === "mlag") return row.group_id === null ? `MLAG ${row.mode || "pair"}` : `MLAG domain ${row.group_id}`;
  const addresses = sharedAddresses(row);
  return `${REDUNDANCY_NAME[row.kind]} group ${row.group_id} on ${row.interface}${addresses.length > 0 ? ` (${addresses.join(", ")})` : ""}`;
}

/** One device's redundancy in a few words, for a diagram: `HA active`, `HSRP standby`, `HSRP active in 2 of 5 groups`. */
export function redundancyText(rows: RedundancyRow[]): string {
  const parts: string[] = [];
  for (const kind of ["ha", "mlag", "hsrp", "vrrp"] as const) {
    const own = rows.filter((row) => row.kind === kind);
    if (own.length === 0) continue;
    const words = new Set(own.map(roleText));
    const active = own.filter((row) => row.role === "active").length;
    parts.push(words.size === 1 ? `${REDUNDANCY_NAME[kind]} ${[...words][0]}` : `${REDUNDANCY_NAME[kind]} active in ${active} of ${own.length} groups`);
  }
  return parts.join(", ");
}

/** The same for every device of a list, by device id. */
export function redundancyTexts(rows: RedundancyRow[] | undefined): Map<number, string> {
  const byDevice = new Map<number, RedundancyRow[]>();
  for (const row of rows ?? []) byDevice.set(row.device_id, [...(byDevice.get(row.device_id) ?? []), row]);
  return new Map([...byDevice].map(([id, list]) => [id, redundancyText(list)]));
}

type Entry = { row: RedundancyRow; device: DeviceRow; addresses: string[]; peers: RedundancyPeer[]; port: InterfaceRow | undefined; vrf: string };

/** Whether two rows of one kind and group, on two devices, are the same gateway group. */
function sameGateway(a: Entry, b: Entry): boolean {
  if (!vrfCompatible(a.vrf, b.vrf)) return false;
  if (a.addresses.length > 0 && b.addresses.length > 0) return a.addresses.some((address) => b.addresses.includes(address));
  // One does not list the shared address, as Junos does not: the same group number in the same subnet is the same group.
  const [mine, theirs] = [a, b].map((entry) => (entry.port ? addressesOf(entry.port) : []));
  return mine!.some((one) => theirs!.some((two) => one.address.includes(":") === two.address.includes(":") && one.address !== two.address && one.prefix === two.prefix && inSubnet(two.address, one.address, one.prefix)));
}

/** Whether two firewalls are one pair, by what they say of each other. */
function samePair(a: Entry, b: Entry, all: Entry[]): boolean {
  const names = (one: Entry, two: Entry) => two.device.serial !== "" && one.peers.some((peer) => peer.serial === two.device.serial);
  if (names(a, b) || names(b, a)) return true;
  // The members of a Check Point cluster list the addresses they share.
  if (a.addresses.length > 0 && a.device.platform === b.device.platform && a.addresses.some((address) => b.addresses.includes(address))) return true;
  // The units of an ASA or FTD pair have one configuration, so one name, and are the primary and the secondary. Only when no third fits.
  const twins = (one: Entry) => all.filter((two) => two !== one && two.row.unit !== "" && two.row.unit !== one.row.unit && two.device.sys_name.toLowerCase() === one.device.sys_name.toLowerCase() && two.device.platform === one.device.platform);
  if (a.row.unit === "" || a.device.sys_name === "") return false;
  const [mine, theirs] = [twins(a), twins(b)];
  return mine.length === 1 && theirs.length === 1 && mine[0] === b;
}

/**
 * Whether two switches are one MLAG pair: one names the other as the neighbor on its peer link, or keeps alive to an
 * address only that one has. The domain number alone says nothing: many pairs have the same.
 */
function sameMlag(a: Entry, b: Entry, all: Entry[], holds: Holds): boolean {
  const points = (one: Entry, two: Entry) =>
    one.peers.some((peer) => (peer.name ? isNamed(two.device, peer.name) : peer.address !== "" && holds(two, peer.address) && !all.some((third) => third !== one && third !== two && holds(third, peer.address))));
  return points(a, b) || points(b, a);
}
type Holds = (entry: Entry, address: string) => boolean;
const isNamed = (device: DeviceRow, name: string) => [device.sys_name, device.hostname].some((own) => own !== "" && (own.toLowerCase() === name.toLowerCase() || shortName(own).toLowerCase() === shortName(name).toLowerCase()));

/** Every group and pair among these devices, in the order of their rows. Devices of two networks are never joined. */
export function redundancyGroups(data: { devices: DeviceRow[]; interfaces: InterfaceRow[]; redundancy?: RedundancyRow[] }): RedundancyGroup[] {
  const rows = data.redundancy ?? [];
  if (rows.length === 0) return [];
  const devices = new Map(data.devices.map((row) => [row.id, row]));
  const ports = new Map(data.interfaces.map((item) => [`${item.device_id} ${item.name}`, item]));
  const holders = new Map<string, Set<number>>();
  for (const item of data.interfaces) for (const entry of addressesOf(item)) holders.set(entry.address, (holders.get(entry.address) ?? new Set()).add(item.device_id));
  const holds: Holds = (entry, address) => entry.device.management_ip === address || holders.get(address)?.has(entry.device.id) === true;
  // Only rows of one network, kind, and group number can be one group.
  const buckets = new Map<string, Entry[]>();
  for (const row of rows) {
    const device = devices.get(row.device_id);
    if (!device) continue;
    const port = ports.get(`${row.device_id} ${row.interface}`);
    const key = `${device.network_id} ${row.kind} ${row.group_id}`;
    buckets.set(key, [...(buckets.get(key) ?? []), { row, device, addresses: sharedAddresses(row), peers: parse<RedundancyPeer>(row.peers), port, vrf: port?.vrf ?? "" }]);
  }
  const out: RedundancyGroup[] = [];
  for (const bucket of buckets.values()) {
    const sets: Entry[][] = [];
    for (const entry of bucket) {
      const set = sets.find((list) => !list.some((other) => other.device.id === entry.device.id) && list.some((other) => (entry.row.kind === "ha" ? samePair(entry, other, bucket) : entry.row.kind === "mlag" ? list.length === 1 && sameMlag(entry, other, bucket, holds) : sameGateway(entry, other))));
      if (set) set.push(entry);
      else sets.push([entry]);
    }
    for (const set of sets) {
      const inSet = (test: (entry: Entry) => boolean) => set.some(test);
      const others = new Map<string, RedundancyPeer>();
      for (const entry of set) {
        for (const peer of entry.peers) {
          const known =
            entry.row.kind !== "mlag" && (peer.serial || peer.address)
              ? inSet((other) => (peer.serial !== "" && other.device.serial === peer.serial) || (peer.address !== "" && holds(other, peer.address)))
              : set.length > 1;
          if (!known) others.set(`${peer.serial}|${peer.address}|${peer.name}`, peer);
        }
      }
      out.push({
        kind: set[0]!.row.kind,
        group: set[0]!.row.group_id,
        addresses: [...new Set(set.flatMap((entry) => entry.addresses))],
        mode: set.find((entry) => entry.row.mode)?.row.mode ?? "",
        members: set.map(({ row, device }) => ({ deviceId: device.id, name: device.sys_name || device.management_ip, interface: row.interface, role: row.role, state: row.state, priority: row.priority, unit: row.unit, ports: parse<string>(row.ports) })),
        others: [...others.values()],
      });
    }
  }
  return out;
}

/** One device's groups, each with its other members. */
export function redundancyOf(deviceId: number, groups: RedundancyGroup[]): DeviceRedundancy[] {
  return groups.flatMap((group) => {
    const own = group.members.find((member) => member.deviceId === deviceId);
    if (!own) return [];
    return [
      {
        kind: group.kind,
        interface: own.interface,
        group: group.group,
        addresses: group.addresses,
        role: own.role,
        state: own.state,
        priority: own.priority,
        unit: own.unit,
        mode: group.mode,
        ports: own.ports,
        members: group.members.filter((member) => member !== own).map(({ deviceId: id, name, interface: port, role, state }) => ({ deviceId: id, name, interface: port, role, state })),
        others: group.others,
      },
    ];
  });
}
