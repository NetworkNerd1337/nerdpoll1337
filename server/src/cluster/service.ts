/**
 * What this installation is in a cluster, and its side of the channel (#162).
 *
 * - standalone: as every NerdPoll starts, and as it works on its own.
 * - master: owns the inventory, the settings, and the scans; listens for the other nodes.
 * - standby: the HA master (#165). It copies the master's database, about a second behind (replica.ts), changes and
 *   starts nothing, and takes the master's place when told to, or by itself when the master is silent and the slaves
 *   agree (takeover.ts). Each time the master role moves, the epoch goes up; of two that both think they are the
 *   master, the one with the higher epoch is, and the other steps down and copies it.
 * - slave: connects to the master, takes work from it, and stores nothing of its own while it is one.
 *
 * The role comes from node.json; the nodes, from the master's database.
 */
import { X509Certificate } from "node:crypto";
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { AuditLog, NewAuditEntry } from "../audit.js";
import type { AppConfig } from "../config.js";
import { nowIso, type Database } from "../db/database.js";
import type { DeviceStore } from "../devices/store.js";
import type { Pollers } from "../discovery/service.js";
import { errorSummary, httpFail } from "../http.js";
import { logger, recentProblems } from "../logger.js";
import type { ClusterMetrics } from "../metrics/metrics.js";
import type { WebhookEvent } from "../webhooks/events.js";
import type { NetworkRow, NetworkStore } from "../networks/store.js";
import { prepareKeys } from "../security/keys.js";
import { rekeyIdentity } from "../https/store.js";
import { replaceKeyFile, SecretBox } from "../security/secretBox.js";
import { Throttle } from "../security/throttle.js";
import { formatAddress, onlyLocal, parseAddress } from "./address.js";
import { daysLeft, fingerprint, newKeyPair, publicKeyHash, readPublicKey, RENEW_BELOW_DAYS, signNode, type NodeRole } from "./certificates.js";
import { callJoin, ChannelCallError, ChannelClient, ChannelRefusal, ChannelServer, FileAnswer, type Peer } from "./channel.js";
import { loadIdentity, removeIdentity, rotateIdentity, saveIdentity, type KnownMaster, type NodeIdentity } from "./identity.js";
import { readJoinToken, writeJoinToken, type JoinToken } from "./joinToken.js";
import { differences, Snapshot, type Difference, type TableDigest } from "./compare.js";
import { About, ownAbout, ownFacts, readFacts, type NodeFacts, type Problem } from "./facts.js";
import { applyChanges, ChangeFeed, CopyDiffersError, CUT_MS, forgetPosition, keepCopy, loadCopy, position } from "./replica.js";
import { ClusterStore, newNodeId, type NodeEvent, type NodeRow, type NodeKind } from "./store.js";
import { takeoverVerdict, type Verdict } from "./takeover.js";
import { AnswersBody, WorkAsk, WorkBoard, Worker, type WorkAnswer, type WorkNode } from "./work.js";

export type ClusterRole = "standalone" | "master" | "standby" | "slave";

export const ROLE_WORDS: Record<ClusterRole, string> = { standalone: "on its own", master: "the master", standby: "the HA master", slave: "a slave" };

export type ClusterTimings = {
  /** How often a slave tells the master it is there. */
  heartbeatMs: number;
  /** A node not heard for this long is offline: three heartbeats missed. */
  offlineMs: number;
  callMs: number;
  /** Between tries to join with NERDPOLL_JOIN, or to open the cluster port when it was taken. */
  retryMs: number;
  /** How long the master must be silent before the HA master takes over (#165). */
  takeoverMs: number;
  /** How often the master looks for changes to send to the HA master. */
  cutMs: number;
};
export const CLUSTER_TIMINGS: ClusterTimings = { heartbeatMs: 5_000, offlineMs: 16_000, callMs: 10_000, retryMs: 10_000, takeoverMs: 30_000, cutMs: CUT_MS };

/** How long a call for changes waits when there are none. */
const CHANGES_WAIT_MS = 10_000;
/** A copy this little behind counts as in step. */
const IN_STEP_MS = 5_000;
/** How long a planned switch waits for the last changes to arrive. */
const HAND_OVER_MS = 15_000;
/** A slave heard this shortly before the master went silent has a say in a takeover. */
const RECENT_MS = 5 * 60_000;
/** Copies of the database under way, in the data folder. */
const COPY_FILE = "cluster-copy";
/** Comparing the copies (#313): how long the HA master may take to reach the number, how long one call waits for its result, and when it is given up. */
const COMPARE_REACH_MS = 10_000;
const COMPARE_WAIT_MS = 5_000;
const COMPARE_LIMIT_MS = 30 * 60_000;
/** How often the master looks whether what it is itself changed (#314), such as its addresses. */
const SELF_MS = 60_000;

/** last_seen_at is written this often at most; between writes it is in memory. */
const PERSIST_SEEN_MS = 60_000;
/** A clock this far off is worth saying: certificates, sessions, and log times depend on it. */
const SKEW_WARN_SECONDS = 30;

/** A node may know this many takeovers more than an old backup. A higher number is not believed: it could push the count out of reach for everybody. */
const MAX_EPOCHS_AHEAD = 1_000;

export type NodeState = "online" | "offline" | "version" | "away";

export type PublicNode = {
  id: string;
  name: string;
  role: NodeRole;
  /** A polling agent (#205): a slave without the rest of NerdPoll, on a network device or elsewhere. */
  agent: boolean;
  self: boolean;
  /** Of the masters, the one in charge now. The other is the HA master. */
  active: boolean;
  /** The masters this node says it does not reach. */
  misses: string[];
  /**
   * online, offline (three heartbeats missed), version: it answers, but runs another version, so it gets no work; or
   * away: it answers, but works for another master, which took over while this one was cut off from it (#177).
   */
  state: NodeState;
  address: string;
  ip: string;
  version: string;
  lastSeenAt: string | null;
  joinedAt: string;
  /** How far the node's clock is ahead of the master's, when it is more than 30 seconds off. */
  clockSkewSeconds: number | null;
  /** How many addresses it is reading now (#163). */
  jobs: number;
  /** The networks it polls; `only` when no other node does. */
  networks: { id: number; name: string; only: boolean }[];
};

/**
 * A connection between two nodes (#315), as they last said it is.
 *
 * - work: from a slave to the master it works for;
 * - spare: from a slave to the other master, which it works for after a takeover;
 * - copy: from the master in charge to the HA master, which copies it.
 */
export type ClusterLink = {
  from: string;
  to: string;
  kind: "work" | "spare" | "copy";
  /** unknown: nobody can say, as the node that would is offline or has not said yet. */
  state: "up" | "down" | "unknown";
  /** How long the master took to answer the node's last call, in milliseconds. */
  ms: number | null;
};

/** One node with everything known about it (#314). */
export type NodeDetails = {
  node: PublicNode;
  facts: NodeFacts | null;
  /** Since when it runs, by the clock of the node that answers. Null when it is offline. */
  runningSince: string | null;
  /** The reads it finished, and since when they are counted. Null where nobody counts them. */
  reads: { done: number; since: string } | null;
  links: ClusterLink[];
  problems: Problem[];
  history: NodeEvent[];
};

export type Comparison = {
  running: boolean;
  /** When the last one ended. Null when there was none since this node is the master. */
  at: string | null;
  tables: number;
  rows: number;
  /** The tables that are not the same, with the rows on the master and on the HA master. */
  differ: Difference[];
  /** Why the last one could not be done. */
  problem: string;
};

export type HaStatus = {
  /** Whether the HA master takes over by itself. */
  autoTakeover: boolean;
  /** The HA master. */
  standby: string;
  /** in_step: about a second behind. copying: it takes a whole copy. behind: changes wait. offline: it does not answer. */
  copy: "in_step" | "copying" | "behind" | "offline";
  /** How old what the HA master holds is, in seconds, when it is behind. */
  behindSeconds: number;
  /** What is wrong between the two, in words. */
  problem: string;
  /** On the HA master while the master is silent: what it waits for, and how long until it takes over. */
  takeover: { note: string; inSeconds: number | null } | null;
  /** On the master (#313): the comparison of the two copies. */
  comparison: Comparison | null;
};

export type ClusterStatus = {
  role: ClusterRole;
  cluster: { name: string } | null;
  node: { id: string; name: string } | null;
  /** On a master: its address for the other nodes, and whether its port is open. */
  listener: { address: string; port: number; open: boolean; error: string; localOnly: boolean } | null;
  /** With an HA master (#165): how it stands, seen from either master. */
  ha: HaStatus | null;
  /** On a slave or an HA master: the master it works for. */
  master: { name: string; address: string; reachable: boolean; lastContactAt: string | null; error: string; removed: boolean } | null;
  /** On a slave: every master it knows, and whether each answers it. */
  masters: { id: string; name: string; address: string; active: boolean; state: ClusterLink["state"]; ms: number | null }[];
  /** A join with NERDPOLL_JOIN that has not worked yet. */
  joining: { addresses: string[]; error: string } | null;
  /** How many addresses this node is reading for the master now (#163). */
  jobs: number;
  nodes: PublicNode[];
  /** On either master: the connections between the nodes. */
  links: ClusterLink[];
  /** Join tokens not used yet: what they are for and until when, never the token. */
  joinTokens: { id: string; role: NodeRole; createdBy: string; expiresAt: string; /** The slave it replaces, by name (#173). */ replaces: string }[];
  /** A standalone installation whose database, a restored backup, holds a cluster it can take up again. */
  restored: { name: string; slaves: number } | null;
  defaults: { nodeName: string; port: number; address: string };
};

/** A value this version does not know counts as a whole NerdPoll. */
const NodeKindSchema = z.enum(["", "agent"]).catch("").default("");

