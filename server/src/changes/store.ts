import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import { deviceFieldSql } from "../devices/filter.js";
import { describeChange, summarizeCounts, type ChangeEvent, type ChangeKind, type ChangeSource } from "../devices/changes.js";

export type ChangeRow = {
  id: number;
  at: string;
  network_id: number | null;
  run_id: number | null;
  device_id: number | null;
  other_device_id: number | null;
  device_name: string;
  kind: ChangeKind;
  subject: string;
  before: string;
  after: string;
  source: ChangeSource;
  crypto_scan_id: number | null;
  change_key: string;
};

/** Which changes to list. Every filter given must match. */
export type ChangeFilter = {
  networkId?: number;
  /** The site of the device, or of the one at a link's far end (#262). Leaves out a change with no device any more. */
  site?: string;
  /** The device, or the device at a link's far end. */
  deviceId?: number;
  runId?: number;
  kinds?: ChangeKind[];
  /** ISO 8601 times; since is inclusive, until exclusive. */
  since?: string;
  until?: string;
  /** Only each network's most recent finished scan, and what crypto scans and checks found since it started. */
  latest?: boolean;
};

export type PublicChange = {
  id: number;
  at: string;
  networkId: number | null;
  networkName: string;
  /** null once the scan run has been pruned from scan history. */
  runId: number | null;
  /** What found it: a discovery scan, a crypto scan, or a check against NerdGram's cable maps and IP plans (#256). */
  source: ChangeSource;
  /** The crypto scan that found it. null for another source, and once that scan has been pruned. */
  cryptoScanId: number | null;
  deviceId: number | null;
  deviceName: string;
  otherDeviceId: number | null;
  kind: ChangeKind;
  subject: string;
  before: string;
  after: string;
  /** The change in words, as the scan log has it. */
  description: string;
  /** For a changed configuration (#134): the two backups to compare. null for every other kind. */
  configBackups: { from: number; to: number } | null;
};

type ListedRow = ChangeRow & { network_name: string | null; run_kept: number | null; crypto_scan_kept: number | null };

/** Where a change was found. A check names neither scan. */
export type ChangeContext = { networkId: number | null; runId?: number; cryptoScanId?: number; source?: ChangeSource };

/**
 * SQL for "since the last scan" on `change_events c`: what each network's most recent finished discovery scan found, and what
 * was recorded by anything else since that scan started, scans of single devices (#309) among it. Two terms, each with an
 * index of its own.
 */
export const SINCE_LAST_SCAN = `(c.run_id IN (SELECT s.id FROM scan_runs s WHERE s.status IN ('completed', 'failed', 'cancelled') AND s.id >= COALESCE((SELECT MAX(w.id) FROM scan_runs w
    WHERE w.network_id = s.network_id AND w.only_devices = '' AND w.status IN ('completed', 'failed', 'cancelled')), 0))
  OR (c.source IN ('crypto', 'check') AND c.at >= (SELECT COALESCE(r.started_at, r.created_at) FROM scan_runs r
    WHERE r.network_id = c.network_id AND r.only_devices = '' AND r.status IN ('completed', 'failed', 'cancelled') ORDER BY r.id DESC LIMIT 1)))`;

/** Change history (#36): one row per difference a scan or a check found. Rows never hold a secret. */
export class ChangeStore {
  constructor(private readonly db: Database) {}

