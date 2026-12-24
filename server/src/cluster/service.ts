/**
 * What this installation is in a cluster, and its side of the channel (#162).
 *
 * - standalone: as every NerdPoll starts, and as it works on its own.
 * - master: owns the inventory, the settings, and the scans; listens for the other nodes.
 * - slave: connects to the master, takes work from it, and stores nothing of its own while it is one.
 *
 * The role comes from node.json; the nodes, from the master's database.
 */
import { X509Certificate } from "node:crypto";
import { z } from "zod";
import type { AuditLog } from "../audit.js";
import type { AppConfig } from "../config.js";
import { nowIso, type Database } from "../db/database.js";
import { errorSummary, httpFail } from "../http.js";
import { logger } from "../logger.js";
import type { SecretBox } from "../security/secretBox.js";
import { Throttle } from "../security/throttle.js";
import { formatAddress, onlyLocal, parseAddress } from "./address.js";
import { daysLeft, fingerprint, newKeyPair, publicKeyHash, readPublicKey, RENEW_BELOW_DAYS, signNode, type NodeRole } from "./certificates.js";
import { callJoin, ChannelCallError, ChannelClient, ChannelRefusal, ChannelServer, type Peer } from "./channel.js";
import { loadIdentity, removeIdentity, saveIdentity, type KnownMaster, type NodeIdentity } from "./identity.js";
import { readJoinToken, writeJoinToken, type JoinToken } from "./joinToken.js";
import { ClusterStore, newNodeId, type NodeRow } from "./store.js";

export type ClusterRole = "standalone" | "master" | "slave";

export type ClusterTimings = {
  /** How often a slave tells the master it is there. */
  heartbeatMs: number;
  /** A node not heard for this long is offline: three heartbeats missed. */
  offlineMs: number;
  callMs: number;
  /** Between tries to join with NERDPOLL_JOIN, or to open the cluster port when it was taken. */
  retryMs: number;
};
export const CLUSTER_TIMINGS: ClusterTimings = { heartbeatMs: 5_000, offlineMs: 16_000, callMs: 10_000, retryMs: 10_000 };

/** last_seen_at is written this often at most; between writes it is in memory. */
const PERSIST_SEEN_MS = 60_000;
/** A clock this far off is worth saying: certificates, sessions, and log times depend on it. */
const SKEW_WARN_SECONDS = 30;

export type NodeState = "online" | "offline" | "version";

export type PublicNode = {
  id: string;
  name: string;
  role: NodeRole;
  self: boolean;
  /** online, offline (three heartbeats missed), or version: it answers, but runs another version, so it gets no work. */
  state: NodeState;
  address: string;
  ip: string;
  version: string;
  lastSeenAt: string | null;
  joinedAt: string;
  /** How far the node's clock is ahead of the master's, when it is more than 30 seconds off. */
  clockSkewSeconds: number | null;
};

export type ClusterStatus = {
  role: ClusterRole;
  cluster: { name: string } | null;
  node: { id: string; name: string } | null;
  /** On a master: its address for the other nodes, and whether its port is open. */
  listener: { address: string; port: number; open: boolean; error: string; localOnly: boolean } | null;
  /** On a slave: the master it works for. */
  master: { name: string; address: string; reachable: boolean; lastContactAt: string | null; error: string; removed: boolean } | null;
  /** A join with NERDPOLL_JOIN that has not worked yet. */
  joining: { addresses: string[]; error: string } | null;
  nodes: PublicNode[];
  /** Join tokens not used yet: what they are for and until when, never the token. */
  joinTokens: { id: string; role: NodeRole; createdBy: string; expiresAt: string }[];
  /** A standalone installation whose database, a restored backup, holds a cluster it can take up again. */
  restored: { name: string; slaves: number } | null;
  defaults: { nodeName: string; port: number };
};

const JoinBody = z.object({
  tokenId: z.string().max(40),
  secret: z.string().max(100),
  name: z.string().min(1).max(60),
  version: z.string().max(60),
  publicKey: z.string().max(400),
});

const MasterList = z.array(z.object({ id: z.string(), name: z.string(), address: z.string() })).min(1);

const JoinAnswer = z.object({
  clusterId: z.string().min(1),
  clusterName: z.string(),
  nodeId: z.string().min(1),
  name: z.string().min(1),
  role: z.enum(["master", "slave"]),
  certificate: z.string(),
  masters: MasterList,
  epoch: z.number().int(),
});

