/**
 * `backup` and `verify-backup` (#48).
 *
 *   npm run backup --prefix server [-- <destination>]
 *   docker compose run --rm nerdpoll backup
 *   npm run verify-backup --prefix server -- <file>
 *   docker compose run --rm -T nerdpoll verify-backup - < nerdpoll-backup.db
 *
 * `backup` takes an online copy through SQLite's backup API, safe while
 * NerdPoll runs, checks it as `verify-backup` does, and only then puts it in
 * place with mode 0600. `verify-backup` never changes the file it checks: it
 * works on a private temporary copy. The key is never printed, and it is
 * never in a backup.
 */
import { createWriteStream, chmodSync, closeSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { backup as sqliteBackup, DatabaseSync } from "node:sqlite";
import { nodeRole } from "../cluster/identity.js";
import { Database, LATEST_MIGRATION } from "../db/database.js";
import { errorSummary } from "../http.js";
import { countSecrets, describePlaces, keyMatches, unreadableSecrets } from "../security/keys.js";
import { KEY_FILE, NEW_KEY_FILE, parseKey, SecretBox } from "../security/secretBox.js";

export type BackupOptions = {
  dataDir: string;
  /** NERDPOLL_SECRET_KEY, when set. */
  secretKey?: string;
  /** Prints one line for the operator. Never given a key or a secret. */
  say: (line: string) => void;
};

/** A reason the command stops, said to the operator as it is. */
export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupError";
  }
}

const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "latin1");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The key the server would use, without creating one: NERDPOLL_SECRET_KEY, or secret.key in the data folder. */
function currentKey(dataDir: string, secretKey: string | undefined): Buffer | null {
  const parse = (value: string, from: string) => {
    try {
      return parseKey(value);
    } catch {
      throw new BackupError(`${from} must be 32 bytes, written as 64 hex characters or base64.`);
    }
  };
  if (secretKey) return parse(secretKey, "NERDPOLL_SECRET_KEY");
  const file = join(dataDir, KEY_FILE);
  if (!existsSync(file)) return null;
  if (existsSync(join(dataDir, NEW_KEY_FILE))) {
    throw new BackupError("A key rotation was interrupted: secret.key.new is in the data folder. Run rotate-key to finish it first.");
  }
  return parse(readText(file), "secret.key");
}

