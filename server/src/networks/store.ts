import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import { httpFail } from "../http.js";
import type { CloudProvider } from "../cloud/model.js";
import type { ControllerKind } from "../controllers/products.js";
import type { PortTier } from "../crypto/ports.js";

export type SshMode = "off" | "fallback" | "always";
/** gNMI polling (#156): off, only when SNMP does not answer, or before SNMP. */
export type GnmiMode = "off" | "fallback" | "prefer";
/** What a crypto scan covers: the network's discovered devices, or every target address and its devices (#88). */
export type CryptoScheduleScope = "devices" | "all";
/** devices: addresses NerdPoll polls. A cloud provider or a controller (#305): what NerdPoll reads through its API. */
export type NetworkKind = "devices" | CloudProvider | ControllerKind;

export type NetworkRow = {
  id: number;
  name: string;
  description: string;
  site: string;
  targets: string;
  exclusions: string;
  snmp_credential_ids: string;
  ssh_credential_ids: string;
  ssh_mode: SshMode;
  ssh_discovery: number;
  collect_endpoints: number;
  config_backups: number;
  stale_after_days: number;
  remove_after_days: number;
  omit_stale: number;
  kind: NetworkKind;
  cloud_credential_id: number | null;
  cloud_scope: string;
  include_instances: number;
  snmp_port: number;
  snmp_timeout_ms: number;
  snmp_retries: number;
  concurrency: number;
  crawl_neighbors: number;
  crawl_scope: string;
  crawl_depth: number;
  schedule_enabled: number;
  schedule_minutes: number;
  next_run_at: string | null;
  last_run_at: string | null;
  /** Crypto scans (#88): 1 once an administrator confirmed they are authorized. */
  crypto_allowed: number;
  crypto_authorized_by: string;
  crypto_authorized_at: string | null;
  /** Crypto scans (#92): the port tier, the custom ports, and the crypto scan schedule. */
  crypto_port_tier: PortTier;
  crypto_custom_ports: string;
  crypto_schedule_enabled: number;
  crypto_schedule_minutes: number;
  crypto_schedule_scope: CryptoScheduleScope;
  crypto_next_run_at: string | null;
  crypto_last_run_at: string | null;
  /** Crypto scans (#93): also try UDP: IKE, DTLS, and QUIC. */
  crypto_udp: number;
  /** Network import (#133): the NetBox connection and site it was imported from, or null. */
  netbox_connection_id: number | null;
  netbox_site_id: number | null;
  /** gNMI polling (#156): the mode, the port, and the gNMI credentials to try in order. */
  gnmi_mode: GnmiMode;
  gnmi_port: number;
  gnmi_credential_ids: string;
  /** The nodes that poll the network (#163): node ids, "master", or "all". */
  poll_nodes: string;
  /** Read a device again when it sends a trap or a syslog message about a change (#309). */
  rescan_on_messages: number;
  created_at: string;
  updated_at: string;
};