const HeartbeatBody = z.object({ version: z.string().max(60), time: z.string().max(40) });
const HeartbeatAnswer = z.object({ clusterName: z.string(), name: z.string().min(1), masters: MasterList, epoch: z.number().int() });

type Live = { at: number; persistedAt: number; version: string; ip: string; skewSeconds: number };

export type ClusterDeps = {
  config: AppConfig;
  db: Database;
  box: SecretBox;
  audit: AuditLog;
  /** Whether a scan is queued or running here. */
  busy: () => boolean;
  timings?: ClusterTimings;
};

export class ClusterService {
  readonly store: ClusterStore;
  readonly #timings: ClusterTimings;
  #identity: NodeIdentity | null;
  #server: ChannelServer | null = null;
  #serverError = "";
  #client: ChannelClient | null = null;
  #timer: NodeJS.Timeout | null = null;
  #stopped = false;
  #changing = false;
  #joining: { addresses: string[]; error: string } | null = null;
  #contact = { reachable: false, lastContactAt: null as string | null, error: "" };
  readonly #live = new Map<string, Live>();
  readonly #joinThrottle = new Throttle(20, 60_000);

  constructor(private readonly deps: ClusterDeps) {
    this.store = new ClusterStore(deps.db, deps.box);
    this.#timings = deps.timings ?? CLUSTER_TIMINGS;
    this.#identity = loadIdentity(deps.config.dataDir, deps.box);
    if (this.#identity?.role === "master" && !this.store.node(this.#identity.nodeId)) {
      // The database was replaced (an older backup restored) under this node.json: it is no node of what is there now.
      logger.warn("node.json names a master this database does not hold, so this node starts standalone. Open the Cluster page to take the cluster up again.");
      removeIdentity(deps.config.dataDir);
      this.#identity = null;
    }
  }

  get role(): ClusterRole {
    return this.#identity?.role ?? "standalone";
  }

  /** Whether this installation starts scans and sends its outputs: a standalone one, or the master. */
  get active(): boolean {
    return this.role !== "slave";
  }

  /** Why a change is refused here: this is a slave, and the master holds the state. */
  get elsewhere(): string {
    const master = this.#identity?.masters[0]?.name;
    return `This node is a slave${master ? ` of ${master}` : ""}, so nothing is changed or scanned from here. Do it on the master.`;
  }

  // --- start and stop -----------------------------------------------------------

  /** Open the cluster port, or start following the master. Never fails: what went wrong shows on the Cluster page. */
  async start(): Promise<void> {
    const { config } = this.deps;
    const token = config.joinToken ? readJoinToken(config.joinToken) : null;
    if (config.joinToken && !token) logger.error("NERDPOLL_JOIN is not a join token. Make one on the master's Cluster page.");
    if (this.#identity?.removed && token && token.id !== this.#identity.joinedWith) this.#forget();
    if (this.#identity?.role === "master") await this.#listen();
    else if (this.#identity) this.#follow();
    else if (token) void this.#joinFromEnvironment(token);
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#halt();
    await this.#server?.close();
    this.#server = null;
  }

  #halt(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#client?.close();
    this.#client = null;
  }

  #later(ms: number, action: () => void): void {
    if (this.#stopped) return;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(action, ms);
    this.#timer.unref();
  }

  #save(identity: NodeIdentity): void {
    saveIdentity(this.deps.config.dataDir, this.deps.box, identity);
    this.#identity = identity;
  }

  #forget(): void {
    removeIdentity(this.deps.config.dataDir);
    this.#identity = null;
    this.#contact = { reachable: false, lastContactAt: null, error: "" };
    this.#live.clear();
  }

  /** One role change at a time. */
  async #change<T>(action: () => Promise<T>): Promise<T> {
    if (this.#changing) httpFail("conflict", "This node is already changing its role. Wait a moment.");
    this.#changing = true;
    try {
      return await action();
    } finally {
      this.#changing = false;
    }
  }

  // --- master -------------------------------------------------------------------

