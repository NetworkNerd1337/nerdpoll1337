// Prometheus HTTP service discovery (#75): the devices NerdPoll polls over
// SNMP, as the target list Prometheus's http_sd_configs reads. The format is
// Prometheus's own: a JSON array of {targets, labels}, every label value a
// string, and [] when there is no target. Prometheus reads the whole list on
// each refresh; the caller reads it, so this sends nothing anywhere.
import type { Database } from "../db/database.js";
import type { DeviceStatus } from "../devices/store.js";

/** One target group: Prometheus's http_sd format. */
export type PrometheusTargetGroup = { targets: string[]; labels: Record<string, string> };

export type PrometheusQuery = {
  networkId?: number;
  status?: DeviceStatus;
  /** Case is ignored. */
  vendor?: string;
  omitStale?: boolean;
};

type TargetRow = {
  id: number;
  management_ip: string;
  sys_name: string;
  vendor: string;
  platform: string;
  role: string;
  site: string;
  status: DeviceStatus;
  snmp_version: string;
  stale_since: string | null;
  network_name: string;
};

/**
 * One group per device NerdPoll reads over SNMP and has an address for, in
 * network then name order. A device that stopped answering stays a target, with
 * nerdpoll_status unreachable, so a check on it can fail; status=up leaves it out.
 * Credential names and secrets are never in a label.
 */
export function prometheusTargets(db: Database, query: PrometheusQuery): PrometheusTargetGroup[] {
  const where = ["d.polled_via = 'snmp'", "d.management_ip <> ''"];
  const params: (string | number)[] = [];
  if (query.networkId !== undefined) {
    where.push("d.network_id = ?");
    params.push(query.networkId);
  }
  if (query.status) {
    where.push("d.status = ?");
    params.push(query.status);
  }
  if (query.vendor) {
    where.push("d.vendor = ? COLLATE NOCASE");
    params.push(query.vendor);
  }
  if (query.omitStale) where.push("d.stale_since IS NULL");
  const rows = db.all<TargetRow>(
    `SELECT d.id, d.management_ip, d.sys_name, d.vendor, d.platform, d.role, d.site, d.status, d.snmp_version, d.stale_since,
            COALESCE(n.name, '') AS network_name
       FROM devices d LEFT JOIN networks n ON n.id = d.network_id
      WHERE ${where.join(" AND ")}
      ORDER BY n.name COLLATE NOCASE, COALESCE(NULLIF(d.sys_name, ''), d.management_ip) COLLATE NOCASE, d.id`,
    params,
  );
  return rows.map((row) => ({
    targets: [row.management_ip],
    labels: {
      nerdpoll_device: row.sys_name || row.management_ip,
      nerdpoll_device_id: String(row.id),
      nerdpoll_network: row.network_name,
      nerdpoll_site: row.site,
      nerdpoll_role: row.role,
      nerdpoll_vendor: row.vendor,
      nerdpoll_platform: row.platform,
      nerdpoll_status: row.status,
      nerdpoll_stale: row.stale_since === null ? "false" : "true",
      nerdpoll_snmp_version: row.snmp_version,
    },
  }));
}