export type NetworkInput = {
  name: string;
  kind: NetworkKind;
  /** The credential a cloud network reads its account with, or a controller's network its controller (#305). */
  cloudCredentialId: number | null;
  /** What to read, one per line: regions, subscriptions, projects, or a controller's sites or organizations. */
  cloudScope: string;
  /** Add virtual machines to a cloud network, not only network resources. */
  includeInstances: boolean;
  description: string;
  site: string;
  targets: string;
  exclusions: string;
  snmpCredentialIds: number[];
  sshCredentialIds: number[];
  sshMode: SshMode;
  /** Poll a device over SSH when it does not answer SNMP. */
  sshDiscovery: boolean;
  /** Read the switches' forwarding tables for the hosts on their access ports (#34). */
  collectEndpoints: boolean;
  /** Back up each device's configuration over SSH on every scan (#134). */
  configBackups: boolean;
  /** Days without an answer before a device is marked stale (#40). 0: off. */
  staleAfterDays: number;
  /** Days without an answer before a device is removed. 0: off. */
  removeAfterDays: number;
  /** Leave stale devices out of what consumers receive. */
  omitStale: boolean;
  snmpPort: number;
  snmpTimeoutMs: number;
  snmpRetries: number;
  concurrency: number;
  crawlNeighbors: boolean;
  crawlScope: string;
  crawlDepth: number;
  scheduleEnabled: boolean;
  scheduleMinutes: number;
  /** The ports a crypto scan tries (#92): default, extended, custom (the default and cryptoCustomPorts), or all. */
  cryptoPortTier: PortTier;
  /** Ports and ranges, such as `8000-8100, 9999`, for the custom tier. */
  cryptoCustomPorts: string;
  /** A crypto scan on its own schedule, apart from discovery. Needs crypto scans allowed. */
  cryptoScheduleEnabled: boolean;
  cryptoScheduleMinutes: number;
  cryptoScheduleScope: CryptoScheduleScope;
  /** Crypto scans also try UDP (#93): IKE on VPN gateways, DTLS, and QUIC. */
  cryptoUdp: boolean;
  /** gNMI polling (#156): off, fallback (when SNMP does not answer), or prefer (gNMI first, SNMP when gNMI does not answer). */
  gnmiMode: GnmiMode;
  /** The gNMI port, 9339 by default (IANA's). */
  gnmiPort: number;
  /** gNMI credentials, tried in order. */
  gnmiCredentialIds: number[];
  /** The nodes that poll the network (#163): node ids, `master` for whichever master is active, or `all`. */
  pollNodes: string[];
  /** Read a device again when it sends a trap or a syslog message about a change (#309). */
  rescanOnMessages: boolean;
};

export type PublicNetwork = NetworkInput & {
  id: number;
  nextRunAt: string | null;
  lastRunAt: string | null;
  deviceCount: number;
  lastRun: { id: number; status: string; finishedAt: string | null; devicesFound: number } | null;
  /** Crypto scans (#88): allowed, and the administrator who confirmed they are authorized, and when. */
  cryptoAllowed: boolean;
  cryptoAuthorizedBy: string;
  cryptoAuthorizedAt: string | null;
  cryptoNextRunAt: string | null;
  cryptoLastRunAt: string | null;
  /** Network import (#133): the NetBox connection and site the network was imported from. */
  netboxSite: { connectionId: number; siteId: number } | null;
  createdAt: string;
  updatedAt: string;
};

export class NetworkStore {
  constructor(private readonly db: Database) {}

  byId(id: number): NetworkRow | undefined {
    return this.db.get<NetworkRow>("SELECT * FROM networks WHERE id = ?", [id]);
  }

  list(): NetworkRow[] {
    return this.db.all<NetworkRow>("SELECT * FROM networks ORDER BY name COLLATE NOCASE");
  }

