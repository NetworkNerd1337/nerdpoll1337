import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import { withoutStale, type DeviceStore } from "../devices/store.js";
import { errorSummary, httpFail } from "../http.js";
import { logger } from "../logger.js";
import type { NetworkStore } from "../networks/store.js";
import type { SecretBox } from "../security/secretBox.js";
import { buildNetworkJson } from "./networkJson.js";
import { diagramPath, GROUP_BY_FOR_VIEW, upsertNetworkDiagram, whoami, type DiagramLayout, type Direction, type GroupBy } from "./nerdgram.js";

export type View = "l2" | "l3" | "layered";

export type ConsumerRow = {
  id: number;
  kind: "nerdgram";
  name: string;
  base_url: string;
  token_enc: string | null;
  enabled: number;
  auto_sync: number;
  folder: string;
  view: View;
  last_sync_at: string | null;
  last_sync_status: string;
  last_sync_message: string;
  /** The combined diagram's name (#54), '' for none. */
  combined_name: string;
  /** Its networks' ids, a JSON array. */
  combined_network_ids: string;
  /** 1: every network, including ones added later; 0: those in network_ids, a JSON array (#117). */
  all_networks: number;
  network_ids: string;
  group_by: GroupBy;
  direction: Direction;
  include_down: number;
  allow_http: number;
  created_at: string;
  updated_at: string;
};

/** One diagram of several networks (#54), sent beside each network's own. */
export type Combined = { name: string; networkIds: number[] };