  /** Store a scan's changes, all with one time. */
  record(events: (ChangeEvent & { key?: string })[], context: ChangeContext, at = nowIso()): void {
    if (events.length === 0) return;
    this.db.transaction(() => {
      for (const event of events) {
        this.db.run(
          `INSERT INTO change_events (at, network_id, run_id, device_id, other_device_id, device_name, kind, subject, before, after, source, crypto_scan_id, change_key)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [at, context.networkId, context.runId ?? null, event.deviceId, event.otherDeviceId, event.deviceName, event.kind, event.subject, event.before, event.after, context.source ?? "scan", context.cryptoScanId ?? null, event.key ?? ""],
        );
      }
    });
  }

  /** Delete rows older than `days` days. Returns how many. */
  prune(days: number): number {
    const cutoff = new Date(Date.now() - days * 86400000).toISOString();
    return Number(this.db.run("DELETE FROM change_events WHERE at < ?", [cutoff]).changes);
  }

  /** A scan run's changes, in the order they were found. */
  forRun(runId: number): ChangeRow[] {
    return this.db.all<ChangeRow>("SELECT * FROM change_events WHERE run_id = ? ORDER BY id", [runId]);
  }

  /** Whether a device's routing peer was last recorded as down, so that seeing it up again is a return, not a new peer. */
  peerWasDown(deviceId: number, subject: string, beforeRunId: number): boolean {
    const last = this.db.get<{ kind: ChangeKind }>(
      "SELECT kind FROM change_events WHERE device_id = ? AND kind IN ('peer_up', 'peer_down') AND subject = ? AND run_id < ? ORDER BY id DESC LIMIT 1",
      [deviceId, subject, beforeRunId],
    );
    return last?.kind === "peer_down";
  }

  private where(filter: ChangeFilter): { sql: string; params: (string | number)[] } {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (filter.networkId !== undefined) {
      clauses.push("c.network_id = ?");
      params.push(filter.networkId);
    }
    if (filter.deviceId !== undefined) {
      clauses.push("(c.device_id = ? OR c.other_device_id = ?)");
      params.push(filter.deviceId, filter.deviceId);
    }
    if (filter.site) {
      const at = deviceFieldSql({ site: filter.site }, "s");
      clauses.push(`EXISTS (SELECT 1 FROM devices s WHERE s.id IN (c.device_id, c.other_device_id) AND ${at.sql.join(" AND ")})`);
      params.push(...at.params);
    }
    if (filter.runId !== undefined) {
      clauses.push("c.run_id = ?");
      params.push(filter.runId);
    }
    if (filter.kinds && filter.kinds.length > 0) {
      clauses.push(`c.kind IN (${filter.kinds.map(() => "?").join(", ")})`);
      params.push(...filter.kinds);
    }
    if (filter.since !== undefined) {
      clauses.push("c.at >= ?");
      params.push(filter.since);
    }
    if (filter.until !== undefined) {
      clauses.push("c.at < ?");
      params.push(filter.until);
    }
    if (filter.latest) {
      clauses.push(SINCE_LAST_SCAN);
    }
    return { sql: clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "", params };
  }

  /** The matching changes, newest scan first and in the order each scan found them, with counts by kind. */
  list(filter: ChangeFilter, offset: number, limit: number): { items: PublicChange[]; total: number; counts: Partial<Record<ChangeKind, number>>; summary: string; withoutDevice: number | null } {
    const { sql, params } = this.where(filter);
    const counts = new Map<ChangeKind, number>();
    let total = 0;
    for (const row of this.db.all<{ kind: ChangeKind; n: number }>(`SELECT c.kind, COUNT(*) AS n FROM change_events c ${sql} GROUP BY c.kind`, params)) {
      counts.set(row.kind, row.n);
      total += row.n;
    }
    const rows = this.db.all<ListedRow>(
      `SELECT c.*, n.name AS network_name, r.id AS run_kept, x.id AS crypto_scan_kept FROM change_events c
       LEFT JOIN networks n ON n.id = c.network_id
       LEFT JOIN scan_runs r ON r.id = c.run_id
       LEFT JOIN crypto_scans x ON x.id = c.crypto_scan_id
       ${sql} ORDER BY c.at DESC, c.id ASC LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );
    return { items: rows.map(toPublicChange), total, counts: Object.fromEntries(counts), summary: summarizeCounts(counts), withoutDevice: filter.site ? this.withoutDevice({ ...filter, site: undefined }) : null };
  }

  /** The matching changes of no device NerdPoll has now: a device since deleted, or an address no device holds. No site finds them. */
  private withoutDevice(filter: ChangeFilter): number {
    const { sql, params } = this.where(filter);
    const gone = "NOT EXISTS (SELECT 1 FROM devices s WHERE s.id IN (c.device_id, c.other_device_id))";
    return this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM change_events c ${sql ? `${sql} AND` : "WHERE"} ${gone}`, params)?.n ?? 0;
  }
}

/** The backups a config_changed event names: `backup 12`, and `backup 13 (+3 −3 lines)`. */
function backupsOf(row: ChangeRow): PublicChange["configBackups"] {
  if (row.kind !== "config_changed") return null;
  const [from, to] = [row.before, row.after].map((text) => Number(/^backup (\d+)/.exec(text)?.[1]));
  return from && to ? { from, to } : null;
}

function toPublicChange(row: ListedRow): PublicChange {
  return {
    id: row.id,
    at: row.at,
    networkId: row.network_id,
    networkName: row.network_name ?? "",
    runId: row.run_kept,
    source: row.source,
    cryptoScanId: row.crypto_scan_kept,
    deviceId: row.device_id,
    deviceName: row.device_name,
    otherDeviceId: row.other_device_id,
    kind: row.kind,
    subject: row.subject,
    before: row.before,
    after: row.after,
    description: describeChange(row),
    configBackups: backupsOf(row),
  };
}
