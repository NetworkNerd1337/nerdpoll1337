/**
 * NetBox outputs (#75): NerdPoll creates and updates NetBox objects through
 * NetBox's REST API, after each scan or with Sync now. A connection's API
 * token is a SecretBox value, never returned; its address holds no secret and
 * is shown. The sync itself is ./netboxSync.ts; the HTTP client ./netbox.ts.
 *
 * One sync at a time per connection: a sync asked for while one runs waits
 * for it, then runs with the inventory as it is then.
 */
import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import type { DeviceStore } from "../devices/store.js";
import { errorSummary, httpFail } from "../http.js";
import { logger } from "../logger.js";
import type { NetworkStore } from "../networks/store.js";
import type { SecretBox } from "../security/secretBox.js";
import { NetboxClient, NetboxError, checkNetboxUrl } from "./netbox.js";
import { syncNetbox, type SyncCounts, type SyncReport } from "./netboxSync.js";
import type { NetboxPrefix, NetboxSite } from "../networks/import.js";
import { buildTopology } from "./topology.js";

export type NetboxRow = {
  id: number;
  name: string;
  base_url: string;
  token_enc: string | null;
  allow_http: number;
  enabled: number;
  sync_after_scans: number;
  all_networks: number;
  /** JSON: number[]. */
  network_ids: string;
  delete_removed: number;
  netbox_version: string;
  last_sync_at: string | null;
  last_sync_status: string;
  last_sync_message: string;
  /** JSON: SyncCounts. */
  last_sync_counts: string;
  created_at: string;
  updated_at: string;
};

export type PublicNetbox = {
  id: number;
  name: string;
  baseUrl: string;
  hasToken: boolean;
  allowHttp: boolean;
  enabled: boolean;
  syncAfterScans: boolean;
  allNetworks: boolean;
  /** The chosen networks that still exist, when allNetworks is false. */
  networkIds: number[];
  deleteRemoved: boolean;
  /** NetBox's version, as the last test or sync read it. */
  netboxVersion: string;
  lastSyncAt: string | null;
  /** '', ok, partial, or failed. */
  lastSyncStatus: string;
  lastSyncMessage: string;
  lastSyncCounts: SyncCounts | null;
  createdAt: string;
  updatedAt: string;
};

export type NetboxInput = {
  name: string;
  /** Required to create. */
  url: string;
  /** Required to create. Empty on update keeps the stored token. */
  token: string;
  allowHttp: boolean;
  enabled: boolean;
  syncAfterScans: boolean;
  allNetworks: boolean;
  networkIds: number[];
  deleteRemoved: boolean;
};

export type NetboxTestResult = { ok: boolean; message: string; version: string };

/** The network whose scan started a sync; null for Sync now. */
export type NetboxSyncSource = { id: number; name: string } | null;

export class NetboxStore {
  /** How long one request to NetBox may take. */
  timeoutMs = 30_000;
  /** A sync that wrote, or tried to write, ended (#119): ok, partial (NetBox refused objects), or failed. Dry runs are not told. */
  onFinished?: (row: NetboxRow, status: SyncReport["status"]) => void;
  /** A sync that ended partial or failed (#119), with what went wrong. */
  onFailed?: (row: NetboxRow, source: NetboxSyncSource, message: string) => void;
  readonly #running = new Map<number, Promise<unknown>>();
  readonly #background = new Set<Promise<unknown>>();

  constructor(
    private readonly db: Database,
    private readonly box: SecretBox,
    private readonly networks: NetworkStore,
    private readonly devices: DeviceStore,
  ) {}

  private tokenContext = (id: number) => `netbox_connections:${id}:token`;

  byId(id: number): NetboxRow | undefined {
    return this.db.get<NetboxRow>("SELECT * FROM netbox_connections WHERE id = ?", [id]);
  }

  list(): NetboxRow[] {
    return this.db.all<NetboxRow>("SELECT * FROM netbox_connections ORDER BY name COLLATE NOCASE");
  }

  /** The chosen networks that still exist. */
  private chosen(row: NetboxRow): number[] {
    return (JSON.parse(row.network_ids) as number[]).filter((id) => this.networks.byId(id) !== undefined);
  }

