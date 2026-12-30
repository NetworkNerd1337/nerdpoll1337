// Ansible dynamic inventory (#75): the devices NerdPoll polls at an address, in
// the JSON an Ansible inventory script prints for --list: one key per group,
// each {hosts}, and _meta.hostvars with every host's variables, so Ansible
// never calls the script with --host. The caller reads it, so this sends
// nothing anywhere.
import type { Database } from "../db/database.js";
import { modelOf, POLLED, type DeviceStatus } from "../devices/store.js";

export type AnsibleQuery = {
  networkId?: number;
  status?: DeviceStatus;
  omitStale?: boolean;
};

/** What a host carries in _meta.hostvars. Never a credential or a credential's name. */
export type AnsibleHostVars = {
  ansible_host: string;
  nerdpoll_device_id: number;
  nerdpoll_network: string;
  nerdpoll_site: string;
  nerdpoll_role: string;
  nerdpoll_vendor: string;
  nerdpoll_platform: string;
  nerdpoll_model: string;
  nerdpoll_os_version: string;
  nerdpoll_status: DeviceStatus;
  nerdpoll_stale: boolean;
  nerdpoll_polled_via: string;
};

export type AnsibleInventory = {
  _meta: { hostvars: Record<string, AnsibleHostVars> };
} & Record<string, { hosts: string[] } | { hostvars: Record<string, AnsibleHostVars> }>;

type HostRow = {
  id: number;
  management_ip: string;
  sys_name: string;
  vendor: string;
  platform: string;
  model: string;
  sys_object_name: string;
  os_version: string;
  role: string;
  site: string;
  status: DeviceStatus;
  stale_since: string | null;
  polled_via: string;
  network_name: string;
};

/** The kinds of group, in the order a host joins them. */
const GROUPS = [
  ["network", (row: HostRow) => row.network_name],
  ["site", (row: HostRow) => row.site],
  ["role", (row: HostRow) => row.role],
  ["vendor", (row: HostRow) => row.vendor],
  ["platform", (row: HostRow) => row.platform],
] as const;

/**
 * A group name Ansible takes without a warning: lower case letters, digits,
 * and underscores, after a prefix that starts it with a letter.
 * "HQ campus" under network is network_hq_campus; "" is no group.
 */
export function groupName(prefix: string, value: string): string | null {
  const safe = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return safe ? `${prefix}_${safe}` : null;
}

/**
 * Every device NerdPoll reads over SNMP, SSH, or gNMI and has a management address
 * for. A host is named by the device's name, or its address when it has none;
 * a name two devices share gets the device ID after it (core1.example.com_12)
 * on each, so no host stands for two devices.
 */
export function ansibleInventory(db: Database, query: AnsibleQuery): AnsibleInventory {
  const where = [POLLED.replace("polled_via", "d.polled_via"), "d.management_ip <> ''"];
  const params: (string | number)[] = [];
  if (query.networkId !== undefined) {
    where.push("d.network_id = ?");
    params.push(query.networkId);
  }
  if (query.status) {
    where.push("d.status = ?");
    params.push(query.status);
  }
  if (query.omitStale) where.push("d.stale_since IS NULL");
  const rows = db.all<HostRow>(
    `SELECT d.id, d.management_ip, d.sys_name, d.vendor, d.platform, d.model, d.sys_object_name, d.os_version, d.role, d.site, d.status, d.stale_since, d.polled_via,
            COALESCE(n.name, '') AS network_name
       FROM devices d LEFT JOIN networks n ON n.id = d.network_id
      WHERE ${where.join(" AND ")}
      ORDER BY COALESCE(NULLIF(d.sys_name, ''), d.management_ip) COLLATE NOCASE, d.id`,
    params,
  );

  const label = (row: HostRow) => row.sys_name || row.management_ip;
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(label(row).toLowerCase(), (counts.get(label(row).toLowerCase()) ?? 0) + 1);

  const hostvars: Record<string, AnsibleHostVars> = {};
  const groups = new Map<string, string[]>();
  for (const row of rows) {
    const host = (counts.get(label(row).toLowerCase()) ?? 0) > 1 ? `${label(row)}_${row.id}` : label(row);
    hostvars[host] = {
      ansible_host: row.management_ip,
      nerdpoll_device_id: row.id,
      nerdpoll_network: row.network_name,
      nerdpoll_site: row.site,
      nerdpoll_role: row.role,
      nerdpoll_vendor: row.vendor,
      nerdpoll_platform: row.platform,
      nerdpoll_model: modelOf(row),
      nerdpoll_os_version: row.os_version,
      nerdpoll_status: row.status,
      nerdpoll_stale: row.stale_since !== null,
      nerdpoll_polled_via: row.polled_via,
    };
    for (const [prefix, value] of GROUPS) {
      const group = groupName(prefix, value(row));
      if (!group) continue;
      const hosts = groups.get(group) ?? [];
      if (!hosts.includes(host)) hosts.push(host);
      groups.set(group, hosts);
    }
  }

  const inventory: AnsibleInventory = { _meta: { hostvars } };
  for (const name of [...groups.keys()].sort()) inventory[name] = { hosts: groups.get(name)! };
  return inventory;
}
