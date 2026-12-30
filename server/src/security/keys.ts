/**
 * The encryption key's bookkeeping and its rotation (#46).
 *
 * - SECRET_COLUMNS lists every column that holds a SecretBox value, with the
 *   associated data each value is bound to. keys.test.ts fails when a table
 *   gains an `_enc` column that is not listed here.
 * - The key check is a known value encrypted under the key. It shows whether
 *   the key the server was given is the one the database was saved with.
 * - Recovery codes are HMACs under a key derived from the encryption key, so a
 *   rotation cannot re-encrypt them. The first rotation stores that MAC key,
 *   encrypted under the new key, and every later start uses it.
 */
import { hostname } from "node:os";
import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import { IDENTITY_KEY_CONTEXT, REQUEST_KEY_CONTEXT } from "../https/store.js";
import { SecretBox, SecretUnreadableError } from "./secretBox.js";

export type SecretColumn = {
  table: string;
  column: string;
  /** The column that names the row in the associated data. */
  key: "id" | "name";
  /** The associated data the value is encrypted with, as its store builds it. */
  context: (key: number | string) => string;
};

const credentialField = (column: string, field: string): SecretColumn => ({
  table: "credentials",
  column,
  key: "id",
  context: (id) => `credentials:${id}:${field}`,
});

export const SECRET_COLUMNS: readonly SecretColumn[] = [
  credentialField("secret_enc", "secret"),
  credentialField("auth_key_enc", "authKey"),
  credentialField("priv_key_enc", "privKey"),
  credentialField("private_key_enc", "privateKey"),
  credentialField("passphrase_enc", "passphrase"),
  credentialField("external_id_enc", "externalId"),
  { table: "users", column: "mfa_secret_enc", key: "id", context: (id) => `users:${id}:mfa:active` },
  { table: "users", column: "mfa_pending_secret_enc", key: "id", context: (id) => `users:${id}:mfa:pending` },
  { table: "consumers", column: "token_enc", key: "id", context: (id) => `consumers:${id}:token` },
  { table: "webhooks", column: "url_enc", key: "id", context: (id) => `webhooks:${id}:url` },
  { table: "webhooks", column: "secret_enc", key: "id", context: (id) => `webhooks:${id}:secret` },
  { table: "feeds", column: "url_enc", key: "id", context: (id) => `feeds:${id}:url` },
  { table: "feeds", column: "secret_enc", key: "id", context: (id) => `feeds:${id}:secret` },
  { table: "netbox_connections", column: "token_enc", key: "id", context: (id) => `netbox_connections:${id}:token` },
  { table: "ai_providers", column: "key_enc", key: "id", context: (id) => `ai_providers:${id}:key` },
  { table: "config_backups", column: "text_enc", key: "id", context: (id) => `config_backups:${id}:text` },
  { table: "oidc_settings", column: "client_secret_enc", key: "id", context: (id) => `oidc_settings:${id}:client_secret` },
  { table: "cluster", column: "ca_key_enc", key: "id", context: (id) => `cluster:${id}:ca_key` },
  { table: "https_identity", column: "private_key_enc", key: "id", context: IDENTITY_KEY_CONTEXT },
  { table: "https_request", column: "private_key_enc", key: "id", context: REQUEST_KEY_CONTEXT },
  { table: "key_material", column: "value_enc", key: "name", context: (name) => `key_material:${name}` },
];

const CHECK = "check";
const MAC = "mac";
const CHECK_VALUE = "nerdpoll1337 key check v1";
const materialContext = (name: string) => `key_material:${name}`;

/** One stored value: where it is, never what it is. */
export type SecretPlace = { table: string; column: string; key: number | string };

function* storedValues(db: Database): Generator<SecretPlace & { stored: string; context: string }> {
  for (const column of SECRET_COLUMNS) {
    const rows = db.all<{ k: number | string; v: string }>(`SELECT ${column.key} AS k, ${column.column} AS v FROM ${column.table} WHERE ${column.column} IS NOT NULL ORDER BY ${column.key}`);
    for (const row of rows) yield { table: column.table, column: column.column, key: row.k, stored: row.v, context: column.context(row.k) };
  }
}

