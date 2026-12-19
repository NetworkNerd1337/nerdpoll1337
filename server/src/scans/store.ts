import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import type { NetworkKind } from "../networks/store.js";

export type ScanStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export type ScanRunRow = {
  id: number;
  network_id: number;
  trigger: "manual" | "schedule";
  requested_by: string;
  status: ScanStatus;
  started_at: string | null;
  finished_at: string | null;
  hosts_total: number;
  hosts_done: number;
  devices_found: number;
  devices_new: number;
  error: string;
  log: string;
  created_at: string;
  /** NULL for a run from before change history, or one still running. */
  change_count: number | null;
  change_summary: string;
};

export type PublicScanRun = {
  id: number;
  networkId: number;
  networkName: string;
  /** devices: hostsTotal and hostsDone count addresses. A cloud kind: they count regions. */
  networkKind: NetworkKind;
  trigger: "manual" | "schedule";
  requestedBy: string;
  status: ScanStatus;
  startedAt: string | null;
  finishedAt: string | null;
  hostsTotal: number;
  hostsDone: number;
  devicesFound: number;
  devicesNew: number;
  /** Changes the scan found since the scan before; null when it recorded none (still running, or older than change history). */
  changeCount: number | null;
  /** Such as `1 device found, 1 link lost`; empty when there were none. */
  changeSummary: string;
  error: string;
  createdAt: string;
};

const MAX_LOG = 64 * 1024;

export class ScanRunStore {
  constructor(private readonly db: Database) {}

  create(networkId: number, trigger: "manual" | "schedule", requestedBy: string): ScanRunRow {
    const { lastInsertRowid } = this.db.run(
      "INSERT INTO scan_runs (network_id, trigger, requested_by, status, created_at) VALUES (?, ?, ?, 'queued', ?)",
      [networkId, trigger, requestedBy, nowIso()],
    );
    return this.byId(lastInsertRowid)!;
  }

  byId(id: number): ScanRunRow | undefined {
    return this.db.get<ScanRunRow>("SELECT * FROM scan_runs WHERE id = ?", [id]);
  }

  active(networkId: number): ScanRunRow | undefined {
    return this.db.get<ScanRunRow>("SELECT * FROM scan_runs WHERE network_id = ? AND status IN ('queued', 'running') ORDER BY id LIMIT 1", [
      networkId,
    ]);
  }

  toPublic(row: ScanRunRow): PublicScanRun {
    const network = this.db.get<{ name: string; kind: NetworkKind }>("SELECT name, kind FROM networks WHERE id = ?", [row.network_id]);
    return {
      id: row.id,
      networkId: row.network_id,
      networkName: network?.name ?? "",
      networkKind: network?.kind ?? "devices",
      trigger: row.trigger,
      requestedBy: row.requested_by,
      status: row.status,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      hostsTotal: row.hosts_total,
      hostsDone: row.hosts_done,
      devicesFound: row.devices_found,
      devicesNew: row.devices_new,
      changeCount: row.change_count,
      changeSummary: row.change_summary,
      error: row.error,
      createdAt: row.created_at,
    };
  }

  page(options: { networkId?: number; offset: number; limit: number }): { items: ScanRunRow[]; total: number } {
    const where = options.networkId ? "WHERE network_id = ?" : "";
    const params = options.networkId ? [options.networkId] : [];
    const total = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM scan_runs ${where}`, params)?.n ?? 0;
    const items = this.db.all<ScanRunRow>(`SELECT * FROM scan_runs ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, [
      ...params,
      options.limit,
      options.offset,
    ]);
    return { items, total };
  }

  start(id: number, hostsTotal: number): void {
    this.db.run("UPDATE scan_runs SET status = 'running', started_at = ?, hosts_total = ? WHERE id = ?", [nowIso(), hostsTotal, id]);
  }

  progress(id: number, fields: { hostsTotal?: number; hostsDone: number; devicesFound: number; devicesNew: number }): void {
    this.db.run(
      "UPDATE scan_runs SET hosts_total = COALESCE(?, hosts_total), hosts_done = ?, devices_found = ?, devices_new = ? WHERE id = ?",
      [fields.hostsTotal ?? null, fields.hostsDone, fields.devicesFound, fields.devicesNew, id],
    );
  }

  appendLog(id: number, lines: string[]): void {
    if (lines.length === 0) return;
    const row = this.db.get<{ log: string }>("SELECT log FROM scan_runs WHERE id = ?", [id]);
    if (!row) return;
    let log = row.log + lines.map((line) => `${new Date().toISOString().slice(11, 19)} ${line}\n`).join("");
    if (log.length > MAX_LOG) log = `[earlier lines trimmed]\n${log.slice(log.length - MAX_LOG)}`;
    this.db.run("UPDATE scan_runs SET log = ? WHERE id = ?", [log, id]);
  }

  /** What the scan found had changed: how many, and the summary line. */
  setChanges(id: number, count: number, summary: string): void {
    this.db.run("UPDATE scan_runs SET change_count = ?, change_summary = ? WHERE id = ?", [count, summary, id]);
  }

  finish(id: number, status: Exclude<ScanStatus, "queued" | "running">, error = ""): void {
    this.db.run("UPDATE scan_runs SET status = ?, finished_at = ?, error = ? WHERE id = ?", [status, nowIso(), error.slice(0, 1000), id]);
  }

  /** On start: a run left queued or running by a stopped process is marked failed. */
  failInterrupted(): number {
    return this.db.run(
      "UPDATE scan_runs SET status = 'failed', finished_at = ?, error = 'NerdPoll stopped while this scan was running.' WHERE status IN ('queued', 'running')",
      [nowIso()],
    ).changes;
  }

  /** Keep the newest `keep` runs per network. */
  prune(networkId: number, keep: number): void {
    this.db.run(
      `DELETE FROM scan_runs WHERE network_id = ? AND status NOT IN ('queued', 'running') AND id NOT IN (
         SELECT id FROM scan_runs WHERE network_id = ? ORDER BY id DESC LIMIT ?)`,
      [networkId, networkId, keep],
    );
  }

  runningCount(): number {
    return this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM scan_runs WHERE status IN ('queued', 'running')")?.n ?? 0;
  }
}
