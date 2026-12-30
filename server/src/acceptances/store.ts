/**
 * Accepted findings (#273): what an administrator knows of and lets stand, with a reason and, if they gave one, a last
 * day. An accepted finding leaves the lists, their counts, Needs attention, the Map, the diagrams' tags, and the
 * metrics. It never changes what NerdPoll read: the CBOM, the policies, and the migration plan do not ask here.
 *
 * Each is of one finding in one place, by a key made of the rule and the place, never of a row that a scan may write
 * again. After the last day (UTC) it covers nothing, without anything being stored.
 */
import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";

/** crypto: a crypto finding. check: a difference from NerdGram's cable maps and IP plans. config: a device that breaks a configuration rule. */
export const ACCEPTANCE_SOURCES = ["crypto", "check", "config"] as const;
export type AcceptanceSource = (typeof ACCEPTANCE_SOURCES)[number];

/** As the lists show it. */
export type Acceptance = {
  id: number;
  reason: string;
  /** The last day it holds, or null: until someone stops it. */
  until: string | null;
  by: string;
  at: string;
};

/** The finding to accept: what it is about goes with it when that is deleted. */
export type Acceptable = { source: AcceptanceSource; key: string; label: string; networkId: number | null; deviceId: number | null };

/** Which findings a list holds: those not accepted, only those accepted, or both. */
export type AcceptedFilter = "false" | "true" | "any";

type Row = { id: number; finding_key: string; label: string; reason: string; last_day: string; accepted_by: string; accepted_at: string };

const DAY = 86_400_000;
const today = (now: number) => new Date(now).toISOString().slice(0, 10);

export class AcceptanceStore {
  constructor(private readonly db: Database) {}

  /** What is accepted now, by the finding's key. */
  current(source: AcceptanceSource, now = Date.now()): Map<string, Acceptance> {
    return new Map(
      this.db
        .all<Row>("SELECT * FROM accepted_findings WHERE source = ? AND (last_day = '' OR last_day >= ?)", [source, today(now)])
        .map((row) => [row.finding_key, toPublic(row)]),
    );
  }

  /** Accepts a finding, or gives one accepted already its new reason and last day. */
  accept(finding: Acceptable, given: { reason: string; until: string | null; by: string }): Acceptance {
    this.db.run(
      `INSERT INTO accepted_findings (source, finding_key, label, reason, last_day, accepted_by, accepted_at, network_id, device_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (source, finding_key) DO UPDATE SET label = excluded.label, reason = excluded.reason, last_day = excluded.last_day,
          accepted_by = excluded.accepted_by, accepted_at = excluded.accepted_at, network_id = excluded.network_id, device_id = excluded.device_id`,
      [finding.source, finding.key, finding.label.slice(0, 500), given.reason, given.until ?? "", given.by, nowIso(), finding.networkId, finding.deviceId],
    );
    return toPublic(this.db.get<Row>("SELECT * FROM accepted_findings WHERE source = ? AND finding_key = ?", [finding.source, finding.key])!);
  }

  /** Stops one, and says what it was about; undefined when there is none. */
  stop(id: number): { label: string } | undefined {
    const row = this.db.get<{ label: string }>("SELECT label FROM accepted_findings WHERE id = ?", [id]);
    if (row) this.db.run("DELETE FROM accepted_findings WHERE id = ?", [id]);
    return row;
  }

  /** Forgets those whose key starts so: what they were of is deleted. */
  forget(source: AcceptanceSource, start: string): void {
    this.db.run("DELETE FROM accepted_findings WHERE source = ? AND substr(finding_key, 1, ?) = ?", [source, start.length, start]);
  }

  /** When the next one is over: a finding then counts again with nothing stored. */
  nextEnd(now = Date.now()): number {
    const row = this.db.get<{ day: string | null }>("SELECT MIN(last_day) AS day FROM accepted_findings WHERE last_day <> '' AND last_day >= ?", [today(now)]);
    return row?.day ? Date.parse(row.day) + DAY : Infinity;
  }
}

function toPublic(row: Row): Acceptance {
  return { id: row.id, reason: row.reason, until: row.last_day || null, by: row.accepted_by, at: row.accepted_at };
}

/** Marks each finding with its acceptance, and keeps those the list is for. */
export function withAcceptances<T extends { key: string }>(items: T[], accepted: ReadonlyMap<string, Acceptance>, filter: AcceptedFilter = "false"): (T & { accepted: Acceptance | null })[] {
  const marked = items.map((item) => ({ ...item, accepted: accepted.get(item.key) ?? null }));
  return filter === "any" ? marked : marked.filter((item) => (item.accepted !== null) === (filter === "true"));
}

/** The columns an export adds at its end. */
export const ACCEPTED_COLUMNS = ["acceptedBy", "acceptedAt", "acceptedReason", "acceptedUntil"] as const;
export const acceptedCells = (accepted: Acceptance | null | undefined) => [accepted?.by ?? "", accepted?.at ?? "", accepted?.reason ?? "", accepted?.until ?? ""];
