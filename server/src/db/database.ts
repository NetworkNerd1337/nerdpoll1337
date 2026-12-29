import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { MIGRATIONS } from "./migrations.js";

export type Params = Record<string, SQLInputValue> | SQLInputValue[];

/** The newest migration this build knows. */
export const LATEST_MIGRATION = Math.max(...MIGRATIONS.map((migration) => migration.id));

/** The database was changed by a newer NerdPoll, so this one must not run on it. */
export class NewerDatabaseError extends Error {
  constructor(readonly applied: number) {
    super(
      `This database was changed by a newer NerdPoll (migration ${applied}; this version knows up to ${LATEST_MIGRATION}), so this version does not start on it. ` +
        "Start the newer version, or restore the backup made before the upgrade.",
    );
    this.name = "NewerDatabaseError";
  }
}

/** Tables that hold no inventory: who signed in, what was logged, how far a scan is, and what waits to be sent. */
const BOOKKEEPING = new Set([
  "api_tokens",
  "audit_log",
  "cluster_nodes",
  "cluster_replica",
  "crypto_scan_log_lines",
  "feed_deliveries",
  "recovery_codes",
  "scan_log_lines",
  "scan_runs",
  "server_presence",
  "sessions",
  "users",
  "webhook_deliveries",
]);

/** The table a statement writes to, or "" when it does not begin as one of ours do. */
function writtenTable(sql: string): string {
  return /^\s*(?:INSERT\s+(?:OR\s+[A-Z]+\s+)?INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+[A-Z]+)?|DELETE\s+FROM)\s+(\w+)/i.exec(sql.slice(0, 200))?.[1]?.toLowerCase() ?? "";
}

/**
 * A thin, typed wrapper over node:sqlite (built into Node).
 * No native add-on and no ORM. Every query is parameterized.
 */
export class Database {
  readonly raw: DatabaseSync;
  #revision = 0;

  constructor(file: string) {
    this.raw = new DatabaseSync(file);
    this.raw.exec("PRAGMA foreign_keys = ON");
    if (file !== ":memory:") {
      this.raw.exec("PRAGMA journal_mode = WAL");
      this.raw.exec("PRAGMA synchronous = NORMAL");
    }
    this.raw.exec("PRAGMA busy_timeout = 5000");
    this.raw.exec("PRAGMA secure_delete = ON");
    this.migrate();
  }

  private migrate(): void {
    this.raw.exec("CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
    const applied = new Set(
      (this.raw.prepare("SELECT id FROM schema_migrations").all() as { id: number }[]).map((row) => row.id),
    );
    // An older build does not know what a newer one's migrations changed, so its
    // queries and writes could damage the data. Rolling back means restoring a backup.
    const newest = Math.max(0, ...applied);
    if (newest > LATEST_MIGRATION) {
      this.raw.close();
      throw new NewerDatabaseError(newest);
    }
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.id)) continue;
      // A migration that rebuilds a table (to change a CHECK or UNIQUE constraint)
      // runs with foreign keys off, as SQLite's ALTER TABLE guide says, so dropping
      // the old table does not cascade. The keys are checked before it commits.
      if (migration.rebuild) this.raw.exec("PRAGMA foreign_keys = OFF");
      try {
        this.transaction(() => {
          this.raw.exec(migration.sql);
          if (migration.rebuild) {
            const broken = this.raw.prepare("PRAGMA foreign_key_check").all();
            if (broken.length > 0) throw new Error(`Migration ${migration.id} would break ${broken.length} foreign key reference(s).`);
          }
          this.raw
            .prepare("INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)")
            .run(migration.id, migration.name, new Date().toISOString());
        });
      } finally {
        if (migration.rebuild) this.raw.exec("PRAGMA foreign_keys = ON");
      }
    }
  }

  get<T>(sql: string, params: Params = []): T | undefined {
    const statement = this.raw.prepare(sql);
    return (Array.isArray(params) ? statement.get(...params) : statement.get(params)) as T | undefined;
  }

  all<T>(sql: string, params: Params = []): T[] {
    const statement = this.raw.prepare(sql);
    return (Array.isArray(params) ? statement.all(...params) : statement.all(params)) as T[];
  }

  run(sql: string, params: Params = []): { changes: number; lastInsertRowid: number } {
    const statement = this.raw.prepare(sql);
    const result = Array.isArray(params) ? statement.run(...params) : statement.run(params);
    if (Number(result.changes) > 0 && !BOOKKEEPING.has(writtenTable(sql))) this.#revision += 1;
    return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
  }

  /**
   * Goes up with every write that could change a list, so what was worked out from the whole database can be kept
   * until then (#258). Bookkeeping, such as a session's last use, does not count. A table is counted unless it is
   * named in BOOKKEEPING, so forgetting one costs time and never a wrong answer.
   */
  revision(): number {
    return this.#revision;
  }

  /** Data came in past run(), as a changeset for the HA master does. */
  touched(): void {
    this.#revision += 1;
  }

  /** Run fn in a transaction. Nested calls join the outer one. */
  transaction<T>(fn: () => T): T {
    if (this.raw.isTransaction) return fn();
    this.raw.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.raw.exec("COMMIT");
      return result;
    } catch (error) {
      this.raw.exec("ROLLBACK");
      throw error;
    }
  }

  close(): void {
    if (this.raw.isOpen) this.raw.close();
  }
}

/** Create the data folder (mode 0700) and open `<data>/nerdpoll.db` (mode 0600). */
export function openDataDatabase(dataDir: string): Database {
  if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = join(dataDir, "nerdpoll.db");
  const db = new Database(file);
  for (const name of [file, `${file}-wal`, `${file}-shm`]) {
    try {
      if (existsSync(name)) chmodSync(name, 0o600);
    } catch {
      // A filesystem that does not support modes keeps its own.
    }
  }
  return db;
}

export function nowIso(): string {
  return new Date().toISOString();
}
