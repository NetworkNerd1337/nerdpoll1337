/**
 * The hosts NerdPoll knows of but does not poll (#201, #238), from what is
 * stored. Nothing is asked of the network here. An address is one when
 *
 *   crypto    a crypto scan found something at it;
 *   neighbor  a polled device reported it over CDP or LLDP;
 *   port      a switch learned it on an access port (endpoint collection);
 *   tcp       it answered TCP in a discovery scan, and took neither SNMP nor SSH;
 *
 * and no device of its network has it as its management address. One that is
 * a polled device's own in another way is listed only where a crypto scan
 * found it, with that device, or each that has it, so that the scan's result is explained.
 */
import type { Database } from "../db/database.js";
import { nameSql, sharedBy, type AddressHolder } from "../devices/addresses.js";
import { shortName } from "../devices/links.js";
import { isLocalOnly } from "../discovery/ip.js";
import { makerPart } from "./clues.js";

export const FOUND_BY = ["crypto", "neighbor", "port", "tcp"] as const;
export type FoundBy = (typeof FOUND_BY)[number];

/** Where a host connects: the switch port it was learned on, or the port of the device that reported it. */
export type ConnectedTo = { deviceId: number; device: string; interface: string; vlan: number | null };

export type FoundHost = {
  networkId: number;
  networkName: string;
  address: string;
  foundBy: FoundBy[];
  /** Its MAC address on that port, "" when no switch learned it. */
  mac: string;
  /** Ports where a crypto scan found something. */
  ports: number;
  connectedTo: ConnectedTo | null;
  /** A polled device has this address on one of its interfaces, so nobody has to be asked. */
  device: AddressHolder | null;
  /** The polled devices that all have this address, when none can be chosen (#253). */
  heldBy: AddressHolder[];
  /**
   * How much there is to go by, for the order a run asks in: 2, what the host or its neighbor says of itself; 1, its
   * maker or its port's description; 0, nothing that could name it. A run leaves the last out: asking would be a guess.
   */
  detail: 0 | 1 | 2;
};

const NAME = nameSql("d");