  #newServer(): ChannelServer {
    return new ChannelServer({
      knows: (nodeId, keyHash) => this.store.node(nodeId)?.public_key_sha256 === keyHash,
      join: (body, ip) => this.#admit(body, ip),
      calls: {
        heartbeat: (body, peer) => this.#heartbeat(body, peer),
        renew: (body, peer) => this.#renew(body, peer),
        leave: (_body, peer) => this.#left(peer),
      },
    });
  }

  async #listen(): Promise<void> {
    const server = this.#newServer();
    try {
      this.#renewOwn();
      await server.listen(this.#identity!, this.deps.config.clusterPort, this.deps.config.clusterHost);
      this.#server = server;
      this.#serverError = "";
      logger.info("The cluster port is open", { port: server.port, host: this.deps.config.clusterHost ?? "every address" });
    } catch (error) {
      this.#serverError = portProblem(error, this.deps.config.clusterPort);
      logger.error("The cluster port did not open. The slaves cannot reach this master.", { problem: this.#serverError });
      this.#later(this.#timings.retryMs, () => void this.#listen());
    }
  }

  /** The master signs its own certificate anew when it nears its end. */
  #renewOwn(): void {
    const identity = this.#identity!;
    if (daysLeft(identity.certificate) >= RENEW_BELOW_DAYS) return;
    const certificate = signNode(this.store.authority(), identity.clusterId, { id: identity.nodeId, role: "master", publicKeyDer: identity.publicKeyDer });
    this.#save({ ...identity, certificate });
    logger.info("Renewed this node's cluster certificate");
  }

  makeMaster(input: { clusterName: string; nodeName: string; address: string }): Promise<void> {
    return this.#change(async () => {
      if (this.role !== "standalone") httpFail("conflict", `This node is already a ${this.role}.`);
      const { config } = this.deps;
      const parsed = parseAddress(input.address, config.clusterPort) ?? httpFail("invalid", "address: Enter a name or an IP address the other nodes can reach, with a port if it is not the usual one, such as poller1.example.com or 192.0.2.10:8791.");
      const address = formatAddress(parsed);
      const keys = newKeyPair();
      const node = { id: newNodeId(), name: input.nodeName, address, publicKeyHash: publicKeyHash(keys.publicKeyDer), version: config.version };
      const restored = this.store.cluster() !== undefined;
      this.store.transaction(() => {
        if (restored) {
          this.store.recover(node);
          this.store.rename(input.clusterName);
        } else {
          this.store.create(input.clusterName, node);
        }
      });
      const cluster = this.store.cluster()!;
      const name = this.store.node(node.id)!.name;
      try {
        const identity: NodeIdentity = {
          clusterId: cluster.cluster_id,
          clusterName: cluster.name,
          nodeId: node.id,
          name,
          role: "master",
          certificate: signNode(this.store.authority(), cluster.cluster_id, { id: node.id, role: "master", publicKeyDer: keys.publicKeyDer }),
          authority: cluster.ca_certificate,
          privateKeyPem: keys.privateKeyPem,
          publicKeyDer: keys.publicKeyDer,
          masters: [{ id: node.id, name, address }],
          epoch: cluster.epoch,
          joinedWith: "",
          removed: false,
        };
        const server = this.#newServer();
        await server.listen(identity, config.clusterPort, config.clusterHost);
        this.#save(identity);
        this.#server = server;
        this.#serverError = "";
      } catch (error) {
        // A restored cluster keeps its slaves for another try; a new one leaves nothing behind.
        if (restored) this.store.removeNode(node.id);
        else this.store.dissolve();
        httpFail("conflict", `The cluster port did not open: ${portProblem(error, config.clusterPort)}`);
      }
    });
  }

  /** A slave asks to join. Runs on the master. */
  #admit(body: unknown, ip: string): z.infer<typeof JoinAnswer> {
    if (this.#joinThrottle.hit(ip) > 0) throw new ChannelRefusal("rate_limited", "Too many tries to join. Wait a minute.");
    const parsed = JoinBody.safeParse(body);
    if (!parsed.success) throw new ChannelRefusal("invalid", "The request to join is not valid. Run the same version on every node.");
    const ask = parsed.data;
    const own = this.deps.config.version;
    const refused = () => {
      this.deps.audit.record(null, "cluster.join_failed", ask.name.slice(0, 60), `from ${ip}: the join token is unknown, used, or expired`);
      return new ChannelRefusal("bad_token", "The join token is not valid: it was used, it expired, or it was withdrawn. Make a new one on the master.");
    };
    if (!this.store.checkJoinToken(ask.tokenId, ask.secret)) throw refused();
    if (ask.version !== own) throw new ChannelRefusal("version", `The master runs NerdPoll ${own} and this node runs ${ask.version}. Run the same version on both, then join. The token still works.`);
    if (!readPublicKey(ask.publicKey)) throw new ChannelRefusal("invalid", "The node's key is not valid.");
    const id = newNodeId();
    const { role, name } = this.store.transaction(() => {
      const token = this.store.checkJoinToken(ask.tokenId, ask.secret);
      if (!token) throw refused();
      this.store.deleteJoinToken(token.id);
      const free = this.store.freeName(ask.name.trim() || "node");
      this.store.addNode({ id, name: free, role: token.role, address: "", publicKeyHash: publicKeyHash(ask.publicKey), version: ask.version });
      this.deps.audit.record(null, "cluster.node_joined", free, `${token.role}, from ${ip}, with the join token ${token.created_by} made`);
      return { role: token.role, name: free };
    });
    const now = Date.now();
    this.#live.set(id, { at: now, persistedAt: now, version: ask.version, ip, skewSeconds: 0 });
    logger.info("A node joined the cluster", { node: name, role, ip });
    const cluster = this.store.cluster()!;
    return {
      clusterId: cluster.cluster_id,
      clusterName: cluster.name,
      nodeId: id,
      name,
      role,
      certificate: signNode(this.store.authority(), cluster.cluster_id, { id, role, publicKeyDer: ask.publicKey }),
      masters: this.#masters(),
      epoch: cluster.epoch,
    };
  }

  #masters(): KnownMaster[] {
    const active = this.store.cluster()?.active_node_id;
    return this.store
      .nodes()
      .filter((node) => node.role === "master")
      .sort((a, b) => Number(b.id === active) - Number(a.id === active))
      .map(({ id, name, address }) => ({ id, name, address }));
  }

  #heartbeat(body: unknown, peer: Peer): z.infer<typeof HeartbeatAnswer> {
    const beat = HeartbeatBody.safeParse(body);
    const node = this.store.node(peer.nodeId);
    if (!node) throw new ChannelRefusal("removed", "This node was removed from the cluster.");
    if (!beat.success) throw new ChannelRefusal("invalid", "The heartbeat is not valid. Run the same version on every node.");
    const now = Date.now();
    const before = this.#live.get(node.id);
    const sent = Date.parse(beat.data.time);
    const live: Live = { at: now, persistedAt: before?.persistedAt ?? 0, version: beat.data.version, ip: peer.ip, skewSeconds: Number.isFinite(sent) ? Math.round((sent - now) / 1000) : 0 };
    if (!before || now - before.at > this.#timings.offlineMs) logger.info("A node is online", { node: node.name });
    if (now - live.persistedAt > PERSIST_SEEN_MS || live.version !== node.version || live.ip !== node.last_ip) {
      this.store.seen(node.id, new Date(now).toISOString(), live.version, live.ip);
      live.persistedAt = now;
    }
    this.#live.set(node.id, live);
    const cluster = this.store.cluster()!;
    return { clusterName: cluster.name, name: node.name, masters: this.#masters(), epoch: cluster.epoch };
  }

  /** A slave leaves on its own. */
  #left(peer: Peer): { ok: true } {
    const node = this.store.node(peer.nodeId);
    if (node && node.role === "slave") {
      this.store.removeNode(node.id);
      this.#live.delete(node.id);
      this.deps.audit.record(null, "cluster.node_left", node.name, `${node.role}, from ${peer.ip}`);
    }
    return { ok: true };
  }

  /** A new certificate for a node over the key it already has, when its own nears its end. */
  #renew(body: unknown, peer: Peer): { certificate: string } {
    const { publicKey } = z.object({ publicKey: z.string().max(400) }).parse(body);
    if (publicKeyHash(publicKey) !== this.store.node(peer.nodeId)?.public_key_sha256) throw new ChannelRefusal("invalid", "The key is not this node's.");
    return { certificate: signNode(this.store.authority(), this.store.cluster()!.cluster_id, { id: peer.nodeId, role: peer.role, publicKeyDer: publicKey }) };
  }

  /** Make a join token. The whole token is returned once; the database keeps a hash of its secret. */
  createJoinToken(role: NodeRole, createdBy: string): { token: string; expiresAt: string; id: string } {
    this.#requireMaster();
    const { row, secret } = this.store.createJoinToken(role, createdBy);
    const authority = fingerprint(new X509Certificate(this.#identity!.authority).raw);
    const token = writeJoinToken({ addresses: this.#masters().map((master) => master.address), authority, id: row.id, secret });
    return { token, expiresAt: row.expires_at, id: row.id };
  }

  withdrawJoinToken(id: string): void {
    this.#requireMaster();
    if (!this.store.deleteJoinToken(id)) httpFail("not_found", "The join token was already used, or it expired.");
  }

  renameNode(id: string, name: string): NodeRow {
    this.#requireMaster();
    const node = this.store.node(id) ?? httpFail("not_found", "Node not found.");
    if (this.store.nameTaken(name, id)) httpFail("conflict", `Another node is called ${name}.`);
    this.store.renameNode(id, name);
    if (id === this.#identity!.nodeId) this.#save({ ...this.#identity!, name, masters: this.#masters() });
    return node;
  }

  removeNode(id: string): NodeRow {
    this.#requireMaster();
    const node = this.store.node(id) ?? httpFail("not_found", "Node not found.");
    if (id === this.#identity!.nodeId) httpFail("conflict", "This is the master itself. To end the cluster, remove the other nodes, then use Leave the cluster.");
    this.store.removeNode(id);
    this.#live.delete(id);
    this.#server?.drop(id);
    return node;
  }

  /** Rename the cluster, or change the address the other nodes reach this master by. */
  update(input: { clusterName: string; address: string }): void {
    this.#requireMaster();
    const parsed = parseAddress(input.address, this.deps.config.clusterPort) ?? httpFail("invalid", "address: Enter a name or an IP address the other nodes can reach, with a port if it is not the usual one, such as poller1.example.com or 192.0.2.10:8791.");
    this.store.transaction(() => {
      this.store.rename(input.clusterName);
      this.store.setAddress(this.#identity!.nodeId, formatAddress(parsed));
    });
    this.#save({ ...this.#identity!, clusterName: input.clusterName, masters: this.#masters() });
  }

  #requireMaster(): void {
    if (this.role !== "master") httpFail("conflict", this.role === "slave" ? this.elsewhere : "This node is not a master.");
  }

  // --- slave --------------------------------------------------------------------

  /** Join with a token pasted on the Cluster page. */
  join(text: string, name: string): Promise<void> {
    return this.#change(async () => {
      if (this.role !== "standalone") httpFail("conflict", `This node is already a ${this.role}. Leave its cluster first.`);
      if (this.deps.busy()) httpFail("conflict", "A scan is queued or running here. Let it finish, or cancel it, then join.");
      const token = readJoinToken(text) ?? httpFail("invalid", "token: This is not a join token. Copy the whole token from the master's Cluster page; it starts with npj_.");
      try {
        await this.#joinWith(token, name);
      } catch (error) {
        if (error instanceof ChannelCallError) httpFail(error.kind === "refused" ? "conflict" : "upstream", error.message);
        throw error;
      }
      this.#joining = null;
      if (this.#timer) clearTimeout(this.#timer);
      this.#follow();
    });
  }

  /** Try each address the token names, and keep the identity the master gives. */
  async #joinWith(token: JoinToken, name: string): Promise<void> {
    const { config } = this.deps;
    const keys = newKeyPair();
    let failure: ChannelCallError | null = null;
    for (const text of token.addresses) {
      const address = parseAddress(text);
      if (!address) continue;
      try {
        const reply = await callJoin(address, token.authority, { tokenId: token.id, secret: token.secret, name, version: config.version, publicKey: keys.publicKeyDer }, this.#timings.callMs);
        const answer = JoinAnswer.safeParse(reply.answer);
        if (!answer.success) throw new ChannelCallError("untrusted", `${formatAddress(address)} answered in a way this version does not know. Run the same version on every node.`);
        const { data } = answer;
        this.#save({
          clusterId: data.clusterId,
          clusterName: data.clusterName,
          nodeId: data.nodeId,
          name: data.name,
          role: data.role,
          certificate: data.certificate,
          authority: reply.authority,
          privateKeyPem: keys.privateKeyPem,
          publicKeyDer: keys.publicKeyDer,
          masters: data.masters,
          epoch: data.epoch,
          joinedWith: token.id,
          removed: false,
        });
        this.#contact = { reachable: true, lastContactAt: nowIso(), error: "" };
        logger.info("Joined a cluster", { cluster: data.clusterName, node: data.name, role: data.role });
        return;
      } catch (error) {
        if (!(error instanceof ChannelCallError)) throw error;
        failure = error;
        // A master that refused the token would refuse it at its other address too.
        if (error.kind === "refused") break;
      }
    }
    throw failure ?? new ChannelCallError("unreachable", "The token names no address this node can use.");
  }

  async #joinFromEnvironment(token: JoinToken): Promise<void> {
    if (this.#stopped || this.role !== "standalone") return;
    this.#joining ??= { addresses: token.addresses, error: "" };
    const again = (error: string) => {
      if (this.#joining && this.#joining.error !== error) logger.warn("Could not join the cluster yet; trying again", { problem: error });
      this.#joining = { addresses: token.addresses, error };
      this.#later(this.#timings.retryMs, () => void this.#joinFromEnvironment(token));
    };
    if (this.#changing || this.deps.busy()) {
      again("A scan is running here. This node joins when it ends.");
      return;
    }
    this.#changing = true;
    try {
      await this.#joinWith(token, this.deps.config.nodeName);
      this.#joining = null;
      if (!this.#stopped) this.#follow();
    } catch (error) {
      if (error instanceof ChannelCallError && error.kind === "refused" && error.code !== "version" && error.code !== "rate_limited") {
        this.#joining = { addresses: token.addresses, error: error.message };
        logger.error("The master refused NERDPOLL_JOIN. This node stays standalone.", { problem: error.message });
        return;
      }
      again(error instanceof ChannelCallError ? error.message : errorSummary(error));
    } finally {
      this.#changing = false;
    }
  }

  #follow(): void {
    this.#client ??= new ChannelClient(this.#identity!);
    void this.#beat();
  }

  async #beat(): Promise<void> {
    const identity = this.#identity;
    const client = this.#client;
    if (this.#stopped || !identity || !client || identity.removed) return;
    const address = parseAddress(identity.masters[0]?.address ?? "");
    try {
      if (!address) throw new ChannelCallError("unreachable", "This node knows no address of the master.");
      const answer = HeartbeatAnswer.safeParse(
        await client.call(address, "heartbeat", { version: this.deps.config.version, time: nowIso() }, { timeoutMs: this.#timings.callMs }),
      );
      if (this.#client !== client) return;
      if (!answer.success) throw new ChannelCallError("untrusted", "The master answered in a way this version does not know. Run the same version on every node.");
      if (!this.#contact.reachable) logger.info("The master answers", { master: identity.masters[0]?.name });
      this.#contact = { reachable: true, lastContactAt: nowIso(), error: "" };
      this.#learn(answer.data);
      if (daysLeft(identity.certificate) < RENEW_BELOW_DAYS) await this.#askForCertificate(client, address);
    } catch (error) {
      if (this.#client !== client) return;
      const problem = error instanceof ChannelCallError ? error.message : errorSummary(error);
      if (this.#contact.reachable || this.#contact.error !== problem) logger.warn("The master does not answer", { problem });
      this.#contact = { ...this.#contact, reachable: false, error: problem };
      if (error instanceof ChannelCallError && error.code === "removed") {
        this.#save({ ...this.#identity!, removed: true });
        logger.error("The master removed this node from the cluster. It takes no more work.");
        return;
      }
    }
    this.#later(this.#timings.heartbeatMs, () => void this.#beat());
  }

  /** Keep what the master says about the cluster, when it changed. */
  #learn(answer: z.infer<typeof HeartbeatAnswer>): void {
    const identity = this.#identity!;
    const next = { ...identity, clusterName: answer.clusterName, name: answer.name, masters: answer.masters, epoch: answer.epoch };
    if (next.clusterName !== identity.clusterName || next.name !== identity.name || next.epoch !== identity.epoch || JSON.stringify(next.masters) !== JSON.stringify(identity.masters)) this.#save(next);
  }

  async #askForCertificate(client: ChannelClient, address: NonNullable<ReturnType<typeof parseAddress>>): Promise<void> {
    const identity = this.#identity!;
    const { certificate } = z.object({ certificate: z.string() }).parse(await client.call(address, "renew", { publicKey: identity.publicKeyDer }, { timeoutMs: this.#timings.callMs }));
    this.#save({ ...this.#identity!, certificate });
    client.renew(this.#identity!);
    logger.info("Renewed this node's cluster certificate");
  }

  // --- leaving ------------------------------------------------------------------

  /** Become standalone again. A slave tells the master; a master must be the last node. Returns what the administrator should still do. */
  leave(): Promise<{ note: string }> {
    return this.#change(async () => {
      const identity = this.#identity;
      if (!identity) httpFail("conflict", "This node is not in a cluster.");
      if (identity.role === "master") {
        const others = this.store.nodes().filter((node) => node.id !== identity.nodeId);
        if (others.length > 0) httpFail("conflict", `Remove the other ${others.length === 1 ? "node" : `${others.length} nodes`} first. A cluster ends when its master is the only node left.`);
        await this.#server?.close();
        this.#server = null;
        this.#halt();
        this.store.dissolve();
        this.#forget();
        return { note: "" };
      }
      let note = "";
      if (!identity.removed) {
        const address = parseAddress(identity.masters[0]?.address ?? "");
        try {
          if (!address || !this.#client) throw new Error("no master");
          await this.#client.call(address, "leave", {}, { timeoutMs: this.#timings.callMs });
        } catch {
          note = `The master did not answer, so it still lists ${identity.name}. Remove it there.`;
        }
      }
      this.#halt();
      this.#forget();
      return { note };
    });
  }

  // --- status -------------------------------------------------------------------

  #nodeState(node: NodeRow, now: number): NodeState {
    if (node.id === this.#identity?.nodeId) return "online";
    const live = this.#live.get(node.id);
    if (!live || now - live.at > this.#timings.offlineMs) return "offline";
    return live.version === this.deps.config.version ? "online" : "version";
  }

  nodes(now = Date.now()): PublicNode[] {
    if (this.role !== "master") return [];
    return this.store.nodes().map((node) => {
      const self = node.id === this.#identity!.nodeId;
      const live = this.#live.get(node.id);
      const skew = live && Math.abs(live.skewSeconds) > SKEW_WARN_SECONDS ? live.skewSeconds : null;
      return {
        id: node.id,
        name: node.name,
        role: node.role,
        self,
        state: this.#nodeState(node, now),
        address: node.address,
        ip: self ? "" : (live?.ip ?? node.last_ip),
        version: self ? this.deps.config.version : (live?.version ?? node.version),
        lastSeenAt: self ? new Date(now).toISOString() : live ? new Date(live.at).toISOString() : node.last_seen_at,
        joinedAt: node.joined_at,
        clockSkewSeconds: skew,
      };
    });
  }

  status(): ClusterStatus {
    const { config } = this.deps;
    const identity = this.#identity;
    const kept = identity ? undefined : this.store.cluster();
    const own = identity?.role === "master" ? this.store.node(identity.nodeId) : undefined;
    const address = own ? parseAddress(own.address) : null;
    const master = identity?.role === "slave" ? identity.masters[0] : undefined;
    return {
      role: this.role,
      cluster: identity ? { name: identity.clusterName } : null,
      node: identity ? { id: identity.nodeId, name: identity.name } : null,
      listener: own ? { address: own.address, port: this.#server?.port ?? config.clusterPort, open: this.#server !== null, error: this.#serverError, localOnly: address !== null && onlyLocal(address) } : null,
      master: identity?.role === "slave" ? { name: master?.name ?? "", address: master?.address ?? "", ...this.#contact, removed: identity.removed } : null,
      joining: this.#joining,
      nodes: this.nodes(),
      joinTokens: identity?.role === "master" ? this.store.joinTokens().map((row) => ({ id: row.id, role: row.role, createdBy: row.created_by, expiresAt: row.expires_at })) : [],
      restored: kept ? { name: kept.name, slaves: this.store.nodes().filter((node) => node.role === "slave").length } : null,
      defaults: { nodeName: config.nodeName, port: config.clusterPort },
    };
  }
}

function portProblem(error: unknown, port: number): string {
  const code = (error as { code?: unknown })?.code;
  if (code === "EADDRINUSE") return `another program already uses port ${port}. Set NERDPOLL_CLUSTER_PORT to a free one.`;
  if (code === "EACCES") return `this account may not open port ${port}. Set NERDPOLL_CLUSTER_PORT to one above 1023.`;
  if (code === "EADDRNOTAVAIL") return "this host does not have the address in NERDPOLL_CLUSTER_HOST.";
  return errorSummary(error);
}
