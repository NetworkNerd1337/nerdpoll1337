/**
 * The HA master's copy of the master's database (#165).
 *
 * The master records what each second changed, as SQLite changesets, and keeps
 * the last ones in memory, numbered. The HA master starts from a whole copy
 * taken at an exact number, then asks for what came after it and applies it, so
 * it is about a second behind. When the numbers do not join up (the master
 * restarted, or the HA master was away for too long), it takes a whole copy again.
 *
 * A few tables are a node's own and are never copied: who is signed in to it,
 * whether it runs, how far its copy is, and its own HTTPS certificate (#218).
 */
import { randomUUID } from "node:crypto";
import { backup, constants, DatabaseSync, type Session } from "node:sqlite";
import type { Database } from "../db/database.js";

export const LOCAL_TABLES: ReadonlySet<string> = new Set(["schema_migrations", "sessions", "server_presence", "cluster_replica", "https_identity", "https_request", "https_authorities"]);

/** How often the master looks for changes. */
export const CUT_MS = 1_000;
/** The changes the master keeps for an HA master that is away. Past this it takes a whole copy. */
const KEEP_BYTES = 128 * 1024 * 1024;
/** About how much one answer holds. */
const ANSWER_BYTES = 16 * 1024 * 1024;
/** One second's changes larger than this do not fit in a message: a whole copy is taken in their place. */
const LARGEST_CHANGE = 40 * 1024 * 1024;

export type Position = { stream: string; seq: number };
export type ChangesAnswer = { copyAgain: boolean; seq: number; changes: { seq: number; data: string }[] };

/** The master's side: what changed, by number. */
export class ChangeFeed {
  /** A new one for each start: numbers from before a restart mean nothing now. */
  #stream = randomUUID();
  #others: number;
  #session: Session;
  #seq = 0;
  #kept: { seq: number; at: number; data: Uint8Array }[] = [];
  #bytes = 0;
  readonly #waiting = new Set<() => void>();
  readonly #timer: NodeJS.Timeout;
  #closed = false;
  #held = false;

  constructor(
    private readonly db: Database,
    everyMs = CUT_MS,
  ) {
    this.#others = this.#writesByOthers();
    this.#session = db.raw.createSession();
    this.#timer = setInterval(() => (this.#held ? undefined : this.cut()), everyMs);
    this.#timer.unref();
  }

  get stream(): string {
    return this.#stream;
  }

  get seq(): number {
    return this.#seq;
  }

