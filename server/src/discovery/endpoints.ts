import { canonicalInterface } from "../devices/links.js";
import type { ArpEntry, DeviceSnapshot, FdbEntry } from "./collect.js";

/**
 * Endpoints at the edge (#34): the MAC addresses a switch learned on ports
 * where an end host can be. A port is left out when it is a trunk, has a CDP
 * or LLDP neighbor, or is a port-channel or one of its members: those are
 * uplinks, which see every MAC behind them. The device's own interface MACs
 * are left out too. One entry per MAC and VLAN, sorted by port.
 */
export function edgeEndpoints(snapshot: DeviceSnapshot): FdbEntry[] {
  const uplinks = neighborPorts(snapshot);
  for (const item of snapshot.interfaces) {
    if (item.switchport?.mode === "trunk") uplinks.add(canonicalInterface(item.name));
    if (item.memberOf) {
      uplinks.add(canonicalInterface(item.name));
      uplinks.add(canonicalInterface(item.memberOf));
    }
  }
  const own = new Set(snapshot.interfaces.map((item) => item.mac).filter(Boolean));
  const seen = new Set<string>();
  const out: FdbEntry[] = [];
  for (const entry of [...(snapshot.fdb ?? [])].sort(byPort)) {
    if (uplinks.has(canonicalInterface(entry.interface)) || own.has(entry.mac)) continue;
    const key = `${entry.mac}/${entry.vlan}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

/** The ports with a CDP or LLDP neighbor. */
const neighborPorts = (snapshot: DeviceSnapshot) => new Set(snapshot.neighbors.map((neighbor) => canonicalInterface(neighbor.localInterface)));

/**
 * Where a switch learned some MAC addresses (#308): those of hypervisor hosts and their virtual machines. A host is often
 * on a trunk or a port-channel, so those count here. A port-channel whose member has a CDP or LLDP neighbor does not.
 */
export function sightingsOf(snapshot: DeviceSnapshot, wanted: ReadonlySet<string>): { interface: string; mac: string }[] {
  if (wanted.size === 0) return [];
  const uplinks = neighborPorts(snapshot);
  for (const item of snapshot.interfaces) if (item.memberOf && uplinks.has(canonicalInterface(item.name))) uplinks.add(canonicalInterface(item.memberOf));
  const own = new Set(snapshot.interfaces.map((item) => item.mac).filter(Boolean));
  const found = new Map<string, { interface: string; mac: string }>();
  for (const { interface: name, mac } of snapshot.fdb ?? []) {
    if (name && wanted.has(mac) && !own.has(mac) && !uplinks.has(canonicalInterface(name))) found.set(`${name} ${mac}`, { interface: name, mac });
  }
  return [...found.values()];
}

/** Port names in natural order (Gi1/0/2 before Gi1/0/10), then VLAN, then MAC. */
export function byPort(a: FdbEntry, b: FdbEntry): number {
  return a.interface.localeCompare(b.interface, "en", { numeric: true }) || a.vlan - b.vlan || a.mac.localeCompare(b.mac);
}

/** The most IP addresses kept for one MAC: a host can have a few, but a MAC with many is a router or a proxy. */
export const IPS_PER_MAC = 4;

/** MAC → its IP addresses, from ARP and IPv6 neighbor tables. IPv4 first, each in numeric order, at most IPS_PER_MAC. */
export function addressesByMac(tables: ArpEntry[][]): Map<string, string[]> {
  const found = new ArpAddresses();
  for (const table of tables) found.add(table);
  return found.result();
}

/**
 * The same, built one ARP table at a time (#108): a scan merges each
 * device's table as it is read, so it holds each MAC's addresses once
 * instead of every row of every device until the end.
 */
export class ArpAddresses {
  readonly #found = new Map<string, Set<string>>();

  add(table: ArpEntry[]): void {
    for (const entry of table) {
      if (!entry.mac || !entry.ip) continue;
      const ips = this.#found.get(entry.mac);
      if (!ips) {
        this.#found.set(entry.mac, new Set([entry.ip]));
        continue;
      }
      ips.add(entry.ip);
      // A proxy-ARP router can answer for thousands: keep only the lowest, which are all that is kept in the end.
      if (ips.size > IPS_PER_MAC * 4) this.#found.set(entry.mac, new Set(numeric([...ips]).slice(0, IPS_PER_MAC)));
    }
  }

  /** What it holds, for a scan's checkpoint (#110). */
  entries(): [string, string[]][] {
    return [...this.#found].map(([mac, ips]) => [mac, [...ips]]);
  }

  static from(entries: [string, string[]][]): ArpAddresses {
    const merged = new ArpAddresses();
    for (const [mac, ips] of entries) merged.#found.set(mac, new Set(ips));
    return merged;
  }

  result(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const [mac, ips] of this.#found) {
      out.set(mac, numeric([...ips]).slice(0, IPS_PER_MAC));
    }
    return out;
  }
}

function numeric(ips: string[]): string[] {
  // IPv4 first (#299): a host's many temporary IPv6 addresses do not push it out.
  return ips.sort((a, b) => Number(a.includes(":")) - Number(b.includes(":")) || a.localeCompare(b, "en", { numeric: true }));
}
