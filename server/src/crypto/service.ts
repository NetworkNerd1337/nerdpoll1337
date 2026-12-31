import type { Database } from "../db/database.js";
import { NodeLostError, type WorkNode } from "../cluster/work.js";
import type { AnswerTo, Job } from "../discovery/poller.js";
import { NODE_WAIT_MS, type Pollers } from "../discovery/service.js";
import { AddressSet, expandTargets, isHostName, MAX_HOSTS_PER_NETWORK, parseTargets } from "../discovery/targets.js";
import { canonicalIp } from "../discovery/ip.js";
import { errorSummary } from "../http.js";
import { logger } from "../logger.js";
import type { NetworkRow, NetworkStore } from "../networks/store.js";
import type { SettingsStore } from "../settings/store.js";
import { CHECKPOINT_INTERVAL_MS, fingerprint, LowWater, readStored, type CryptoCheckpoint } from "../scans/resume.js";
import { eachLimited } from "./limiter.js";
import { quicVersionText } from "./quic.js";
import { CRYPTO_PORTS, portsFor, portCount, UDP_PORTS, type CryptoPort, type PortTier, type UdpPort } from "./ports.js";
import { cryptoFound, type CryptoAnswer, type CryptoEntry, type CryptoFound } from "./reader.js";
import { isKexMarker, isPostQuantumKex, legacySshAlgorithms, softwareOf, type SshFound } from "./ssh.js";
import type { CryptoScanRow, CryptoScanTrigger, CryptoScope, CryptoStore, Transport } from "./store.js";
import { STARTTLS_LABELS } from "./starttls.js";
import { certificateNames, describeCertificate, versionText, type CertificateFacts, type TlsInventory } from "./tls.js";

const DEFAULT_PORT_COUNT = CRYPTO_PORTS.length;

/** The most changes a crypto scan lists one by one; past it, they are counted only. */
const MAX_CHANGES = 500;

/**
 * The most addresses one crypto scan takes: each is tried on every port of its network's tier. The same as
 * discovery's (#108): the pacer, not this limit, sets the load, and the estimate says how long it takes.
 */
export const MAX_CRYPTO_HOSTS = MAX_HOSTS_PER_NETWORK;
const PROGRESS_INTERVAL_MS = 1000;
const NO_NODE = "No node polls this network: the one that did was removed. Choose another on the network's form.";

export class CryptoScanError extends Error {}

/**
 * How many addresses a crypto scan of every target address would cover, before the network is saved (#92):
 * the targets less the exclusions, each name once (it is resolved when the scan runs). It stops counting
 * past MAX_CRYPTO_HOSTS.
 */
export function countCryptoAddresses(targets: string, exclusions: string): { addresses: number; errors: string[] } {
  const parsed = parseTargets(targets);
  if (parsed.errors.length > 0) return { addresses: 0, errors: parsed.errors };
  let addresses = 0;
  for (const address of expandTargets(parsed.specs, AddressSet.fromText(exclusions))) {
    if (address) addresses += 1;
    if (addresses > MAX_CRYPTO_HOSTS) break;
  }
  return { addresses, errors: [] };
}

export type CryptoTarget = {
  address: string;
  servername?: string;
  /** The node that last read the device there: it reaches it, so it is asked first. */
  node?: string;
};

/** The ports to plan with: the network's own tier unless a choice not yet saved is counted. */
export type PortChoice = { tier: PortTier; custom: string; udp?: boolean };

export type CryptoDeps = {
  db: Database;
  store: CryptoStore;
  networks: NetworkStore;
  settings: SettingsStore;
  /** The nodes that poll a network (#164): they read its crypto too, sharing its rate. */
  pollers: (network: NetworkRow) => Pollers;
  /** How long a crypto scan waits when none of its nodes is online. */
  nodeWaitMs?: number;
  /** A running crypto scan was told to stop: take back the jobs it gave to other nodes. */
  onStopped?: () => void;
  onFinished?: (scan: CryptoScanRow) => void;
};

/** A crypto scan in progress: `byUser` when a user cancelled it, `stopping` when NerdPoll is stopping, so it halts at a checkpoint (#110). */
type ActiveCryptoScan = { scanId: number; cancelled: boolean; readonly stopped: boolean; byUser: boolean; stopping: boolean; promise: Promise<void> };

export function versionLabel(version: string): string {
  return versionText(version);
}

const STOPPING = "NerdPoll is stopping: this crypto scan stops here, and resumes where it left off when NerdPoll starts again.";

/**
 * Crypto scans (#88). A crypto scan is separate from discovery: an
 * administrator starts it, for one network whose crypto scans an
 * administrator has allowed, and it reads only addresses of that network.
 * One runs at a time; others wait in order. It is visible on the network by
 * design: plain TCP connects and ordinary TLS handshakes, at a fixed rate.
 */
export class CryptoScanService {
  readonly #queue: number[] = [];
  #active: ActiveCryptoScan | null = null;
  #stopped = false;
  #why = STOPPING;
  /** Wakes the scan's addresses that wait for a node. */
  readonly #waiting = new Set<() => void>();

  constructor(private readonly deps: CryptoDeps) {}