  covers(row: NetboxRow, networkId: number): boolean {
    return row.all_networks === 1 || (JSON.parse(row.network_ids) as number[]).includes(networkId);
  }

  toPublic(row: NetboxRow): PublicNetbox {
    const counts = JSON.parse(row.last_sync_counts) as Partial<SyncCounts>;
    return {
      id: row.id,
      name: row.name,
      baseUrl: row.base_url,
      hasToken: row.token_enc !== null,
      allowHttp: row.allow_http === 1,
      enabled: row.enabled === 1,
      syncAfterScans: row.sync_after_scans === 1,
      allNetworks: row.all_networks === 1,
      networkIds: row.all_networks === 1 ? [] : this.chosen(row),
      deleteRemoved: row.delete_removed === 1,
      netboxVersion: row.netbox_version,
      lastSyncAt: row.last_sync_at,
      lastSyncStatus: row.last_sync_status,
      lastSyncMessage: row.last_sync_message,
      lastSyncCounts: typeof counts.created === "number" ? (counts as SyncCounts) : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private nameTaken(name: string, id = 0): void {
    if (this.db.get("SELECT id FROM netbox_connections WHERE name = ? COLLATE NOCASE AND id <> ?", [name, id])) {
      httpFail("conflict", "A NetBox connection with that name already exists.");
    }
  }

  private networkColumn(input: NetboxInput): string {
    if (input.allNetworks) return "[]";
    const ids = [...new Set(input.networkIds)];
    if (ids.length === 0) httpFail("invalid", "networkIds: Choose at least one network, or sync every network.");
    for (const id of ids) if (!this.networks.byId(id)) httpFail("invalid", `networkIds: Network ${id} does not exist.`);
    return JSON.stringify(ids);
  }

  create(input: NetboxInput): NetboxRow {
    this.nameTaken(input.name);
    if (!input.url.trim()) httpFail("invalid", "url: Enter NetBox's address.");
    if (!input.token) httpFail("invalid", "token: Enter the NetBox API token.");
    const url = checkNetboxUrl(input.url, input.allowHttp);
    const networkIds = this.networkColumn(input);
    return this.db.transaction(() => {
      const now = nowIso();
      const { lastInsertRowid: id } = this.db.run(
        `INSERT INTO netbox_connections (name, base_url, allow_http, enabled, sync_after_scans, all_networks, network_ids, delete_removed, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          input.name,
          url,
          input.allowHttp ? 1 : 0,
          input.enabled ? 1 : 0,
          input.syncAfterScans ? 1 : 0,
          input.allNetworks ? 1 : 0,
          networkIds,
          input.deleteRemoved ? 1 : 0,
          now,
          now,
        ],
      );
      this.db.run("UPDATE netbox_connections SET token_enc = ? WHERE id = ?", [this.box.encrypt(input.token, this.tokenContext(id)), id]);
      return this.byId(id)!;
    });
  }

  /** Change a connection. Returns what changed, for the audit log. */
  update(id: number, input: NetboxInput): { row: NetboxRow; changed: string[] } {
    const existing = this.byId(id) ?? httpFail("not_found", "NetBox connection not found.");
    this.nameTaken(input.name, id);
    // The address is checked again: turning plain HTTP off must not leave an http:// connection.
    const url = checkNetboxUrl(input.url.trim() || existing.base_url, input.allowHttp);
    const networkIds = this.networkColumn(input);
    const changed: string[] = [];
    if (url !== existing.base_url) changed.push("address changed");
    if (input.deleteRemoved !== (existing.delete_removed === 1)) changed.push(input.deleteRemoved ? "delete removed devices on" : "delete removed devices off");
    this.db.transaction(() => {
      this.db.run(
        `UPDATE netbox_connections SET name = ?, base_url = ?, allow_http = ?, enabled = ?, sync_after_scans = ?, all_networks = ?, network_ids = ?,
           delete_removed = ?, updated_at = ? WHERE id = ?`,
        [
          input.name,
          url,
          input.allowHttp ? 1 : 0,
          input.enabled ? 1 : 0,
          input.syncAfterScans ? 1 : 0,
          input.allNetworks ? 1 : 0,
          networkIds,
          input.deleteRemoved ? 1 : 0,
          nowIso(),
          id,
        ],
      );
      if (input.token) {
        this.db.run("UPDATE netbox_connections SET token_enc = ? WHERE id = ?", [this.box.encrypt(input.token, this.tokenContext(id)), id]);
        changed.push("token replaced");
      }
    });
    return { row: this.byId(id)!, changed };
  }

  delete(id: number): NetboxRow {
    const row = this.byId(id) ?? httpFail("not_found", "NetBox connection not found.");
    this.db.run("DELETE FROM netbox_connections WHERE id = ?", [id]);
    return row;
  }

  /** A client for the connection. Refuses when the stored token cannot be read. */
  private client(row: NetboxRow): NetboxClient {
    let token: string | null;
    try {
      token = this.box.decryptOptional(row.token_enc, this.tokenContext(row.id));
    } catch {
      httpFail("invalid", "The stored token cannot be read with this encryption key. Enter it again in Edit.");
    }
    if (!token) httpFail("invalid", "This connection has no API token. Enter it in Edit.");
    return new NetboxClient(row.base_url, token, this.timeoutMs);
  }

  /** Reach NetBox, read its version, and check the token can read devices. Writes nothing. */
  async test(id: number): Promise<NetboxTestResult> {
    const row = this.byId(id) ?? httpFail("not_found", "NetBox connection not found.");
    const client = this.client(row);
    try {
      const { version, message } = await client.check();
      this.db.run("UPDATE netbox_connections SET netbox_version = ? WHERE id = ?", [version, id]);
      return { ok: true, version, message };
    } catch (error) {
      return { ok: false, version: "", message: error instanceof NetboxError ? error.message : errorSummary(error) };
    }
  }

  /**
   * NetBox's sites and prefixes, for the network import (#133): read only, every page. `tag` keeps the sites with
   * that tag; `activeOnly` keeps active sites and prefixes. A prefix belongs to the site of its scope (NetBox 4.2
   * and later) or its site (earlier). A refusal says what the token's user needs.
   */
  async readSites(id: number, options: { tag: string; activeOnly: boolean }): Promise<{ connection: NetboxRow; sites: NetboxSite[]; prefixes: NetboxPrefix[] }> {
    const row = this.byId(id) ?? httpFail("not_found", "NetBox connection not found.");
    const client = this.client(row);
    const status: Record<string, string> = options.activeOnly ? { status: "active" } : {};
    try {
      type Site = { id: number; name?: string; description?: string };
      type Prefix = { prefix?: string; site?: { id?: number } | null; scope_type?: string | null; scope_id?: number | null; scope?: { id?: number } | null };
      const sites = await client.list<Site>("/api/dcim/sites/", { ...status, ...(options.tag ? { tag: options.tag } : {}) });
      const prefixes = await client.list<Prefix>("/api/ipam/prefixes/", status);
      return {
        connection: row,
        sites: sites.filter((site) => typeof site.name === "string" && site.name.trim()).map((site) => ({ id: site.id, name: site.name!, description: site.description ?? "" })),
        prefixes: prefixes
          .filter((prefix) => typeof prefix.prefix === "string")
          .map((prefix) => ({
            prefix: prefix.prefix!,
            siteId: prefix.scope_type === "dcim.site" ? (prefix.scope_id ?? prefix.scope?.id ?? null) : (prefix.site?.id ?? null),
          })),
      };
    } catch (error) {
      if (error instanceof NetboxError && (error.status === 401 || error.status === 403)) {
        httpFail("upstream", `NetBox refused to list its sites or prefixes (${error.status}). Give the token's NetBox user View on DCIM › Site and IPAM › Prefix, then try again.`);
      }
      if (error instanceof NetboxError && error.status === 400 && options.tag) httpFail("invalid", `tag: NetBox has no tag with the slug ${options.tag}.`);
      httpFail("upstream", error instanceof NetboxError ? error.message : `NetBox could not be read: ${errorSummary(error)}`);
    }
  }

  /** The networks a connection takes, in name order. */
  private networksOf(row: NetboxRow) {
    return this.networks.list().filter((network) => this.covers(row, network.id));
  }

  /**
   * Sync, or with `dryRun` only work out what a sync would do. Builds one
   * topology of every network the connection takes, so cables between two of
   * them are made. A network that leaves stale devices out of outputs has its
   * stale devices left alone in NetBox.
   */
  async run(id: number, dryRun: boolean, source: NetboxSyncSource = null): Promise<SyncReport> {
    const before = this.#running.get(id);
    const job = (async () => {
      await before?.catch(() => undefined);
      return this.runNow(id, dryRun, source);
    })();
    this.#running.set(id, job);
    try {
      return await job;
    } finally {
      if (this.#running.get(id) === job) this.#running.delete(id);
    }
  }

  private async runNow(id: number, dryRun: boolean, source: NetboxSyncSource): Promise<SyncReport> {
    const row = this.byId(id) ?? httpFail("not_found", "NetBox connection not found.");
    if (!dryRun && !row.enabled) httpFail("conflict", "This NetBox connection is turned off.");
    let client: NetboxClient;
    try {
      client = this.client(row);
    } catch (error) {
      // A token that is missing or cannot be read stops every sync until it is entered again: say so.
      if (!dryRun) this.finished(row, source, "failed", error instanceof Error ? error.message : String(error), null);
      throw error;
    }
    const networks = this.networksOf(row);
    const topology = buildTopology(this.devices, networks);
    const omitting = new Set(networks.filter((network) => network.omit_stale === 1).map((network) => network.id));
    const networkNames = new Map(networks.map((network) => [network.id, network.name]));
    const networkSites = new Map(networks.map((network) => [network.id, network.site]));
    const report = await syncNetbox(client, topology, {
      dryRun,
      deleteRemoved: row.delete_removed === 1,
      leaveAlone: (device) => device.staleSince !== null && device.networkId !== null && omitting.has(device.networkId),
      networkName: (networkId) => (networkId === null ? "" : (networkNames.get(networkId) ?? "")),
      networkSite: (networkId) => (networkId === null ? "" : (networkSites.get(networkId) ?? "")),
      exists: (deviceId) => this.devices.byId(deviceId) !== undefined,
      agedOut: (deviceId) => this.devices.agedOut(deviceId),
    });
    if (report.version) this.db.run("UPDATE netbox_connections SET netbox_version = ? WHERE id = ?", [report.version, id]);
    if (!dryRun) this.finished(row, source, report.status, report.message, report.counts);
    return report;
  }

  /** Record how a sync that was not a dry run ended, and tell the metrics and webhooks. */
  private finished(row: NetboxRow, source: NetboxSyncSource, status: SyncReport["status"], message: string, counts: SyncReport["counts"] | null): void {
    this.db.run("UPDATE netbox_connections SET last_sync_at = ?, last_sync_status = ?, last_sync_message = ?, last_sync_counts = ? WHERE id = ?", [
      nowIso(),
      status,
      message.slice(0, 1000),
      counts ? JSON.stringify(counts) : "{}",
      row.id,
    ]);
    this.onFinished?.(row, status);
    if (status !== "ok") this.onFailed?.(row, source, message);
  }

  /** After a completed scan: sync every enabled connection that syncs after scans and takes the network. */
  afterScan(networkId: number): void {
    for (const row of this.list().filter((item) => item.enabled === 1 && item.sync_after_scans === 1 && this.covers(item, networkId))) {
      const network = this.networks.byId(networkId);
      const job = this.run(row.id, false, network ? { id: network.id, name: network.name } : null)
        .then((report) => {
          if (report.status !== "ok") logger.warn("NetBox sync after a scan did not finish cleanly", { connection: row.name, status: report.status });
        })
        .catch((error: unknown) => logger.warn("NetBox sync after a scan failed", { connection: row.name, error: errorSummary(error) }));
      this.#background.add(job);
      void job.finally(() => this.#background.delete(job));
    }
  }

  /** Resolves when no sync is running. */
  async idle(): Promise<void> {
    while (this.#background.size > 0 || this.#running.size > 0) {
      await Promise.allSettled([...this.#background, ...this.#running.values()]);
    }
  }
}
