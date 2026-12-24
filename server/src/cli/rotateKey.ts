/**
 * `rotate-key` (#46): re-encrypt every stored secret under a new key.
 *
 *   npm run rotate-key --prefix server
 *   docker compose run --rm nerdpoll rotate-key
 *
 * The current key comes from where the server reads it: NERDPOLL_SECRET_KEY, or
 * `<data>/secret.key`. With a key file, the command makes the new key, writes it
 * to `secret.key.new`, and moves it over `secret.key` once the database has
 * committed; if it stops between the two, running it again finishes or undoes
 * the rotation. With NERDPOLL_SECRET_KEY, the new key comes from
 * NERDPOLL_NEW_SECRET_KEY, and the operator puts it in NERDPOLL_SECRET_KEY
 * afterwards. No key is ever printed.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { nodeRole, rotateIdentity } from "../cluster/identity.js";
import { Database } from "../db/database.js";
import { errorSummary } from "../http.js";
import { keyMatches, prepareKeys, rotateSecrets, RotationError, serverSeenSeconds } from "../security/keys.js";
import { KEY_FILE, NEW_KEY_FILE, parseKey, SecretBox } from "../security/secretBox.js";

export type RotateKeyOptions = {
  dataDir: string;
  /** NERDPOLL_SECRET_KEY, when set. */
  secretKey?: string;
  /** NERDPOLL_NEW_SECRET_KEY, when set. */
  newSecretKey?: string;
  /** Prints one line for the operator. Never given a key. */
  say: (line: string) => void;
};

function keyFrom(value: string, variable: string): Buffer {
  try {
    return parseKey(value);
  } catch {
    throw new RotationError(`${variable} must be 32 bytes, written as 64 hex characters or base64. Make one with: openssl rand -hex 32`);
  }
}