/** Every stored value the box cannot decrypt. */
export function unreadableSecrets(db: Database, box: SecretBox): SecretPlace[] {
  const out: SecretPlace[] = [];
  for (const value of storedValues(db)) {
    try {
      box.decrypt(value.stored, value.context);
    } catch (error) {
      if (!(error instanceof SecretUnreadableError)) throw error;
      out.push({ table: value.table, column: value.column, key: value.key });
    }
  }
  return out;
}

/** How many stored secrets the database holds, not counting the key check and the MAC key. */
export function countSecrets(db: Database): number {
  let n = 0;
  for (const value of storedValues(db)) if (value.table !== "key_material") n += 1;
  return n;
}

/** "credentials 3 (secret_enc), webhooks 2 (url_enc)": where, never what. */
export function describePlaces(places: SecretPlace[], max = 10): string {
  const shown = places.slice(0, max).map((place) => `${place.table} ${place.key} (${place.column})`);
  if (places.length > max) shown.push(`and ${places.length - max} more`);
  return shown.join(", ");
}

export type KeyStatus = "created" | "matches" | "mismatch" | "unknown";

/**
 * At start: write the key check if the database has none, use a stored MAC
 * key if there is one, and say whether the key matches the database.
 *
 * - created: there was no check, and every stored secret decrypts, so the check was written.
 * - matches: the check decrypts with this key.
 * - mismatch: the check does not decrypt. Stored secrets cannot be read.
 * - unknown: no check, and a stored secret does not decrypt, so none was written.
 */
export function prepareKeys(db: Database, box: SecretBox): KeyStatus {
  const check = db.get<{ value_enc: string }>("SELECT value_enc FROM key_material WHERE name = ?", [CHECK]);
  if (check) {
    try {
      if (box.decrypt(check.value_enc, materialContext(CHECK)) !== CHECK_VALUE) return "mismatch";
    } catch (error) {
      if (error instanceof SecretUnreadableError) return "mismatch";
      throw error;
    }
  } else if (unreadableSecrets(db, box).length > 0) {
    return "unknown";
  }
  const mac = db.get<{ value_enc: string }>("SELECT value_enc FROM key_material WHERE name = ?", [MAC]);
  if (mac) {
    // Decrypts: the check above matched, or it is new and every secret, this one included, decrypts.
    box.useMacKey(Buffer.from(box.decrypt(mac.value_enc, materialContext(MAC)), "base64"));
  }
  if (check) return "matches";
  db.run("INSERT INTO key_material (name, value_enc, updated_at) VALUES (?, ?, ?)", [CHECK, box.encrypt(CHECK_VALUE, materialContext(CHECK)), nowIso()]);
  return "created";
}

/** Whether the key check decrypts with this box: true, false, or null when the database has no check. */
export function keyMatches(db: Database, box: SecretBox): boolean | null {
  const check = db.get<{ value_enc: string }>("SELECT value_enc FROM key_material WHERE name = ?", [CHECK]);
  if (!check) return null;
  try {
    return box.decrypt(check.value_enc, materialContext(CHECK)) === CHECK_VALUE;
  } catch (error) {
    if (error instanceof SecretUnreadableError) return false;
    throw error;
  }
}

export class RotationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RotationError";
  }
}

/**
 * Re-encrypt every stored secret under the new key, in one transaction.
 * The old box must already hold the database's MAC key (prepareKeys).
 * Every value is read back with the new key before the commit; on any
 * failure nothing changes. Returns how many values were re-encrypted, not
 * counting the key check and the MAC key.
 */
