import type { Database } from "../db/database.js";

/**
 * A scan's log, line by line (#109), for discovery scans (scan_log_lines) and crypto scans
 * (crypto_scan_log_lines). A scan keeps its first HEAD_LINES lines and its newest TAIL_LINES: how it
 * started (targets, credentials, what it followed) and how it ended (the summary). Lines between are
 * counted in the scan's log_lines_dropped, not kept. A scan stored before this kept its log as one text
 * column, at most 64 KB; it is read from there, split into lines, and never rewritten.
 */
export const HEAD_LINES = 45_000;
export const TAIL_LINES = 5_000;
/** The most lines one scan keeps. */
export const MAX_LOG_LINES = HEAD_LINES + TAIL_LINES;
/** The longest line kept: a longer one is cut. */
export const MAX_LINE = 2000;

/** A line that reports something not read: a failure, a timeout, a refusal, a skip. */
const PROBLEM =
  /\b(fail(ed|s|ure)?|timed out|timeout|stopped answering|did not answer|refused|denied|error|could not|cannot|not read|skipped|invalid|unreachable|incomplete)\b|different SSH host key/i;

export function isProblem(text: string): boolean {
  return PROBLEM.test(text);
}

export type LogLine = { n: number; at: string; text: string; problem: boolean };

/** A page of lines; `total` counts the lines that match, `lines` every line kept, `dropped` those not kept. */
export type LogPage = { items: LogLine[]; total: number; lines: number; dropped: number };

type Table = { lines: "scan_log_lines" | "crypto_scan_log_lines"; runs: "scan_runs" | "crypto_scans"; key: "run_id" | "scan_id" };

export const DISCOVERY_LOG: Table = { lines: "scan_log_lines", runs: "scan_runs", key: "run_id" };
export const CRYPTO_LOG: Table = { lines: "crypto_scan_log_lines", runs: "crypto_scans", key: "scan_id" };

export type LogFilter = { q?: string; problems?: boolean };

export class ScanLog {
  readonly headLines: number;
  readonly tailLines: number;

  constructor(
    private readonly db: Database,
    private readonly table: Table,
    limits: { head: number; tail: number } = { head: HEAD_LINES, tail: TAIL_LINES },
  ) {
    this.headLines = limits.head;
    this.tailLines = limits.tail;
  }

  /** Add lines, stamped with the time. Past the cap, the oldest lines after the head make room. */
  append(id: number, lines: string[], at = new Date()): void {
    if (lines.length === 0) return;
    const { lines: t, runs, key } = this.table;
    const stamp = at.toISOString();
    this.db.transaction(() => {
      let n = this.db.get<{ n: number | null }>(`SELECT MAX(n) AS n FROM ${t} WHERE ${key} = ?`, [id])?.n ?? 0;
      for (const line of lines) {
        n += 1;
        const text = line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line;
        this.db.run(`INSERT INTO ${t} (${key}, n, at, text, problem) VALUES (?, ?, ?, ?, ?)`, [id, n, stamp, text, isProblem(text) ? 1 : 0]);
      }
      if (n > this.headLines + this.tailLines) {
        const removed = this.db.run(`DELETE FROM ${t} WHERE ${key} = ? AND n > ? AND n <= ?`, [id, this.headLines, n - this.tailLines]).changes;
        if (removed > 0) this.db.run(`UPDATE ${runs} SET log_lines_dropped = log_lines_dropped + ? WHERE id = ?`, [removed, id]);
      }
    });
  }