export type PublicConsumer = {
  id: number;
  kind: "nerdgram";
  name: string;
  baseUrl: string;
  hasToken: boolean;
  enabled: boolean;
  autoSync: boolean;
  folder: string;
  view: View;
  lastSyncAt: string | null;
  lastSyncStatus: string;
  lastSyncMessage: string;
  /** The combined diagram, with only networks that still exist; null for none. */
  combined: Combined | null;
  /** Every network, or only networkIds: the chosen networks that still exist. */
  allNetworks: boolean;
  networkIds: number[];
  groupBy: GroupBy;
  direction: Direction;
  includeDown: boolean;
  allowHttp: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ConsumerInput = {
  name: string;
  baseUrl: string;
  token?: string | null;
  enabled: boolean;
  autoSync: boolean;
  folder: string;
  view: View;
  combined?: Combined | null;
  allNetworks: boolean;
  networkIds: number[];
  groupBy: GroupBy;
  direction: Direction;
  includeDown: boolean;
  allowHttp: boolean;
};

/** One diagram sent. For the combined diagram networkId is null, networkName is its name, and combined is true. */
export type SyncResult = { networkId: number | null; networkName: string; path: string; ok: boolean; message: string; combined?: boolean };

const sameDiagram = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Apps NerdPoll feeds. NerdGram1337 is the first kind. Each consumer has its
 * own address and token, so one NerdPoll can feed more than one NerdGram.
 */
export class ConsumerStore {
  /** Told of each network a sync could not send, for webhooks (#42). */
  onSyncFailed?: (consumer: string, failed: SyncResult[]) => void;
  /** Told how each sync went, for the metrics (#50). */
  onSyncFinished?: (consumer: { id: number; created_at: string }, status: "ok" | "partial" | "failed") => void;

  constructor(
    private readonly db: Database,
    private readonly box: SecretBox,
    private readonly networks: NetworkStore,
    private readonly devices: DeviceStore,
  ) {}

  private tokenContext(id: number): string {
    return `consumers:${id}:token`;
  }

  byId(id: number): ConsumerRow | undefined {
    return this.db.get<ConsumerRow>("SELECT * FROM consumers WHERE id = ?", [id]);
  }

  list(): ConsumerRow[] {
    return this.db.all<ConsumerRow>("SELECT * FROM consumers ORDER BY name COLLATE NOCASE");
  }

  toPublic(row: ConsumerRow): PublicConsumer {
    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      baseUrl: row.base_url,
      hasToken: row.token_enc !== null,
      enabled: row.enabled === 1,
      autoSync: row.auto_sync === 1,
      folder: row.folder,
      view: row.view,
      lastSyncAt: row.last_sync_at,
      lastSyncStatus: row.last_sync_status,
      lastSyncMessage: row.last_sync_message,
      combined: this.combinedOf(row),
      allNetworks: row.all_networks === 1,
      networkIds: row.all_networks === 1 ? [] : this.chosen(row),
      groupBy: row.group_by,
      direction: row.direction,
      includeDown: row.include_down === 1,
      allowHttp: row.allow_http === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /** The chosen networks that still exist. */
  private chosen(row: ConsumerRow): number[] {
    return (JSON.parse(row.network_ids) as number[]).filter((id) => this.networks.byId(id) !== undefined);
  }

  /** Whether the connection sends a network's own diagram. */
  covers(row: ConsumerRow, networkId: number): boolean {
    return row.all_networks === 1 || (JSON.parse(row.network_ids) as number[]).includes(networkId);
  }

  /** How the connection's diagrams are laid out. */
  layout(row: ConsumerRow): DiagramLayout {
    return { view: row.view, groupBy: row.group_by, direction: row.direction, includeDown: row.include_down === 1 };
  }

  /** Check the networks and layout before they are saved. Returns the network_ids column. */
  private checked(input: ConsumerInput): string {
    if (!GROUP_BY_FOR_VIEW[input.view].includes(input.groupBy)) {
      httpFail(
        "invalid",
        input.view === "layered"
          ? "groupBy: The layered view tags site, VRF, and VLAN instead of grouping. Choose no grouping, or another view."
          : `groupBy: The ${input.view === "l2" ? "Layer 2" : "Layer 3"} view groups by ${GROUP_BY_FOR_VIEW[input.view].filter(Boolean).join(", ")}.`,
      );
    }
    if (input.allNetworks) return "[]";
    const ids = [...new Set(input.networkIds)];
    if (ids.length === 0) httpFail("invalid", "networkIds: Choose at least one network, or send every network.");
    for (const id of ids) if (!this.networks.byId(id)) httpFail("invalid", `networkIds: Network ${id} does not exist.`);
    return JSON.stringify(ids);
  }

  /** The combined diagram as stored, without networks deleted since; null for none. */
  combinedOf(row: ConsumerRow): Combined | null {
    if (!row.combined_name) return null;
    const ids = (JSON.parse(row.combined_network_ids) as number[]).filter((id) => this.networks.byId(id) !== undefined);
    return { name: row.combined_name, networkIds: ids };
  }

  /** Check a combined diagram before it is saved. Returns the columns to store. */
  private combinedColumns(input: ConsumerInput): [string, string] {
    if (!input.combined) return ["", "[]"];
    const ids = [...new Set(input.combined.networkIds)];
    if (ids.length < 2) httpFail("invalid", "combined: Choose at least two networks for a combined diagram.");
    for (const id of ids) if (!this.networks.byId(id)) httpFail("invalid", `combined: Network ${id} does not exist.`);
    const path = diagramPath(input.folder, input.combined.name);
    const clash = this.networks.list().find((network) => sameDiagram(diagramPath(input.folder, network.name), path));
    if (clash) httpFail("conflict", `combined: The network ${clash.name} has the same diagram, ${path}. Give the combined diagram another name.`);
    return [input.combined.name, JSON.stringify(ids)];
  }

  create(input: ConsumerInput): ConsumerRow {
    if (this.db.get("SELECT id FROM consumers WHERE name = ? COLLATE NOCASE", [input.name])) httpFail("conflict", "A NerdGram connection with that name already exists.");
    if (!input.token) httpFail("invalid", "token: Enter the NerdGram API token.");
    const networkIds = this.checked(input);
    const [combinedName, combinedIds] = this.combinedColumns(input);
    return this.db.transaction(() => {
      const now = nowIso();
      const { lastInsertRowid: id } = this.db.run(
        `INSERT INTO consumers (kind, name, base_url, enabled, auto_sync, folder, view, combined_name, combined_network_ids,
           all_networks, network_ids, group_by, direction, include_down, allow_http, created_at, updated_at)
         VALUES ('nerdgram', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          input.name,
          input.baseUrl,
          input.enabled ? 1 : 0,
          input.autoSync ? 1 : 0,
          input.folder,
          input.view,
          combinedName,
          combinedIds,
          input.allNetworks ? 1 : 0,
          networkIds,
          input.groupBy,
          input.direction,
          input.includeDown ? 1 : 0,
          input.allowHttp ? 1 : 0,
          now,
          now,
        ],
      );
      this.db.run("UPDATE consumers SET token_enc = ? WHERE id = ?", [this.box.encrypt(input.token!, this.tokenContext(id)), id]);
      return this.byId(id)!;
    });
  }

  update(id: number, input: ConsumerInput): ConsumerRow {
    if (!this.byId(id)) httpFail("not_found", "NerdGram connection not found.");
    if (this.db.get("SELECT id FROM consumers WHERE name = ? COLLATE NOCASE AND id <> ?", [input.name, id])) {
      httpFail("conflict", "A NerdGram connection with that name already exists.");
    }
    const networkIds = this.checked(input);
    const [combinedName, combinedIds] = this.combinedColumns(input);
    this.db.run(
      `UPDATE consumers SET name = ?, base_url = ?, enabled = ?, auto_sync = ?, folder = ?, view = ?, combined_name = ?, combined_network_ids = ?,
         all_networks = ?, network_ids = ?, group_by = ?, direction = ?, include_down = ?, allow_http = ?, updated_at = ? WHERE id = ?`,
      [
        input.name,
        input.baseUrl,
        input.enabled ? 1 : 0,
        input.autoSync ? 1 : 0,
        input.folder,
        input.view,
        combinedName,
        combinedIds,
        input.allNetworks ? 1 : 0,
        networkIds,
        input.groupBy,
        input.direction,
        input.includeDown ? 1 : 0,
        input.allowHttp ? 1 : 0,
        nowIso(),
        id,
      ],
    );
    if (input.token) this.db.run("UPDATE consumers SET token_enc = ? WHERE id = ?", [this.box.encrypt(input.token, this.tokenContext(id)), id]);
    return this.byId(id)!;
  }

  delete(id: number): ConsumerRow {
    const row = this.byId(id) ?? httpFail("not_found", "NerdGram connection not found.");
    this.db.run("DELETE FROM consumers WHERE id = ?", [id]);
    return row;
  }

  private token(row: ConsumerRow): string {
    const token = this.box.decryptOptional(row.token_enc, this.tokenContext(row.id));
    if (!token) httpFail("invalid", "This connection has no API token.");
    return token;
  }

  async test(id: number): Promise<{ ok: boolean; message: string; scope?: string }> {
    const row = this.byId(id) ?? httpFail("not_found", "NerdGram connection not found.");
    try {
      const who = await whoami(row.base_url, this.token(row));
      const writable = who.scope === "read-write";
      return {
        ok: writable,
        scope: who.scope,
        message: writable
          ? `Connected as token "${who.name}" with read-write scope.`
          : `Connected as token "${who.name}", but its scope is read. NerdPoll needs a read-write token to write diagrams.`,
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Send one network, or every network the connection sends, then its combined
   * diagram when it has one that includes the network (or every network was sent).
   * After a scan (fromScan), a network the connection does not send is skipped
   * quietly, and only the combined diagram goes; sent by hand, it is refused.
   */
  async sync(id: number, networkId?: number, fromScan = false): Promise<SyncResult[]> {
    const row = this.byId(id) ?? httpFail("not_found", "NerdGram connection not found.");
    if (!row.enabled) httpFail("conflict", "This NerdGram connection is turned off.");
    const token = this.token(row);
    const covered = this.networks.list().filter((network) => this.covers(row, network.id));
    let networks = covered;
    if (networkId !== undefined) {
      const network = this.networks.byId(networkId) ?? httpFail("not_found", "Network not found.");
      if (this.covers(row, network.id)) networks = [network];
      else if (fromScan) networks = [];
      else httpFail("invalid", `networkId: This connection does not send ${network.name}. Edit it to add the network.`);
    }
    const combined = this.combinedOf(row);
    const withCombined = combined !== null && (networkId === undefined || combined.networkIds.includes(networkId));
    if (networks.length === 0 && !withCombined && !fromScan) httpFail("invalid", "This connection has no network to send. Edit it and choose one.");
    // Two networks whose names clean to one path would overwrite each other's diagram: the first by name is sent (#117).
    const owner = new Map<string, string>();
    for (const network of covered) {
      const key = diagramPath(row.folder, network.name).toLowerCase();
      if (!owner.has(key)) owner.set(key, network.name);
    }
    const layout = this.layout(row);
    const results: SyncResult[] = [];
    for (const network of networks) {
      const path = diagramPath(row.folder, network.name);
      const first = owner.get(path.toLowerCase());
      if (first !== undefined && first !== network.name) {
        results.push({ networkId: network.id, networkName: network.name, path, ok: false, message: `The network ${first} has the same diagram, ${path}. Rename one of them.` });
        continue;
      }
      const all = this.devices.forNetwork(network.id);
      if (all.devices.length === 0) {
        results.push({ networkId: network.id, networkName: network.name, path, ok: true, message: "Skipped: no devices discovered yet." });
        continue;
      }
      // The network may leave its stale devices out of diagrams (#40).
      const { data, left } = network.omit_stale === 1 ? withoutStale(all) : { data: all, left: 0 };
      if (data.devices.length === 0) {
        results.push({ networkId: network.id, networkName: network.name, path, ok: true, message: "Skipped: every device is stale." });
        continue;
      }
      try {
        await upsertNetworkDiagram(row.base_url, token, path, layout, buildNetworkJson(data));
        const message = `Sent ${data.devices.length} devices.${left > 0 ? ` Left out ${left} stale.` : ""}`;
        results.push({ networkId: network.id, networkName: network.name, path, ok: true, message });
      } catch (error) {
        results.push({ networkId: network.id, networkName: network.name, path, ok: false, message: errorSummary(error).replace(/^NerdGramError: /, "") });
      }
    }
    if (withCombined) results.push(await this.sendCombined(row, token, combined));
    if (results.length === 0) return results;
    const failed = results.filter((result) => !result.ok);
    const status = failed.length === 0 ? "ok" : failed.length === results.length ? "failed" : "partial";
    const sent = results.filter((result) => !result.combined).length;
    const message =
      failed.length === 0
        ? `Sent ${sent} network${sent === 1 ? "" : "s"}${results.some((result) => result.combined) ? ` and the combined diagram ${combined!.name}` : ""}.`
        : failed.map((result) => `${result.networkName}: ${result.message}`).join(" ");
    this.db.run("UPDATE consumers SET last_sync_at = ?, last_sync_status = ?, last_sync_message = ? WHERE id = ?", [
      nowIso(),
      status,
      message.slice(0, 1000),
      id,
    ]);
    try {
      this.onSyncFinished?.(row, status);
    } catch (error) {
      logger.warn("sync not counted", { error: errorSummary(error) });
    }
    if (failed.length > 0) {
      try {
        this.onSyncFailed?.(row.name, failed);
      } catch (error) {
        logger.warn("webhook events not queued", { error: errorSummary(error) });
      }
    }
    return results;
  }

  /**
   * The combined diagram: the chosen networks' devices as one network, so a
   * device is drawn once and links between the networks end on real devices.
   * A stale device is left out when its own network leaves stale devices out.
   */
  private async sendCombined(row: ConsumerRow, token: string, combined: Combined): Promise<SyncResult> {
    const path = diagramPath(row.folder, combined.name);
    const result = (ok: boolean, message: string): SyncResult => ({ networkId: null, networkName: combined.name, path, ok, message, combined: true });
    const networks = this.networks.list();
    const clash = networks.find((network) => sameDiagram(diagramPath(row.folder, network.name), path));
    if (clash) return result(false, `The network ${clash.name} has the same diagram, so the combined diagram was not sent. Give it another name.`);
    if (combined.networkIds.length === 0) return result(true, "Skipped: none of its networks exist any more.");
    const all = this.devices.forNetworks(combined.networkIds);
    if (all.devices.length === 0) return result(true, "Skipped: no devices discovered yet.");
    const omitting = new Set(networks.filter((network) => network.omit_stale === 1).map((network) => network.id));
    const { data, left } = withoutStale(all, (device) => device.stale_since !== null && device.network_id !== null && omitting.has(device.network_id));
    if (data.devices.length === 0) return result(true, "Skipped: every device is stale.");
    try {
      await upsertNetworkDiagram(row.base_url, token, path, this.layout(row), buildNetworkJson(data));
      const from = new Set(data.devices.map((device) => device.network_id)).size;
      return result(true, `Sent ${data.devices.length} devices from ${from} network${from === 1 ? "" : "s"}.${left > 0 ? ` Left out ${left} stale.` : ""}`);
    } catch (error) {
      return result(false, errorSummary(error).replace(/^NerdGramError: /, ""));
    }
  }

  /**
   * After a scan: send that network to every enabled consumer with auto sync on that sends it,
   * and each combined diagram that includes it.
   */
  async afterScan(networkId: number): Promise<void> {
    for (const row of this.list().filter((consumer) => consumer.enabled && consumer.auto_sync)) {
      const results = await this.sync(row.id, networkId, true);
      for (const result of results) {
        if (!result.ok) logger.warn("Auto sync to NerdGram failed", { consumer: row.name, network: result.networkName, message: result.message });
      }
    }
  }
}
