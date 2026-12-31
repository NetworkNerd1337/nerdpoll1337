/**
 * Comparing the two masters' databases (#313). Both read theirs at the same
 * numbered change (replica.ts), each from a snapshot of its own, so the master
 * goes on writing meanwhile. What crosses the connection is a row count and a
 * SHA-256 for each table, never data.
 */
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Database } from "../db/database.js";
import { LOCAL_TABLES } from "./replica.js";

/** What an HA master writes for itself while people look at it: when they signed in there, and when a token was used. */
export const OWN_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  users: ["failed_logins", "locked_until", "last_login_at", "mfa_last_counter"],
  api_tokens: ["last_used_at", "last_used_ip", "use_count"],
};

/** Reading a large table must not keep the web interface waiting: other work gets a turn this often. */
const TURN_MS = 10;

export type TableDigest = { name: string; rows: number; hash: string };
export type Difference = { table: string; here: number; there: number };

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** One value, so that no two different ones read the same. */
function written(value: unknown): string | Uint8Array {
  if (value === null) return "n;";
  if (typeof value === "bigint") return `i${value};`;
  if (typeof value === "number") return `r${value};`;
  return `s${String(value).length}:${String(value)};`;
}

/** The database as it is now, on a connection of its own, whatever is written after. */
export class Snapshot {
  readonly #reader: DatabaseSync;
  #closed = false;

  constructor(db: Database) {
    this.#reader = new DatabaseSync(db.raw.location()!, { readOnly: true });
    this.#reader.exec("BEGIN");
    // The first read is what fixes the snapshot.
    this.#reader.prepare("SELECT COUNT(*) FROM sqlite_schema").get();
  }

  async digests(stop: AbortSignal): Promise<TableDigest[]> {
    const tables = (this.#reader.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name").all() as { name: string }[]).filter(({ name }) => !LOCAL_TABLES.has(name));
    const found: TableDigest[] = [];
    let turn = performance.now();
    for (const { name } of tables) {
      const own = OWN_COLUMNS[name] ?? [];
      const columns = this.#reader.prepare("SELECT name, pk FROM pragma_table_info(?) ORDER BY name").all(name) as { name: string; pk: number }[];
      const keys = columns.filter((column) => column.pk > 0).sort((a, b) => a.pk - b.pk);
      const read = columns.filter((column) => !own.includes(column.name)).map((column) => quoted(column.name));
      const statement = this.#reader.prepare(`SELECT ${read.join(", ")} FROM ${quoted(name)} ORDER BY ${keys.map((column) => quoted(column.name)).join(", ")}`);
      statement.setReadBigInts(true);
      statement.setReturnArrays(true);
      const hash = createHash("sha256");
      let rows = 0;
      for (const row of statement.iterate() as Iterable<unknown> as Iterable<unknown[]>) {
        let text = "";
        for (const value of row) {
          if (value instanceof Uint8Array) {
            hash.update(`${text}b${value.length}:`).update(value);
            text = ";";
          } else text += written(value);
        }
        hash.update(`${text}\n`);
        rows += 1;
        if (performance.now() - turn > TURN_MS) {
          await new Promise((resolve) => setImmediate(resolve));
          stop.throwIfAborted();
          turn = performance.now();
        }
      }
      found.push({ name, rows, hash: hash.digest("base64url") });
    }
    return found;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#reader.close();
  }
}

/** The tables that are not the same, by name, with how many rows each side has. */
export function differences(here: TableDigest[], there: TableDigest[]): Difference[] {
  const theirs = new Map(there.map((each) => [each.name, each]));
  const names = [...new Set([...here, ...there].map((each) => each.name))].sort();
  const ours = new Map(here.map((each) => [each.name, each]));
  return names
    .filter((name) => ours.get(name)?.hash !== theirs.get(name)?.hash || ours.get(name)?.rows !== theirs.get(name)?.rows)
    .map((name) => ({ table: name, here: ours.get(name)?.rows ?? 0, there: theirs.get(name)?.rows ?? 0 }));
}