export function rotateSecrets(db: Database, oldBox: SecretBox, newBox: SecretBox): number {
  if (oldBox.sameKey(newBox)) throw new RotationError("The new key is the same as the current key. Use a new key.");
  return db.transaction(() => {
    if (keyMatches(db, oldBox) === false) {
      throw new RotationError("The current key is not the one this database was saved with, so nothing was changed. Rotate with the key NerdPoll runs with.");
    }
    const unreadable = unreadableSecrets(db, oldBox);
    if (unreadable.length > 0) {
      throw new RotationError(
        `The current key cannot read ${unreadable.length} stored value${unreadable.length === 1 ? "" : "s"}, so nothing was changed: ${describePlaces(unreadable)}. ` +
          "Enter those secrets again in the web app, or delete what holds them, then rotate again.",
      );
    }
    const now = nowIso();
    // Keep the recovery codes' MAC key: the first rotation stores the one derived from the old key.
    if (!db.get("SELECT 1 FROM key_material WHERE name = ?", [MAC])) {
      db.run("INSERT INTO key_material (name, value_enc, updated_at) VALUES (?, ?, ?)", [MAC, oldBox.encrypt(oldBox.macKey().toString("base64"), materialContext(MAC)), now]);
    }
    if (!db.get("SELECT 1 FROM key_material WHERE name = ?", [CHECK])) {
      db.run("INSERT INTO key_material (name, value_enc, updated_at) VALUES (?, ?, ?)", [CHECK, oldBox.encrypt(CHECK_VALUE, materialContext(CHECK)), now]);
    }
    let count = 0;
    // Read every value before the first update.
    for (const value of Array.from(storedValues(db))) {
      const column = SECRET_COLUMNS.find((item) => item.table === value.table && item.column === value.column)!;
      const plain = oldBox.decrypt(value.stored, value.context);
      db.run(`UPDATE ${column.table} SET ${column.column} = ? WHERE ${column.key} = ?`, [newBox.encrypt(plain, value.context), value.key]);
      if (column.table !== "key_material") count += 1;
    }
    db.run("UPDATE key_material SET updated_at = ?", [now]);
    const left = unreadableSecrets(db, newBox);
    if (left.length > 0 || keyMatches(db, newBox) !== true) {
      throw new RotationError(`A re-encrypted value did not decrypt with the new key, so nothing was changed: ${describePlaces(left)}.`);
    }
    db.run("INSERT INTO audit_log (at, user_id, username, action, target, detail, ip) VALUES (?, NULL, '', 'key.rotate', 'secret key', ?, '')", [
      now,
      `${count} stored secret${count === 1 ? "" : "s"} re-encrypted under a new key`,
    ]);
    return count;
  });
}

const PRESENCE_EVERY_MS = 30_000;
/** A server seen this recently may still be running. */
export const PRESENCE_FRESH_MS = 90_000;

/** Record that a server runs on this database, refreshed until the returned stop() is called. */
export function startPresence(db: Database, pid = process.pid): () => void {
  const now = nowIso();
  db.run(
    "INSERT INTO server_presence (id, pid, host, started_at, seen_at) VALUES (1, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET pid = excluded.pid, host = excluded.host, started_at = excluded.started_at, seen_at = excluded.seen_at",
    [pid, hostname().slice(0, 200), now, now],
  );
  const timer = setInterval(() => {
    try {
      db.run("UPDATE server_presence SET seen_at = ? WHERE id = 1", [nowIso()]);
    } catch {
      // A closed database at shutdown.
    }
  }, PRESENCE_EVERY_MS);
  timer.unref();
  return () => {
    clearInterval(timer);
    try {
      db.run("DELETE FROM server_presence WHERE id = 1");
    } catch {
      // Already closed.
    }
  };
}

/** Seconds since a server last said it was running, or null when none did in the last 90 seconds. */
export function serverSeenSeconds(db: Database, now = Date.now()): number | null {
  const row = db.get<{ seen_at: string }>("SELECT seen_at FROM server_presence WHERE id = 1");
  if (!row) return null;
  const age = now - Date.parse(row.seen_at);
  return age < PRESENCE_FRESH_MS ? Math.max(0, Math.round(age / 1000)) : null;
}
