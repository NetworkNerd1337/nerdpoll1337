import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import { withoutStale, type DeviceStore } from "../devices/store.js";
import { errorSummary, httpFail } from "../http.js";
import { logger } from "../logger.js";
import type { NetworkStore } from "../networks/store.js";
import type { SecretBox } from "../security/secretBox.js";
import { buildNetworkJson } from "./networkJson.js";
import { diagramPath, upsertNetworkDiagram, whoami } from "./nerdgram.js";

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
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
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
    const [combinedName, combinedIds] = this.combinedColumns(input);
    return this.db.transaction(() => {
      const now = nowIso();
      const { lastInsertRowid: id } = this.db.run(
        `INSERT INTO consumers (kind, name, base_url, enabled, auto_sync, folder, view, combined_name, combined_network_ids, created_at, updated_at)
         VALUES ('nerdgram', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [input.name, input.baseUrl, input.enabled ? 1 : 0, input.autoSync ? 1 : 0, input.folder, input.view, combinedName, combinedIds, now, now],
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
    const [combinedName, combinedIds] = this.combinedColumns(input);
    this.db.run(
      "UPDATE consumers SET name = ?, base_url = ?, enabled = ?, auto_sync = ?, folder = ?, view = ?, combined_name = ?, combined_network_ids = ?, updated_at = ? WHERE id = ?",
      [input.name, input.baseUrl, input.enabled ? 1 : 0, input.autoSync ? 1 : 0, input.folder, input.view, combinedName, combinedIds, nowIso(), id],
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
   * Send one network, or every network, to one consumer, then its combined
   * diagram when it has one that includes the network (or every network was sent).
   */
  async sync(id: number, networkId?: number): Promise<SyncResult[]> {
    const row = this.byId(id) ?? httpFail("not_found", "NerdGram connection not found.");
    if (!row.enabled) httpFail("conflict", "This NerdGram connection is turned off.");
    const token = this.token(row);
    const networks = networkId ? [this.networks.byId(networkId) ?? httpFail("not_found", "Network not found.")] : this.networks.list();
    const results: SyncResult[] = [];
    for (const network of networks) {
      const all = this.devices.forNetwork(network.id);
      const path = diagramPath(row.folder, network.name);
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
        await upsertNetworkDiagram(row.base_url, token, path, row.view, buildNetworkJson(data));
        const message = `Sent ${data.devices.length} devices.${left > 0 ? ` Left out ${left} stale.` : ""}`;
        results.push({ networkId: network.id, networkName: network.name, path, ok: true, message });
      } catch (error) {
        results.push({ networkId: network.id, networkName: network.name, path, ok: false, message: errorSummary(error).replace(/^NerdGramError: /, "") });
      }
    }
    const combined = this.combinedOf(row);
    if (combined && (networkId === undefined || combined.networkIds.includes(networkId))) results.push(await this.sendCombined(row, token, combined));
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
      await upsertNetworkDiagram(row.base_url, token, path, row.view, buildNetworkJson(data));
      const from = new Set(data.devices.map((device) => device.network_id)).size;
      return result(true, `Sent ${data.devices.length} devices from ${from} network${from === 1 ? "" : "s"}.${left > 0 ? ` Left out ${left} stale.` : ""}`);
    } catch (error) {
      return result(false, errorSummary(error).replace(/^NerdGramError: /, ""));
    }
  }

  /** After a scan: send that network, and each combined diagram that includes it, to every enabled consumer with auto sync on. */
  async afterScan(networkId: number): Promise<void> {
    for (const row of this.list().filter((consumer) => consumer.enabled && consumer.auto_sync)) {
      const results = await this.sync(row.id, networkId);
      for (const result of results) {
        if (!result.ok) logger.warn("Auto sync to NerdGram failed", { consumer: row.name, network: result.networkName, message: result.message });
      }
    }
  }
}
