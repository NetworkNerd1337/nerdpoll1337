import type { ArpEntry, DeviceSnapshot, FdbEntry } from "./collect.js";

/**
 * Endpoints at the edge (#34): the MAC addresses a switch learned on ports
 * where an end host can be. A port is left out when it is a trunk, has a CDP
 * or LLDP neighbor, or is a port-channel or one of its members: those are
 * uplinks, which see every MAC behind them. The device's own interface MACs
 * are left out too. One entry per MAC and VLAN, sorted by port.
 */
export function edgeEndpoints(snapshot: DeviceSnapshot): FdbEntry[] {
  const uplinks = new Set<string>();
  for (const neighbor of snapshot.neighbors) uplinks.add(neighbor.localInterface);
  for (const item of snapshot.interfaces) {
    if (item.switchport?.mode === "trunk") uplinks.add(item.name);
    if (item.memberOf) {
      uplinks.add(item.name);
      uplinks.add(item.memberOf);
    }
  }
  const own = new Set(snapshot.interfaces.map((item) => item.mac).filter(Boolean));
  const seen = new Set<string>();
  const out: FdbEntry[] = [];
  for (const entry of [...(snapshot.fdb ?? [])].sort(byPort)) {
    if (uplinks.has(entry.interface) || own.has(entry.mac)) continue;
    const key = `${entry.mac}/${entry.vlan}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

/** Port names in natural order (Gi1/0/2 before Gi1/0/10), then VLAN, then MAC. */
export function byPort(a: FdbEntry, b: FdbEntry): number {
  return a.interface.localeCompare(b.interface, "en", { numeric: true }) || a.vlan - b.vlan || a.mac.localeCompare(b.mac);
}

/** The most IP addresses kept for one MAC: a host can have a few, but a MAC with many is a router or a proxy. */
export const IPS_PER_MAC = 4;

/** MAC → its IP addresses, from ARP tables. The addresses are in numeric order, at most IPS_PER_MAC. */
export function addressesByMac(tables: ArpEntry[][]): Map<string, string[]> {
  const found = new Map<string, Set<string>>();
  for (const table of tables) {
    for (const entry of table) {
      if (!entry.mac || !entry.ip) continue;
      found.set(entry.mac, (found.get(entry.mac) ?? new Set()).add(entry.ip));
    }
  }
  const out = new Map<string, string[]>();
  for (const [mac, ips] of found) {
    out.set(mac, [...ips].sort((a, b) => a.localeCompare(b, "en", { numeric: true })).slice(0, IPS_PER_MAC));
  }
  return out;
}
