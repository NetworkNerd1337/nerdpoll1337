import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { logger } from "../logger.js";

/**
 * Application-level encryption for secrets stored in the database:
 * SNMP communities, SNMPv3 keys, SSH passwords and private keys, MFA seeds,
 * and consumer API tokens.
 *
 * AES-256-GCM with a random 96-bit IV per value. The associated data binds a
 * ciphertext to the column it belongs to, so a value copied into another row
 * or field fails to decrypt. Stored form: `v1:<iv>:<tag>:<ciphertext>`, base64url.
 */

const VERSION = "v1";
export const KEY_FILE = "secret.key";
/** A new key the rotate-key command has written but not yet put in place. */
export const NEW_KEY_FILE = "secret.key.new";

/** A stored secret that the current key cannot decrypt. The message says what to do, and names no secret. */
export class SecretUnreadableError extends Error {
  constructor() {
    super("A stored secret cannot be decrypted with the current secret key. Enter the secret again, or restore the key it was saved with.");
    this.name = "SecretUnreadableError";
  }
}

export class SecretBox {
  #key: Buffer;
  #macKey: Buffer;

  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error("The secret key must be 32 bytes.");
    this.#key = Buffer.from(key);
    // A separate key for MACs, derived with HKDF-SHA-256, so the encryption key is used for one purpose only.
    this.#macKey = Buffer.from(hkdfSync("sha256", this.#key, Buffer.alloc(0), "nerdpoll1337 mac v1", 32));
  }

  /**
   * The key mac() uses. Exported only for key rotation, which stores it
   * encrypted under the new key so that recovery codes hashed under it keep
   * working. Never logged or sent anywhere.
   */
  macKey(): Buffer {
    return Buffer.from(this.#macKey);
  }

  /** Use a MAC key carried over from an earlier encryption key (see keys.ts). */
  useMacKey(key: Buffer): void {
    if (key.length !== 32) throw new Error("The MAC key must be 32 bytes.");
    this.#macKey = Buffer.from(key);
  }

  /**
   * The encryption key itself, for the one place it goes: the HA master of the
   * same cluster (#165), over the cluster's own mutual-TLS channel. Its copy of
   * the database is useless without it. Never logged.
   */
  exportKey(): Buffer {
    return Buffer.from(this.#key);
  }

  /** Go on with another key, when this node takes the master's database as its own (#165). Every store shares this box. */
  adopt(key: Buffer): void {
    const next = new SecretBox(key);
    this.#key = next.#key;
    this.#macKey = next.#macKey;
  }

  /** True when both boxes hold the same encryption key. */
  sameKey(other: SecretBox): boolean {
    return this.#key.equals(other.#key);
  }

  /**
   * A keyed hash (HMAC-SHA-256) of a value that is stored only to be compared,
   * such as a recovery code. Without the secret key, a copy of the database
   * gives no way to test guesses offline. The context binds it to its use.
   */
  mac(value: string, context: string): string {
    return createHmac("sha256", this.#macKey).update(context, "utf8").update("\0").update(value, "utf8").digest("hex");
  }

  encrypt(plaintext: string, context: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    cipher.setAAD(Buffer.from(context, "utf8"));
    const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [VERSION, iv.toString("base64url"), tag.toString("base64url"), body.toString("base64url")].join(":");
  }

  decrypt(stored: string, context: string): string {
    const parts = stored.split(":");
    if (parts.length !== 4 || parts[0] !== VERSION) throw new SecretUnreadableError();
    const [, iv, tag, body] = parts as [string, string, string, string];
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.#key, Buffer.from(iv, "base64url"));
      decipher.setAAD(Buffer.from(context, "utf8"));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
    } catch {
      // A different key, or a value moved to another row or field.
      throw new SecretUnreadableError();
    }
  }

  encryptOptional(plaintext: string | null | undefined, context: string): string | null {
    return plaintext === null || plaintext === undefined || plaintext === "" ? null : this.encrypt(plaintext, context);
  }

  decryptOptional(stored: string | null | undefined, context: string): string | null {
    return stored ? this.decrypt(stored, context) : null;
  }
}

/** Parse a 32-byte key given as 64 hex characters or base64. */
export function parseKey(value: string): Buffer {
  const trimmed = value.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return Buffer.from(trimmed, "hex");
  const decoded = Buffer.from(trimmed, "base64");
  if (decoded.length === 32) return decoded;
  throw new Error("NERDPOLL_SECRET_KEY must be 32 bytes, written as 64 hex characters or base64.");
}

/** A key, with an error that names where the bad one came from: the variable, or the file. */
function keyFrom(value: string, from: string): Buffer {
  try {
    return parseKey(value);
  } catch {
    throw new Error(`${from} must be 32 bytes, written as 64 hex characters or base64. Make one with: openssl rand -hex 32`);
  }
}

/** Put a key in place of the one in `<data>/secret.key`. The old file stays until the new one is whole. */
export function replaceKeyFile(dataDir: string, key: Buffer): void {
  const temporary = join(dataDir, `${KEY_FILE}.tmp`);
  rmSync(temporary, { force: true });
  writeFileSync(temporary, `${key.toString("hex")}\n`, { mode: 0o600, flag: "wx" });
  renameSync(temporary, join(dataDir, KEY_FILE));
}

/**
 * Load the master key: NERDPOLL_SECRET_KEY when set, otherwise `<data>/secret.key`,
 * created with mode 0600 on first start. The key never leaves this process
 * and is never logged.
 */
export function loadMasterKey(dataDir: string, fromEnv: string | undefined): Buffer {
  if (fromEnv) return keyFrom(fromEnv, "NERDPOLL_SECRET_KEY");
  if (existsSync(join(dataDir, NEW_KEY_FILE))) {
    throw new Error("A key rotation was interrupted: secret.key.new is in the data folder. Run the rotate-key command again to finish it, then start NerdPoll.");
  }
  const file = join(dataDir, KEY_FILE);
  if (existsSync(file)) {
    try {
      chmodSync(file, 0o600);
    } catch {
      // A read-only mount keeps its own mode.
    }
    return keyFrom(readFileSync(file, "utf8"), `${KEY_FILE} in the data folder`);
  }
  const key = randomBytes(32);
  writeFileSync(file, `${key.toString("hex")}\n`, { mode: 0o600, flag: "wx" });
  logger.warn("Created a new secret key. Back it up with the database: without it, stored credentials cannot be read.", {
    file: KEY_FILE,
  });
  return key;
}
