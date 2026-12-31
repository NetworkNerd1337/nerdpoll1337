/**
 * The cluster and its nodes in the masters' shared database (#162). Only the
 * active master writes here. A node is known by the SHA-256 of its public key:
 * a certificate the authority signed is not enough once its row is gone, so
 * removing a node shuts it out at once.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { nowIso, type Database } from "../db/database.js";
import type { SecretBox } from "../security/secretBox.js";
import { hashToken } from "../security/sessions.js";
import { newAuthority, type Authority, type NodeRole } from "./certificates.js";
import { newJoinSecret } from "./joinToken.js";

export type ClusterRow = {
  cluster_id: string;
  name: string;
  ca_certificate: string;
  epoch: number;
  active_node_id: string;
  auto_takeover: number;
  created_at: string;
};

/** A polling agent (#205) is a slave without the rest of NerdPoll. Empty for a whole one. */
export type NodeKind = "" | "agent";

export type NodeRow = {
  id: string;
  name: string;
  role: NodeRole;
  /** Where the other nodes reach a master. Empty for a slave: nothing connects to one. */
  address: string;
  public_key_sha256: string;
  version: string;
  last_ip: string;
  last_seen_at: string | null;
  joined_at: string;
  /** Whether the webhooks were told that it is offline (#166). */
  told_offline: number;
  kind: NodeKind;
  /** What it last said about itself (#314), as JSON. */
  facts: string;
};

/** What happens to a node, for its history (#314). */
export type NodeEventKind = "joined" | "replaced" | "started" | "offline" | "back" | "updated" | "renamed" | "master" | "standby" | "copied" | "compared";
export type NodeEvent = { at: string; kind: NodeEventKind; detail: string };

/** How much of its history a node keeps. */
const KEEP_EVENTS = 200;

export type JoinTokenRow = {
  id: string;
  role: NodeRole;
  created_by: string;
  created_at: string;
  expires_at: string;
  /** The slave whose place the machine that joins takes (#173). Empty for a new node. */
  replaces: string;
};

export const JOIN_TOKEN_MINUTES = 60;
export const newNodeId = (): string => randomBytes(9).toString("hex");

const CA_CONTEXT = "cluster:1:ca_key";
const TOKEN_COLUMNS = "id, role, created_by, created_at, expires_at, replaces";

export class ClusterStore {
  constructor(
    private readonly db: Database,
    private readonly box: SecretBox,
  ) {}

  cluster(): ClusterRow | undefined {
    return this.db.get<ClusterRow>("SELECT cluster_id, name, ca_certificate, epoch, active_node_id, auto_takeover, created_at FROM cluster WHERE id = 1");
  }

  authority(): Authority {
    const row = this.db.get<{ ca_certificate: string; ca_key_enc: string }>("SELECT ca_certificate, ca_key_enc FROM cluster WHERE id = 1")!;
    return { certificate: row.ca_certificate, privateKeyPem: this.box.decrypt(row.ca_key_enc, CA_CONTEXT) };
  }

  /** Start a cluster with this node as its active master. */
  create(name: string, node: { id: string; name: string; address: string; publicKeyHash: string; version: string }): void {
    const clusterId = randomBytes(9).toString("hex");
    const authority = newAuthority(clusterId);
    this.db.transaction(() => {
      this.db.run("INSERT INTO cluster (id, cluster_id, name, ca_certificate, ca_key_enc, epoch, active_node_id, created_at) VALUES (1, ?, ?, ?, ?, 1, ?, ?)", [
        clusterId,
        name,
        authority.certificate,
        this.box.encrypt(authority.privateKeyPem, CA_CONTEXT),
        node.id,
        nowIso(),
      ]);
      this.addNode({ ...node, role: "master" });
    });
  }

  /**
   * Take up the cluster a restored database holds: this node replaces the
   * masters that ran it, under a higher epoch, and the slaves keep their
   * places, because the authority that signed them is the same.
   */
  recover(node: { id: string; name: string; address: string; publicKeyHash: string; version: string }): void {
    this.db.transaction(() => {
      this.db.run("DELETE FROM cluster_nodes WHERE role = 'master'");
      this.addNode({ ...node, name: this.freeName(node.name), role: "master" });
      this.db.run("UPDATE cluster SET epoch = epoch + 1, active_node_id = ? WHERE id = 1", [node.id]);
    });
  }

  /** This node is the active master from now on (#165). */
  promote(nodeId: string, epoch: number): void {
    this.db.run("UPDATE cluster SET epoch = ?, active_node_id = ? WHERE id = 1", [epoch, nodeId]);
  }

  setAutoTakeover(on: boolean): void {
    this.db.run("UPDATE cluster SET auto_takeover = ? WHERE id = 1", [on ? 1 : 0]);
  }

  rename(name: string): void {
    this.db.run("UPDATE cluster SET name = ? WHERE id = 1", [name]);
  }

  /** End the cluster: its authority, nodes, and join tokens. */
  dissolve(): void {
    this.db.transaction(() => {
      this.db.run("DELETE FROM cluster_join_tokens");
      this.db.run("DELETE FROM cluster_nodes");
      this.db.run("DELETE FROM cluster");
    });
  }

  // --- nodes ------------------------------------------------------------------

  nodes(): NodeRow[] {
    return this.db.all<NodeRow>("SELECT * FROM cluster_nodes ORDER BY role, name COLLATE NOCASE");
  }

  node(id: string): NodeRow | undefined {
    return this.db.get<NodeRow>("SELECT * FROM cluster_nodes WHERE id = ?", [id]);
  }

