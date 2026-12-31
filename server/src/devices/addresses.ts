/**
 * Which device holds an address (#253): the one lookup everything that goes from an address to a device shares.
 *
 * The management address wins, then any interface address in the same network. When several devices hold an address,
 * such as a shared gateway or an anycast address, none is chosen: `holdersOf` lists them. Link-local, loopback, and
 * unspecified addresses name no device.
 *
 * `device_addresses` holds the interfaces' addresses, one row each. Triggers on `interfaces` keep it, so it needs no
 * writer of its own.
 */
import { CLOUD_SQL } from "./providers.js";
import type { Database } from "../db/database.js";

/** A device as the holder of an address. interface is the port that has it, or "" for the management address. */
export type AddressHolder = { id: number; name: string; interface: string };

/** A device's name, for a query that has `devices` as this alias. */
export const nameSql = (alias: string) => `COALESCE(NULLIF(${alias}.sys_name, ''), NULLIF(${alias}.hostname, ''), ${alias}.management_ip)`;

/**
 * SQL for the id of the one device that holds an address in a network, or NULL for none or several. Both are column names.
 * The + keeps SQLite on the address index: by the network, each lookup would read every device of it.
 */
export const ownerSql = (address: string, network: string) => `(CASE (SELECT COUNT(*) FROM devices om WHERE om.management_ip = ${address} AND +om.network_id = ${network})
  WHEN 1 THEN (SELECT om.id FROM devices om WHERE om.management_ip = ${address} AND +om.network_id = ${network})
  WHEN 0 THEN (SELECT CASE WHEN COUNT(DISTINCT oa.device_id) = 1 THEN MIN(oa.device_id) END FROM device_addresses oa JOIN devices od ON od.id = oa.device_id
    WHERE oa.address = ${address} AND oa.local = 0 AND +od.network_id = ${network})
  END)`;

/** SQL for the interface of a device that has an address: "" when it is the device's management address. */
export const ownerInterfaceSql = (device: string, address: string) => `(CASE WHEN ${device}.id IS NULL OR ${device}.management_ip = ${address} THEN '' ELSE COALESCE((SELECT oi.name FROM device_addresses oa
  JOIN interfaces oi ON oi.device_id = oa.device_id AND oi.if_index = oa.if_index WHERE oa.device_id = ${device}.id AND oa.address = ${address} ORDER BY oa.if_index LIMIT 1), '') END)`;

/** Every device that holds an address in a network: those that have it as their management address, else those with it on an interface. */
export function holdersOf(db: Database, networkId: number, address: string): AddressHolder[] {
  if (!address) return [];
  const managed = db.all<{ id: number; name: string }>(`SELECT d.id, ${nameSql("d")} AS name FROM devices d WHERE d.management_ip = ? AND +d.network_id = ? ORDER BY name COLLATE NOCASE, d.id`, [address, networkId]);
  if (managed.length > 0) return managed.map((row) => ({ ...row, interface: "" }));
  return db.all<AddressHolder>(
    `SELECT d.id, ${nameSql("d")} AS name, i.name AS interface FROM device_addresses a
       JOIN devices d ON d.id = a.device_id JOIN interfaces i ON i.device_id = a.device_id AND i.if_index = a.if_index
      WHERE a.address = ? AND a.local = 0 AND +d.network_id = ? GROUP BY d.id HAVING a.if_index = MIN(a.if_index) ORDER BY name COLLATE NOCASE, d.id`,
    [address, networkId],
  );
}

/** The devices that hold an address nobody can be chosen for, or [] when none or one does. */
export function sharedBy(db: Database, networkId: number, address: string): AddressHolder[] {
  const holders = holdersOf(db, networkId, address);
  return holders.length > 1 ? holders : [];
}

/** The polled device that holds an address in any network, as a cloud tunnel's far end: none when two hold it. */
export function polledHolder(db: Database, address: string): { id: number; name: string } | null {
  const rows = db.all<{ id: number; name: string }>(
    `SELECT d.id, d.sys_name AS name FROM devices d WHERE d.polled_via NOT IN ${CLOUD_SQL}
        AND (d.management_ip = ? OR d.id IN (SELECT a.device_id FROM device_addresses a WHERE a.address = ?)) LIMIT 2`,
    [address, address],
  );
  return rows.length === 1 ? rows[0]! : null;
}
