/**
 * The access points wireless controllers manage (#295), as they are stored
 * and shown. An access point is no device: NerdPoll does not poll it. A
 * neighbor that is one is told by what its controller says of it.
 */
import type { AccessPointSnapshot } from "../discovery/accessPoints.js";
import { shortName } from "./links.js";

/** One row of access_points. device_id is the controller. */
export type AccessPointRow = {
  id: number;
  device_id: number;
  mac: string;
  ethernet_mac: string;
  name: string;
  model: string;
  serial: string;
  ip: string;
  os_version: string;
  location: string;
  status: AccessPointSnapshot["status"];
};

export const publicAccessPoint = (row: AccessPointRow): AccessPointSnapshot => ({
  mac: row.mac,
  ethernetMac: row.ethernet_mac,
  name: row.name,
  model: row.model,
  serial: row.serial,
  ip: row.ip,
  osVersion: row.os_version,
  location: row.location,
  status: row.status,
});

type Neighbor = { device_id: number; remote_name: string; remote_ip: string; remote_chassis_id: string };

/**
 * Which access point a neighbor is: by MAC address, then its exact name, then its IP address, among those of the
 * controllers in the same network. When two access points fit, it is none.
 */
export function accessPointFinder(rows: AccessPointRow[], networkOf: (deviceId: number) => number | null | undefined): (neighbor: Neighbor) => AccessPointRow | undefined {
  // null: several have it. Two controllers of a redundant pair can both list one access point: that is still one.
  const index = new Map<string, AccessPointRow | null>();
  const put = (row: AccessPointRow, kind: string, value: string) => {
    if (!value) return;
    const key = `${networkOf(row.device_id)} ${kind} ${value.toLowerCase()}`;
    const held = index.get(key);
    if (held === undefined) index.set(key, row);
    else if (held && held.mac !== row.mac) index.set(key, null);
  };
  for (const row of rows) {
    for (const mac of new Set([row.mac, row.ethernet_mac])) put(row, "mac", mac);
    put(row, "name", row.name);
    put(row, "ip", row.ip);
  }
  return (neighbor) => {
    if (index.size === 0) return undefined;
    const get = (kind: string, value: string) => (value ? (index.get(`${networkOf(neighbor.device_id)} ${kind} ${value.toLowerCase()}`) ?? undefined) : undefined);
    return get("mac", neighbor.remote_chassis_id) ?? get("name", neighbor.remote_name) ?? get("name", shortName(neighbor.remote_name)) ?? get("ip", neighbor.remote_ip);
  };
}
