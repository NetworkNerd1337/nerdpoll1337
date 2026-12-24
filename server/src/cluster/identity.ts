/**
 * Which node of a cluster this installation is (#162): `<data>/node.json`, mode
 * 0600. It is a file and not a table because the masters share one database,
 * and each must still know which of them it is. The private key in it is
 * encrypted with the installation's secret key, like every stored secret.
 *
 * No file: a standalone NerdPoll, as every installation is until an
 * administrator makes it a master or joins it to one.
 */
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { SecretUnreadableError, type SecretBox } from "../security/secretBox.js";

export const NODE_FILE = "node.json";
/** node.json under a new secret key, written by rotate-key before the database commits. */
export const NEW_NODE_FILE = "node.json.new";

const Master = z.object({ id: z.string(), name: z.string(), address: z.string() });

const Identity = z.object({
  version: z.literal(1),
  clusterId: z.string().min(1),
  clusterName: z.string(),
  nodeId: z.string().min(1),
  name: z.string().min(1),
  role: z.enum(["master", "slave"]),
  /** PEM. The node's own certificate, and the authority that signed it. */
  certificate: z.string(),
  authority: z.string(),
  key_enc: z.string(),
  publicKeyDer: z.string(),
  /** The masters as this node last learned them, the active one first. */
  masters: z.array(Master),
  epoch: z.number().int(),
  /** A master that is not the active one: the HA master, which copies the active one's database and waits (#165). */
  standby: z.boolean().default(false),
  /** What this database is kept as before the first copy replaces it; "" once that is done, or when nothing would be lost. */
  keepAs: z.enum(["", "before-joining", "before-stepping-down"]).default(""),
  /** The join token this node used, so the same token in NERDPOLL_JOIN is not tried again on every start. */
  joinedWith: z.string(),
  /** The master said this node was removed. It stops asking until an administrator acts. */
  removed: z.boolean(),
});

export type KnownMaster = z.infer<typeof Master>;
type Stored = z.infer<typeof Identity>;
export type NodeIdentity = Omit<Stored, "version" | "key_enc"> & { privateKeyPem: string };

const context = (nodeId: string) => `node:${nodeId}:key`;

function write(file: string, identity: NodeIdentity, box: SecretBox): void {
  const { privateKeyPem, ...rest } = identity;
  const stored: Stored = { version: 1, ...rest, key_enc: box.encrypt(privateKeyPem, context(identity.nodeId)) };
  const temporary = `${file}.tmp`;
  rmSync(temporary, { force: true });
  writeFileSync(temporary, `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  renameSync(temporary, file);
}

function read(file: string, box: SecretBox): NodeIdentity {
  const { version: _version, key_enc, ...rest } = Identity.parse(JSON.parse(readFileSync(file, "utf8")));
  return { ...rest, privateKeyPem: box.decrypt(key_enc, context(rest.nodeId)) };
}

/** What this installation is in a cluster, read without its key: for the commands. Null for a standalone one, or when node.json cannot be read. */
export function nodeRole(dataDir: string): "master" | "standby" | "slave" | null {
  try {
    const { role, standby } = Identity.parse(JSON.parse(readFileSync(join(dataDir, NODE_FILE), "utf8")));
    return role === "master" && standby ? "standby" : role;
  } catch {
    return null;
  }
}

export function saveIdentity(dataDir: string, box: SecretBox, identity: NodeIdentity): void {
  write(join(dataDir, NODE_FILE), identity, box);
}

export function removeIdentity(dataDir: string): void {
  rmSync(join(dataDir, NODE_FILE), { force: true });
  rmSync(join(dataDir, NEW_NODE_FILE), { force: true });
}

/**
 * This installation's identity, or null for a standalone one. A key rotation
 * that stopped between the database and this file left node.json.new: the one
 * the current key opens is kept.
 */
export function loadIdentity(dataDir: string, box: SecretBox): NodeIdentity | null {
  const file = join(dataDir, NODE_FILE);
  const next = join(dataDir, NEW_NODE_FILE);
  if (!existsSync(file)) return null;
  try {
    chmodSync(file, 0o600);
  } catch {
    // A read-only mount keeps its own mode.
  }
  try {
    const identity = read(file, box);
    rmSync(next, { force: true });
    return identity;
  } catch (error) {
    if (error instanceof SecretUnreadableError && existsSync(next)) {
      const identity = read(next, box);
      renameSync(next, file);
      return identity;
    }
    if (error instanceof SecretUnreadableError) {
      throw new Error("node.json in the data folder was saved with another secret key, so this node cannot prove who it is. Restore that key, or delete node.json and join the cluster again.", { cause: error });
    }
    throw new Error("node.json in the data folder is damaged, so this node does not know its cluster. Restore it, or delete it and join the cluster again.", { cause: error });
  }
}

/** For rotate-key: write node.json.new under the new key. Returns how to finish once the database committed, or to undo. Null when there is no node.json. */
export function rotateIdentity(dataDir: string, oldBox: SecretBox, newBox: SecretBox): { finish: () => void; undo: () => void } | null {
  const identity = loadIdentity(dataDir, oldBox);
  if (!identity) return null;
  const next = join(dataDir, NEW_NODE_FILE);
  write(next, identity, newBox);
  return { finish: () => renameSync(next, join(dataDir, NODE_FILE)), undo: () => rmSync(next, { force: true }) };
}
