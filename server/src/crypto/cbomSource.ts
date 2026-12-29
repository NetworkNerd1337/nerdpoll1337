import type { Database } from "../db/database.js";
import { buildCbom, type Cbom, type CbomDevice } from "./cbom.js";
import { cryptoFindings } from "./findings.js";
import type { CryptoStore } from "./store.js";
import { cloudTunnels } from "./vpn.js";

/** What a CBOM is made from, gathered from the stores: the networks' endpoints, the devices that run them, their cloud tunnels, and their findings (#183). */
export function cbomOf(db: Database, store: CryptoStore, networks: { id: number; name: string }[], options: { version: string; expiringDays: number; now?: Date; site?: string }): Cbom {
  const scanned = store.lastCompletedScans();
  const ids = new Set(networks.map((network) => network.id));
  const tunnels = cloudTunnels(db, store, { site: options.site }).filter((tunnel) => tunnel.gateway && ids.has(tunnel.gateway.networkId));
  const now = options.now ?? new Date();
  const findings = networks.flatMap((network) => cryptoFindings(db, store, { networkId: network.id, site: options.site }, { now: now.getTime(), expiringDays: options.expiringDays }).items);
  return buildCbom(
    store,
    networks.map((network) => ({ ...network, scannedAt: scanned.get(network.id) ?? null })),
    { version: options.version, site: options.site, now, tunnels, devices: cbomDevices(db, new Set([...ids, ...tunnels.map((tunnel) => tunnel.networkId)])), findings },
  );
}

export function cbomDevices(db: Database, networkIds: Set<number>): CbomDevice[] {
  return db
    .all<{ id: number; name: string; vendor: string; platform: string; model: string; serial: string; os_version: string; management_ip: string; network_id: number; network_name: string | null }>(
      `SELECT d.id, COALESCE(NULLIF(d.sys_name, ''), NULLIF(d.hostname, ''), d.management_ip) AS name, d.vendor, d.platform, d.model, d.serial, d.os_version,
          d.management_ip, d.network_id, n.name AS network_name
         FROM devices d LEFT JOIN networks n ON n.id = d.network_id`,
    )
    .filter((row) => networkIds.has(row.network_id))
    .map((row) => ({
      id: row.id,
      name: row.name || `Device ${row.id}`,
      vendor: row.vendor,
      platform: row.platform,
      model: row.model,
      serial: row.serial,
      osVersion: row.os_version,
      managementIp: row.management_ip,
      networkName: row.network_name ?? "",
    }));
}