  /** A node came online, went offline, or was removed: a scan that waits for one looks again. */
  nodesChanged(): void {
    for (const wake of this.#waiting) wake();
  }

  /** The devices NerdPoll found in the network, with the name to send as SNI. */
  private deviceTargets(network: NetworkRow, exclusions: AddressSet): CryptoTarget[] {
    return this.deps.db
      .all<{ management_ip: string; sys_name: string; hostname: string; polled_node: string }>(
        "SELECT management_ip, sys_name, hostname, polled_node FROM devices WHERE network_id = ? AND polled_via IN ('snmp', 'ssh', 'gnmi') AND management_ip <> '' ORDER BY management_ip",
        [network.id],
      )
      .filter((device) => !exclusions.has(device.management_ip))
      .map((device) => {
        const name = [device.sys_name, device.hostname].find((text) => text.includes(".") && isHostName(text));
        return { address: canonicalIp(device.management_ip), servername: name?.replace(/\.$/, ""), node: device.polled_node };
      });
  }

  /** Check a scan can start, and count what it would scan. Names in the targets count once each; they are resolved when it runs. */
  plan(network: NetworkRow, scope: CryptoScope, choice?: PortChoice): { addresses: number; devices: number; ports: number; udpPorts: number; nodes: string[] } {
    if (network.kind !== "devices") throw new CryptoScanError("A crypto scan reads the TLS that addresses offer. Only a network of devices has addresses NerdPoll scans.");
    if (network.crypto_allowed !== 1) {
      throw new CryptoScanError("Crypto scans of this network are not allowed. An administrator turns on Allow crypto scans in the network's settings first.");
    }
    const { chosen, clustered } = this.deps.pollers(network);
    if (clustered && chosen.length === 0) throw new CryptoScanError(NO_NODE);
    const exclusions = AddressSet.fromText(network.exclusions);
    const devices = this.deviceTargets(network, exclusions);
    let addresses = devices.length;
    if (scope === "all") {
      const parsed = parseTargets(network.targets);
      if (parsed.errors.length > 0) throw new CryptoScanError(parsed.errors.join(" "));
      const known = new Set(devices.map((device) => device.address));
      for (const address of expandTargets(parsed.specs, exclusions)) {
        if (!known.has(address)) addresses += 1;
        if (addresses > MAX_CRYPTO_HOSTS) break;
      }
    }
    if (addresses === 0) {
      throw new CryptoScanError(scope === "devices" ? "The network has no discovered devices yet. Run a discovery scan first, or scan every target address." : "The network has no addresses to scan.");
    }
    if (addresses > MAX_CRYPTO_HOSTS) {
      throw new CryptoScanError(
        `That is more than ${MAX_CRYPTO_HOSTS.toLocaleString("en-US")} addresses, the most one crypto scan takes. Scan the discovered devices only, or split the network's targets.`,
      );
    }
    const ports = choice ? portCount(choice.tier, choice.custom) : portCount(network.crypto_port_tier, network.crypto_custom_ports);
    const udp = choice?.udp ?? network.crypto_udp === 1;
    return { addresses, devices: devices.length, ports, udpPorts: udp ? UDP_PORTS.length : 0, nodes: chosen };
  }

  /** Queue a crypto scan of the network, on its own port tier; or return the one already queued or running, so two never overlap. */
  request(network: NetworkRow, scope: CryptoScope, requestedBy: string, trigger: CryptoScanTrigger = "manual"): { scan: CryptoScanRow; alreadyRunning: boolean } {
    const existing = this.deps.store.activeScan(network.id);
    if (existing) return { scan: existing, alreadyRunning: true };
    this.plan(network, scope);
    const scan = this.deps.store.createScan(network.id, scope, requestedBy, trigger, network.crypto_port_tier);
    this.#queue.push(scan.id);
    this.pump();
    return { scan, alreadyRunning: false };
  }

  /**
   * The scheduler's crypto scan (#92). When it cannot start (no devices yet, too many addresses), a failed scan
   * says why on the Crypto scans tab, so a schedule that does nothing is seen.
   */
  requestScheduled(network: NetworkRow): { scan: CryptoScanRow; alreadyRunning: boolean } {
    try {
      return this.request(network, network.crypto_schedule_scope, "scheduler", "schedule");
    } catch (error) {
      if (!(error instanceof CryptoScanError)) throw error;
      const scan = this.deps.store.createScan(network.id, network.crypto_schedule_scope, "scheduler", "schedule", network.crypto_port_tier);
      this.deps.store.finishScan(scan.id, "failed", error.message);
      return { scan: this.deps.store.scan(scan.id)!, alreadyRunning: false };
    }
  }

  cancel(scanId: number): boolean {
    if (this.#active?.scanId === scanId) {
      this.#active.cancelled = true;
      this.#active.byUser = true;
      this.deps.onStopped?.();
      this.nodesChanged();
      return true;
    }
    const index = this.#queue.indexOf(scanId);
    if (index >= 0) {
      this.#queue.splice(index, 1);
      this.deps.store.finishScan(scanId, "cancelled", "Cancelled before it started.");
      return true;
    }
    return false;
  }

  /** Cancel the scans of a network about to be deleted. */
  cancelNetwork(networkId: number): void {
    const active = this.deps.store.activeScan(networkId);
    if (active) this.cancel(active.id);
  }

  async idle(): Promise<void> {
    while (this.#active || this.#queue.length > 0) {
      if (this.#active) await this.#active.promise;
      else this.pump();
    }
  }

  /** Stop for shutdown (#110): a queued crypto scan stays queued, and a running one halts at a checkpoint; both go on when NerdPoll starts again. */
  /** Halt the crypto scan where it is, for another master to go on with (#165). */
  async halt(): Promise<void> {
    this.#why = "The master role moves to another node: this crypto scan stops here, and resumes where it left off there.";
    await this.stop();
    this.#why = STOPPING;
    this.#stopped = false;
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#queue.splice(0);
    if (this.#active) {
      this.#active.stopping = true;
      this.#active.cancelled = true;
      this.deps.onStopped?.();
      this.nodesChanged();
      await this.#active.promise;
    }
  }

  /** On start: run the crypto scans a stopped NerdPoll left queued, and resume the one it left running (#110). Returns how many. */
  resumeInterrupted(): number {
    const scans = this.deps.store.interruptedScans();
    for (const scan of scans) {
      if (!this.#queue.includes(scan.id) && this.#active?.scanId !== scan.id) this.#queue.push(scan.id);
    }
    this.pump();
    return scans.length;
  }

  private pump(): void {
    if (this.#stopped || this.#active || this.#queue.length === 0) return;
    const scanId = this.#queue.shift()!;
    const active: ActiveCryptoScan = {
      scanId,
      cancelled: false,
      get stopped() {
        return this.cancelled;
      },
      byUser: false, stopping: false,
      promise: Promise.resolve(),
    };
    this.#active = active;
    active.promise = this.execute(active)
      .catch((error) => logger.error("Crypto scan crashed", { scanId, error: errorSummary(error) }))
      .finally(() => {
        this.#active = null;
        const finished = this.deps.store.scan(scanId);
        // A crypto scan halted for shutdown is still running: it resumes on the next start (#110).
        if (finished && finished.status !== "queued" && finished.status !== "running") {
          this.deps.store.pruneScans(finished.network_id, this.deps.settings.get().scanHistoryPerNetwork);
          try {
            this.deps.onFinished?.(finished);
          } catch (error) {
            logger.warn("After-crypto-scan hook failed", { scanId, error: errorSummary(error) });
          }
        }
        this.pump();
      });
  }

  /** Every address to scan: the devices first, then the targets, each once; names resolved, each address with the name as SNI. */
  private async targets(network: NetworkRow, scope: CryptoScope, log: (line: string) => void, resolve: (name: string) => Promise<string[]>, unresolved: Set<string>): Promise<CryptoTarget[]> {
    const exclusions = AddressSet.fromText(network.exclusions);
    const list = this.deviceTargets(network, exclusions);
    const seen = new Set(list.map((target) => target.address));
    if (scope === "all") {
      for (const item of expandTargets(parseTargets(network.targets).specs, exclusions)) {
        if (isHostName(item) && !/^[\d.]+$/.test(item) && !item.includes(":")) {
          const addresses = await resolve(item);
          if (addresses.length === 0) {
            unresolved.add(serverName(item));
            log(`${item}: not found in DNS.`);
          }
          for (const address of addresses.map(canonicalIp)) {
            if (seen.has(address) || exclusions.has(address)) continue;
            seen.add(address);
            list.push({ address, servername: item.replace(/\.$/, "") });
          }
        } else if (!seen.has(item)) {
          seen.add(item);
          list.push({ address: item });
        }
        if (list.length >= MAX_CRYPTO_HOSTS) break;
      }
    }
    return list.slice(0, MAX_CRYPTO_HOSTS);
  }

  /**
   * What one UDP port of one address said (#93). An answer is recorded; silence is logged as silence, since UDP
   * cannot tell an open port from a filtered one, and an ICMP port unreachable as closed. Neither is recorded as
   * an endpoint.
   */
  private recordUdp(entry: UdpPort, target: CryptoTarget, result: Exclude<CryptoFound, { kind: "tcp" }>, networkId: number, scanId: number, run: UdpRun): void {
    const { store } = this.deps;
    const { port, service } = entry;
    const place = placeOf(target, port);
    if (result.status === "silent") run.counts.udpSilent += 1;
    if (result.status === "silent" || result.status === "refused") {
      run.log(`${place} UDP ${service}: ${result.note}.`);
      return;
    }
    if (result.kind === "ike") {
      if (run.cancelled() && !result.found) return;
      const before = store.endpointLeaf(networkId, target.address, port, "udp");
      run.counts.openPorts += 1;
      if (result.found) run.counts.ikeEndpoints += 1;
      store.recordEndpoint({
        ...emptyEndpoint(networkId, scanId, target, port, service),
        transport: "udp",
        note: result.note,
        handshakes: result.messages,
        incomplete: result.found?.incomplete ?? false,
        ike: result.found ?? undefined,
      });
      const what = result.found ? `IKE (${result.found.versions.join(", ")})` : "open, not IKE";
      if (!before) run.change("new", target.address, port, service, what, "udp");
      run.log(`${place} UDP ${service}: ${result.found ? result.note : `open, ${result.note.charAt(0).toLowerCase()}${result.note.slice(1)}`}.`);
      return;
    }
    if (run.cancelled() && !result.found?.tls) return;
    const found = result.found;
    const chain = (found?.chain ?? []).map((der) => describeCertificate(der)).filter((facts): facts is CertificateFacts => facts !== null);
    const before = store.endpointLeaf(networkId, target.address, port, "udp");
    run.counts.openPorts += 1;
    const protocol = result.kind === "quic" ? "QUIC" : "DTLS";
    // A port that speaks a version of QUIC NerdPoll does not is a QUIC endpoint all the same.
    if (protocol === "QUIC" && found) run.counts.quicEndpoints += 1;
    else if (found?.tls) run.counts.dtlsEndpoints += 1;
    store.recordEndpoint({
      ...emptyEndpoint(networkId, scanId, target, port, service),
      transport: "udp",
      tls: found?.tls ?? false,
      note: found?.note || result.note,
      versions: found?.versions ?? [],
      suites: found?.suites ?? [],
      groups: found?.groups ?? [],
      alpn: found?.alpn ?? [],
      quic: found?.quic,
      negotiated: found?.negotiated ?? null,
      trusted: found?.trusted ?? false,
      trustError: found?.trustError ?? "",
      nameMatches: chain[0] ? certificateNames(chain[0].der, target.servername, target.address) : false,
      handshakes: result.messages,
      incomplete: found?.incomplete ?? false,
      chain,
    });
    const kindNow = found?.tls || found?.quic ? protocol : `open, not ${protocol}`;
    if (!before) run.change("new", target.address, port, service, chain[0] ? `${kindNow}, certificate ${certificateLabel(chain[0].subjectCn, chain[0].notAfter)}` : kindNow, "udp");
    else if ((before.fingerprint ?? "") !== (chain[0]?.fingerprint ?? "") && (before.fingerprint || chain[0])) {
      const was = before.fingerprint ? certificateLabel(before.subjectCn, before.notAfter) : "no certificate";
      const now = chain[0] ? certificateLabel(chain[0].subjectCn, chain[0].notAfter) : "no certificate";
      run.change("certificate", target.address, port, service, `${was} → ${now}`, "udp");
    }
    run.log(found ? describeEndpoint(target, port, `UDP ${service}`, found, chain[0], protocol) : `${place} UDP ${service}: open, ${result.note.charAt(0).toLowerCase()}${result.note.slice(1)}.`);
  }

  private async execute(active: ActiveCryptoScan): Promise<void> {
    const { store } = this.deps;
    const scan = store.scan(active.scanId);
    if (!scan) return;
    const network = this.deps.networks.byId(scan.network_id);
    const pending: string[] = [];
    const log = (line: string) => pending.push(line);
    const flush = () => store.appendLog(scan.id, pending.splice(0));
    if (!network) {
      store.finishScan(scan.id, "failed", "The network was deleted.");
      return;
    }
    try {
      this.plan(network, scan.scope);
    } catch (error) {
      store.finishScan(scan.id, "failed", error instanceof CryptoScanError ? error.message : errorSummary(error));
      return;
    }
    const settings = this.deps.settings.get();
    // The network's tier as it is when the scan starts; the scan row keeps which it was.
    const ports: CryptoPort[] = portsFor(network.crypto_port_tier, network.crypto_custom_ports);
    const tried = network.crypto_port_tier === "all" ? null : ports.map((entry) => entry.port);
    // UDP (#93), when the network asks for it: IKE and DTLS, after the TCP ports of each address.
    const udpPorts: UdpPort[] = network.crypto_udp === 1 ? [...UDP_PORTS] : [];
    const work: CryptoEntry[] = [
      ...ports.map((entry) => ({ ...entry, transport: "tcp" as const })),
      ...udpPorts.map((entry) => ({ ...entry, transport: "udp" as const })),
    ];
    // What changed since the scan before: only when an earlier scan of the network completed, so a first scan lists nothing as new.
    const compared = store.hasEarlierScan(network.id, scan.id);
    const changes = { endpointsNew: 0, endpointsGone: 0, certificatesChanged: 0, listed: 0 };
    const change = (kind: "new" | "gone" | "certificate", address: string, port: number, service: string, detail: string, transport: Transport = "tcp") => {
      if (!compared) return;
      if (kind === "new") changes.endpointsNew += 1;
      else if (kind === "gone") changes.endpointsGone += 1;
      else changes.certificatesChanged += 1;
      if (changes.listed < MAX_CHANGES) {
        changes.listed += 1;
        store.addChange(scan.id, { kind, address, port, service, detail, transport });
      }
    };
    const timeoutMs = settings.cryptoTimeoutMs;
    const perHost = settings.cryptoPerHost;
    const hostsAtOnce = Math.max(1, Math.floor(settings.cryptoMaxInFlight / perHost));
    const counts = { hostsDone: 0, openPorts: 0, tlsEndpoints: 0, sshEndpoints: 0, starttlsEndpoints: 0, ikeEndpoints: 0, dtlsEndpoints: 0, quicEndpoints: 0, datagrams: 0, udpSilent: 0 };
    let lastProgress = 0;
    const progress = (force = false) => {
      const now = Date.now();
      if (!force && now - lastProgress < PROGRESS_INTERVAL_MS) return;
      lastProgress = now;
      store.progress(scan.id, { ...counts, connections, certificates: store.certificateCount(scan.id) });
      store.changeCounts(scan.id, compared, changes);
      flush();
      checkpoint();
    };

    // A crypto scan still marked running was halted when NerdPoll stopped: it resumes (#110).
    const resuming = scan.status === "running";
    let connections = 0;
    let water = new LowWater(0);
    let lastCheckpoint = Date.now();
    let targetsPrint = "";
    const checkpoint = (force = false) => {
      const now = Date.now();
      if (!targetsPrint || (!force && now - lastCheckpoint < CHECKPOINT_INTERVAL_MS)) return;
      lastCheckpoint = now;
      const data: CryptoCheckpoint = { v: 1, fingerprint: targetsPrint, done: water.done, counts: { ...counts }, changes: { ...changes }, connections };
      store.saveCheckpoint(scan.id, JSON.stringify(data));
    };

    // The nodes that poll the network read its crypto (#164). The limits are totals for the scan: at most hostsAtOnce
    // addresses are read at a time on all nodes together, and each node gets its share of the rate.
    const reading = new Map<string, number>();
    let clustered = false;
    let online = new Set<string>();
    let aloneSince = 0;
    let warned = false;
    const nodesNow = () => {
      const nodes = this.deps.pollers(this.deps.networks.byId(network.id) ?? network);
      clustered = nodes.clustered;
      if (clustered) {
        const names = new Set(nodes.online.map((node) => node.name));
        for (const name of online) if (!names.has(name)) log(`${name} went offline. Its addresses go to ${names.size > 0 ? "the other nodes" : "the next node that comes online"}.`);
        for (const name of names) if (!online.has(name)) log(`${name} reads this network.`);
        online = names;
      }
      return nodes;
    };
    /** The node for the next address: the one that last read the device there, else the one with the fewest. Null when the scan stops first. */
    const nodeFor = async (preferred: string | undefined): Promise<WorkNode | null> => {
      while (!active.cancelled) {
        const nodes = nodesNow();
        const load = (node: WorkNode) => reading.get(node.id) ?? 0;
        const found = nodes.online.find((node) => preferred && node.name === preferred) ?? nodes.online.reduce<WorkNode | null>((least, node) => (least && load(least) <= load(node) ? least : node), null);
        if (found) {
          aloneSince = 0;
          warned = false;
          reading.set(found.id, load(found) + 1);
          return found;
        }
        if (nodes.chosen.length === 0) throw new CryptoScanError(NO_NODE);
        aloneSince ||= Date.now();
        if (!warned) {
          warned = true;
          log(`Waiting for ${nodes.chosen.join(" or ")} to come online.`);
          progress(true);
        }
        const left = aloneSince + (this.deps.nodeWaitMs ?? NODE_WAIT_MS) - Date.now();
        if (left <= 0) throw new CryptoScanError(`None of the nodes that poll this network is online (${nodes.chosen.join(", ")}). What was found before is kept.`);
        await new Promise<void>((resolve) => {
          const wake = () => {
            clearTimeout(timer);
            this.#waiting.delete(wake);
            resolve();
          };
          const timer = setTimeout(wake, left);
          this.#waiting.add(wake);
        });
      }
      return null;
    };
    /** Where an address is read: its node counts it from the moment it is chosen, so the next address goes to a less busy one. */
    type Place = { node: WorkNode | null; choosing: Promise<WorkNode | null> | null };
    const settle = (at: Place, preferred: string | undefined): Promise<WorkNode | null> => {
      if (at.node) return Promise.resolve(at.node);
      // The ports of an address read at the same time wait for one choice.
      at.choosing ??= nodeFor(preferred).then((node) => {
        at.node = node;
        return node;
      }).finally(() => (at.choosing = null));
      return at.choosing;
    };
    const release = (at: Place) => {
      if (at.node) reading.set(at.node.id, reading.get(at.node.id)! - 1);
      at.node = null;
    };
    /** Run a job on a node, and on another when that one is lost. Null when the scan stops first. */
    const onNode = async <J extends Job>(at: Place, preferred: string | undefined, job: () => J): Promise<AnswerTo<J> | null> => {
      while (!active.cancelled) {
        const node = await settle(at, preferred);
        if (!node) return null;
        try {
          return await node.run(job(), active);
        } catch (error) {
          if (!(error instanceof NodeLostError)) throw error;
          if (at.node === node) release(at);
        }
      }
      return null;
    };
    const share = () => settings.cryptoConnectionsPerSecond / Math.max(1, Math.min(online.size, hostsAtOnce));

    try {
      nodesNow();
      if (resuming) {
        const times = store.markResumed(scan.id);
        log(`NerdPoll stopped while this crypto scan ran, and started again: the scan resumes${times > 1 ? ` (resume ${times})` : ""}.`);
      }
      /** The names in the targets this scan has no address for. */
      const unresolved = new Set<string>();
      const targets = await this.targets(network, scan.scope, log, async (name) => {
        const at: Place = { node: null, choosing: null };
        const answer = await onNode(at, undefined, () => ({ kind: "resolve" as const, name }));
        release(at);
        return answer?.addresses ?? [];
      }, unresolved);
      // Stopped while names were looked up: the list is not whole, so it says nothing about how far the scan was.
      if (active.stopping && !active.byUser) {
        flush();
        return;
      }
      targetsPrint = fingerprint([targets.map((target) => [target.address, target.servername ?? ""]), work.map((entry) => `${entry.transport}/${entry.port}`)]);
      const saved = resuming ? readStored<CryptoCheckpoint>(scan.checkpoint, 1) : null;
      if (saved && saved.fingerprint === targetsPrint && saved.done <= targets.length) {
        Object.assign(counts, saved.counts);
        Object.assign(changes, saved.changes);
        connections = saved.connections;
        counts.hostsDone = saved.done;
        water = new LowWater(saved.done);
        const next = targets[saved.done];
        log(
          `${saved.done} address${saved.done === 1 ? "" : "es"} of ${targets.length} ${saved.done === 1 ? "was" : "were"} done before the restart; ${next ? `carrying on from ${next.address}` : "every address is done"}.`,
        );
      } else {
        if (resuming) {
          log(
            saved
              ? "The addresses or ports to scan changed while NerdPoll was stopped, so the crypto scan starts again from the first address."
              : "The crypto scan had saved no checkpoint yet, so it starts again from the first address.",
          );
          // What it had listed as changed is counted again from the start.
          store.clearChanges(scan.id);
        }
        store.startScan(scan.id, targets.length, ports.length, udpPorts.length);
      }
      log(
        `${scan.trigger === "schedule" ? "Scheduled crypto scan" : "Crypto scan"} of ${targets.length} address${targets.length === 1 ? "" : "es"} on ${ports.length.toLocaleString("en-US")} TCP ports${tierText(network.crypto_port_tier, ports.length)}${udpPorts.length ? ` and ${udpPorts.length} UDP ports (IKE, DTLS, and QUIC)` : ""} (${scan.scope === "devices" ? "discovered devices" : "the network's targets and devices"}).`,
      );
      log(
        `At most ${settings.cryptoConnectionsPerSecond} new connections${udpPorts.length ? " and datagrams" : ""} a second, ${hostsAtOnce * perHost} open at once, ${perHost} per address; ${timeoutMs} ms to answer. Only TCP connects, TLS handshakes (after STARTTLS on the ports that use it, with no login or message), and SSH openings (as SSH-2.0-NerdPoll_crypto, with no login) are sent${udpPorts.length ? "; over UDP, IKE_SA_INIT and IKEv1 Main Mode first messages (with the Vendor ID NerdPoll_crypto), DTLS ClientHellos, and QUIC openings up to the server's certificate, never a finished handshake or a login" : ""}.`,
      );
      progress(true);

      const start = water.done;
      await eachLimited(
        targets.slice(start).map((target, offset) => ({ target, index: start + offset })),
        hostsAtOnce,
        async ({ target, index }) => {
          // One node reads the whole address; another carries on if it is lost.
          const at: Place = { node: null, choosing: null };
          if (!(await settle(at, target.node))) return;
          await eachLimited(
            work,
            perHost,
            async (entry) => {
              const { port, service } = entry;
              const answer: CryptoAnswer | null = await onNode(at, target.node, () => ({
                kind: "crypto",
                scanId: scan.id,
                address: target.address,
                ...(target.servername ? { servername: target.servername } : {}),
                entry,
                timeoutMs,
                perSecond: share(),
              }));
              if (!answer) return;
              connections += answer.connections;
              counts.datagrams += answer.datagrams;
              const read = cryptoFound(answer);
              if (!read) {
                progress();
                return;
              }
              const by = clustered && at.node ? ` Read by ${at.node.name}.` : "";
              if (entry.transport === "udp") {
                if (read.kind !== "tcp") this.recordUdp(entry, target, read, network.id, scan.id, { cancelled: () => active.cancelled, counts, change, log: (line) => log(line + by) });
                progress();
                return;
              }
              if (read.kind !== "tcp") return;
              counts.openPorts += 1;
              const { ssh, extra } = read;
              const found: TlsInventory | null = read.tls;
              const chain = (found?.chain ?? []).map((der) => describeCertificate(der)).filter((facts): facts is CertificateFacts => facts !== null);
              if (found?.tls) counts.tlsEndpoints += 1;
              if (ssh?.ssh) counts.sshEndpoints += 1;
              if (found?.starttls && found.starttls.status !== "notService") counts.starttlsEndpoints += 1;
              const before = store.endpointLeaf(network.id, target.address, port);
              const sshRecord = ssh?.ssh
                ? {
                    banner: ssh.banner,
                    algorithms: ssh.algorithms,
                    legacy: ssh.algorithms ? legacySshAlgorithms(ssh.algorithms) : [],
                    postQuantum: ssh.algorithms ? ssh.algorithms.kex.some(isPostQuantumKex) : false,
                    hostKeys: ssh.hostKeys,
                    hostKeyNotes: ssh.hostKeyNotes,
                  }
                : undefined;
              store.recordEndpoint({
                networkId: network.id,
                scanId: scan.id,
                address: target.address,
                port,
                service,
                servername: target.servername ?? "",
                tls: found?.tls ?? false,
                note: sshRecord ? ssh!.note : (found?.note ?? ""),
                versions: found?.versions ?? [],
                suites: found?.suites ?? [],
                groups: found?.groups ?? [],
                alpn: found?.alpn ?? [],
                negotiated: found?.negotiated ?? null,
                trusted: found?.trusted ?? false,
                trustError: found?.trustError ?? "",
                nameMatches: chain[0] ? certificateNames(chain[0].der, target.servername, target.address) : false,
                handshakes: (found?.handshakes ?? 0) + (ssh?.connections ?? 0) + extra,
                incomplete: found?.incomplete ?? false,
                chain,
                ssh: sshRecord,
                starttls:
                  found?.starttls && found.starttls.status !== "notService"
                    ? { protocol: found.starttls.protocol, status: found.starttls.status, detail: found.starttls.detail, sent: found.starttls.sent }
                    : undefined,
              });
              const kindNow = ssh?.ssh ? "SSH" : found?.tls ? "TLS" : found?.starttls && found.starttls.status !== "notService" ? "plain text only" : "open, not TLS";
              if (!before) change("new", target.address, port, service, chain[0] ? `${kindNow}, certificate ${certificateLabel(chain[0].subjectCn, chain[0].notAfter)}` : kindNow);
              else if ((before.fingerprint ?? "") !== (chain[0]?.fingerprint ?? "") && (before.fingerprint || chain[0])) {
                const was = before.fingerprint ? certificateLabel(before.subjectCn, before.notAfter) : "no certificate";
                const now = chain[0] ? certificateLabel(chain[0].subjectCn, chain[0].notAfter) : "no certificate";
                change("certificate", target.address, port, service, `${was} → ${now}`);
              }
              log((ssh?.ssh ? describeSsh(target, port, service, ssh) : describeEndpoint(target, port, service, found!, chain[0])) + by);
              progress();
            },
            () => active.cancelled,
          ).finally(() => release(at));
          if (active.cancelled) return;
          // Only the ports this scan tried: what an earlier scan of other ports found stays, with when it was last seen.
          for (const gone of store.forgetMissing(network.id, target.address, scan.id, tried, udpPorts.map((entry) => entry.port))) {
            change("gone", gone.address, gone.port, gone.service, gone.what, gone.transport);
          }
          counts.hostsDone += 1;
          water.finish(index);
          progress();
        },
        () => active.cancelled,
      );

      store.pruneCertificates();
      if (active.stopping && !active.byUser) {
        // An address cut short by the stop is not done: the resumed scan scans it again.
        counts.hostsDone = water.done;
        progress(true);
        checkpoint(true);
        log(this.#why);
        flush();
        return;
      }
      progress(true);
      if (active.cancelled) {
        log("Cancelled. What was found before the cancel is kept.");
        flush();
        store.finishScan(scan.id, "cancelled", "Cancelled by a user.");
        return;
      }
      // An address the network no longer has: no scan reads it again, so what was found there would stay for good (#192).
      const now = this.deps.networks.byId(network.id) ?? network;
      const { specs } = parseTargets(now.targets);
      if (scan.scope === "devices") for (const spec of specs) if (spec.kind === "host") unresolved.add(serverName(spec.host));
      const read = new Set(targets.map((target) => target.address));
      const [inTargets, exclusions] = [new AddressSet(specs), AddressSet.fromText(now.exclusions)];
      const left = store.forgetAddresses(network.id, (address, servername) => read.has(address) || (!exclusions.has(address) && (inTargets.has(address) || unresolved.has(serverName(servername)))));
      for (const gone of left) change("gone", gone.address, gone.port, gone.service, `${gone.what}; the address left the network`, gone.transport);
      if (left.length > 0) {
        const addresses = [...new Set(left.map((gone) => gone.address))];
        log(`${addresses.slice(0, 20).join(", ")}${addresses.length > 20 ? `, and ${addresses.length - 20} more` : ""}: no longer in this network, so what was found there is removed.`);
        store.pruneCertificates();
      }
      if (compared) {
        log(
          `Since the last crypto scan: ${plural(changes.endpointsNew, "new endpoint")}, ${plural(changes.endpointsGone, "endpoint")} gone, ${plural(changes.certificatesChanged, "certificate")} changed.`,
        );
      }
      store.changeCounts(scan.id, compared, changes);
      log(
        `Done: ${counts.hostsDone} address${counts.hostsDone === 1 ? "" : "es"}, ${counts.openPorts} open port${counts.openPorts === 1 ? "" : "s"}, ${counts.tlsEndpoints} speaking TLS, ${counts.sshEndpoints} speaking SSH, ${plural(counts.starttlsEndpoints, "STARTTLS port")}, ${store.certificateCount(scan.id)} certificate${store.certificateCount(scan.id) === 1 ? "" : "s"}, ${connections} connections${
          udpPorts.length
            ? `; over UDP, ${plural(counts.ikeEndpoints, "IKE endpoint")}, ${plural(counts.dtlsEndpoints, "DTLS endpoint")}, ${plural(counts.quicEndpoints, "QUIC endpoint")}, ${plural(counts.udpSilent, "silent port")} (open or filtered: UDP cannot tell), ${plural(counts.datagrams, "datagram")}`
            : ""
        }.`,
      );
      flush();
      store.finishScan(scan.id, "completed");
    } catch (error) {
      const why = error instanceof CryptoScanError ? error.message : errorSummary(error);
      log(`Failed: ${why}`);
      progress(true);
      store.finishScan(scan.id, "failed", why);
    }
  }
}

/** What a UDP port needs to know of its scan (#93). */
type UdpRun = {
  cancelled: () => boolean;
  counts: { openPorts: number; ikeEndpoints: number; dtlsEndpoints: number; quicEndpoints: number; udpSilent: number };
  change: (kind: "new" | "gone" | "certificate", address: string, port: number, service: string, detail: string, transport?: Transport) => void;
  log: (line: string) => void;
};

/** An endpoint with nothing found yet, for the fields a UDP endpoint does not use. */
function emptyEndpoint(networkId: number, scanId: number, target: CryptoTarget, port: number, service: string) {
  return {
    networkId,
    scanId,
    address: target.address,
    port,
    service,
    servername: target.servername ?? "",
    tls: false,
    note: "",
    versions: [],
    suites: [],
    groups: [],
    alpn: [],
    negotiated: null,
    trusted: false,
    trustError: "",
    nameMatches: false,
    handshakes: 0,
    incomplete: false,
    chain: [],
  };
}

/** How the log names a tier: nothing for the default list. */
function tierText(tier: PortTier, count: number): string {
  if (tier === "extended") return ", the extended list";
  if (tier === "custom") return `, the default list and ${plural(count - DEFAULT_PORT_COUNT, "custom port")}`;
  if (tier === "all") return ", every port";
  return "";
}

/** "core1.example.com, expires 2027-01-01". */
function certificateLabel(commonName: string, notAfter: string): string {
  return `${commonName || "(no name)"}, expires ${notAfter.slice(0, 10)}`;
}

/** A host name as it is compared: in lower case, without the dot at the end. */
function serverName(name: string): string {
  return name.toLowerCase().replace(/\.$/, "");
}

function placeOf(target: CryptoTarget, port: number): string {
  return `${target.address.includes(":") ? `[${target.address}]` : target.address}:${port}${target.servername ? ` (${target.servername})` : ""}`;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** One log line for an SSH endpoint: its software, key exchange, legacy algorithms, and host keys, or why they could not be read. */
function describeSsh(target: CryptoTarget, port: number, service: string, ssh: SshFound): string {
  const place = placeOf(target, port);
  const software = softwareOf(ssh.banner) || "(no name)";
  if (!ssh.algorithms) return `${place} ${service}: ${ssh.note.replace(/^SSH, but /, `SSH, ${software}, but `)} Skipped.`;
  const pq = ssh.algorithms.kex.filter(isPostQuantumKex);
  const legacy = legacySshAlgorithms(ssh.algorithms);
  const parts = [
    `${plural(ssh.algorithms.kex.filter((name) => !isKexMarker(name)).length, "key exchange")}${pq.length ? `, post-quantum ${pq.join(", ")}` : ", none post-quantum"}`,
    `${plural(ssh.algorithms.ciphers.length, "cipher")}, ${plural(ssh.algorithms.macs.length, "MAC")}`,
    legacy.length ? `legacy ${legacy.join(", ")}` : "",
    ssh.hostKeys.length ? `host keys ${ssh.hostKeys.map((key) => `${key.type} ${key.fingerprint}`).join(", ")}` : "",
    ...ssh.hostKeyNotes.map((note) => `${note.family} not read: ${note.detail.charAt(0).toLowerCase()}${note.detail.slice(1)}`),
  ].filter(Boolean);
  return `${place} ${service}: SSH, ${software}. ${parts.join("; ")}.`;
}

function describeEndpoint(
  target: CryptoTarget,
  port: number,
  service: string,
  found: TlsInventory,
  leaf: CertificateFacts | undefined,
  protocol: "TLS" | "DTLS" | "QUIC" = "TLS",
): string {
  const place = `${target.address.includes(":") ? `[${target.address}]` : target.address}:${port}${target.servername ? ` (${target.servername})` : ""}`;
  const label = found.starttls ? STARTTLS_LABELS[found.starttls.protocol] : "";
  // Standard RDP security encrypts with RC4, so RDP without TLS is not plain text, but it has no server authentication.
  const without = found.starttls?.protocol === "rdp" ? `${label} without TLS` : `${label} in plain text only`;
  if (found.starttls?.status === "notOffered") return `${place} ${service}: ${without}. ${found.starttls.detail}.`;
  if (found.starttls?.status === "refused") return `${place} ${service}: ${without}. It refused ${found.starttls.protocol === "rdp" ? "TLS" : "STARTTLS"}: ${found.starttls.detail}.`;
  const certificate = (cert: CertificateFacts) =>
    `certificate ${cert.subjectCn || cert.subject || "(no name)"}, ${cert.keyType}${cert.keyCurve ? ` ${cert.keyCurve}` : cert.keyBits ? ` ${cert.keyBits}` : ""}, expires ${cert.notAfter.slice(0, 10)}${found.trusted ? ", verifies" : cert.selfSigned ? ", self-signed" : ", does not verify"}`;
  if (found.tls && !found.negotiated && found.versions.length > 0) {
    return `${place} ${service}: ${protocol}, legacy only. ${found.note}; ${found.suites.length} suite${found.suites.length === 1 ? "" : "s"}${leaf ? `; ${certificate(leaf)}` : ""}${found.incomplete ? "; incomplete: some handshakes got no answer" : ""}.`;
  }
  if (!found.tls && found.quic) return `${place} ${service}: ${found.note}.`;
  if (!found.tls || !found.negotiated) return `${place} ${service}: open, ${found.note ? found.note.charAt(0).toLowerCase() + found.note.slice(1) : `not ${protocol}`}.`;
  const parts = [
    [...(found.quic ?? []).map(quicVersionText), ...found.versions.map(versionLabel)].join(", "),
    `${found.suites.length} suite${found.suites.length === 1 ? "" : "s"}`,
    found.groups.length ? `groups ${found.groups.map((group) => group.name).join(", ")}` : "",
    leaf ? certificate(leaf) : "no certificate",
    found.starttls?.detail ?? "",
    found.incomplete ? "incomplete: some handshakes got no answer" : "",
  ].filter(Boolean);
  return `${place} ${service}: ${found.starttls ? "TLS after STARTTLS" : protocol}. ${parts.join("; ")}.`;
}
