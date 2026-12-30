/** Search every device's newest configuration backup (#275), by its masked text only. */
import type { Database } from "../db/database.js";
import { deviceFieldSql, type DeviceFields } from "../devices/filter.js";
import { nameSql } from "../devices/addresses.js";
import { lineMatcher } from "./lines.js";
import { breathe, type ConfigTexts } from "./texts.js";

export type SearchScope = DeviceFields & { networkId?: number };
export type ConfigMatch = {
  device: { id: number; name: string; managementIp: string; networkId: number | null; networkName: string; site: string };
  backup: { id: number; takenAt: string };
  /** The first lines that match, and how many do. Empty for a search of the devices without it. */
  lines: { line: number; text: string }[];
  count: number;
};
export type SearchAnswer = {
  matches: ConfigMatch[];
  /** Lines that match, on every device. */
  lines: number;
  /** Devices whose newest backup was read, devices with no backup, and those the time did not reach. */
  searched: number;
  withoutBackup: number;
  notSearched: number;
};

/** A device's lines a page shows. An export has every one. */
export const LINES_SHOWN = 20;
/** A line longer than this is cut: a certificate on one line helps nobody. */
const LINE_LENGTH = 500;
/** The most time one search takes. What it read is kept, so the same search again goes on from there. */
export const SEARCH_MS = 15_000;

type Row = { id: number; name: string; management_ip: string; network_id: number | null; network_name: string | null; site: string; backup_id: number | null; taken_at: string | null };

/** Devices a configuration could be of: those of networks of devices, in the scope, by name. */
export function devicesWithBackups(db: Database, scope: SearchScope): Row[] {
  const { sql, params } = deviceFieldSql(scope, "d");
  const where = ["COALESCE(n.kind, 'devices') = 'devices'", ...(scope.networkId === undefined ? [] : ["d.network_id = ?"]), ...sql];
  return db.all<Row>(
    `SELECT d.id, ${nameSql("d")} AS name, d.management_ip, d.network_id, n.name AS network_name, d.site, b.id AS backup_id, b.taken_at
       FROM devices d LEFT JOIN networks n ON n.id = d.network_id
       LEFT JOIN config_backups b ON b.id = (SELECT MAX(id) FROM config_backups WHERE device_id = d.id)
      WHERE ${where.join(" AND ")} ORDER BY name COLLATE NOCASE, d.id`,
    [...(scope.networkId === undefined ? [] : [scope.networkId]), ...params],
  );
}

export async function searchConfigs(
  db: Database,
  texts: ConfigTexts,
  { text, without, ...scope }: SearchScope & { text: string; without: boolean },
  { linesPerDevice = LINES_SHOWN, stopped = () => false, budgetMs = SEARCH_MS }: { linesPerDevice?: number; stopped?: () => boolean; budgetMs?: number } = {},
): Promise<SearchAnswer> {
  const matches = lineMatcher(text, "search");
  const rows = devicesWithBackups(db, scope);
  const out: SearchAnswer = { matches: [], lines: 0, searched: 0, withoutBackup: rows.filter((row) => row.backup_id === null).length, notSearched: 0 };
  const queue = rows.filter((row) => row.backup_id !== null);
  const end = performance.now() + budgetMs;
  for (const [index, row] of queue.entries()) {
    if (stopped() || performance.now() > end) {
      out.notSearched = queue.length - index;
      break;
    }
    const lines = texts.lines(row.id, row.backup_id!);
    await breathe();
    // Gone since the list was read: a newer backup replaced it, or the device was deleted.
    if (!lines) continue;
    out.searched += 1;
    const found: ConfigMatch["lines"] = [];
    let count = 0;
    lines.forEach((line, at) => {
      if (!matches(line)) return;
      count += 1;
      if (!without && found.length < linesPerDevice) found.push({ line: at + 1, text: line.length > LINE_LENGTH ? `${line.slice(0, LINE_LENGTH)}…` : line });
    });
    if (count > 0 === without) continue;
    out.lines += count;
    out.matches.push({
      device: { id: row.id, name: row.name, managementIp: row.management_ip, networkId: row.network_id, networkName: row.network_name ?? "", site: row.site },
      backup: { id: row.backup_id!, takenAt: row.taken_at! },
      lines: found,
      count,
    });
  }
  return out;
}