  /** Changes when another connection writes to the database: only this one's writes are recorded. */
  #writesByOthers(): number {
    return (this.db.raw.prepare("PRAGMA data_version").get() as { data_version: number }).data_version;
  }

  /** Close the changes so far under the next number. Runs between transactions: every one is synchronous. */
  cut(): number {
    if (this.#closed) return this.#seq;
    const others = this.#writesByOthers();
    if (others !== this.#others) {
      // The backup command, which writes its own audit entry: no number holds that, so the numbers start again from a whole copy.
      this.#others = others;
      this.restart();
      return this.#seq;
    }
    const data = this.#session.changeset();
    if (data.length === 0) return this.#seq;
    this.#session.close();
    this.#session = this.db.raw.createSession();
    this.#seq += 1;
    if (data.length > LARGEST_CHANGE) {
      this.#kept = [];
      this.#bytes = 0;
    } else {
      this.#kept.push({ seq: this.#seq, at: Date.now(), data });
      this.#bytes += data.length;
      while (this.#bytes > KEEP_BYTES) this.#bytes -= this.#kept.shift()!.data.length;
    }
    this.#wake();
    return this.#seq;
  }

  /** Number nothing new until let go, so that the HA master cannot pass the number the copies are compared at (#313). Changes are still recorded. */
  hold(): () => void {
    this.#held = true;
    return () => {
      this.#held = false;
    };
  }

  /** Start the numbers again (#312): what the HA master holds joins up with none of them, so it takes a whole copy. */
  restart(): void {
    if (this.#closed) return;
    this.#stream = randomUUID();
    this.#kept = [];
    this.#bytes = 0;
    this.#session.close();
    this.#session = this.db.raw.createSession();
    this.#seq += 1;
    this.#wake();
  }

  #wake(): void {
    for (const wake of this.#waiting) wake();
  }

  /** What came after a position. Waits up to `waitMs` for something. */
  async after(from: Position, aborted: AbortSignal, waitMs: number): Promise<ChangesAnswer> {
    const again = { copyAgain: true, seq: this.#seq, changes: [] };
    if (from.stream !== this.stream || from.seq > this.#seq) return again;
    if (from.seq === this.#seq && !this.#closed && !aborted.aborted) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.#waiting.delete(done);
          aborted.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, waitMs);
        this.#waiting.add(done);
        aborted.addEventListener("abort", done, { once: true });
      });
    }
    if (from.stream !== this.stream) return { ...again, seq: this.#seq };
    const due = this.#kept.filter((item) => item.seq > from.seq);
    if (from.seq < this.#seq && due[0]?.seq !== from.seq + 1) return again;
    const changes: ChangesAnswer["changes"] = [];
    let bytes = 0;
    for (const item of due) {
      if (changes.length > 0 && bytes + item.data.length > ANSWER_BYTES) break;
      bytes += item.data.length;
      changes.push({ seq: item.seq, data: Buffer.from(item.data).toString("base64") });
    }
    return { copyAgain: false, seq: this.#seq, changes };
  }

  /** How long the oldest change after `seq` has waited, in milliseconds; 0 when there is none. */
  behind(seq: number, now = Date.now()): number {
    if (seq >= this.#seq) return 0;
    return Math.max(1, now - (this.#kept.find((item) => item.seq > seq)?.at ?? now));
  }

  /**
   * Write a whole copy to a file, as the database is at the number returned.
   * The read transaction opens in the same turn as the cut, so nothing falls
   * between them; the master goes on writing while the file is made.
   */
  async copyTo(file: string): Promise<Position> {
    const seq = this.cut();
    const { stream } = this;
    const reader = new DatabaseSync(this.db.raw.location()!, { readOnly: true });
    try {
      reader.exec("BEGIN");
      reader.prepare("SELECT COUNT(*) FROM sqlite_schema").get();
      await backup(reader, file);
    } finally {
      reader.close();
    }
    return { stream, seq };
  }

  close(): void {
    this.#closed = true;
    clearInterval(this.#timer);
    this.#session.close();
    this.#kept = [];
    this.#wake();
  }
}

/** The changes do not fit this copy: it differs from what they were made on. A whole copy puts it right. */
export class CopyDiffersError extends Error {
  constructor() {
    super("The copy differs from the master's database, so it is made again.");
    this.name = "CopyDiffersError";
  }
}

const { SQLITE_CHANGESET_DATA, SQLITE_CHANGESET_CONFLICT, SQLITE_CHANGESET_NOTFOUND, SQLITE_CHANGESET_REPLACE, SQLITE_CHANGESET_OMIT, SQLITE_CHANGESET_ABORT } = constants;

/** What a sign-in here rests on: when any of it changes on the master, the user's sessions here end, as they do there. */
const SIGN_IN_FACTS = "SELECT id, username || '|' || password_hash || '|' || disabled || '|' || mfa_enabled AS facts, mfa_secret_enc AS mfa FROM users";
/** Reads a user's stored authenticator secret with the key it is under. */
export type MfaReader = (userId: number, stored: string) => string;
const asStored: MfaReader = (_userId, stored) => stored;

function signInFacts(db: Database, read: MfaReader = asStored): Map<number, string> {
  return new Map(db.all<{ id: number; facts: string; mfa: string | null }>(SIGN_IN_FACTS).map((row) => [row.id, `${row.facts}|${row.mfa ? read(row.id, row.mfa) : ""}`]));
}

function endChangedSessions(db: Database, before: Map<number, string>, read?: MfaReader): void {
  const now = signInFacts(db, read);
  for (const [id, facts] of before) if (now.get(id) !== facts) db.run("DELETE FROM sessions WHERE user_id = ?", [id]);
}

export function position(db: Database): (Position & { copiedAt: string }) | null {
  const row = db.get<{ stream: string; seq: number; copied_at: string }>("SELECT stream, seq, copied_at FROM cluster_replica WHERE id = 1");
  return row ? { stream: row.stream, seq: row.seq, copiedAt: row.copied_at } : null;
}

function setPosition(db: Database, at: Position): void {
  db.run(
    "INSERT INTO cluster_replica (id, stream, seq, copied_at) VALUES (1, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET stream = excluded.stream, seq = excluded.seq, copied_at = excluded.copied_at",
    [at.stream, at.seq, new Date().toISOString()],
  );
}

export const forgetPosition = (db: Database): void => void db.run("DELETE FROM cluster_replica");

/** Apply one numbered set of changes. Returns the tables it touched. */
export function applyChanges(db: Database, at: Position, data: Uint8Array): Set<string> {
  const tables = new Set<string>();
  db.transaction(() => {
    const before = signInFacts(db);
    const applied = db.raw.applyChangeset(data, {
      filter: (table) => {
        if (LOCAL_TABLES.has(table)) return false;
        tables.add(table);
        return true;
      },
      onConflict: (kind) => {
        // This node writes a little of its own (a sign-in's time, an audit entry while the master was away): the master's value wins.
        if (kind === SQLITE_CHANGESET_DATA || kind === SQLITE_CHANGESET_CONFLICT) return SQLITE_CHANGESET_REPLACE;
        // Gone already, with the row it belonged to: a delete there cascades here too.
        if (kind === SQLITE_CHANGESET_NOTFOUND) return SQLITE_CHANGESET_OMIT;
        return SQLITE_CHANGESET_ABORT;
      },
    });
    if (!applied) throw new CopyDiffersError();
    db.touched();
    if (tables.has("users")) endChangedSessions(db, before);
    setPosition(db, at);
  });
  return tables;
}

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/**
 * Take a whole copy in place of what this database holds, in one transaction,
 * without closing it: every store goes on with the connection it has.
 *
 * `mfa` reads the authenticator secrets held until now, and those in the copy:
 * a rotated key stores each of them anew, which changes nobody's sign-in.
 */
export function loadCopy(db: Database, file: string, at: Position, mfa?: { held: MfaReader; taken: MfaReader }): void {
  const { raw } = db;
  raw.prepare("ATTACH DATABASE ? AS copied").run(file);
  try {
    raw.exec("PRAGMA foreign_keys = OFF");
    db.transaction(() => {
      const migrations = (schema: string) => JSON.stringify(db.all(`SELECT id FROM ${schema}.schema_migrations ORDER BY id`));
      if (migrations("main") !== migrations("copied")) throw new Error("The master's database is from another version of NerdPoll. Run the same version on both.");
      const before = signInFacts(db, mfa?.held);
      // The triggers keep high-water marks as rows go; the copy brings its own.
      const triggers = db.all<{ name: string; sql: string }>("SELECT name, sql FROM main.sqlite_schema WHERE type = 'trigger'");
      for (const trigger of triggers) raw.exec(`DROP TRIGGER ${quoted(trigger.name)}`);
      for (const { name } of db.all<{ name: string }>("SELECT name FROM main.sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'")) {
        if (LOCAL_TABLES.has(name)) continue;
        const columns = db.all<{ name: string }>("SELECT name FROM pragma_table_info(?)", [name]).map((column) => quoted(column.name)).join(", ");
        raw.exec(`DELETE FROM main.${quoted(name)}`);
        raw.exec(`INSERT INTO main.${quoted(name)} (${columns}) SELECT ${columns} FROM copied.${quoted(name)}`);
      }
      for (const trigger of triggers) raw.exec(trigger.sql);
      endChangedSessions(db, before, mfa?.taken);
      // A session of a user who was not here before means nothing: foreign keys were off.
      db.run("DELETE FROM sessions WHERE user_id NOT IN (SELECT id FROM users)");
      setPosition(db, at);
    });
  } finally {
    raw.exec("PRAGMA foreign_keys = ON");
    raw.exec("DETACH DATABASE copied");
  }
}

/** Keep this database, as it is now, in a file of its own. */
export async function keepCopy(db: Database, file: string): Promise<void> {
  await backup(db.raw, file);
}