  toPublic(row: NetworkRow): PublicNetwork {
    const deviceCount = this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM devices WHERE network_id = ?", [row.id])?.n ?? 0;
    const last = this.db.get<{ id: number; status: string; finished_at: string | null; devices_found: number }>(
      "SELECT id, status, finished_at, devices_found FROM scan_runs WHERE network_id = ? AND only_devices = '' ORDER BY id DESC LIMIT 1",
      [row.id],
    );
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      cloudCredentialId: row.cloud_credential_id,
      cloudScope: row.cloud_scope,
      includeInstances: row.include_instances === 1,
      description: row.description,
      site: row.site,
      targets: row.targets,
      exclusions: row.exclusions,
      snmpCredentialIds: JSON.parse(row.snmp_credential_ids) as number[],
      sshCredentialIds: JSON.parse(row.ssh_credential_ids) as number[],
      sshMode: row.ssh_mode,
      sshDiscovery: row.ssh_discovery === 1,
      collectEndpoints: row.collect_endpoints === 1,
      configBackups: row.config_backups === 1,
      staleAfterDays: row.stale_after_days,
      removeAfterDays: row.remove_after_days,
      omitStale: row.omit_stale === 1,
      snmpPort: row.snmp_port,
      snmpTimeoutMs: row.snmp_timeout_ms,
      snmpRetries: row.snmp_retries,
      concurrency: row.concurrency,
      crawlNeighbors: row.crawl_neighbors === 1,
      crawlScope: row.crawl_scope,
      crawlDepth: row.crawl_depth,
      scheduleEnabled: row.schedule_enabled === 1,
      scheduleMinutes: row.schedule_minutes,
      nextRunAt: row.next_run_at,
      lastRunAt: row.last_run_at,
      deviceCount,
      lastRun: last ? { id: last.id, status: last.status, finishedAt: last.finished_at, devicesFound: last.devices_found } : null,
      cryptoAllowed: row.crypto_allowed === 1,
      cryptoAuthorizedBy: row.crypto_authorized_by,
      cryptoAuthorizedAt: row.crypto_authorized_at,
      cryptoPortTier: row.crypto_port_tier,
      cryptoCustomPorts: row.crypto_custom_ports,
      cryptoScheduleEnabled: row.crypto_schedule_enabled === 1,
      cryptoScheduleMinutes: row.crypto_schedule_minutes,
      cryptoScheduleScope: row.crypto_schedule_scope,
      cryptoNextRunAt: row.crypto_next_run_at,
      cryptoLastRunAt: row.crypto_last_run_at,
      cryptoUdp: row.crypto_udp === 1,
      gnmiMode: row.gnmi_mode,
      gnmiPort: row.gnmi_port,
      gnmiCredentialIds: JSON.parse(row.gnmi_credential_ids) as number[],
      pollNodes: JSON.parse(row.poll_nodes) as string[],
      rescanOnMessages: row.rescan_on_messages === 1,
      netboxSite: row.netbox_connection_id !== null && row.netbox_site_id !== null ? { connectionId: row.netbox_connection_id, siteId: row.netbox_site_id } : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private values(input: NetworkInput): unknown[] {
    return [
      input.name,
      input.description,
      input.site,
      input.targets,
      input.exclusions,
      JSON.stringify(input.snmpCredentialIds),
      JSON.stringify(input.sshCredentialIds),
      input.sshMode,
      input.sshDiscovery ? 1 : 0,
      input.snmpPort,
      input.snmpTimeoutMs,
      input.snmpRetries,
      input.concurrency,
      input.crawlNeighbors ? 1 : 0,
      input.crawlScope,
      input.crawlDepth,
      input.scheduleEnabled ? 1 : 0,
      input.scheduleMinutes,
      input.cloudCredentialId,
      input.cloudScope,
      input.includeInstances ? 1 : 0,
      input.collectEndpoints ? 1 : 0,
      input.staleAfterDays,
      input.removeAfterDays,
      input.omitStale ? 1 : 0,
      input.cryptoPortTier,
      input.cryptoCustomPorts,
      input.cryptoScheduleEnabled ? 1 : 0,
      input.cryptoScheduleMinutes,
      input.cryptoScheduleScope,
      input.cryptoUdp ? 1 : 0,
      input.configBackups ? 1 : 0,
      input.gnmiMode,
      input.gnmiPort,
      JSON.stringify(input.gnmiCredentialIds),
      JSON.stringify(input.pollNodes),
      input.rescanOnMessages ? 1 : 0,
    ];
  }

  private nextRun(input: NetworkInput, from = Date.now()): string | null {
    return input.scheduleEnabled ? new Date(from + input.scheduleMinutes * 60 * 1000).toISOString() : null;
  }

  private nextCryptoRun(input: NetworkInput, from = Date.now()): string | null {
    return input.cryptoScheduleEnabled ? new Date(from + input.cryptoScheduleMinutes * 60 * 1000).toISOString() : null;
  }

  create(input: NetworkInput): NetworkRow {
    if (this.db.get("SELECT id FROM networks WHERE name = ? COLLATE NOCASE", [input.name])) {
      httpFail("conflict", "A network with that name already exists.");
    }
    const now = nowIso();
    const { lastInsertRowid } = this.db.run(
      `INSERT INTO networks (name, description, site, targets, exclusions, snmp_credential_ids, ssh_credential_ids, ssh_mode, ssh_discovery,
         snmp_port, snmp_timeout_ms, snmp_retries, concurrency, crawl_neighbors, crawl_scope, crawl_depth, schedule_enabled,
         schedule_minutes, cloud_credential_id, cloud_scope, include_instances, collect_endpoints, stale_after_days, remove_after_days, omit_stale,
         crypto_port_tier, crypto_custom_ports, crypto_schedule_enabled, crypto_schedule_minutes, crypto_schedule_scope, crypto_udp, config_backups, gnmi_mode,
         gnmi_port, gnmi_credential_ids, poll_nodes, rescan_on_messages, kind, next_run_at, crypto_next_run_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [...this.values(input), input.kind, this.nextRun(input), this.nextCryptoRun(input), now, now] as never[],
    );
    return this.byId(lastInsertRowid)!;
  }

  update(id: number, input: NetworkInput): NetworkRow {
    const existing = this.byId(id) ?? httpFail("not_found", "Network not found.");
    if (existing.kind !== input.kind) httpFail("invalid", "kind: A network's kind cannot change. Create a new network instead.");
    if (this.db.get("SELECT id FROM networks WHERE name = ? COLLATE NOCASE AND id <> ?", [input.name, id])) {
      httpFail("conflict", "A network with that name already exists.");
    }
    const scheduleChanged =
      existing.schedule_enabled !== (input.scheduleEnabled ? 1 : 0) || existing.schedule_minutes !== input.scheduleMinutes;
    const nextRunAt = scheduleChanged ? this.nextRun(input) : input.scheduleEnabled ? existing.next_run_at ?? this.nextRun(input) : null;
    const cryptoChanged =
      existing.crypto_schedule_enabled !== (input.cryptoScheduleEnabled ? 1 : 0) || existing.crypto_schedule_minutes !== input.cryptoScheduleMinutes;
    const cryptoNextRunAt = cryptoChanged
      ? this.nextCryptoRun(input)
      : input.cryptoScheduleEnabled
        ? existing.crypto_next_run_at ?? this.nextCryptoRun(input)
        : null;
    this.db.run(
      `UPDATE networks SET name = ?, description = ?, site = ?, targets = ?, exclusions = ?, snmp_credential_ids = ?,
         ssh_credential_ids = ?, ssh_mode = ?, ssh_discovery = ?, snmp_port = ?, snmp_timeout_ms = ?, snmp_retries = ?, concurrency = ?,
         crawl_neighbors = ?, crawl_scope = ?, crawl_depth = ?, schedule_enabled = ?, schedule_minutes = ?, cloud_credential_id = ?,
         cloud_scope = ?, include_instances = ?, collect_endpoints = ?, stale_after_days = ?, remove_after_days = ?, omit_stale = ?,
         crypto_port_tier = ?, crypto_custom_ports = ?, crypto_schedule_enabled = ?, crypto_schedule_minutes = ?, crypto_schedule_scope = ?,
         crypto_udp = ?, config_backups = ?, gnmi_mode = ?, gnmi_port = ?, gnmi_credential_ids = ?, poll_nodes = ?, rescan_on_messages = ?, next_run_at = ?, crypto_next_run_at = ?, updated_at = ? WHERE id = ?`,
      [...this.values(input), nextRunAt, cryptoNextRunAt, nowIso(), id] as never[],
    );
    return this.byId(id)!;
  }

  /**
   * Take the nodes that left the cluster off every network (#163); `ids` are the ones still in it. A network that only
   * a node that left polled is left with none, so its scans say so rather than read it from somewhere else.
   */
  keepNodes(ids: string[]): void {
    const known = new Set(["master", "all", ...ids]);
    for (const row of this.list()) {
      const nodes = JSON.parse(row.poll_nodes) as string[];
      const kept = nodes.filter((id) => known.has(id));
      if (kept.length < nodes.length) this.db.run("UPDATE networks SET poll_nodes = ? WHERE id = ?", [JSON.stringify(kept), row.id]);
    }
  }

  /** A new cluster (#163): the master polls every network, as it did on its own. What an earlier cluster chose is gone. */
  resetNodes(): void {
    this.db.run(`UPDATE networks SET poll_nodes = '["master"]'`);
  }

  /** Remember the NetBox site a network was imported from (#133). */
  setNetboxSite(id: number, connectionId: number, siteId: number): void {
    this.db.run("UPDATE networks SET netbox_connection_id = ?, netbox_site_id = ? WHERE id = ?", [connectionId, siteId, id]);
  }

  /** Allow or stop crypto scans (#88). Allowing records who confirmed they are authorized, and when. Returns whether it changed. */
  setCryptoAllowed(id: number, allowed: boolean, by: string): boolean {
    const row = this.byId(id) ?? httpFail("not_found", "Network not found.");
    if ((row.crypto_allowed === 1) === allowed) return false;
    if (allowed) this.db.run("UPDATE networks SET crypto_allowed = 1, crypto_authorized_by = ?, crypto_authorized_at = ? WHERE id = ?", [by, nowIso(), id]);
    // Revoking also stops the crypto scan schedule: nothing may scan the network until an administrator allows it again.
    else {
      this.db.run(
        "UPDATE networks SET crypto_allowed = 0, crypto_authorized_by = '', crypto_authorized_at = NULL, crypto_schedule_enabled = 0, crypto_next_run_at = NULL WHERE id = ?",
        [id],
      );
    }
    return true;
  }

  delete(id: number): NetworkRow {
    const row = this.byId(id) ?? httpFail("not_found", "Network not found.");
    this.db.run("DELETE FROM networks WHERE id = ?", [id]);
    return row;
  }

  /** Networks whose schedule is due. */
  due(now = nowIso()): NetworkRow[] {
    return this.db.all<NetworkRow>("SELECT * FROM networks WHERE schedule_enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?", [now]);
  }

  /** Networks of devices whose crypto scan schedule is due, crypto scans allowed (#92). */
  cryptoDue(now = nowIso()): NetworkRow[] {
    return this.db.all<NetworkRow>(
      `SELECT * FROM networks WHERE kind = 'devices' AND crypto_allowed = 1 AND crypto_schedule_enabled = 1
         AND crypto_next_run_at IS NOT NULL AND crypto_next_run_at <= ?`,
      [now],
    );
  }

  /** A crypto scan of the network started (or was due and one was running): the next is one interval on. */
  markCryptoRun(id: number, startedAt: string): void {
    const row = this.byId(id);
    if (!row) return;
    const next = row.crypto_schedule_enabled ? new Date(Date.parse(startedAt) + row.crypto_schedule_minutes * 60 * 1000).toISOString() : null;
    this.db.run("UPDATE networks SET crypto_last_run_at = ?, crypto_next_run_at = ? WHERE id = ?", [startedAt, next, id]);
  }

  markRun(id: number, startedAt: string): void {
    const row = this.byId(id);
    if (!row) return;
    const next = row.schedule_enabled ? new Date(Date.parse(startedAt) + row.schedule_minutes * 60 * 1000).toISOString() : null;
    this.db.run("UPDATE networks SET last_run_at = ?, next_run_at = ? WHERE id = ?", [startedAt, next, id]);
  }
}
