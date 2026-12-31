import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import type { NetworkKind } from "../networks/store.js";
import { DISCOVERY_LOG, ScanLog } from "./logLines.js";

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
  /** What the scan began from, and how far it has gone (#110): JSON, empty once it finishes. */
  resume_state: string;
  checkpoint: string;
  /** How many times it resumed after NerdPoll restarted. */
  resumes: number;
  /** The devices of a scan that a message started (#309), as a JSON list of ids; empty for a scan of the whole network. */
  only_devices: string;
};

export type PublicScanRun = {
  id: number;
  networkId: number;
  networkName: string;
  /** devices: hostsTotal and hostsDone count addresses. A cloud kind: they count regions. */
  networkKind: NetworkKind;
  /** message: a device sent a trap or a syslog message (#309), and the scan read only that device. */
  trigger: "manual" | "schedule" | "message";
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
  /** How many times the scan resumed after NerdPoll restarted (#110). */
  resumes: number;
  /** The devices of a scan that read only some (#309), or null for a scan of the whole network. */
  deviceIds: number[] | null;
};

export class ScanRunStore {
  /** Each run's log, line by line (#109). */
  readonly log: ScanLog;

  constructor(private readonly db: Database) {
    this.log = new ScanLog(db, DISCOVERY_LOG);
  }

  create(networkId: number, trigger: "manual" | "schedule", requestedBy: string, onlyDevices: number[] = []): ScanRunRow {
    const { lastInsertRowid } = this.db.run(
      "INSERT INTO scan_runs (network_id, trigger, requested_by, only_devices, status, created_at) VALUES (?, ?, ?, ?, 'queued', ?)",
      [networkId, trigger, requestedBy, onlyDevices.length > 0 ? JSON.stringify(onlyDevices) : "", nowIso()],
    );
    return this.byId(lastInsertRowid)!;
  }

  byId(id: number): ScanRunRow | undefined {
    return this.db.get<ScanRunRow>("SELECT * FROM scan_runs WHERE id = ?", [id]);
  }

  /** Whether any network has a scan queued or running. */
  anyActive(): boolean {
    return this.db.get("SELECT 1 FROM scan_runs WHERE status IN ('queued', 'running') LIMIT 1") !== undefined;
  }

  active(networkId: number): ScanRunRow | undefined {
    return this.db.get<ScanRunRow>("SELECT * FROM scan_runs WHERE network_id = ? AND status IN ('queued', 'running') ORDER BY id LIMIT 1", [
      networkId,
    ]);
  }

  /** Every scan of a network that is queued or running. */
  allActive(networkId: number): ScanRunRow[] {
    return this.db.all<ScanRunRow>("SELECT * FROM scan_runs WHERE network_id = ? AND status IN ('queued', 'running') ORDER BY id", [networkId]);
  }

  /** The scan of the whole network that is queued or running, not one of single devices (#309). */
  activeWhole(networkId: number): ScanRunRow | undefined {
    return this.db.get<ScanRunRow>("SELECT * FROM scan_runs WHERE network_id = ? AND only_devices = '' AND status IN ('queued', 'running') ORDER BY id LIMIT 1", [networkId]);
  }

  toPublic(row: ScanRunRow): PublicScanRun {
    const network = this.db.get<{ name: string; kind: NetworkKind }>("SELECT name, kind FROM networks WHERE id = ?", [row.network_id]);
    return {
      id: row.id,
      networkId: row.network_id,
      networkName: network?.name ?? "",
      networkKind: network?.kind ?? "devices",
      trigger: row.only_devices ? "message" : row.trigger,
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
      resumes: row.resumes,
      deviceIds: row.only_devices ? (JSON.parse(row.only_devices) as number[]) : null,
    };
  }