function readText(file: string): string {
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(256);
    const n = readSync(fd, buffer, 0, buffer.length, 0);
    return buffer.subarray(0, n).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function hasSqliteHeader(file: string): boolean {
  const fd = openSync(file, "r");
  try {
    const head = Buffer.alloc(SQLITE_HEADER.length);
    return readSync(fd, head, 0, head.length, 0) === head.length && head.equals(SQLITE_HEADER);
  } finally {
    closeSync(fd);
  }
}

function tableExists(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

type Report = { lines: string[]; secrets: number };

/**
 * Check a database file that is ours to change: a private copy. Returns a
 * good report, or throws BackupError with what is wrong.
 */
function checkCopy(file: string, key: Buffer | null): Report {
  if (statSync(file).size === 0 || !hasSqliteHeader(file)) throw new BackupError("It is not a SQLite database, so it is not a NerdPoll backup.");
  let applied: number;
  const raw = new DatabaseSync(file);
  try {
    let problems: string[];
    try {
      problems = (raw.prepare("PRAGMA integrity_check").all() as { integrity_check: string }[]).map((row) => row.integrity_check);
    } catch (error) {
      throw new BackupError(`SQLite cannot read it: ${errorSummary(error)}. It is damaged; use another backup.`);
    }
    if (problems.length !== 1 || problems[0] !== "ok") {
      throw new BackupError(`SQLite's integrity check found ${plural(problems.length, "problem")}, starting with: ${problems[0]}. It is damaged; use another backup.`);
    }
    if (!tableExists(raw, "schema_migrations") || !tableExists(raw, "users")) throw new BackupError("It is a SQLite database, but not a NerdPoll one.");
    applied = Number((raw.prepare("SELECT MAX(id) AS id FROM schema_migrations").get() as { id: number | null }).id ?? 0);
  } finally {
    raw.close();
  }
  if (applied > LATEST_MIGRATION) {
    throw new BackupError(`It was made by a newer NerdPoll (migration ${applied}; this one knows up to ${LATEST_MIGRATION}). Restore it with that version or a later one, and check it with that version.`);
  }

  let db: Database;
  try {
    db = new Database(file);
  } catch (error) {
    throw new BackupError(`The migrations NerdPoll applies when it starts on this backup fail: ${errorSummary(error)}. Report this as a bug, with the version that made the backup.`);
  }
  try {
    if (!key) {
      throw new BackupError("There is no key to check its secrets with: NERDPOLL_SECRET_KEY is not set and the data folder has no secret.key. Set NERDPOLL_SECRET_KEY to the key the backup was made with.");
    }
    const box = new SecretBox(key);
    if (keyMatches(db, box) === false) {
      throw new BackupError(
        "The current key is not the one this backup was saved with, so its secrets cannot be read. If it was made before a key rotation, check it with the old key: set NERDPOLL_SECRET_KEY to that key for this command.",
      );
    }
    const unreadable = unreadableSecrets(db, box);
    if (unreadable.length > 0) {
      throw new BackupError(
        `The current key cannot read ${plural(unreadable.length, "stored value")}: ${describePlaces(unreadable)}. If the backup was made with another key, check it with that key: set NERDPOLL_SECRET_KEY to it for this command.`,
      );
    }
    const count = (table: string) => db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n;
    const secrets = countSecrets(db);
    const newest = db.get<{ at: string | null }>("SELECT MAX(at) AS at FROM audit_log")?.at;
    const lines = [
      "Integrity check: ok.",
      applied === LATEST_MIGRATION
        ? `Schema: migration ${applied}, the current one.`
        : `Schema: migration ${applied}, from an older NerdPoll. The ${plural(LATEST_MIGRATION - applied, "newer migration")} NerdPoll applies when it starts on it ${LATEST_MIGRATION - applied === 1 ? "applies" : "apply"} cleanly.`,
      secrets === 0 ? "Secrets: none stored." : `Secrets: ${plural(secrets, "stored secret")} ${secrets === 1 ? "decrypts" : "decrypt"} with the current key.`,
      `It holds ${plural(count("users"), "user")}, ${plural(count("networks"), "network")}, ${plural(count("devices"), "device")}, and ${plural(count("credentials"), "credential set")}.` +
        (newest ? ` Its newest audit entry is from ${newest.slice(0, 16).replace("T", " ")} UTC.` : ""),
    ];
    return { lines, secrets };
  } finally {
    db.close();
  }
}

/** A private folder for temporary copies, removed by the caller. */
function privateTemp(): string {
  const dir = mkdtempSync(join(tmpdir(), "nerdpoll-verify-"));
  chmodSync(dir, 0o700);
  return dir;
}

/** Copy a file into a private folder and check the copy. The file itself is never opened for writing. */
function checkFile(file: string, key: Buffer | null): Report {
  const dir = privateTemp();
  try {
    const copy = join(dir, "backup.db");
    copyFileSync(file, copy);
    chmodSync(copy, 0o600);
    return checkCopy(copy, key);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function fail(say: (line: string) => void, prefix: string, error: unknown): number {
  say(error instanceof BackupError ? `${prefix}${error.message}` : `${prefix}${errorSummary(error)}`);
  return 1;
}

export type VerifyOptions = BackupOptions & {
  /** The backup to check; "-" reads it from input. */
  file: string;
  /** Standard input, for "-". */
  input?: NodeJS.ReadableStream;
};

/** Returns the exit code: 0 when the backup is good, 1 when it is not or cannot be checked. */
export async function verifyBackup(options: VerifyOptions): Promise<number> {
  const { say } = options;
  const prefix = "The backup did not pass: ";
  try {
    const key = currentKey(options.dataDir, options.secretKey);
    let report: Report;
    if (options.file === "-") {
      if (!options.input) throw new BackupError("There is no input to read the backup from.");
      const dir = privateTemp();
      try {
        const copy = join(dir, "backup.db");
        await pipeline(options.input, createWriteStream(copy, { mode: 0o600, flags: "wx" }));
        report = checkCopy(copy, key);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    } else {
      if (!existsSync(options.file) || !statSync(options.file).isFile()) throw new BackupError("There is no file at that path.");
      report = checkFile(options.file, key);
    }
    say("The backup is good.");
    for (const line of report.lines) say(line);
    return 0;
  } catch (error) {
    return fail(say, prefix, error);
  }
}

export type MakeBackupOptions = BackupOptions & {
  /** A file to create, or a folder to create it in. Default: backups/ in the data folder. */
  destination?: string;
  now?: Date;
};

/** `nerdpoll-2026-12-19T151200Z.db` */
export function backupFileName(now: Date): string {
  return `nerdpoll-${now.toISOString().slice(0, 19).replace(/:/g, "")}Z.db`;
}

/** Move the checked copy to its name, never over an existing file. */
function place(temp: string, target: string, shown: string): void {
  try {
    // link fails if the name was taken meanwhile.
    linkSync(temp, target);
    unlinkSync(temp);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") throw new BackupError(`${shown} already exists, so nothing was written. Choose another name.`);
    // A file system without hard links: check, then rename.
    if (existsSync(target)) throw new BackupError(`${shown} already exists, so nothing was written. Choose another name.`);
    renameSync(temp, target);
  }
}

/** Returns the exit code: 0 when a checked backup is in place, 1 when nothing was written. */
export async function makeBackup(options: MakeBackupOptions): Promise<number> {
  const { dataDir, say } = options;
  const source = join(dataDir, "nerdpoll.db");
  let temp: string | undefined;
  try {
    if (!existsSync(source)) throw new BackupError("There is no NerdPoll database in the data folder. Check NERDPOLL_DATA_DIR.");
    const key = currentKey(dataDir, options.secretKey);
    if (!key) throw new BackupError("NERDPOLL_SECRET_KEY is not set and the data folder has no secret.key, so the backup could not be checked. Set NERDPOLL_SECRET_KEY to the key NerdPoll runs with.");

    const name = backupFileName(options.now ?? new Date());
    let target: string;
    let shown: string;
    if (options.destination === undefined) {
      const folder = join(dataDir, "backups");
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      chmodSync(folder, 0o700);
      target = join(folder, name);
      shown = `backups/${name} in the data folder`;
    } else if (existsSync(options.destination) && statSync(options.destination).isDirectory()) {
      target = join(options.destination, name);
      shown = target;
    } else {
      target = options.destination;
      shown = target;
      if (!existsSync(dirname(target))) throw new BackupError("The folder for the backup does not exist.");
    }
    if (existsSync(target)) throw new BackupError(`${shown} already exists, so nothing was written. Choose another name.`);

    // An empty file with mode 0600 first, so the copy is never readable by others, even for a moment.
    temp = join(dirname(target), `.${basename(target)}.partial`);
    writeFileSync(temp, "", { mode: 0o600, flag: "wx" });
    const live = new DatabaseSync(source);
    try {
      live.exec("PRAGMA busy_timeout = 5000");
      await sqliteBackup(live, temp);
      // A standalone file: no -wal or -shm beside it, and no record of the running server.
      const copy = new DatabaseSync(temp);
      try {
        copy.exec("PRAGMA journal_mode = DELETE");
        if (tableExists(copy, "server_presence")) copy.exec("DELETE FROM server_presence");
      } finally {
        copy.close();
      }
      chmodSync(temp, 0o600);
      const { lines, secrets } = checkFile(temp, key);
      place(temp, target, shown);
      temp = undefined;
      // The HA master's audit log is a copy of the master's (#165): an entry made here would be lost.
      const copied = nodeRole(dataDir) === "standby";
      if (!copied) {
        live
          .prepare("INSERT INTO audit_log (at, user_id, username, action, target, detail, ip) VALUES (?, NULL, '', 'backup.create', ?, ?, '')")
          .run(new Date().toISOString(), basename(target), `${plural(secrets, "stored secret")}; checked with the current key`);
      }
      say(`Wrote ${shown}, and checked it:`);
      for (const line of lines) say(line);
      if (copied) say("This node is the HA master of a cluster, so the backup is of its copy of the master's database. The audit log, which is the master's, does not name it.");
    } finally {
      live.close();
    }
    say("It holds every stored secret, encrypted: keep it where only you can read it. Restoring it needs the current key, which is not in it: store the key apart from it.");
    return 0;
  } catch (error) {
    return fail(say, "No backup was made: ", error);
  } finally {
    if (temp) {
      try {
        unlinkSync(temp);
      } catch {
        // Not written.
      }
    }
  }
}