/** Returns the process exit code: 0 when the database is under the new key, 1 when nothing was changed. */
export function rotateKey(options: RotateKeyOptions): number {
  const { dataDir, say } = options;
  const envMode = Boolean(options.secretKey);
  const keyFile = join(dataDir, KEY_FILE);
  const newKeyFile = join(dataDir, NEW_KEY_FILE);
  const dbFile = join(dataDir, "nerdpoll.db");
  let db: Database | undefined;
  let wroteNewKeyFile = false;
  let committed = false;
  let node: ReturnType<typeof rotateIdentity> = null;
  try {
    if (!existsSync(dbFile)) throw new RotationError("There is no NerdPoll database in the data folder. Check NERDPOLL_DATA_DIR.");
    const role = nodeRole(dataDir);
    if (role === "standby" && !envMode) {
      throw new RotationError("This node is the HA master of a cluster, and its database is a copy under the master's key, so nothing was changed. Run rotate-key on the master: this node takes the new key over by itself.");
    }
    if (!envMode && !existsSync(keyFile)) {
      throw new RotationError("NERDPOLL_SECRET_KEY is not set and the data folder has no secret.key, so there is no current key to rotate. Set NERDPOLL_SECRET_KEY to the key NerdPoll runs with.");
    }
    const oldKey = envMode ? keyFrom(options.secretKey!, "NERDPOLL_SECRET_KEY") : keyFrom(readFileSync(keyFile, "utf8"), "secret.key");
    db = new Database(dbFile);
    const seen = serverSeenSeconds(db);
    if (seen !== null) {
      throw new RotationError(`NerdPoll is running on this data folder (it was last seen ${seen} second${seen === 1 ? "" : "s"} ago), so nothing was changed. Stop it, then run rotate-key again. After a crash, wait 90 seconds.`);
    }
    const oldBox = new SecretBox(oldKey);

    if (!envMode && existsSync(newKeyFile)) {
      const pending = new SecretBox(keyFrom(readFileSync(newKeyFile, "utf8"), "secret.key.new"));
      if (keyMatches(db, pending) === true) {
        renameSync(newKeyFile, keyFile);
        chmodSync(keyFile, 0o600);
        say("Finished a key rotation that was interrupted: the database was already under the new key, and secret.key now holds it. Start NerdPoll.");
        return 0;
      }
      if (keyMatches(db, oldBox) === false) {
        throw new RotationError("Neither secret.key nor secret.key.new is the key this database was saved with, so nothing was changed. Restore the key the database was saved with.");
      }
      unlinkSync(newKeyFile);
      say("Removed secret.key.new, left by a key rotation that did not finish. The database is still under the current key; rotating it now.");
    }

    const status = prepareKeys(db, oldBox);
    if (status === "mismatch") {
      // Run twice, or NERDPOLL_SECRET_KEY not yet updated: the rotation is already done.
      if (options.newSecretKey && keyMatches(db, new SecretBox(keyFrom(options.newSecretKey, "NERDPOLL_NEW_SECRET_KEY"))) === true) {
        say("The database is already under the key in NERDPOLL_NEW_SECRET_KEY, so nothing was changed. Put that key in NERDPOLL_SECRET_KEY, remove NERDPOLL_NEW_SECRET_KEY, and start NerdPoll.");
        return 0;
      }
      throw new RotationError("The current key is not the one this database was saved with, so nothing was changed. Rotate with the key NerdPoll runs with.");
    }

    let newKey: Buffer;
    if (options.newSecretKey) newKey = keyFrom(options.newSecretKey, "NERDPOLL_NEW_SECRET_KEY");
    else if (envMode) {
      throw new RotationError(
        "NERDPOLL_SECRET_KEY is set, so NerdPoll cannot store the new key for you. Make one with openssl rand -hex 32, pass it as NERDPOLL_NEW_SECRET_KEY, and once this succeeds put it in NERDPOLL_SECRET_KEY.",
      );
    } else newKey = randomBytes(32);
    const newBox = new SecretBox(newKey);
    if (oldBox.sameKey(newBox)) throw new RotationError("The new key is the same as the current key, so nothing was changed. Use a new key.");

    if (!envMode) {
      writeFileSync(newKeyFile, `${newKey.toString("hex")}\n`, { mode: 0o600, flag: "wx" });
      wroteNewKeyFile = true;
    }
    // A cluster node's private key is in node.json (#162), under the same key as the database.
    node = rotateIdentity(dataDir, oldBox, newBox);
    const count = rotateSecrets(db, oldBox, newBox);
    committed = true;
    const hasHaMaster = role === "master" && db.get("SELECT 1 FROM cluster_nodes WHERE role = 'master' AND id <> (SELECT active_node_id FROM cluster)") !== undefined;
    node?.finish();
    db.close();
    db = undefined;
    if (!envMode) {
      renameSync(newKeyFile, keyFile);
      chmodSync(keyFile, 0o600);
    }
    say(`Re-encrypted ${count} stored secret${count === 1 ? "" : "s"} under the new key and checked that each decrypts. Recovery codes keep working.`);
    say(
      envMode
        ? "Now put the new key in NERDPOLL_SECRET_KEY, remove NERDPOLL_NEW_SECRET_KEY, and start NerdPoll. The old key no longer opens this database."
        : "secret.key now holds the new key. Start NerdPoll. The old key no longer opens this database.",
    );
    if (hasHaMaster) {
      say(
        envMode
          ? "This cluster has an HA master. Run rotate-key there too, with the same new key, and put it in its NERDPOLL_SECRET_KEY."
          : "This cluster has an HA master. It takes the new key over by itself once both run.",
      );
    }
    say("Backups made before now still need the old key. Make a new backup now.");
    return 0;
  } catch (error) {
    if (committed) {
      // The database is under the new key, which is still in secret.key.new: never remove it.
      say(`The database is under the new key, but it could not be put in secret.key: ${errorSummary(error)}. Run rotate-key again to finish; NerdPoll does not start until then.`);
      return 1;
    }
    node?.undo();
    // The database was not committed: a new key file would only confuse the next start.
    if (wroteNewKeyFile && existsSync(newKeyFile)) {
      try {
        unlinkSync(newKeyFile);
      } catch {
        // Left for the next run, which removes it.
      }
    }
    say(error instanceof RotationError ? error.message : `The key rotation failed, and nothing was changed: ${errorSummary(error)}`);
    return 1;
  } finally {
    db?.close();
  }
}