export function foundHosts(db: Database, options: { networkId?: number; includeNames: boolean; includeLabels: boolean }): FoundHost[] {
  const { networkId } = options;
  const at = networkId === undefined ? [] : [networkId];
  const only = (column: string, joiner = "AND") => (networkId === undefined ? "" : `${joiner} ${column} = ?`);

  const networks = new Map(db.all<{ id: number; name: string }>("SELECT id, name FROM networks").map((row) => [row.id, row.name]));
  const managed = new Set<string>();
  const byName = new Map<string, Set<string>>();
  for (const row of db.all<{ network_id: number | null; management_ip: string; sys_name: string; hostname: string }>("SELECT network_id, management_ip, sys_name, hostname FROM devices")) {
    if (row.management_ip) managed.add(`${row.network_id} ${row.management_ip}`);
    for (const name of [row.sys_name, row.hostname, shortName(row.sys_name)]) {
      if (!name) continue;
      const key = name.toLowerCase();
      byName.set(key, (byName.get(key) ?? new Set()).add(`${row.network_id}`).add(row.management_ip));
    }
  }
  // A polled device's own ports, seen from the switch it hangs on.
  const ownMacs = new Set(db.all<{ network_id: number; mac: string }>(`SELECT DISTINCT d.network_id, i.mac FROM interfaces i JOIN devices d ON d.id = i.device_id WHERE i.mac <> '' ${only("d.network_id")}`, at).map((row) => `${row.network_id} ${row.mac}`));
  // null: several devices have it, and none can be chosen.
  const own = new Map<string, AddressHolder | null>();
  for (const row of db.all<{ network_id: number; address: string; id: number; name: string; interface: string }>(
    `SELECT d.network_id, a.address, d.id, ${NAME} AS name, i.name AS interface FROM device_addresses a
       JOIN devices d ON d.id = a.device_id JOIN interfaces i ON i.device_id = a.device_id AND i.if_index = a.if_index
      WHERE a.local = 0 ${only("d.network_id")} ORDER BY d.id, a.if_index`,
    at,
  )) {
    const key = `${row.network_id} ${row.address}`;
    const held = own.get(key);
    if (held === undefined) own.set(key, { id: row.id, name: row.name, interface: row.interface });
    else if (held && held.id !== row.id) own.set(key, null);
  }

  const found = new Map<string, FoundHost>();
  const add = (network: number, address: string, by: FoundBy, facts: { ports?: number; detail: 0 | 1 | 2; connectedTo?: ConnectedTo; mac?: string }) => {
    const key = `${network} ${address}`;
    if (managed.has(key)) return;
    const device = own.get(key) ?? null;
    let host = found.get(key);
    if (!host) {
      // Only a crypto scan's find at a polled device's own address needs explaining.
      if (own.has(key) && by !== "crypto") return;
      host = { networkId: network, networkName: networks.get(network) ?? "", address, foundBy: [], mac: "", ports: 0, connectedTo: null, device, heldBy: own.has(key) && !device ? sharedBy(db, network, address) : [], detail: 0 };
      found.set(key, host);
    }
    if (!host.foundBy.includes(by)) host.foundBy.push(by);
    if (facts.ports) host.ports = facts.ports;
    if (facts.detail > host.detail) host.detail = facts.detail;
    if (facts.mac && !host.mac) host.mac = facts.mac;
    // The first is the best there is: endpoints come newest first, and a neighbor's report names the port exactly.
    if (facts.connectedTo && !host.connectedTo) host.connectedTo = facts.connectedTo;
  };

  for (const row of db.all<{ network_id: number; address: string; ports: number }>(`SELECT network_id, address, COUNT(*) AS ports FROM crypto_endpoints ${only("network_id", "WHERE")} GROUP BY network_id, address`, at)) {
    add(row.network_id, row.address, "crypto", { ports: row.ports, detail: 2 });
  }

  type NeighborAt = { network_id: number; device_id: number; device: string; local_interface: string; remote_name: string; remote_ip: string; remote_platform: string; remote_capabilities: string };
  for (const row of db.all<NeighborAt>(
    `SELECT d.network_id, d.id AS device_id, ${NAME} AS device, n.local_interface, n.remote_name, n.remote_ip, n.remote_platform, n.remote_capabilities
       FROM neighbors n JOIN devices d ON d.id = n.device_id WHERE n.remote_ip <> '' AND d.network_id IS NOT NULL ${only("d.network_id")} ORDER BY n.id`,
    at,
  )) {
    if (isLocalOnly(row.remote_ip)) continue;
    // A device NerdPoll polls under another address: in this network its name is enough, elsewhere its address must fit too.
    const same = [byName.get(row.remote_name.toLowerCase()), byName.get(shortName(row.remote_name).toLowerCase())];
    if (row.remote_name && same.some((places) => places?.has(`${row.network_id}`) || places?.has(row.remote_ip))) continue;
    const says = row.remote_platform || row.remote_capabilities || (options.includeNames && row.remote_name);
    add(row.network_id, row.remote_ip, "neighbor", { detail: says ? 2 : 0, connectedTo: { deviceId: row.device_id, device: row.device, interface: row.local_interface, vlan: null } });
  }

  type EndpointAt = { network_id: number; device_id: number; device: string; interface: string; vlan: number; mac: string; ips: string; alias: string; vlan_name: string };
  for (const row of db.all<EndpointAt>(
    `SELECT d.network_id, d.id AS device_id, ${NAME} AS device, e.interface, e.vlan, e.mac, e.ips, COALESCE(i.alias, '') AS alias, COALESCE(v.name, '') AS vlan_name
       FROM endpoints e JOIN devices d ON d.id = e.device_id
       LEFT JOIN interfaces i ON i.device_id = e.device_id AND i.name = e.interface
       LEFT JOIN vlans v ON v.device_id = e.device_id AND v.vlan_id = e.vlan
      WHERE e.ips <> '' AND d.network_id IS NOT NULL ${only("d.network_id")}
      ORDER BY e.last_seen_at DESC, e.id`,
    at,
  )) {
    if (ownMacs.has(`${row.network_id} ${row.mac}`)) continue;
    const says = makerPart(row.mac) !== "" || (options.includeLabels && (row.alias !== "" || row.vlan_name !== ""));
    for (const address of row.ips.split(",")) {
      if (!address || isLocalOnly(address)) continue;
      add(row.network_id, address, "port", { mac: row.mac, detail: says ? 1 : 0, connectedTo: { deviceId: row.device_id, device: row.device, interface: row.interface, vlan: row.vlan || null } });
    }
  }

  for (const row of db.all<{ network_id: number; address: string }>(`SELECT network_id, address FROM answering_hosts ${only("network_id", "WHERE")}`, at)) add(row.network_id, row.address, "tcp", { detail: 0 });
  return [...found.values()];
}