  /** `latest`: only the last finished scan of each network, so with status failed, the networks whose last scan failed. */
  page(options: { networkId?: number; status?: ScanStatus; latest?: boolean; offset: number; limit: number }): { items: ScanRunRow[]; total: number } {
    const wanted: string[] = [];
    const params: (string | number)[] = [];
    if (options.networkId) {
      wanted.push("network_id = ?");
      params.push(options.networkId);
    }
    if (options.status) {
      wanted.push("status = ?");
      params.push(options.status);
    }
    if (options.latest) wanted.push("id IN (SELECT MAX(id) FROM scan_runs WHERE only_devices = '' AND status NOT IN ('queued', 'running') GROUP BY network_id)");
    const where = wanted.length > 0 ? `WHERE ${wanted.join(" AND ")}` : "";
    const total = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM scan_runs ${where}`, params)?.n ?? 0;
    const items = this.db.all<ScanRunRow>(`SELECT * FROM scan_runs ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, [
      ...params,
      options.limit,
      options.offset,
    ]);
    return { items, total };
  }

  start(id: number, hostsTotal: number): void {
    // A scan that starts again from the first address after a restart (#110) keeps when it first started.
    this.db.run("UPDATE scan_runs SET status = 'running', started_at = COALESCE(started_at, ?), hosts_total = ? WHERE id = ?", [nowIso(), hostsTotal, id]);
  }

  progress(id: number, fields: { hostsTotal?: number; hostsDone: number; devicesFound: number; devicesNew: number }): void {
    this.db.run(
      "UPDATE scan_runs SET hosts_total = COALESCE(?, hosts_total), hosts_done = ?, devices_found = ?, devices_new = ? WHERE id = ?",
      [fields.hostsTotal ?? null, fields.hostsDone, fields.devicesFound, fields.devicesNew, id],
    );
  }

  appendLog(id: number, lines: string[]): void {
    this.log.append(id, lines);
  }

  /** What the scan found had changed: how many, and the summary line. */
  setChanges(id: number, count: number, summary: string): void {
    this.db.run("UPDATE scan_runs SET change_count = ?, change_summary = ? WHERE id = ?", [count, summary, id]);
  }

  finish(id: number, status: Exclude<ScanStatus, "queued" | "running">, error = ""): void {
    this.db.run("UPDATE scan_runs SET status = ?, finished_at = ?, error = ?, resume_state = '', checkpoint = '' WHERE id = ?", [
      status,
      nowIso(),
      error.slice(0, 1000),
      id,
    ]);
  }

  /** What a scan began from (#110): stored once, when it starts. */
  saveResumeState(id: number, state: string): void {
    this.db.run("UPDATE scan_runs SET resume_state = ? WHERE id = ?", [state, id]);
  }

  /** How far a running scan has gone (#110). */
  saveCheckpoint(id: number, checkpoint: string): void {
    this.db.run("UPDATE scan_runs SET checkpoint = ? WHERE id = ? AND status = 'running'", [checkpoint, id]);
  }

  /** On start: the runs a stopped process left queued or running, oldest first, to run or resume (#110). */
  interrupted(): ScanRunRow[] {
    return this.db.all<ScanRunRow>("SELECT * FROM scan_runs WHERE status IN ('queued', 'running') ORDER BY id");
  }

  /** Count a resume; returns how many there have been. */
  markResumed(id: number): number {
    this.db.run("UPDATE scan_runs SET resumes = resumes + 1 WHERE id = ?", [id]);
    return this.byId(id)?.resumes ?? 0;
  }

  /** Keep the newest `keep` runs per network, and as many of single devices (#309): a busy port does not push the others out. */
  prune(networkId: number, keep: number): void {
    for (const kind of ["only_devices = ''", "only_devices <> ''"]) {
      this.db.run(
        `DELETE FROM scan_runs WHERE network_id = ? AND ${kind} AND status NOT IN ('queued', 'running') AND id NOT IN (
           SELECT id FROM scan_runs WHERE network_id = ? AND ${kind} ORDER BY id DESC LIMIT ?)`,
        [networkId, networkId, keep],
      );
    }
  }

  runningCount(): number {
    return this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM scan_runs WHERE status IN ('queued', 'running')")?.n ?? 0;
  }
}