  nameTaken(name: string, exceptId = ""): boolean {
    return this.db.get("SELECT 1 FROM cluster_nodes WHERE name = ? AND id <> ?", [name, exceptId]) !== undefined;
  }

  /** The name, or the first free one of `name-2`, `name-3`, … Two containers often share a host name. */
  freeName(name: string): string {
    if (!this.nameTaken(name)) return name;
    for (let n = 2; ; n += 1) {
      const candidate = `${name.slice(0, 55)}-${n}`;
      if (!this.nameTaken(candidate)) return candidate;
    }
  }

  addNode(node: { id: string; name: string; role: NodeRole; address: string; publicKeyHash: string; version: string; kind?: NodeKind }): void {
    const now = nowIso();
    this.db.run("INSERT INTO cluster_nodes (id, name, role, address, public_key_sha256, version, last_seen_at, joined_at, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", [
      node.id,
      node.name,
      node.role,
      node.address,
      node.publicKeyHash,
      node.version,
      now,
      now,
      node.kind ?? "",
    ]);
  }

  renameNode(id: string, name: string): void {
    this.db.run("UPDATE cluster_nodes SET name = ? WHERE id = ?", [name, id]);
  }

  setAddress(id: string, address: string): void {
    this.db.run("UPDATE cluster_nodes SET address = ? WHERE id = ?", [address, id]);
  }

  setFacts(id: string, facts: string): void {
    this.db.run("UPDATE cluster_nodes SET facts = ? WHERE id = ?", [facts, id]);
  }

  /** Add to a node's history. The oldest entries go when there are many. */
  event(nodeId: string, kind: NodeEventKind, detail = "", at = nowIso()): void {
    this.db.run("INSERT INTO cluster_events (node_id, at, kind, detail) VALUES (?, ?, ?, ?)", [nodeId, at, kind, detail.slice(0, 500)]);
    this.db.run("DELETE FROM cluster_events WHERE node_id = ? AND id <= (SELECT id FROM cluster_events WHERE node_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?)", [nodeId, nodeId, KEEP_EVENTS]);
  }

  /** A node's history, newest first. */
  events(nodeId: string): NodeEvent[] {
    return this.db.all<NodeEvent>("SELECT at, kind, detail FROM cluster_events WHERE node_id = ? ORDER BY at DESC, id DESC", [nodeId]);
  }

  setToldOffline(id: string, told: boolean): void {
    this.db.run("UPDATE cluster_nodes SET told_offline = ? WHERE id = ?", [told ? 1 : 0, id]);
  }

  /** Another machine is this node from now on: the old one's key is good for nothing any more. */
  replaceNode(id: string, publicKeyHash: string, version: string, kind: NodeKind = ""): void {
    const now = nowIso();
    this.db.run("UPDATE cluster_nodes SET public_key_sha256 = ?, version = ?, last_seen_at = ?, joined_at = ?, kind = ?, facts = '' WHERE id = ?", [publicKeyHash, version, now, now, kind, id]);
  }

  removeNode(id: string): void {
    this.db.run("DELETE FROM cluster_join_tokens WHERE replaces = ?", [id]);
    this.db.run("DELETE FROM cluster_nodes WHERE id = ?", [id]);
  }

  seen(id: string, at: string, version: string, ip: string): void {
    this.db.run("UPDATE cluster_nodes SET last_seen_at = ?, version = ?, last_ip = ? WHERE id = ?", [at, version.slice(0, 60), ip.slice(0, 64), id]);
  }

  // --- join tokens ------------------------------------------------------------

  joinTokens(now = nowIso()): JoinTokenRow[] {
    this.db.run("DELETE FROM cluster_join_tokens WHERE expires_at <= ?", [now]);
    return this.db.all<JoinTokenRow>(`SELECT ${TOKEN_COLUMNS} FROM cluster_join_tokens ORDER BY created_at DESC`);
  }

  createJoinToken(role: NodeRole, createdBy: string, replaces = ""): { row: JoinTokenRow; secret: string } {
    const { id, secret } = newJoinSecret();
    const row: JoinTokenRow = {
      id,
      role,
      created_by: createdBy,
      created_at: nowIso(),
      expires_at: new Date(Date.now() + JOIN_TOKEN_MINUTES * 60_000).toISOString(),
      replaces,
    };
    this.db.run("INSERT INTO cluster_join_tokens (id, secret_hash, role, created_by, created_at, expires_at, replaces) VALUES (?, ?, ?, ?, ?, ?, ?)", [
      id,
      hashToken(secret),
      role,
      row.created_by,
      row.created_at,
      row.expires_at,
      row.replaces,
    ]);
    return { row, secret };
  }

  deleteJoinToken(id: string): boolean {
    return this.db.run("DELETE FROM cluster_join_tokens WHERE id = ?", [id]).changes > 0;
  }

  /** The token these name, if it is good now. It works once: the caller deletes it in the transaction that adds the node. */
  checkJoinToken(id: string, secret: string, now = nowIso()): JoinTokenRow | null {
    const row = this.db.get<JoinTokenRow & { secret_hash: string }>("SELECT * FROM cluster_join_tokens WHERE id = ? AND expires_at > ?", [id, now]);
    if (!row) return null;
    const given = Buffer.from(hashToken(secret));
    const kept = Buffer.from(row.secret_hash);
    return given.length === kept.length && timingSafeEqual(given, kept) ? row : null;
  }

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn);
  }
}
