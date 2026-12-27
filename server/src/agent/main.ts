/**
 * The polling agent (#205): a slave without the rest of NerdPoll, for a network
 * device or any other place that runs containers. It joins the master with a
 * join token, reads what the master asks, and answers over the cluster's
 * mutual-TLS channel, with the same code as every slave.
 *
 * It opens no port, has no web interface, no users, and no inventory. Its data
 * folder holds only its place in the cluster: node.json, the key that protects
 * it, and status.json, which says how it stands.
 *
 * package.ts makes the file that is installed: this module and what it
 * imports, and nothing else of NerdPoll. Keep the imports here few.
 */
import { chmodSync, chownSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { AuditLog } from "../audit.js";
import { readJoinToken } from "../cluster/joinToken.js";
import { ClusterService, type ClusterDeps, type ClusterStatus, type ClusterTimings } from "../cluster/service.js";
import { loadConfig, REPO_ROOT, type AppConfig } from "../config.js";
import { netCryptoProbe } from "../crypto/probe.js";
import { Database } from "../db/database.js";
import { grpcGnmiFactory } from "../discovery/gnmi.js";
import { HostPoller, type PollerDeps } from "../discovery/poller.js";
import { systemResolver } from "../discovery/resolve.js";
import { netSnmpFactory } from "../discovery/snmp.js";
import { ssh2Runner } from "../discovery/ssh.js";
import { netTcpProbe } from "../discovery/tcp.js";
import { errorSummary } from "../http.js";
import { logger } from "../logger.js";
import { assertSupportedNode } from "../runtime.js";
import { loadMasterKey, SecretBox } from "../security/secretBox.js";

export const STATUS_FILE = "status.json";
const STATUS_EVERY_MS = 2_000;
/** The account the agent reads devices as, when the container starts it as root. */
const AGENT_UID = 1001;
/** A run option of IOS XE holds 235 characters, so a long join token comes in parts: NERDPOLL_JOIN_1, NERDPOLL_JOIN_2, … */
const MAX_PARTS = 9;

/** The join token from the environment, whole or in parts. */
export function joinTokenFrom(env: NodeJS.ProcessEnv): string | undefined {
  const whole = env.NERDPOLL_JOIN?.trim();
  if (whole) return whole;
  let text = "";
  for (let part = 1; part <= MAX_PARTS; part += 1) {
    const piece = env[`NERDPOLL_JOIN_${part}`]?.trim();
    if (!piece) break;
    text += piece;
  }
  return text || undefined;
}

/** What the agent says about itself, one line each, for its log, status.json, and the `status` command. */
export function statusLines(status: ClusterStatus, version: string): string[] {
  const lines = [`NerdPoll polling agent ${version}`];
  if (status.role === "slave" && status.master) {
    const { master } = status;
    lines.push(`Node: ${status.node?.name ?? ""}, a slave in ${status.cluster?.name ?? ""}`, `Master: ${master.name} at ${master.address}`);
    if (master.removed) lines.push("State: removed from the cluster on the master. Install it again with a new join token.");
    else lines.push(master.reachable ? "State: connected" : `State: not connected. ${master.error || "The master has not answered yet."}`);
  } else if (status.joining) {
    lines.push(`State: joining the master at ${status.joining.addresses.join(", ")}`);
    if (status.joining.error) lines.push(`Problem: ${status.joining.error}`);
  } else lines.push("State: in no cluster. Give it a join token from the master's Cluster page in NERDPOLL_JOIN.");
  return lines;
}

/** An agent is never a master: what only a master uses is not there. */
function masterOnly<T extends object>(): T {
  return new Proxy({} as T, {
    get: () => {
      throw new Error("A polling agent holds no inventory.");
    },
  });
}

export type RunningAgent = { cluster: ClusterService; stop: () => Promise<void> };

export async function startAgent(config: AppConfig, seams: Partial<PollerDeps> & { timings?: ClusterTimings; statusEveryMs?: number } = {}): Promise<RunningAgent> {
  const token = config.joinToken ? readJoinToken(config.joinToken) : null;
  if (token?.role === "master") throw new Error("The join token is for the HA master, which holds a copy of everything. A polling agent can only be a slave: make a token for a slave.");
  const box = new SecretBox(loadMasterKey(config.dataDir, config.secretKey));
  // The cluster code keeps its tables in a database. The agent's is in memory, and stays empty.
  const db = new Database(":memory:");
  const poller = new HostPoller({
    snmpFactory: seams.snmpFactory ?? netSnmpFactory,
    sshRunner: seams.sshRunner ?? ssh2Runner,
    resolver: seams.resolver ?? systemResolver,
    tcpProbe: seams.tcpProbe ?? netTcpProbe,
    gnmiFactory: seams.gnmiFactory ?? grpcGnmiFactory,
    cryptoProbe: seams.cryptoProbe ?? netCryptoProbe,
  });
  const cluster = new ClusterService({
    config,
    db,
    box,
    audit: new AuditLog(db),
    kind: "agent",
    busy: () => false,
    networks: masterOnly<ClusterDeps["networks"]>(),
    devices: masterOnly<ClusterDeps["devices"]>(),
    here: { id: "", name: "", available: () => true, run: (job, stop) => poller.run(job, stop) },
    onNodesChanged: () => undefined,
    onActive: () => undefined,
    onPassive: async () => undefined,
    onEvent: () => undefined,
    onCopied: () => undefined,
    ...(seams.timings ? { timings: seams.timings } : {}),
  });

  // Written only when it changes: the disk is a switch's.
  let written = "";
  const tell = () => {
    const lines = statusLines(cluster.status(), config.version);
    const text = lines.join("\n");
    if (text === written) return;
    written = text;
    try {
      const file = join(config.dataDir, STATUS_FILE);
      writeFileSync(`${file}.tmp`, `${JSON.stringify({ at: new Date().toISOString(), lines }, null, 2)}\n`, { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch (error) {
      logger.warn("The status could not be written", { problem: errorSummary(error) });
    }
  };
  await cluster.start();
  tell();
  if (cluster.role === "standalone" && !token) logger.error("This agent is in no cluster and has no join token. Set NERDPOLL_JOIN to one from the master's Cluster page.");
  // Not unref'd: this timer keeps the process alive while there is no connection.
  const timer = setInterval(tell, seams.statusEveryMs ?? STATUS_EVERY_MS);
  return {
    cluster,
    stop: async () => {
      clearInterval(timer);
      await cluster.stop();
      db.close();
    },
  };
}

/** `main.js status`: what the running agent last wrote. */
function printStatus(dataDir: string): number {
  try {
    const { at, lines } = JSON.parse(readFileSync(join(dataDir, STATUS_FILE), "utf8")) as { at: string; lines: string[] };
    process.stdout.write(`${lines.join("\n")}\nSince: ${at}\n`);
    return 0;
  } catch {
    process.stderr.write("The agent has written no status yet.\n");
    return 1;
  }
}

/**
 * A network device starts the container as root, because the data folder it
 * mounts belongs to root. The agent takes the folder over, then gives up root
 * before it opens a connection or reads the join token.
 */
function leaveRoot(dataDir: string): void {
  if (process.getuid?.() !== 0) return;
  try {
    chownSync(dataDir, AGENT_UID, AGENT_UID);
    for (const name of readdirSync(dataDir, { withFileTypes: true })) if (name.isFile()) chownSync(join(dataDir, name.name), AGENT_UID, AGENT_UID);
    process.setgroups!([]);
    process.setgid!(AGENT_UID);
    process.setuid!(AGENT_UID);
  } catch (error) {
    logger.warn("This device does not let the agent leave the root account of its container, so it goes on as root.", { problem: errorSummary(error) });
  }
}

function versionHere(): string {
  try {
    return (JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as { version?: string }).version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

async function main(): Promise<void> {
  assertSupportedNode();
  const config = loadConfig({ ...process.env, NERDPOLL_JOIN: joinTokenFrom(process.env) }, versionHere());
  if (process.argv[2] === "status") process.exit(printStatus(config.dataDir));
  try {
    mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  } catch {
    throw new Error("The data folder could not be made. Mount one at /data.");
  }
  leaveRoot(config.dataDir);
  try {
    chmodSync(config.dataDir, 0o700);
  } catch {
    // A mounted folder may keep its own mode. The files inside are still 0600.
  }
  const agent = await startAgent(config);
  logger.info("The polling agent is running", { version: config.version, node: config.nodeName });
  const stop = (signal: string) => {
    logger.info("Shutting down", { signal });
    setTimeout(() => process.exit(1), 10_000).unref();
    void agent.stop().finally(() => process.exit(0));
  };
  process.once("SIGTERM", () => stop("SIGTERM"));
  process.once("SIGINT", () => stop("SIGINT"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    logger.error("The polling agent could not start", { error: errorSummary(error) });
    process.exit(1);
  });
}