  /** Lines in order, paged. `q` searches the text, case ignored; `problems` keeps the lines that report one. */
  page(id: number, filter: LogFilter, offset: number, limit: number): LogPage {
    const legacy = this.#legacy(id);
    if (legacy) {
      const matching = legacy.filter((line) => matches(line, filter));
      return { items: matching.slice(offset, offset + limit), total: matching.length, lines: legacy.length, dropped: 0 };
    }
    const { lines: t, runs, key } = this.table;
    const where = [`${key} = ?`];
    const params: (string | number)[] = [id];
    if (filter.q) {
      where.push("instr(lower(text), lower(?)) > 0");
      params.push(filter.q);
    }
    if (filter.problems) where.push("problem = 1");
    const clause = where.join(" AND ");
    const total = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t} WHERE ${clause}`, params)?.n ?? 0;
    const rows = this.db.all<{ n: number; at: string; text: string; problem: number }>(
      `SELECT n, at, text, problem FROM ${t} WHERE ${clause} ORDER BY n LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );
    const counts = this.db.get<{ lines: number; dropped: number }>(
      `SELECT (SELECT COUNT(*) FROM ${t} WHERE ${key} = ?) AS lines, log_lines_dropped AS dropped FROM ${runs} WHERE id = ?`,
      [id, id],
    );
    return {
      items: rows.map((row) => ({ n: row.n, at: row.at, text: row.text, problem: row.problem === 1 })),
      total,
      lines: counts?.lines ?? 0,
      dropped: counts?.dropped ?? 0,
    };
  }

  /** The newest lines as `HH:MM:SS line` text, for the scan's own answer, so scripts that read `log` keep working. */
  tail(id: number, count = 500): string {
    const legacy = this.#legacy(id);
    const { lines: t, key } = this.table;
    const rows = legacy
      ? legacy.slice(-count)
      : this.db.all<{ at: string; text: string }>(`SELECT at, text FROM ${t} WHERE ${key} = ? ORDER BY n DESC LIMIT ?`, [id, count]).reverse();
    return rows.map((row) => `${row.at.slice(11, 19)} ${row.text}\n`).join("");
  }

  /** Every line kept, as text, a chunk at a time, so a long log never sits whole in memory. */
  *text(id: number): Generator<string> {
    const legacy = this.#legacy(id);
    if (legacy) {
      yield legacy.map((line) => `${line.at} ${line.text}\n`).join("");
      return;
    }
    const { lines: t, runs, key } = this.table;
    const dropped = this.db.get<{ dropped: number }>(`SELECT log_lines_dropped AS dropped FROM ${runs} WHERE id = ?`, [id])?.dropped ?? 0;
    let after = 0;
    let marked = dropped === 0;
    for (;;) {
      const rows = this.db.all<{ n: number; at: string; text: string }>(`SELECT n, at, text FROM ${t} WHERE ${key} = ? AND n > ? ORDER BY n LIMIT 2000`, [id, after]);
      if (rows.length === 0) return;
      let chunk = "";
      for (const row of rows) {
        if (!marked && row.n > this.headLines) {
          chunk += `[${dropped.toLocaleString("en-US")} lines not kept: a scan keeps its first ${this.headLines.toLocaleString("en-US")} lines and its newest ${this.tailLines.toLocaleString("en-US")}]\n`;
          marked = true;
        }
        chunk += `${row.at} ${row.text}\n`;
        after = row.n;
      }
      yield chunk;
    }
  }

  /** A scan from before line-by-line logs: its text column, split into lines. Null for any other scan. */
  #legacy(id: number): LogLine[] | null {
    const row = this.db.get<{ log: string; created_at: string }>(`SELECT log, created_at FROM ${this.table.runs} WHERE id = ?`, [id]);
    if (!row?.log) return null;
    const date = row.created_at.slice(0, 10);
    const lines: LogLine[] = [];
    for (const line of row.log.split("\n")) {
      if (!line) continue;
      const match = /^(\d\d:\d\d:\d\d) (.*)$/.exec(line);
      const text = match ? match[2]! : line;
      lines.push({ n: lines.length + 1, at: match ? `${date}T${match[1]}.000Z` : row.created_at, text, problem: isProblem(text) });
    }
    return lines;
  }
}

function matches(line: LogLine, filter: LogFilter): boolean {
  if (filter.problems && !line.problem) return false;
  return !filter.q || line.text.toLowerCase().includes(filter.q.toLowerCase());
}