const JoinBody = z.object({
  tokenId: z.string().max(40),
  secret: z.string().max(100),
  name: z.string().min(1).max(60),
  version: z.string().max(60),
  publicKey: z.string().max(400),
  /** Where the other nodes reach it: only an HA master has one. */
  address: z.string().max(300).default(""),
  /** "agent" for a polling agent (#205): a slave without the rest of NerdPoll. */
  kind: NodeKindSchema,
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

const HeartbeatBody = z.object({
  version: z.string().max(60),
  time: z.string().max(40),
  /** A slave tells the HA master whether it reaches the master, and the master which other masters it does not reach. */
  reaches: z.boolean().default(false),
  misses: z.array(z.string().max(40)).max(4).default([]),
  /** The newest epoch it knows: which takeover it follows. */
  epoch: z.number().int().min(0).max(1_000_000_000).default(0),
  /** The id of the master it follows under that epoch. */
  follows: z.string().max(40).default(""),
  /** How long each master took to answer, by its id (#315). */
  ms: z.record(z.string().max(40), z.number().min(0).max(3_600_000)).default({}),
  /** What it is (#314): the key always, the rest when the master does not have it under that key. */
  aboutKey: z.string().max(40).default(""),
  about: About.optional().catch(undefined),
});
const HeartbeatAnswer = z.object({ clusterName: z.string(), name: z.string().min(1), masters: MasterList, epoch: z.number().int(), active: z.boolean().default(true), aboutKey: z.string().default("") });
type HeartbeatAnswer = z.infer<typeof HeartbeatAnswer>;

/** What one master tells the other about itself (#165). */
const MasterState = z.object({ active: z.boolean(), epoch: z.number().int(), clusterName: z.string(), masters: MasterList });
type MasterState = z.infer<typeof MasterState>;

const ChangesBody = z.object({ version: z.string().max(60), stream: z.string().max(60), seq: z.number().int() });
const ChangesReply = z.object({ copyAgain: z.boolean(), seq: z.number().int(), changes: z.array(z.object({ seq: z.number().int(), data: z.string() })) });
const CompareBody = z.object({ version: z.string().max(60), stream: z.string().max(60), seq: z.number().int() });
const CompareStarted = z.object({ id: z.string() });
const ComparedBody = z.object({ id: z.string().max(60) });
const ComparedReply = z.object({ tables: z.array(z.object({ name: z.string(), rows: z.number().int(), hash: z.string() })).nullable() });
const VersionBody = z.object({ version: z.string().max(60) });
const PromoteBody = z.object({ stream: z.string().max(60), seq: z.number().int(), by: z.string().max(60) });
const AuditBody = z.object({
  at: z.string().max(40),
  user_id: z.number().int().nullable(),
  username: z.string().max(200),
  action: z.string().max(100),
  target: z.string().max(200),
  detail: z.string().max(1000),
  ip: z.string().max(64),
});

/** What was last heard from a node. pausedMs: how long this node itself stood still since, which is not the other's silence. */
type Live = { at: number; persistedAt: number; pausedMs: number; version: string; ip: string; skewSeconds: number; reaches: boolean; misses: string[]; away: boolean; ms: Record<string, number>; aboutKey: string; problems: Problem[] };

export type ClusterDeps = {
  config: AppConfig;
  db: Database;
  box: SecretBox;
  audit: AuditLog;
  /** "agent" in the polling agent (#205), which can only be a slave. */
  kind?: NodeKind;
  /** Whether a scan is queued or running here. */
  busy: () => boolean;
  networks: NetworkStore;
  devices: DeviceStore;
  /** This node, reading devices itself (#163). */
  here: WorkNode;
  /** A node came online, went offline, or left: running scans look at their nodes again. */
  onNodesChanged: () => void;
  /** This node became the master: go on with the scans the other left (#165). */
  onActive: () => void;
  /** This node is no longer the master: halt its scans where they are, for the other to go on with. */
  onPassive: () => Promise<void>;
  /** A node went away or came back, or this one became the master (#166): for the webhooks. */
  onEvent: (event: WebhookEvent) => void;
  /** The master's changes arrived in these tables, or in all of them. */
  onCopied: (tables: ReadonlySet<string> | null) => void;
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
  /** The jobs the slaves have (#163), and which slaves take them now. */
  readonly #board = new WorkBoard();
  #online = new Set<string>();
  #watch: NodeJS.Timeout | null = null;
  /** On a slave: what runs the master's jobs. */
  #worker: Worker | null = null;
  #hereJobs = 0;
  /** The reads each node finished since this process started, by node id (#166). */
  readonly #done = new Map<string, number>();
  /** Since when this node is in charge: the others need a moment to call. */
  #leadingSince = 0;
  /** Comparing the copies (#313): on the master, the last result; on the HA master, the reading under way. */
  #comparison: Comparison = NO_COMPARISON;
  #reading: { id: string; result: Promise<TableDigest[]>; stop: AbortController } | null = null;
  /** On a slave or the HA master: how fast each master answered, and the facts the master in charge has. */
  readonly #ms = new Map<string, number>();
  #toldAbout = "";
  readonly #joinThrottle = new Throttle(20, 60_000);
  #listenTimer: NodeJS.Timeout | null = null;
  /** Between the masters (#165). On the master: what changed, the HA master's place in it, and the calls to it. */
  #feed: ChangeFeed | null = null;
  #standbyAt: { seq: number; at: number; copying: boolean } | null = null;
  #meeting: NodeJS.Timeout | null = null;
  #peerProblem = "";
  /** The master role is on its way to the other master: nothing changes here meanwhile. */
  #handing = false;
  #stepping = false;
  /** On the HA master: a whole copy was asked for (#312), and what ends the call for changes that waits meanwhile. */
  #copyAsked = false;
  #waiting: AbortController | null = null;
  /** On the HA master: the copying, when the master was last heard, and when the copy was last in step. */
  #copying: AbortController | null = null;
  #copy = { state: "copying" as "in_step" | "copying" | "behind", problem: "" };
  #heardAt: number | null = null;
  #inStepAt: number | null = null;
  #considering: NodeJS.Timeout | null = null;
  #verdict: Verdict = { take: false, note: "", inSeconds: null };
  /** On a slave: the calls to the masters that are not in charge, and which of them do not answer. */
  #others: NodeJS.Timeout | null = null;
  #misses = new Set<string>();

  #joinedWith = new Map<string, string>();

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
    deps.audit.relay = (entry) => this.#relayAudit(entry);
  }

  get role(): ClusterRole {
    if (!this.#identity) return "standalone";
    if (this.#identity.role === "slave") return "slave";
    return this.#identity.standby ? "standby" : "master";
  }

  /** What this node is, and on one that follows a master, that master's name: for every page of the web interface. */
  get place(): { role: ClusterRole; master?: string } {
    const { role } = this;
    return role === "slave" || role === "standby" ? { role, master: this.#activeMaster()?.name ?? "" } : { role };
  }

  /** Whether this installation starts scans and sends its outputs: a standalone one, or the master. */
  get active(): boolean {
    return (this.role === "standalone" || this.role === "master") && !this.#handing;
  }

  /** Why a change is refused here: this is a slave or the HA master, and the master holds the state. */
  get elsewhere(): string {
    const master = this.#activeMaster()?.name;
    if (this.#handing) return "The master role is moving to the other master. Try again there in a moment.";
    if (this.role === "standby") return `This is the HA master, which holds a copy${master ? ` of ${master}` : ""} and changes nothing. Do it on the master.`;
    return `This node is a slave${master ? ` of ${master}` : ""}, so nothing is changed or scanned from here. Do it on the master.`;
  }

  // --- start and stop -----------------------------------------------------------

  /** Open the cluster port, or start following the master. Never fails: what went wrong shows on the Cluster page. */
  async start(): Promise<void> {
    const { config } = this.deps;
    const token = config.joinToken ? readJoinToken(config.joinToken) : null;
    if (config.joinToken && !token) logger.error("NERDPOLL_JOIN is not a join token. Make one on the master's Cluster page.");
    if (this.#identity?.removed && token && token.id !== this.#identity.joinedWith) this.#forget();
    this.#clearCopyFiles();
    if (this.role === "master") {
      // The other master may have taken over while this one was away: ask before doing anything as the master.
      const other = await this.#otherInCharge();
      await this.#listen();
      if (other) await this.#stepDown(other);
      else this.#lead();
    } else if (this.role === "standby") {
      await this.#listen();
      if (!this.#identity!.removed) this.#follow();
    } else if (this.#identity) this.#follow();
    else if (token) void this.#joinFromEnvironment(token);
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#halt();
    if (this.#listenTimer) clearTimeout(this.#listenTimer);
    await this.#server?.close();
    this.#server = null;
  }

  #halt(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    if (this.#watch) clearInterval(this.#watch);
    this.#watch = null;
    this.#worker?.stop();
    this.#worker = null;
    this.#copying?.abort();
    this.#copying = null;
    for (const timer of [this.#meeting, this.#considering, this.#others]) if (timer) clearInterval(timer);
    this.#meeting = this.#considering = this.#others = null;
    this.#feed?.close();
    this.#feed = null;
    this.#reading?.stop.abort();
    this.#reading = null;
    this.#comparison = NO_COMPARISON;
    this.#copyAsked = false;
    this.#ms.clear();
    this.#toldAbout = "";
    this.#standbyAt = null;
    this.#peerProblem = "";
    this.#verdict = { take: false, note: "", inSeconds: null };
    this.#misses.clear();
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
      knows: (nodeId, keyHash) => {
        // An HA master knows the nodes from its copy. Before it has one, it cannot say who was removed.
        if (this.role === "standby" && !position(this.deps.db)) throw new ChannelRefusal("not_active", "This HA master is still taking its first copy.");
        return this.store.node(nodeId)?.public_key_sha256 === keyHash;
      },
      join: (body, ip) => this.#admit(body, ip),
      calls: {
        heartbeat: (body, peer) => this.#heartbeat(body, peer),
        renew: (body, peer) => (this.#inCharge(), this.#renew(body, peer)),
        leave: (_body, peer) => (this.#inCharge(), this.#left(peer)),
        work: (body, peer, aborted) => (this.#inCharge(), this.#work(body, peer, aborted)),
        answers: (body, peer) => (this.#inCharge(), this.#answers(body, peer)),
        // Between the masters only (#165).
        hello: (body, peer) => this.#hello(body, peer),
        changes: (body, peer, aborted) => this.#changesFor(body, peer, aborted),
        key: (body, peer) => this.#keyFor(body, peer),
        copy: (body, peer) => this.#copyFor(body, peer),
        compare: (body, peer) => this.#compareAsked(body, peer),
        compared: (body, peer) => this.#compared(body, peer),
        promote: (body, peer) => this.#promoteAsked(body, peer),
        audit: (body, peer) => this.#auditFrom(body, peer),
      },
    });
  }

  /** Only the master in charge answers this. */
  #inCharge(): void {
    if (this.role !== "master") throw new ChannelRefusal("not_active", "This is the HA master. Another master is in charge.");
  }

  /** A slave asks for addresses to read (#163). */
  #work(body: unknown, peer: Peer, aborted: AbortSignal): Promise<WorkAnswer> {
    const ask = WorkAsk.safeParse(body);
    if (!ask.success) throw new ChannelRefusal("invalid", "The call for work is not valid. Run the same version on every node.");
    return this.#board.ask(peer.nodeId, ask.data.have, aborted);
  }

  #answers(body: unknown, peer: Peer): { ok: true } {
    const answers = AnswersBody.safeParse(body);
    if (!answers.success) throw new ChannelRefusal("invalid", "The answers are not valid. Run the same version on every node.");
    this.#board.answers(peer.nodeId, answers.data.answers);
    return { ok: true };
  }

  /** Look for slaves that stopped answering: three heartbeats missed is offline, and their addresses go to other nodes. */
  #watchNodes(): void {
    if (this.#watch) clearInterval(this.#watch);
    const every = Math.max(50, this.#timings.offlineMs / 8);
    let last = Date.now();
    let looked = last;
    this.#watch = setInterval(() => {
      const now = Date.now();
      // This node itself stood still (a computer that slept, a paused virtual machine): it could hear nobody, so that time is no node's silence.
      const still = now - last - every;
      if (still > 2 * every) for (const live of this.#live.values()) live.pausedMs += still;
      last = now;
      this.#noteOnline();
      this.#tellAway(now);
      if (now - looked >= SELF_MS) {
        looked = now;
        this.#noteSelf();
      }
    }, every);
    this.#watch.unref();
  }

  /**
   * Tell the webhooks which nodes went away, and which came back (#166). What was told is kept with the node,
   * so a restart of the master, or another master, neither says it twice nor forgets to say that it is back.
   */
  #tellAway(now: number): void {
    for (const node of this.store.nodes()) {
      if (node.id === this.#identity!.nodeId) continue;
      const away = this.#nodeState(node, now) === "offline";
      if (away === (node.told_offline === 1)) continue;
      if (away && now - this.#leadingSince < 2 * this.#timings.offlineMs) continue;
      this.store.setToldOffline(node.id, away);
      this.store.event(node.id, away ? "offline" : "back", "", away ? (this.#lastSeen(node) ?? nowIso()) : nowIso());
      const who = `${node.name} (${node.role === "master" ? "HA master" : "slave"})`;
      this.deps.onEvent({
        event: away ? "node.offline" : "node.back",
        text: away ? `${who} is offline.${this.#offlineMeans(node)}` : `${who} is back.`,
        subject: node.name,
        before: away ? "online" : "offline",
        after: away ? "offline" : "online",
      });
    }
  }

  #lastSeen(node: NodeRow): string | null {
    const live = this.#live.get(node.id);
    return live ? new Date(live.at).toISOString() : node.last_seen_at;
  }

  /** The master keeps the facts about itself with those of the others (#314). */
  #noteSelf(): void {
    const node = this.store.node(this.#identity!.nodeId);
    if (!node) return;
    const { version } = this.deps.config;
    if (node.version !== version) {
      if (node.version) this.store.event(node.id, "updated", `${node.version} to ${version}`);
      this.store.seen(node.id, nowIso(), version, node.last_ip);
    }
    this.#noteFacts(node, ownFacts(this.deps.config.install), 0);
  }

  #noteFacts(node: NodeRow, facts: NodeFacts, skewSeconds: number): void {
    const text = JSON.stringify(facts);
    if (text === node.facts) return;
    const before = readFacts(node.facts);
    if (before && before.startedAt !== facts.startedAt) this.store.event(node.id, "started", "", byOurClock(facts.startedAt, skewSeconds));
    this.store.setFacts(node.id, text);
  }

  /** What cannot go on without this node, to say with the news. */
  #offlineMeans(node: NodeRow): string {
    if (node.role === "master") return " Nobody takes over if this master is lost.";
    const all = this.store.nodes();
    const only = this.deps.networks
      .list()
      .filter((network) => network.kind === "devices")
      .filter((network) => this.#chosen(network, all).every((each) => each.id === node.id) && this.#chosen(network, all).length > 0)
      .map((network) => network.name);
    if (only.length === 0) return "";
    const shown = only.slice(0, 5).join(", ");
    return ` No other node polls ${only.length > 5 ? `${shown}, and ${only.length - 5} more` : shown}.`;
  }

  #finished(nodeId: string): void {
    this.#done.set(nodeId, (this.#done.get(nodeId) ?? 0) + 1);
  }

  /** Compare which slaves take work now with what it was. */
  #noteOnline(): void {
    const now = Date.now();
    const online = new Set(this.#slaves().filter((node) => this.#nodeState(node, now) === "online").map((node) => node.id));
    const lost = [...this.#online].filter((id) => !online.has(id));
    const changed = lost.length > 0 || online.size !== this.#online.size;
    this.#online = online;
    for (const id of lost) {
      this.#board.lose(id);
      const node = this.store.node(id);
      if (node) logger.warn("A node is offline", { node: node.name });
    }
    if (changed) this.deps.onNodesChanged();
  }

  #slaves(): NodeRow[] {
    return this.store.nodes().filter((node) => node.role === "slave");
  }

  /** The node in charge, as this database says. */
  #inChargeId(): string {
    return this.store.cluster()?.active_node_id ?? "";
  }

  /** The nodes a network's list names: the active master for "master", every node for "all". */
  #chosen(network: Pick<NetworkRow, "poll_nodes">, nodes: NodeRow[]): NodeRow[] {
    const names = new Set(JSON.parse(network.poll_nodes) as string[]);
    const inCharge = this.#inChargeId();
    // The HA master polls nothing while it waits: it has the master's work to take over.
    return nodes.filter((node) => (node.role === "slave" && (names.has("all") || names.has(node.id))) || (node.id === inCharge && (names.has("all") || names.has("master") || names.has(node.id))));
  }

  /** The nodes that poll a network (#163), for its scan. A standalone NerdPoll does it all itself. */
  pollers(network: Pick<NetworkRow, "poll_nodes">): Pollers {
    if (this.role !== "master" && this.role !== "standby") return { online: [this.deps.here], chosen: [], clustered: false };
    const all = this.store.nodes();
    const chosen = this.#chosen(network, all);
    if (this.role === "standby") return { online: [], chosen: chosen.map((node) => node.name), clustered: true };
    const now = Date.now();
    return {
      online: chosen.filter((node) => this.#nodeState(node, now) === "online" && (node.id === this.#identity!.nodeId || this.#online.has(node.id))).map((node) => this.#workNode(node)),
      chosen: chosen.map((node) => node.name),
      clustered: true,
      others: all.filter((node) => (node.role === "slave" || node.id === this.#identity!.nodeId) && !chosen.includes(node) && this.#nodeState(node, now) === "online").map((node) => node.name),
    };
  }

  /** One node by its id, to run a job on now (#164). "master" is this one. Null when it is not online, undefined when there is no such node. */
  nodeForJob(id: string): WorkNode | null | undefined {
    const node = this.role === "master" ? this.store.nodes().find((each) => each.id === (id === "master" ? this.#identity!.nodeId : id)) : undefined;
    if (!node) return undefined;
    const online = this.#nodeState(node, Date.now()) === "online" && (node.id === this.#identity!.nodeId || this.#online.has(node.id));
    return online ? this.#workNode(node) : null;
  }

  #workNode({ id, name }: NodeRow): WorkNode {
    if (id === this.#identity!.nodeId) {
      return {
        id,
        name,
        available: () => true,
        run: async (job, stop) => {
          this.#hereJobs += 1;
          try {
            const answer = await this.deps.here.run(job, stop);
            this.#finished(id);
            return answer;
          } finally {
            this.#hereJobs -= 1;
          }
        },
      };
    }
    return {
      id,
      name,
      available: () => this.#online.has(id),
      run: async (job, stop) => {
        const answer = await this.#board.give({ id, name }, job, stop);
        this.#finished(id);
        return answer;
      },
    };
  }

  /** A running scan stopped: take back the jobs it gave to slaves. */
  scanStopped(): void {
    this.#board.sweep();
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
      if (this.#stopped) return;
      this.#listenTimer = setTimeout(() => {
        if (!this.#stopped && this.#identity?.role === "master" && !this.#server) void this.#listen();
      }, this.#timings.retryMs);
      this.#listenTimer.unref();
    }
  }

  /** The master signs its own certificate anew when it nears its end. */
  #renewOwn(): void {
    const identity = this.#identity!;
    if (identity.standby || daysLeft(identity.certificate) >= RENEW_BELOW_DAYS) return;
    const certificate = signNode(this.store.authority(), identity.clusterId, { id: identity.nodeId, role: "master", publicKeyDer: identity.publicKeyDer });
    this.#save({ ...identity, certificate });
    logger.info("Renewed this node's cluster certificate");
  }

  makeMaster(input: { clusterName: string; nodeName: string; address: string }): Promise<void> {
    return this.#change(async () => {
      if (this.role !== "standalone") httpFail("conflict", `This node is already ${ROLE_WORDS[this.role]}.`);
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
          this.deps.networks.keepNodes(this.store.nodes().map(({ id }) => id));
        } else {
          this.store.create(input.clusterName, node);
          this.deps.networks.resetNodes();
        }
        this.store.event(node.id, "master", restored ? `Took up ${input.clusterName} from its database` : `Made ${input.clusterName}`);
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
          standby: false,
          keepAs: "",
          joinedWith: "",
          removed: false,
        };
        const server = this.#newServer();
        await server.listen(identity, config.clusterPort, config.clusterHost);
        this.#save(identity);
        this.#server = server;
        this.#serverError = "";
        this.#lead();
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
    this.#inCharge();
    if (this.#joinThrottle.hit(ip) > 0) throw new ChannelRefusal("rate_limited", "Too many tries to join. Wait a minute.");
    const parsed = JoinBody.safeParse(body);
    if (!parsed.success) throw new ChannelRefusal("invalid", "The request to join is not valid. Run the same version on every node.");
    const ask = parsed.data;
    const own = this.deps.config.version;
    const refused = () => {
      this.deps.audit.record(null, "cluster.join_failed", ask.name.slice(0, 60), `from ${ip}: the join token is unknown, used, or expired`);
      return new ChannelRefusal("bad_token", "The join token is not valid: it was used, it expired, or it was withdrawn. Make a new one on the master.");
    };
    const asked = this.store.checkJoinToken(ask.tokenId, ask.secret);
    if (!asked) throw refused();
    if (asked.role === "master" && ask.kind === "agent") throw new ChannelRefusal("invalid", "A polling agent can only be a slave. The token is for the HA master.");
    const address = asked.role === "master" ? parseAddress(ask.address, this.deps.config.clusterPort) : null;
    if (asked.role === "master") {
      const other = this.#otherMaster();
      if (other) throw new ChannelRefusal("conflict", `This cluster already has an HA master: ${other.name}. Remove it on the master first.`);
      if (!address) throw new ChannelRefusal("invalid", "The token is for the HA master, which the other nodes must reach. Give its address, or set NERDPOLL_CLUSTER_ADDRESS.");
    }
    if (ask.version !== own) throw new ChannelRefusal("version", `The master runs NerdPoll ${own} and this node runs ${ask.version}. Run the same version on both, then join. The token still works.`);
    if (!readPublicKey(ask.publicKey)) throw new ChannelRefusal("invalid", "The node's key is not valid.");
    const { id, role, name, replaced } = this.store.transaction(() => {
      const token = this.store.checkJoinToken(ask.tokenId, ask.secret);
      if (!token) throw refused();
      this.store.deleteJoinToken(token.id);
      const old = token.replaces ? this.store.node(token.replaces) : undefined;
      if (token.replaces && !old) throw refused();
      if (old) {
        this.store.replaceNode(old.id, publicKeyHash(ask.publicKey), ask.version, ask.kind);
        this.store.event(old.id, "replaced", `Now the machine at ${ip}`);
        this.deps.audit.record(null, "cluster.node_replaced", old.name, `slave, now the machine at ${ip}, with the join token ${token.created_by} made`);
        return { id: old.id, role: old.role, name: old.name, replaced: true };
      }
      const id = newNodeId();
      const free = this.store.freeName(ask.name.trim() || "node");
      this.store.addNode({ id, name: free, role: token.role, address: address ? formatAddress(address) : "", publicKeyHash: publicKeyHash(ask.publicKey), version: ask.version, kind: ask.kind });
      this.store.event(id, "joined", `As ${token.role === "master" ? "the HA master" : ask.kind === "agent" ? "a polling agent" : "a slave"}, from ${ip}`);
      this.deps.audit.record(null, "cluster.node_joined", free, `${token.role === "master" ? "HA master" : "slave"}, from ${ip}, with the join token ${token.created_by} made`);
      return { id, role: token.role, name: free, replaced: false };
    });
    if (replaced) {
      // Whatever the old machine was reading goes to the next node, and its connections end.
      this.#live.delete(id);
      this.#noteOnline();
      this.#server?.drop(id);
    }
    const now = Date.now();
    this.#joinedWith.set(ask.tokenId, id);
    this.#live.set(id, { at: now, persistedAt: now, pausedMs: 0, version: ask.version, ip, skewSeconds: 0, reaches: true, misses: [], away: false, ms: {}, aboutKey: "", problems: [] });
    this.#noteOnline();
    this.#tendStandby();
    logger.info(replaced ? "Another machine took a node's place" : "A node joined the cluster", { node: name, role, ip });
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

  #heartbeat(body: unknown, peer: Peer): HeartbeatAnswer {
    const beat = HeartbeatBody.safeParse(body);
    const node = this.store.node(peer.nodeId);
    if (!node) throw new ChannelRefusal("removed", "This node was removed from the cluster.");
    if (!beat.success) throw new ChannelRefusal("invalid", "The heartbeat is not valid. Run the same version on every node.");
    const now = Date.now();
    const before = this.#live.get(node.id);
    const sent = Date.parse(beat.data.time);
    const live: Live = { at: now, persistedAt: before?.persistedAt ?? 0, pausedMs: 0, version: beat.data.version, ip: peer.ip, skewSeconds: Number.isFinite(sent) ? Math.round((sent - now) / 1000) : 0, reaches: beat.data.reaches, misses: beat.data.misses, away: false, ms: beat.data.ms, aboutKey: before?.aboutKey ?? "", problems: before?.problems ?? [] };
    if (!before || now - before.at - before.pausedMs > this.#timings.offlineMs) logger.info("A node is online", { node: node.name });
    const inCharge = this.role === "master";
    const { epoch: own } = this.store.cluster()!;
    const believed = beat.data.epoch <= own + MAX_EPOCHS_AHEAD;
    if (inCharge && believed && (beat.data.epoch > own || (beat.data.epoch === own && beat.data.follows !== "" && beat.data.follows !== this.#identity!.nodeId))) {
      // The node follows a later takeover, or another master of the same one. With another master, that one took over: this one was cut off from it.
      if (this.#otherMaster()) live.away = true;
      // Without one, this database is an old backup (#178): go above what the nodes know, so they follow it again.
      else {
        const epoch = beat.data.epoch + 1;
        this.store.promote(this.#identity!.nodeId, epoch);
        this.#save({ ...this.#identity!, epoch });
        logger.info("The nodes know later takeovers than this database, so this master takes over again", { epoch });
      }
    }
    const cluster = this.store.cluster()!;
    // The HA master writes nothing: it only hears who still reaches the master.
    if (!inCharge) {
      this.#live.set(node.id, live);
      return { clusterName: cluster.name, name: node.name, masters: this.#identity!.masters, epoch: this.#identity!.epoch, active: false, aboutKey: "" };
    }
    if (live.version !== node.version && node.version) this.store.event(node.id, "updated", `${node.version} to ${live.version}`);
    if (now - live.persistedAt > PERSIST_SEEN_MS || live.version !== node.version || live.ip !== node.last_ip) {
      this.store.seen(node.id, new Date(now).toISOString(), live.version, live.ip);
      live.persistedAt = now;
    }
    if (beat.data.about) {
      this.#noteFacts(node, beat.data.about.facts, live.skewSeconds);
      live.aboutKey = beat.data.aboutKey;
      live.problems = beat.data.about.problems;
    }
    this.#live.set(node.id, live);
    this.#noteOnline();
    return { clusterName: cluster.name, name: node.name, masters: this.#masters(), epoch: cluster.epoch, active: true, aboutKey: live.aboutKey };
  }

  /** A slave or the HA master leaves on its own. */
  #left(peer: Peer): { ok: true } {
    const node = this.store.node(peer.nodeId);
    if (node && node.id !== this.#identity!.nodeId) {
      this.#drop(node.id);
      this.deps.audit.record(null, "cluster.node_left", node.name, `${node.role === "master" ? "HA master" : "slave"}, from ${peer.ip}`);
    }
    return { ok: true };
  }

  /** A node is out of the cluster: it polls nothing any more, and what it was reading goes to others. */
  #drop(id: string): void {
    this.store.transaction(() => {
      this.store.removeNode(id);
      this.deps.networks.keepNodes(this.store.nodes().map((node) => node.id));
    });
    this.#live.delete(id);
    this.#noteOnline();
    this.#tendStandby();
  }

  /** A new certificate for a node over the key it already has, when its own nears its end. */
  #renew(body: unknown, peer: Peer): { certificate: string } {
    const { publicKey } = z.object({ publicKey: z.string().max(400) }).parse(body);
    if (publicKeyHash(publicKey) !== this.store.node(peer.nodeId)?.public_key_sha256) throw new ChannelRefusal("invalid", "The key is not this node's.");
    return { certificate: signNode(this.store.authority(), this.store.cluster()!.cluster_id, { id: peer.nodeId, role: peer.role, publicKeyDer: publicKey }) };
  }

  /** Make a join token. The whole token is returned once; the database keeps a hash of its secret. */
  createJoinToken(role: NodeRole, createdBy: string, replaces = ""): { token: string; expiresAt: string; id: string; replaces: string } {
    this.#requireMaster();
    const old = replaces ? (this.store.node(replaces) ?? httpFail("not_found", "Node not found.")) : undefined;
    if (old && (old.role !== "slave" || role !== "slave")) httpFail("invalid", "replaces: Only a slave can be replaced. For another HA master, remove the one there is and add a new one.");
    const other = role === "master" ? this.#otherMaster() : undefined;
    if (other) httpFail("conflict", `This cluster already has an HA master: ${other.name}. Remove it first.`);
    const { row, secret } = this.store.createJoinToken(role, createdBy, replaces);
    const authority = fingerprint(new X509Certificate(this.#identity!.authority).raw);
    const token = writeJoinToken({ addresses: this.#masters().map((master) => master.address), authority, id: row.id, secret, role });
    return { token, expiresAt: row.expires_at, id: row.id, replaces: old?.name ?? "" };
  }

  /** The node that joined with this token, since this process started. */
  joinedWith(tokenId: string): string | undefined {
    return this.#joinedWith.get(tokenId);
  }

  withdrawJoinToken(id: string): void {
    this.#requireMaster();
    if (!this.store.deleteJoinToken(id)) httpFail("not_found", "The join token was already used, or it expired.");
  }

  renameNode(id: string, name: string, address?: string): NodeRow {
    this.#requireMaster();
    const node = this.store.node(id) ?? httpFail("not_found", "Node not found.");
    if (address !== undefined) {
      if (node.role !== "master") httpFail("invalid", "address: Only a master has an address: nothing connects to a slave.");
      const parsed = parseAddress(address, this.deps.config.clusterPort) ?? httpFail("invalid", "address: Enter a name or an IP address the other nodes can reach, with a port if it is not the usual one, such as poller2.example.com or 192.0.2.11:8791.");
      this.store.setAddress(id, formatAddress(parsed));
    }
    if (this.store.nameTaken(name, id)) httpFail("conflict", `Another node is called ${name}.`);
    this.store.renameNode(id, name);
    if (node.name !== name) this.store.event(id, "renamed", `${node.name} to ${name}`);
    this.deps.devices.renamePolledNode(node.name, name);
    this.#save({ ...this.#identity!, ...(id === this.#identity!.nodeId ? { name } : {}), masters: this.#masters() });
    return node;
  }

  removeNode(id: string): NodeRow {
    this.#requireMaster();
    const node = this.store.node(id) ?? httpFail("not_found", "Node not found.");
    if (id === this.#identity!.nodeId) httpFail("conflict", "This is the master itself. To end the cluster, remove the other nodes, then use Leave the cluster.");
    this.#drop(id);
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
    if (this.role !== "master" || this.#handing) httpFail("conflict", this.role === "standalone" ? "This node is not a master." : this.elsewhere);
  }

  // --- between the masters (#165) -----------------------------------------------

  /** The other master in the database: the HA master, seen from the master. */
  #otherMaster(): NodeRow | undefined {
    return this.store.nodes().find((node) => node.role === "master" && node.id !== this.#identity?.nodeId);
  }

  #state(): MasterState {
    const identity = this.#identity!;
    return { active: this.role === "master", epoch: identity.epoch, clusterName: identity.clusterName, masters: identity.masters };
  }

  /** Whether another master that says it is in charge is so in this one's place. */
  #beatenBy(other: MasterState, nodeId: string): boolean {
    const own = this.#identity!;
    return other.active && (other.epoch > own.epoch || (other.epoch === own.epoch && nodeId > own.nodeId));
  }

  /** Start as the master in charge. */
  #lead(): void {
    // A backup restored from before the masters changed places names the other one, under an older epoch.
    const cluster = this.store.cluster()!;
    const identity = this.#identity!;
    const epoch = Math.max(cluster.epoch, identity.epoch);
    if (cluster.active_node_id !== identity.nodeId || cluster.epoch !== epoch) this.store.promote(identity.nodeId, epoch);
    if (identity.epoch !== epoch) this.#save({ ...identity, epoch });
    this.#leadingSince = Date.now();
    this.#noteSelf();
    this.#watchNodes();
    this.#noteOnline();
    this.#tendStandby();
  }

  /** With an HA master, record the changes for it and stay in touch with it; without one, do neither. */
  #tendStandby(): void {
    if (this.role !== "master" || this.#stopped) return;
    const other = this.#otherMaster();
    this.#save({ ...this.#identity!, masters: this.#masters() });
    if (!other) {
      if (this.#meeting) clearInterval(this.#meeting);
      this.#meeting = null;
      this.#feed?.close();
      this.#feed = null;
      this.#client?.close();
      this.#client = null;
      this.#standbyAt = null;
      this.#peerProblem = "";
      return;
    }
    this.#feed ??= new ChangeFeed(this.deps.db, this.#timings.cutMs);
    this.#client ??= new ChannelClient(this.#identity!);
    if (this.#meeting) return;
    this.#meeting = setInterval(() => void this.#meet(), this.#timings.heartbeatMs);
    this.#meeting.unref();
  }

  /** The master calls the HA master: to know that the way there works, and to learn if it took over. */
  async #meet(): Promise<void> {
    const client = this.#client;
    const other = this.#otherMaster();
    if (!client || !other || this.role !== "master") return;
    try {
      const address = parseAddress(other.address);
      if (!address) throw new ChannelCallError("unreachable", `${other.name} has no address.`);
      const state = MasterState.parse(await client.call(address, "hello", this.#state(), { timeoutMs: this.#timings.callMs }));
      if (this.#client !== client || this.role !== "master") return;
      this.#peerProblem = "";
      if (!this.#handing && this.#beatenBy(state, other.id)) await this.#stepDown(state);
    } catch (error) {
      if (this.#client !== client) return;
      if (error instanceof ChannelCallError && error.code === "removed") await this.#removedByOther(other.name);
      else if (error instanceof ChannelCallError && error.code === "not_active") this.#peerProblem = "";
      else this.#peerProblem = `This master does not reach ${other.name}: ${error instanceof ChannelCallError ? error.message : errorSummary(error)}`;
    }
  }

  /** On start: the state of the other master, when it took over while this one was away. */
  async #otherInCharge(): Promise<MasterState | null> {
    const other = this.#otherMaster();
    const address = other ? parseAddress(other.address) : null;
    if (!other || !address) return null;
    const client = new ChannelClient(this.#identity!);
    try {
      const state = MasterState.parse(await client.call(address, "hello", { ...this.#state(), active: false }, { timeoutMs: Math.min(this.#timings.callMs, 5_000) }));
      return this.#beatenBy(state, other.id) ? state : null;
    } catch {
      // Not there, or not sure: this one goes on, and hears of it later if it was replaced.
      return null;
    } finally {
      client.close();
    }
  }

  #hello(body: unknown, peer: Peer): MasterState {
    this.#fromMaster(peer);
    const state = MasterState.safeParse(body);
    if (!state.success) throw new ChannelRefusal("invalid", "The call is not valid. Run the same version on every node.");
    if (this.role === "master" && !this.#handing && this.#beatenBy(state.data, peer.nodeId)) setImmediate(() => void this.#stepDown(state.data));
    // The master role moved between the others while this node was away, or the master in charge has a new address (#179).
    const { epoch: known } = this.#identity!;
    if (this.role === "standby" && state.data.active && (state.data.epoch > known || (state.data.epoch === known && peer.nodeId === this.#activeMaster()?.id))) {
      const { clusterName, masters, epoch } = state.data;
      const next = { ...this.#identity!, clusterName, masters, epoch };
      if (JSON.stringify(next) !== JSON.stringify(this.#identity)) this.#save(next);
    }
    return this.#state();
  }

  #fromMaster(peer: Peer): void {
    if (peer.role !== "master") throw new ChannelRefusal("not_found", "Not found.");
  }

  #sameVersion(version: string): void {
    const own = this.deps.config.version;
    if (version !== own) throw new ChannelRefusal("version", `The master runs NerdPoll ${own} and this node runs ${version}. Copying goes on once both run the same version.`);
  }

  /** The HA master asks for the changes after its place. */
  async #changesFor(body: unknown, peer: Peer, aborted: AbortSignal): Promise<z.infer<typeof ChangesReply>> {
    this.#fromMaster(peer);
    this.#inCharge();
    const ask = ChangesBody.parse(body);
    this.#sameVersion(ask.version);
    const feed = this.#feed;
    if (!feed) throw new ChannelRefusal("not_active", "This master records no changes now.");
    this.#standbyAt = { seq: ask.stream === feed.stream ? ask.seq : -1, at: Date.now(), copying: ask.stream !== feed.stream };
    return feed.after({ stream: ask.stream, seq: ask.seq }, aborted, Math.min(CHANGES_WAIT_MS, this.#timings.offlineMs / 2));
  }

  /** The secret key for the HA master: without it, the copy's credentials could not be read after a takeover. */
  #keyFor(body: unknown, peer: Peer): { key: string } {
    this.#fromMaster(peer);
    this.#inCharge();
    this.#sameVersion(VersionBody.parse(body).version);
    return { key: this.deps.box.exportKey().toString("base64") };
  }

  /** A whole copy of the database for the HA master. */
  async #copyFor(body: unknown, peer: Peer): Promise<FileAnswer> {
    this.#fromMaster(peer);
    this.#inCharge();
    this.#sameVersion(VersionBody.parse(body).version);
    const feed = this.#feed;
    if (!feed) throw new ChannelRefusal("not_active", "This master records no changes now.");
    this.#standbyAt = { seq: -1, at: Date.now(), copying: true };
    this.store.event(peer.nodeId, "copied", "A whole copy of the master's database");
    const file = this.#copyFile();
    try {
      const at = await feed.copyTo(file);
      return new FileAnswer(file, at, () => rmSync(file, { force: true }));
    } catch (error) {
      rmSync(file, { force: true });
      throw error;
    }
  }

  /** Have the HA master take a whole copy (#312). What it holds stays until the new one is there. */
  copyAgain(): { standby: string } {
    const ha = this.#haStatus() ?? httpFail("conflict", this.role === "master" ? "This cluster has no HA master." : "Only the master and the HA master can do this.");
    if (this.#handing) httpFail("conflict", this.elsewhere);
    if (this.#identity!.removed || ha.copy === "offline") httpFail("conflict", this.role === "master" ? `${ha.standby} does not answer. It takes a copy by itself when it is back, if it needs one.` : "The master does not answer, so there is nothing to copy from.");
    if (ha.copy === "copying") httpFail("conflict", `${ha.standby} is taking a whole copy already.`);
    if (this.role === "master") {
      const other = this.#otherMaster()!;
      if (this.#nodeState(other, Date.now()) === "version") httpFail("conflict", ha.problem);
      this.#standbyAt = { seq: -1, at: Date.now(), copying: true };
      this.#feed!.restart();
    } else {
      this.#copyAsked = true;
      this.#copy = { ...this.#copy, state: "copying" };
      this.#waiting?.abort();
    }
    logger.info("A whole copy was asked for", { standby: ha.standby });
    return { standby: ha.standby };
  }

  /** Compare what the two masters hold (#313). It goes on by itself: the status has the result. */
  compare(): { standby: string } {
    this.#requireMaster();
    const other = this.#otherMaster() ?? httpFail("conflict", "This cluster has no HA master to compare with.");
    const { copy } = this.#haStatus()!;
    const address = parseAddress(other.address);
    if (this.#comparison.running) httpFail("conflict", "The copies are being compared already.");
    if (copy !== "in_step" || !address || !this.#client || !this.#feed) httpFail("conflict", `${other.name} is not in step with this master now. Wait until its copy is up to date.`);
    if (this.#peerProblem) httpFail("conflict", this.#peerProblem);
    this.#comparison = { ...this.#comparison, running: true, problem: "" };
    void this.#runComparison(other, address, this.#client, this.#feed);
    return { standby: other.name };
  }

  async #runComparison(other: NodeRow, address: NonNullable<ReturnType<typeof parseAddress>>, client: ChannelClient, feed: ChangeFeed): Promise<void> {
    const stop = new AbortController();
    const current = () => this.#client === client && this.role === "master";
    let snapshot: Snapshot | null = null;
    let next: Comparison;
    try {
      // Nothing after this number reaches the HA master until it has fixed what it holds at it, too.
      const release = feed.hold();
      let id: string;
      let ours: Promise<TableDigest[]>;
      try {
        const seq = feed.cut();
        snapshot = new Snapshot(this.deps.db);
        ({ id } = CompareStarted.parse(await client.call(address, "compare", { version: this.deps.config.version, stream: feed.stream, seq }, { timeoutMs: COMPARE_REACH_MS + this.#timings.callMs })));
      } finally {
        release();
      }
      ours = snapshot.digests(stop.signal);
      ours.catch(() => undefined);
      const end = Date.now() + COMPARE_LIMIT_MS;
      let theirs: TableDigest[] | null = null;
      while (!theirs) {
        if (!current()) return;
        if (Date.now() > end) throw new Error(`${other.name} took too long.`);
        theirs = ComparedReply.parse(await client.call(address, "compared", { id }, { timeoutMs: COMPARE_WAIT_MS + this.#timings.callMs })).tables;
      }
      const own = await ours;
      if (!current()) return;
      const differ = differences(own, theirs);
      const rows = own.reduce((sum, table) => sum + table.rows, 0);
      next = { running: false, at: nowIso(), tables: own.length, rows, differ, problem: "" };
      const names = differ.map((each) => each.table);
      this.store.event(other.id, "compared", differ.length === 0 ? "The same as the master" : `Different in ${names.slice(0, 8).join(", ")}${names.length > 8 ? `, and ${names.length - 8} more` : ""}`);
      if (differ.length) logger.warn("The HA master's copy differs from this database", { tables: names });
    } catch (error) {
      const problem = error instanceof ChannelCallError ? error.message : errorSummary(error);
      logger.warn("The copies could not be compared", { problem });
      next = { ...this.#comparison, running: false, problem };
    } finally {
      stop.abort();
      snapshot?.close();
    }
    if (current()) this.#comparison = next;
  }

  /** The master asks this HA master to read what it holds at a number. */
  async #compareAsked(body: unknown, peer: Peer): Promise<{ id: string }> {
    this.#fromMaster(peer);
    const ask = CompareBody.parse(body);
    this.#sameVersion(ask.version);
    const { db } = this.deps;
    const end = Date.now() + COMPARE_REACH_MS;
    for (;;) {
      const at = this.role === "standby" && !this.#copyAsked ? position(db) : null;
      if (!at || at.stream !== ask.stream || at.seq > ask.seq) throw new ChannelRefusal("conflict", "The HA master is not in step with the master now. Try again in a moment.");
      if (at.seq === ask.seq) break;
      if (Date.now() > end) throw new ChannelRefusal("conflict", "The HA master did not take the last changes in time. Try again in a moment.");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    this.#reading?.stop.abort();
    const stop = new AbortController();
    const snapshot = new Snapshot(db);
    const id = newNodeId();
    const result = snapshot.digests(stop.signal).finally(() => snapshot.close());
    result.catch(() => undefined);
    this.#reading = { id, result, stop };
    return { id };
  }

  /** The master asks for the result: null while the reading goes on. */
  async #compared(body: unknown, peer: Peer): Promise<z.infer<typeof ComparedReply>> {
    this.#fromMaster(peer);
    const { id } = ComparedBody.parse(body);
    const reading = this.#reading;
    if (reading?.id !== id) throw new ChannelRefusal("conflict", "The HA master no longer knows of this comparison. Compare again.");
    let timer: NodeJS.Timeout | undefined;
    const wait = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), COMPARE_WAIT_MS);
    });
    try {
      const tables = await Promise.race([reading.result, wait]);
      if (tables && this.#reading === reading) this.#reading = null;
      return { tables };
    } finally {
      clearTimeout(timer);
    }
  }

  /** An empty file for a copy, readable by this account only: SQLite would make it with the default mode. */
  #copyFile(): string {
    const file = join(this.deps.config.dataDir, `${COPY_FILE}-${newNodeId()}.tmp`);
    writeFileSync(file, "", { mode: 0o600, flag: "wx" });
    return file;
  }

  /** Copies a stop cut short. */
  #clearCopyFiles(): void {
    const { dataDir } = this.deps.config;
    for (const name of readdirSync(dataDir)) if (name.startsWith(`${COPY_FILE}-`)) rmSync(join(dataDir, name), { force: true });
  }

  /** What someone did on the HA master belongs in the audit log, which is the master's. */
  #relayAudit(entry: NewAuditEntry): boolean {
    const client = this.#client;
    const address = this.#activeAddress();
    if (this.role !== "standby" || !client || !address || !this.#contact.reachable) return false;
    client.call(address, "audit", entry, { timeoutMs: this.#timings.callMs }).catch(() => {
      try {
        this.deps.audit.add(entry);
      } catch {
        // Stopping.
      }
    });
    return true;
  }

  #auditFrom(body: unknown, peer: Peer): { ok: true } {
    this.#fromMaster(peer);
    this.#inCharge();
    const entry = AuditBody.parse(body);
    const known = entry.user_id !== null && this.deps.db.get("SELECT 1 FROM users WHERE id = ?", [entry.user_id]) !== undefined;
    const on = `on ${this.store.node(peer.nodeId)?.name ?? "the HA master"}`;
    this.deps.audit.add({ ...entry, user_id: known ? entry.user_id : null, detail: entry.detail ? `${entry.detail} (${on})` : on });
    return { ok: true };
  }

  // The HA master's side.

  #heard(): void {
    this.#heardAt = Date.now();
  }

  /** Follow the master's database until told to stop. */
  async #keepCopying(client: ChannelClient, gone: AbortSignal): Promise<void> {
    const { db, config } = this.deps;
    // The copy at hand stays, and can still take over, until a new one replaces it.
    let whole = false;
    while (!gone.aborted) {
      const waiting = new AbortController();
      this.#waiting = waiting;
      if (this.#copyAsked) {
        this.#copyAsked = false;
        whole = true;
      }
      try {
        const address = this.#activeAddress();
        if (!address) throw new ChannelCallError("unreachable", "This node knows no address of the master.");
        const at = position(db);
        if (!at || whole) {
          this.#copy = { ...this.#copy, state: "copying" };
          await this.#takeCopy(client, address, gone);
          whole = false;
          continue;
        }
        const answer = ChangesReply.parse(await client.call(address, "changes", { version: config.version, stream: at.stream, seq: at.seq }, { timeoutMs: CHANGES_WAIT_MS + this.#timings.callMs, signal: AbortSignal.any([gone, waiting.signal]) }));
        if (gone.aborted) return;
        this.#heard();
        if (answer.copyAgain) {
          logger.info("The master's changes do not join up with this copy, so a whole copy is taken");
          whole = true;
          continue;
        }
        let { seq } = at;
        for (const change of answer.changes) {
          this.deps.onCopied(applyChanges(db, { stream: at.stream, seq: change.seq }, Buffer.from(change.data, "base64")));
          seq = change.seq;
        }
        if (seq === answer.seq) this.#inStepAt = Date.now();
        this.#copy = { state: seq === answer.seq ? "in_step" : "behind", problem: "" };
      } catch (error) {
        if (gone.aborted) return;
        if (waiting.signal.aborted) continue;
        if (error instanceof CopyDiffersError) whole = true;
        const problem = error instanceof ChannelCallError ? error.message : errorSummary(error);
        if (this.#copy.problem !== problem) logger.warn("Copying the master's database does not go on; trying again", { problem });
        this.#copy = { ...this.#copy, problem };
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, this.#timings.retryMs / 2);
          gone.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
        });
      }
    }
  }

  /** Take the master's key and a whole copy of its database. What this node held is kept in a file the first time. */
  async #takeCopy(client: ChannelClient, address: NonNullable<ReturnType<typeof parseAddress>>, gone: AbortSignal): Promise<void> {
    const { db, box, config } = this.deps;
    const ask = { version: config.version };
    const { key } = z.object({ key: z.string() }).parse(await client.call(address, "key", ask, { timeoutMs: this.#timings.callMs, signal: gone }));
    const given = new SecretBox(Buffer.from(key, "base64"));
    const sameKey = box.sameKey(given);
    if (!sameKey && config.secretKey) throw new Error("NERDPOLL_SECRET_KEY here is not the master's secret key. Set the same one on both masters, or remove it here, and restart this node.");
    const file = this.#copyFile();
    try {
      const facts = await client.download(address, "copy", ask, file, gone);
      this.#heard();
      const at = { stream: String(facts.stream), seq: Number(facts.seq) };
      const { keepAs } = this.#identity!;
      if (keepAs) {
        const kept = join(config.dataDir, `${keepAs}.db`);
        rmSync(kept, { force: true });
        writeFileSync(kept, "", { mode: 0o600 });
        await keepCopy(db, kept);
        if (!sameKey) writeFileSync(join(config.dataDir, `${keepAs}.key`), `${box.exportKey().toString("hex")}\n`, { mode: 0o600 });
        logger.warn("Kept what this node held before it took the master's database", { file: `${keepAs}.db` });
      }
      if (gone.aborted) return;
      const reader = (from: SecretBox) => (id: number, stored: string) => {
        try {
          return from.decrypt(stored, `users:${id}:mfa:active`);
        } catch {
          return stored;
        }
      };
      const mfa = { held: reader(new SecretBox(box.exportKey())), taken: reader(given) };
      // From here to the end nothing waits. A crash in between leaves the new key without a place in the copying, so the copy is taken again.
      if (!sameKey) {
        forgetPosition(db);
        const turn = rotateIdentity(config.dataDir, box, given)!;
        replaceKeyFile(config.dataDir, given.exportKey());
        rekeyIdentity(db, box, given);
        box.adopt(given.exportKey());
        turn.finish();
      }
      loadCopy(db, file, at, mfa);
      const status = prepareKeys(db, box);
      if (status === "mismatch" || status === "unknown") logger.warn("The master's own secret key does not open its stored secrets, so this copy cannot read them either.");
      if (keepAs) this.#save({ ...this.#identity!, keepAs: "" });
      this.deps.onCopied(null);
      // A whole copy has every change up to when it was made. The next call for changes may wait long for one.
      this.#inStepAt = Date.now();
      this.#copy = { state: "in_step", problem: "" };
      logger.info("Took a whole copy of the master's database", { master: this.#activeMaster()?.name });
    } finally {
      rmSync(file, { force: true });
    }
  }

  /** On the HA master: look, again and again, whether to take the master's place. */
  #watchMaster(): void {
    const every = this.#timings.heartbeatMs;
    let last = Date.now();
    this.#considering = setInterval(() => {
      const now = Date.now();
      // This node itself stood still (a paused virtual machine): the silence was its own.
      if (now - last > Math.max(4 * every, this.#timings.takeoverMs / 2) && this.#heardAt !== null) this.#heardAt = now;
      last = now;
      this.#verdict = this.#consider(now);
      if (this.#verdict.take) this.#promote(`${this.#activeMaster()?.name ?? "the master"} was silent for ${Math.round((now - this.#heardAt!) / 1000)} seconds`);
    }, every);
    this.#considering.unref();
  }

  #consider(now: number): Verdict {
    const quiet: Verdict = { take: false, note: "", inSeconds: null };
    if (this.role !== "standby" || this.#identity!.removed || this.#contact.reachable || this.#changing) return quiet;
    const cluster = this.store.cluster();
    if (!position(this.deps.db) || !cluster) return { ...quiet, note: "This node has no copy of the master's database yet, so it cannot take over." };
    const heardAt = this.#heardAt;
    const slaves = this.#slaves();
    const fresh = slaves.filter((node) => now - (this.#live.get(node.id)?.at ?? 0) <= this.#timings.offlineMs);
    return takeoverVerdict({
      master: this.#activeMaster()?.name ?? "the master",
      auto: cluster.auto_takeover === 1,
      heardAt,
      inStepAt: this.#inStepAt,
      reach: fresh.filter((node) => this.#live.get(node.id)!.reaches).map((node) => node.name),
      agree: fresh.filter((node) => !this.#live.get(node.id)!.reaches).length,
      voters: slaves.filter((node) => fresh.includes(node) || Date.parse(node.last_seen_at ?? "") > (heardAt ?? now) - RECENT_MS).length,
      takeoverMs: this.#timings.takeoverMs,
      now,
    });
  }

  /** Become the master in charge, under a new epoch. */
  #promote(why: string, handedOver = false): void {
    const identity = this.#identity!;
    const epoch = Math.max(identity.epoch, this.store.cluster()!.epoch) + 1;
    const before = this.#activeMaster();
    const heard = this.#contact.lastContactAt;
    this.#halt();
    this.store.transaction(() => {
      this.store.promote(identity.nodeId, epoch);
      this.store.setToldOffline(identity.nodeId, false);
      // The news of a takeover says that the old master is gone. After a switch it is still there.
      if (before && !handedOver) this.store.setToldOffline(before.id, true);
      if (before && this.store.node(before.id)) this.store.event(before.id, handedOver ? "standby" : "offline", handedOver ? `Handed over to ${identity.name}` : "", handedOver ? nowIso() : (heard ?? nowIso()));
      this.store.event(identity.nodeId, "master", before ? `${handedOver ? "Switched over" : "Took over"} from ${before.name}` : "");
      // The copy says when the old master was last written down, not when this node last heard it.
      const old = before && heard ? this.store.node(before.id) : undefined;
      if (old && heard) this.store.seen(old.id, heard, old.version, old.last_ip);
      forgetPosition(this.deps.db);
    });
    this.#save({ ...identity, standby: false, epoch, keepAs: "", masters: this.#masters() });
    this.#contact = { reachable: false, lastContactAt: null, error: "" };
    this.deps.audit.record(null, "cluster.takeover", identity.name, `${why}; ${identity.name} is the master now`);
    logger.warn("This node is the master now", { node: identity.name, why });
    this.#lead();
    this.deps.onActive();
    this.deps.onEvent({ event: "cluster.master_changed", text: `${identity.name} is the master now: ${why}.`, subject: identity.name, before: before?.name ?? "", after: identity.name });
  }

  /** The master in charge asks this one to take its place, once every change has arrived. */
  #promoteAsked(body: unknown, peer: Peer): MasterState {
    this.#fromMaster(peer);
    const ask = PromoteBody.parse(body);
    const at = position(this.deps.db);
    if (this.role !== "standby" || !at || at.stream !== ask.stream || at.seq < ask.seq) throw new ChannelRefusal("conflict", "The HA master does not have every change yet.");
    this.#promote(`switched over from ${this.store.node(peer.nodeId)?.name ?? "the master"} by ${ask.by}`, true);
    return this.#state();
  }

  /** Take the master's place by hand, when it does not answer. */
  takeOver(by: string): Promise<void> {
    return this.#change(async () => {
      if (this.role !== "standby") httpFail("conflict", "This node is not an HA master.");
      const master = this.#activeMaster()?.name ?? "The master";
      if (this.#identity!.removed) httpFail("conflict", `${master} removed this node from the cluster, so it cannot take over.`);
      if (!position(this.deps.db)) httpFail("conflict", "This node has no copy of the master's database yet, so it cannot take over.");
      if (this.#contact.reachable) httpFail("conflict", `${master} answers. Use Switch over there: it hands over without losing a change.`);
      this.#promote(`taken over by ${by}`);
    });
  }

  /** Hand the master role to the HA master, with every change (planned work on this node). */
  switchOver(by: string): Promise<{ to: string }> {
    return this.#change(async () => {
      this.#requireMaster();
      const other = this.#otherMaster() ?? httpFail("conflict", "This cluster has no HA master to hand over to.");
      const feed = this.#feed;
      const address = parseAddress(other.address);
      const ha = this.#haStatus();
      if (!feed || !address || !this.#client || ha?.copy !== "in_step") httpFail("conflict", `${other.name} is not in step with this master now. Wait until its copy is up to date.`);
      if (this.#peerProblem) httpFail("conflict", this.#peerProblem);
      this.#handing = true;
      try {
        await this.deps.onPassive();
        const seq = feed.cut();
        const end = Date.now() + HAND_OVER_MS;
        while ((this.#standbyAt?.seq ?? -1) < seq) {
          if (Date.now() > end) httpFail("upstream", `${other.name} did not take the last changes in time, so this node stays the master.`);
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const state = MasterState.parse(await this.#client.call(address, "promote", { stream: feed.stream, seq, by }, { timeoutMs: this.#timings.callMs }));
        await this.#stepDown(state, true);
        return { to: other.name };
      } catch (error) {
        // It stays the master. If the other did take over and only its answer was lost, the next call to it says so.
        if (error instanceof ChannelCallError) httpFail("upstream", `${other.name} did not take over: ${error.message}`);
        throw error;
      } finally {
        this.#handing = false;
        if (this.role === "master") this.deps.onActive();
      }
    });
  }

  setAutoTakeover(on: boolean): void {
    this.#requireMaster();
    this.store.setAutoTakeover(on);
  }

  /** Another master is in charge: halt, and follow it. What this one holds is kept in a file first, unless it handed over. */
  async #stepDown(state: MasterState, handedOver = false): Promise<void> {
    if (this.role !== "master" || this.#stepping || this.#stopped) return;
    this.#stepping = true;
    try {
      const identity = this.#identity!;
      const { epoch, clusterName, masters } = state;
      this.#save({ ...identity, standby: true, epoch, clusterName, masters, keepAs: handedOver ? "" : "before-stepping-down" });
      logger.warn("Another master is in charge: this node is the HA master now", { master: this.#activeMaster()?.name, handedOver });
      this.#halt();
      const halted = this.deps.onPassive();
      for (const id of this.#online) this.#board.lose(id);
      this.#online.clear();
      await halted;
      forgetPosition(this.deps.db);
      if (!this.#stopped) this.#follow();
    } finally {
      this.#stepping = false;
    }
  }

  /** The other master took over and an administrator removed this one there: it is out, and does nothing more. */
  async #removedByOther(name: string): Promise<void> {
    if (this.role !== "master" || this.#stepping) return;
    this.#save({ ...this.#identity!, standby: true, removed: true, keepAs: "" });
    this.#halt();
    for (const id of this.#online) this.#board.lose(id);
    this.#online.clear();
    logger.error("The other master removed this node from the cluster. It does nothing more as the master.", { master: name });
    await this.deps.onPassive();
  }

  /** Leave as the HA master, or as a master that was removed. It keeps the copy, with everything that would act on its own turned off. */
  async #leaveAsStandby(identity: NodeIdentity): Promise<{ note: string }> {
    const { db } = this.deps;
    let note = "";
    if (!identity.removed) {
      const address = this.#activeAddress();
      try {
        if (!address || !this.#client) throw new Error("no master");
        await this.#client.call(address, "leave", {}, { timeoutMs: this.#timings.callMs });
      } catch {
        note = `The master did not answer, so it still lists ${identity.name}. Remove it there. `;
      }
    }
    this.#halt();
    await this.#server?.close();
    this.#server = null;
    if (identity.keepAs !== "before-joining") {
      db.transaction(() => {
        this.store.dissolve();
        this.deps.networks.resetNodes();
        for (const sql of QUIET) db.run(sql);
      });
      note += "This node keeps its copy of the inventory. Every schedule and output is turned off here, so nothing is scanned or sent twice.";
    }
    forgetPosition(db);
    this.#forget();
    return { note: note.trim() };
  }

  /** The cluster in numbers (#166), for GET /api/metrics. Null when this node is in no cluster. */
  metrics(): ClusterMetrics | null {
    const { role } = this;
    if (!this.#identity || role === "standalone") return null;
    const ha = this.#haStatus();
    const at = this.#standbyAt;
    const behindSeconds = role === "standby" ? (ha?.behindSeconds ?? 0) : at && this.#feed ? this.#feed.behind(at.seq) / 1000 : null;
    return {
      name: this.#identity.clusterName,
      node: this.#identity.name,
      role,
      nodes: role === "master" ? this.nodes().map((node) => ({ name: node.name, role: node.role === "slave" ? "slave" : node.active ? "master" : "standby", online: node.state === "online", reads: node.jobs, done: this.#done.get(node.id) ?? 0 })) : [],
      copy: ha ? { inStep: ha.copy === "in_step", behindSeconds } : null,
      masterReachable: role === "master" ? null : this.#contact.reachable,
    };
  }

  #haStatus(): HaStatus | null {
    const { db } = this.deps;
    if (this.role === "master") {
      const other = this.#otherMaster();
      if (!other) return null;
      const now = Date.now();
      const at = this.#standbyAt;
      const state = this.#nodeState(other, now);
      const behind = at && this.#feed ? this.#feed.behind(at.seq, now) : 0;
      const copy = state === "offline" ? "offline" : !at || at.copying ? "copying" : behind > IN_STEP_MS ? "behind" : "in_step";
      return {
        autoTakeover: this.store.cluster()!.auto_takeover === 1,
        standby: other.name,
        copy,
        behindSeconds: copy === "behind" ? Math.round(behind / 1000) : 0,
        problem: state === "version" ? `${other.name} runs another version, so it copies nothing until both run the same.` : this.#replacedBy(other, now) || this.#peerProblem,
        takeover: null,
        comparison: this.#comparison,
      };
    }
    if (this.role !== "standby") return null;
    const at = position(db);
    const silent = !this.#contact.reachable && !this.#identity!.removed;
    return {
      autoTakeover: at ? this.store.cluster()?.auto_takeover === 1 : true,
      standby: this.#identity!.name,
      copy: !at ? "copying" : silent ? "offline" : this.#copy.state,
      behindSeconds: at && silent ? Math.max(0, Math.round((Date.now() - Date.parse(at.copiedAt)) / 1000)) : 0,
      problem: this.#copy.problem,
      takeover: silent ? { note: this.#verdict.note, inSeconds: this.#verdict.inSeconds } : null,
      comparison: null,
    };
  }

  /** Two masters are in charge, and the slaves work for the other one (#177): what to say here. Empty when it is not so. */
  #replacedBy(other: NodeRow, now: number): string {
    const away = this.#slaves().filter((node) => this.#nodeState(node, now) === "away").map((node) => node.name);
    if (away.length === 0) return "";
    const who = away.length > 3 ? `${away.length} slaves` : away.join(", ");
    return `${who} work${away.length === 1 ? "s" : ""} for ${other.name} now, which took over from this node. When the two masters meet again, this one becomes the HA master, and what is changed here until then is lost.`;
  }

  // --- slave --------------------------------------------------------------------

  /** Join with a token pasted on the Cluster page. */
  join(text: string, name: string, address = ""): Promise<void> {
    return this.#change(async () => {
      if (this.role !== "standalone") httpFail("conflict", `This node is already ${ROLE_WORDS[this.role]}. Leave its cluster first.`);
      if (this.deps.busy()) httpFail("conflict", "A scan is queued or running here. Let it finish, or cancel it, then join.");
      const token = readJoinToken(text) ?? httpFail("invalid", "token: This is not a join token. Copy the whole token from the master's Cluster page; it starts with npj_.");
      if (token.role === "master" && !parseAddress(address, this.deps.config.clusterPort))
        httpFail("invalid", "address: This token is for the HA master. Enter the name or IP address the other nodes reach this one by, with a port if it is not the usual one, such as poller2.example.com or 192.0.2.11:8791.");
      try {
        await this.#joinWith(token, name, address);
      } catch (error) {
        if (error instanceof ChannelCallError) httpFail(error.kind === "refused" ? "conflict" : "upstream", error.message);
        throw error;
      }
      this.#joining = null;
      if (this.#timer) clearTimeout(this.#timer);
      await this.#joined();
    });
  }

  async #joined(): Promise<void> {
    if (this.role === "standby") await this.#listen();
    this.#follow();
  }

  /** Try each address the token names, and keep the identity the master gives. */
  async #joinWith(token: JoinToken, name: string, address: string): Promise<void> {
    const { config } = this.deps;
    const keys = newKeyPair();
    let failure: ChannelCallError | null = null;
    for (const text of token.addresses) {
      const master = parseAddress(text);
      if (!master) continue;
      try {
        const reply = await callJoin(master, token.authority, { tokenId: token.id, secret: token.secret, name, version: config.version, publicKey: keys.publicKeyDer, address, ...(this.deps.kind ? { kind: this.deps.kind } : {}) }, this.#timings.callMs);
        const answer = JoinAnswer.safeParse(reply.answer);
        if (!answer.success) throw new ChannelCallError("untrusted", `${formatAddress(master)} answered in a way this version does not know. Run the same version on every node.`);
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
          standby: data.role === "master",
          keepAs: data.role === "master" ? "before-joining" : "",
          joinedWith: token.id,
          removed: false,
        });
        forgetPosition(this.deps.db);
        this.#contact = { reachable: true, lastContactAt: nowIso(), error: "" };
        logger.info("Joined a cluster", { cluster: data.clusterName, node: data.name, role: data.role === "master" ? "HA master" : "slave" });
        return;
      } catch (error) {
        if (!(error instanceof ChannelCallError)) throw error;
        failure = error;
        // A master that refused the token would refuse it at its other address too.
        if (error.kind === "refused" && error.code !== "not_active") break;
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
      await this.#joinWith(token, this.deps.config.nodeName, this.deps.config.clusterAddress ?? "");
      this.#joining = null;
      if (!this.#stopped) await this.#joined();
    } catch (error) {
      if (error instanceof ChannelCallError && error.kind === "refused" && error.code !== "version" && error.code !== "rate_limited" && error.code !== "not_active") {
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
    const client = this.#client;
    if (this.role === "standby") {
      this.#copying = new AbortController();
      this.#copy = { state: "copying", problem: "" };
      this.#heardAt = this.#inStepAt = null;
      void this.#keepCopying(client, this.#copying.signal);
      this.#watchMaster();
      void this.#beat();
      return;
    }
    this.#worker ??= new Worker(
      this.deps.here,
      (call, body, timeoutMs, signal) => {
        const address = this.#activeAddress();
        if (!address) return Promise.reject(new ChannelCallError("unreachable", "This node knows no address of the master."));
        return client.call(address, call, body, { timeoutMs, ...(signal ? { signal } : {}) });
      },
      this.#timings.heartbeatMs,
    );
    this.#others = setInterval(() => void this.#beatOthers(client), this.#timings.heartbeatMs);
    this.#others.unref();
    void this.#beat();
  }

  /** The master in charge, as this node last learned it. */
  #activeMaster(): KnownMaster | undefined {
    return this.#identity?.masters.find((master) => master.id !== this.#identity!.nodeId);
  }

  #activeAddress(): ReturnType<typeof parseAddress> {
    return parseAddress(this.#activeMaster()?.address ?? "");
  }

  /** A slave calls the masters that are not in charge too: the HA master learns from it whether the master still answers. */
  async #beatOthers(client: ChannelClient): Promise<void> {
    const body = () => ({ version: this.deps.config.version, time: nowIso(), reaches: this.#contact.reachable, epoch: this.#identity!.epoch, follows: this.#activeMaster()?.id ?? "", ms: Object.fromEntries(this.#ms) });
    const others = this.#identity!.masters.filter((master) => master.id !== this.#activeMaster()?.id);
    await Promise.all(
      others.map(async (other) => {
        try {
          const address = parseAddress(other.address);
          if (!address) return;
          const sent = performance.now();
          const answer = HeartbeatAnswer.parse(await client.call(address, "heartbeat", body(), { timeoutMs: this.#timings.callMs }));
          if (this.#client !== client) return;
          this.#ms.set(other.id, tookMs(sent));
          this.#misses.delete(other.id);
          // It took over: work for it from now on.
          if (answer.active && answer.epoch > this.#identity!.epoch) {
            this.#learn(answer);
            this.#contact = { ...this.#contact, reachable: false };
            logger.warn("Another master took over", { master: other.name });
            this.#later(0, () => void this.#beat());
          } else if (!this.#contact.reachable && !answer.active && answer.epoch === this.#identity!.epoch) {
            // The master does not answer where this node looks for it. The HA master may know a newer address (#179).
            this.#learn(answer);
          }
        } catch (error) {
          if (this.#client === client && !(error instanceof ChannelCallError && error.code === "not_active")) {
            this.#misses.add(other.id);
            this.#ms.delete(other.id);
          }
        }
      }),
    );
  }

  async #beat(): Promise<void> {
    const identity = this.#identity;
    const client = this.#client;
    if (this.#stopped || !identity || !client || identity.removed) return;
    const address = this.#activeAddress();
    let wait = this.#timings.heartbeatMs;
    const asked = this.#activeMaster()?.id ?? "";
    try {
      const { key, about } = ownAbout(this.deps.config.install);
      const sent = performance.now();
      if (!address) throw new ChannelCallError("unreachable", "This node knows no address of the master.");
      const answer = HeartbeatAnswer.safeParse(
        await client.call(address, "heartbeat", { version: this.deps.config.version, time: nowIso(), reaches: true, misses: [...this.#misses], epoch: identity.epoch, follows: asked, ms: Object.fromEntries(this.#ms), aboutKey: key, ...(this.#toldAbout === key ? {} : { about }) }, { timeoutMs: this.#timings.callMs }),
      );
      if (this.#client !== client) return;
      if (!answer.success) throw new ChannelCallError("untrusted", "The master answered in a way this version does not know. Run the same version on every node.");
      this.#ms.set(asked, tookMs(sent));
      this.#toldAbout = answer.data.aboutKey;
      const name = this.#activeMaster()?.name ?? "";
      // Of two masters, only the one in charge under the newest epoch is followed.
      if (answer.data.epoch < this.#identity!.epoch) throw new ChannelCallError("refused", `${name} answers, but another master took over from it.`, "not_active");
      if (!answer.data.active) {
        if (answer.data.epoch > this.#identity!.epoch) {
          this.#learn(answer.data);
          wait = 0;
        }
        throw new ChannelCallError("refused", `${name} answers, but it is not in charge now.`, "not_active");
      }
      if (!this.#contact.reachable) {
        logger.info("The master answers", { master: name });
        this.#worker?.again();
      }
      this.#heardAt = Date.now();
      this.#contact = { reachable: true, lastContactAt: nowIso(), error: "" };
      this.#learn(answer.data);
      if (daysLeft(identity.certificate) < RENEW_BELOW_DAYS) await this.#askForCertificate(client, address);
    } catch (error) {
      if (this.#client !== client) return;
      const problem = error instanceof ChannelCallError ? error.message : errorSummary(error);
      this.#ms.delete(asked);
      if (this.#contact.reachable || this.#contact.error !== problem) logger.warn("The master does not answer", { problem });
      this.#contact = { ...this.#contact, reachable: false, error: problem };
      if (error instanceof ChannelCallError && error.code === "removed") {
        this.#save({ ...this.#identity!, removed: true });
        this.#halt();
        logger.error("The master removed this node from the cluster. It takes no more work.");
        return;
      }
    }
    this.#later(wait, () => void this.#beat());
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
    this.#server?.renew(this.#identity!);
    logger.info("Renewed this node's cluster certificate");
  }

  // --- leaving ------------------------------------------------------------------

  /** Become standalone again. A slave tells the master; a master must be the last node. Returns what the administrator should still do. */
  leave(): Promise<{ note: string }> {
    return this.#change(async () => {
      const identity = this.#identity;
      if (!identity) httpFail("conflict", "This node is not in a cluster.");
      if (identity.role === "master") {
        const others = this.role === "master" ? this.store.nodes().filter((node) => node.id !== identity.nodeId) : [];
        if (this.role === "standby") return this.#leaveAsStandby(identity);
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
        const address = this.#activeAddress();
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
    if (this.role === "standby" && node.id === this.#activeMaster()?.id) return this.#contact.reachable ? "online" : "offline";
    const live = this.#live.get(node.id);
    if (!live || now - live.at - live.pausedMs > this.#timings.offlineMs) return "offline";
    if (live.away) return "away";
    return live.version === this.deps.config.version ? "online" : "version";
  }

  nodes(now = Date.now()): PublicNode[] {
    if (this.role !== "master" && !(this.role === "standby" && position(this.deps.db))) return [];
    const all = this.store.nodes();
    const inCharge = this.#inChargeId();
    const nameOf = (id: string) => all.find((node) => node.id === id)?.name;
    const stateOf = (id: string) => all.filter((node) => node.id === id).map((node) => this.#nodeState(node, now))[0];
    const polled = this.deps.networks
      .list()
      .filter((network) => network.kind === "devices")
      .map((network) => ({ id: network.id, name: network.name, nodes: this.#chosen(network, all).map((node) => node.id) }));
    return all.map((node) => {
      const self = node.id === this.#identity!.nodeId;
      const live = this.#live.get(node.id);
      // On the HA master, the master is the one node that is called, not heard.
      const called = this.role === "standby" && node.id === this.#activeMaster()?.id ? this.#contact.lastContactAt : null;
      const skew = live && Math.abs(live.skewSeconds) > SKEW_WARN_SECONDS ? live.skewSeconds : null;
      return {
        id: node.id,
        name: node.name,
        role: node.role,
        agent: node.kind === "agent",
        self,
        active: node.id === inCharge,
        // Only a master that this one reaches: about one that is down for everybody, there is nothing to open.
        misses: this.role === "master" ? (live?.misses ?? []).filter((id) => stateOf(id) !== "offline").map(nameOf).filter((name) => name !== undefined) : [],
        state: this.#nodeState(node, now),
        address: node.address,
        ip: self ? "" : (live?.ip ?? node.last_ip),
        version: self ? this.deps.config.version : (live?.version ?? node.version),
        lastSeenAt: self ? new Date(now).toISOString() : called ? called : live ? new Date(live.at).toISOString() : node.last_seen_at,
        joinedAt: node.joined_at,
        clockSkewSeconds: skew,
        jobs: self ? this.#hereJobs : this.#board.load(node.id),
        networks: polled.filter(({ nodes }) => nodes.includes(node.id)).map(({ id, name, nodes }) => ({ id, name, only: nodes.length === 1 })),
      };
    });
  }

  /** The connections between the nodes, as this master knows them (#315). */
  links(now = Date.now()): ClusterLink[] {
    if (this.role !== "master" && !(this.role === "standby" && position(this.deps.db))) return [];
    const own = this.#identity!.nodeId;
    const other = this.#otherMaster();
    const inCharge = this.role === "master" ? own : (this.#activeMaster()?.id ?? "");
    const otherUp = other !== undefined && this.#nodeState(other, now) !== "offline";
    const links: ClusterLink[] = [];
    if (other) {
      const standby = this.role === "master" ? other.id : own;
      const ms = this.role === "master" ? this.#live.get(other.id)?.ms[own] : this.#ms.get(other.id);
      links.push({ from: inCharge, to: standby, kind: "copy", state: otherUp && !this.#identity!.removed ? "up" : "down", ms: otherUp ? (ms ?? null) : null });
    }
    for (const slave of this.#slaves()) {
      const state = this.#nodeState(slave, now);
      const live = this.#live.get(slave.id);
      const heard = state !== "offline";
      // A slave that follows the other master after a takeover this one missed works for that one (#177).
      const worksFor = state === "away" && other ? other.id : inCharge;
      const here: ClusterLink = { from: slave.id, to: own, kind: worksFor === own ? "work" : "spare", state: heard ? "up" : "down", ms: heard ? (live?.ms[own] ?? null) : null };
      links.push(here);
      if (!other) continue;
      const ms = heard ? (live?.ms[other.id] ?? null) : null;
      // To the other master, only the slave itself can tell.
      const said = !heard ? "unknown" : state === "away" ? "up" : this.role === "standby" ? (live!.reaches ? "up" : "down") : live!.misses.includes(other.id) ? "down" : ms === null ? "unknown" : "up";
      links.push({ from: slave.id, to: other.id, kind: worksFor === other.id ? "work" : "spare", state: said, ms: said === "up" ? ms : null });
    }
    return links;
  }

  /** On a slave: the masters it knows. */
  #mastersHere(): ClusterStatus["masters"] {
    if (this.role !== "slave") return [];
    const active = this.#activeMaster()?.id;
    return this.#identity!.masters.map(({ id, name, address }) => {
      const removed = this.#identity!.removed;
      const up = !removed && (id === active ? this.#contact.reachable : this.#ms.has(id) && !this.#misses.has(id));
      const down = removed || (id === active ? this.#contact.error !== "" : this.#misses.has(id));
      return { id, name, address, active: id === active, state: up ? ("up" as const) : down ? ("down" as const) : ("unknown" as const), ms: up ? (this.#ms.get(id) ?? null) : null };
    });
  }

  /** Everything known about one node (#314). A slave knows only itself. */
  details(id: string): NodeDetails | null {
    const identity = this.#identity;
    if (!identity) return null;
    const now = Date.now();
    const self = id === identity.nodeId;
    if (this.role === "slave") {
      if (!self) return null;
      const facts = ownFacts(this.deps.config.install);
      const node: PublicNode = { id, name: identity.name, role: "slave", agent: this.deps.kind === "agent", self, active: false, misses: [], state: "online", address: "", ip: "", version: this.deps.config.version, lastSeenAt: new Date(now).toISOString(), joinedAt: "", clockSkewSeconds: null, jobs: this.#worker?.jobs ?? 0, networks: [] };
      const links = this.#mastersHere().map((master): ClusterLink => ({ from: id, to: master.id, kind: master.active ? "work" : "spare", state: master.state, ms: master.ms }));
      return { node, facts, runningSince: facts.startedAt, reads: null, links, problems: recentProblems(), history: [] };
    }
    const node = this.nodes(now).find((each) => each.id === id);
    const row = node ? this.store.node(id) : undefined;
    if (!node || !row) return null;
    const live = this.#live.get(id);
    const facts = self ? ownFacts(this.deps.config.install) : readFacts(row.facts);
    return {
      node,
      facts,
      runningSince: facts && node.state !== "offline" ? byOurClock(facts.startedAt, self ? 0 : (live?.skewSeconds ?? 0)) : null,
      reads: this.role === "master" && (node.role === "slave" || self) ? { done: this.#done.get(id) ?? 0, since: new Date(this.#leadingSince).toISOString() } : null,
      links: this.links(now).filter((link) => link.from === id || link.to === id),
      problems: self ? recentProblems() : (live?.problems ?? []),
      history: this.store.events(id),
    };
  }

  status(): ClusterStatus {
    const { config } = this.deps;
    const identity = this.#identity;
    const kept = identity ? undefined : this.store.cluster();
    const own = identity?.role === "master" ? identity.masters.find((each) => each.id === identity.nodeId) : undefined;
    const address = own ? parseAddress(own.address) : null;
    const follows = this.role === "slave" || this.role === "standby";
    const master = follows ? this.#activeMaster() : undefined;
    return {
      role: this.role,
      cluster: identity ? { name: identity.clusterName } : null,
      node: identity ? { id: identity.nodeId, name: identity.name } : null,
      listener: own ? { address: own.address, port: this.#server?.port ?? config.clusterPort, open: this.#server !== null, error: this.#serverError, localOnly: address !== null && onlyLocal(address) } : null,
      ha: this.#haStatus(),
      master: identity && follows ? { name: master?.name ?? "", address: master?.address ?? "", ...this.#contact, removed: identity.removed } : null,
      masters: this.#mastersHere(),
      joining: this.#joining,
      jobs: this.#worker?.jobs ?? 0,
      nodes: this.nodes(),
      links: this.links(),
      joinTokens: this.role === "master" ? this.store.joinTokens().map((row) => ({ id: row.id, role: row.role, createdBy: row.created_by, expiresAt: row.expires_at, replaces: row.replaces ? (this.store.node(row.replaces)?.name ?? "") : "" })) : [],
      restored: kept ? { name: kept.name, slaves: this.store.nodes().filter((node) => node.role === "slave").length } : null,
      defaults: { nodeName: config.nodeName, port: config.clusterPort, address: config.clusterAddress ?? "" },
    };
  }
}

/** Nothing in a copy that leaves its cluster may act on its own: the cluster goes on doing it. */
const QUIET = [
  "UPDATE networks SET schedule_enabled = 0, crypto_schedule_enabled = 0",
  "UPDATE consumers SET enabled = 0",
  "UPDATE webhooks SET enabled = 0",
  "UPDATE feeds SET enabled = 0",
  "UPDATE netbox_connections SET enabled = 0",
  "UPDATE scan_runs SET status = 'cancelled', error = 'This node left its cluster.' WHERE status IN ('queued', 'running')",
  "UPDATE crypto_scans SET status = 'cancelled', error = 'This node left its cluster.' WHERE status IN ('queued', 'running')",
];

const NO_COMPARISON: Comparison = { running: false, at: null, tables: 0, rows: 0, differ: [], problem: "" };

const tookMs = (since: number): number => Math.max(1, Math.round(performance.now() - since));

/** A time a node gave by its own clock, by this one's. A small difference is only the way there. */
function byOurClock(at: string, skewSeconds: number): string {
  const time = Date.parse(at);
  if (!Number.isFinite(time)) return nowIso();
  return new Date(time - (Math.abs(skewSeconds) > SKEW_WARN_SECONDS ? skewSeconds * 1000 : 0)).toISOString();
}

function portProblem(error: unknown, port: number): string {
  const code = (error as { code?: unknown })?.code;
  if (code === "EADDRINUSE") return `another program already uses port ${port}. Set NERDPOLL_CLUSTER_PORT to a free one.`;
  if (code === "EACCES") return `this account may not open port ${port}. Set NERDPOLL_CLUSTER_PORT to one above 1023.`;
  if (code === "EADDRNOTAVAIL") return "this host does not have the address in NERDPOLL_CLUSTER_HOST.";
  return errorSummary(error);
}
