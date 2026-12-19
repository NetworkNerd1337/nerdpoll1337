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
  created_at: string;
  updated_at: string;
};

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
};

export type SyncResult = { networkId: number; networkName: string; path: string; ok: boolean; message: string };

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
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  create(input: ConsumerInput): ConsumerRow {
    if (this.db.get("SELECT id FROM consumers WHERE name = ? COLLATE NOCASE", [input.name])) httpFail("conflict", "A NerdGram connection with that name already exists.");
    if (!input.token) httpFail("invalid", "token: Enter the NerdGram API token.");
    return this.db.transaction(() => {
      const now = nowIso();
      const { lastInsertRowid: id } = this.db.run(
        `INSERT INTO consumers (kind, name, base_url, enabled, auto_sync, folder, view, created_at, updated_at)
         VALUES ('nerdgram', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [input.name, input.baseUrl, input.enabled ? 1 : 0, input.autoSync ? 1 : 0, input.folder, input.view, now, now],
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
    this.db.run("UPDATE consumers SET name = ?, base_url = ?, enabled = ?, auto_sync = ?, folder = ?, view = ?, updated_at = ? WHERE id = ?", [
      input.name,
      input.baseUrl,
      input.enabled ? 1 : 0,
      input.autoSync ? 1 : 0,
      input.folder,
      input.view,
      nowIso(),
      id,
    ]);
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

  /** Send one network, or every network, to one consumer. */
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
    const failed = results.filter((result) => !result.ok);
    const status = failed.length === 0 ? "ok" : failed.length === results.length ? "failed" : "partial";
    const message = failed.length === 0 ? `Sent ${results.length} network${results.length === 1 ? "" : "s"}.` : failed.map((result) => `${result.networkName}: ${result.message}`).join(" ");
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

  /** After a scan: send that network to every enabled consumer with auto sync on. */
  async afterScan(networkId: number): Promise<void> {
    for (const row of this.list().filter((consumer) => consumer.enabled && consumer.auto_sync)) {
      const results = await this.sync(row.id, networkId);
      for (const result of results) {
        if (!result.ok) logger.warn("Auto sync to NerdGram failed", { consumer: row.name, network: result.networkName, message: result.message });
      }
    }
  }
}
