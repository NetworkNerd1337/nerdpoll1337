import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import type { ChangeEvent, ChangeKind } from "../devices/changes.js";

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
};

/** Change history (#36): one row per difference a scan found. Rows never hold a secret. */
export class ChangeStore {
  constructor(private readonly db: Database) {}

  /** Store a scan's changes, all with one time. */
  record(events: ChangeEvent[], context: { networkId: number; runId: number }, at = nowIso()): void {
    if (events.length === 0) return;
    this.db.transaction(() => {
      for (const event of events) {
        this.db.run(
          `INSERT INTO change_events (at, network_id, run_id, device_id, other_device_id, device_name, kind, subject, before, after)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [at, context.networkId, context.runId, event.deviceId, event.otherDeviceId, event.deviceName, event.kind, event.subject, event.before, event.after],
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
}
