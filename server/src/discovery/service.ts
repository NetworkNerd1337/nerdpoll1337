import { isIP } from "node:net";
import type { AwsApiFactory } from "../cloud/aws/api.js";
import { collectAwsRegion } from "../cloud/aws/collect.js";
import { stsRegion } from "../cloud/aws/regions.js";
import { collectAzure } from "../cloud/azure/collect.js";
import { AZURE_NETWORK_TYPES, AZURE_TYPES, type AzureApiFactory } from "../cloud/azure/api.js";
import { GCP_LISTS, GCP_NETWORK_LISTS, type GcpApi, type GcpApiFactory, type GcpList } from "../cloud/gcp/api.js";
import { collectGcp, gcpId, type GcpProjectData } from "../cloud/gcp/collect.js";
import type { CloudResource } from "../cloud/model.js";
import type { ChangeStore } from "../changes/store.js";
import type { CredentialStore, ResolvedCredential } from "../credentials/store.js";
import { CHANGES_PER_SCAN, describeChange, diffStates, summarizeChanges, type Ageing, type ChangeEvent, type NetworkState } from "../devices/changes.js";
import type { DeviceStore } from "../devices/store.js";
import { errorSummary } from "../http.js";
import { nowIso } from "../db/database.js";
import { logger } from "../logger.js";
import type { FinishedScan } from "../metrics/metrics.js";
import type { MibService } from "../mibs/store.js";
import { identify } from "../mibs/vendors.js";
import type { NetworkRow, NetworkStore } from "../networks/store.js";
import { CHECKPOINT_INTERVAL_MS, fingerprint, LowWater, readStored, stateFromJson, stateToJson, type DiscoveryCheckpoint, type DiscoveryResumeState } from "../scans/resume.js";
import type { ScanRunRow, ScanRunStore } from "../scans/store.js";
import type { SettingsStore } from "../settings/store.js";
import { eventsFromChanges, type WebhookBatch } from "../webhooks/events.js";
import type { Identity } from "../mibs/vendors.js";
import { parseVersion } from "./cli.js";
import { collectDevice, collectSystem, type DeviceSnapshot, type NeighborSnapshot } from "./collect.js";
import { canonicalIp, ipFamily, isLocalOnly, normalizeMac } from "./ip.js";
import { parseCdpDetail } from "./neighborText.js";
import type { Resolver } from "./resolve.js";
import { probeManagementPorts, sshListens, type TcpProbe } from "./tcp.js";
import { ArpAddresses, edgeEndpoints } from "./endpoints.js";
import { SnmpTimeoutError, type SnmpClientFactory, type SnmpCredential } from "./snmp.js";
import { GNMI_DEFAULT_PORT, GnmiError, type GnmiClientFactory, type GnmiCredential, type GnmiEncoding } from "./gnmi.js";
import { mergeUpdates, OPENCONFIG_PATHS, snapshotFromGnmi } from "./openconfig.js";
import { HostKeyMismatchError, isUnreachable, MAX_OUTPUT, type SshCredential, type SshRunner } from "./ssh.js";
import { configProblem, type ConfigStore } from "../configs/store.js";
import { neighborCommands, parseNeighbors, pollCommands, profileFor, snapshotFromSsh, VERSION_PROBES, type SshProfile } from "./sshProfiles.js";
import { ReadTracker } from "./reads.js";
import { AddressSet, expandTargets, isHostName, parseTargets, PRIVATE_SCOPE } from "./targets.js";

export const SSH_COMMANDS = { cdp: "show cdp neighbors detail", lldp: "show lldp neighbors detail" } as const;
const SSH_TIMEOUT_MS = 20000;
/** How long SSH discovery waits for a connection and sign-in at an address that did not answer SNMP. */
const SSH_CONNECT_TIMEOUT_MS = 8000;
/** How long a device has to print its configuration (#134): longer than other commands, as a large one takes a while. */
const SSH_CONFIG_TIMEOUT_MS = 60000;
const PROGRESS_INTERVAL_MS = 1000;

export type DiscoveryDeps = {
  networks: NetworkStore;
  scans: ScanRunStore;
  devices: DeviceStore;
  changes: ChangeStore;
  credentials: CredentialStore;
  mibs: MibService;
  settings: SettingsStore;
  /** Configuration backups (#134). */
  configs: ConfigStore;
  snmpFactory: SnmpClientFactory;
  sshRunner: SshRunner;
  resolver: Resolver;
  tcpProbe: TcpProbe;
  /** Opens a gNMI client to a device (#155): Capabilities and Get only. */
  gnmiFactory: GnmiClientFactory;
  /** Opens the AWS API for a credential. */
  awsApi: AwsApiFactory;
  /** Opens Azure Resource Graph for a credential. */
  azureApi: AzureApiFactory;
  /** Opens the Compute Engine API for a GCP service account. */
  gcpApi: GcpApiFactory;
  /** Hands a scan's webhook events (#42) to the webhook store. */
  notify?: (batch: WebhookBatch) => void;
  /** Called after a scan finishes, completed or not. */
  onScanFinished?: (run: ScanRunRow) => void | Promise<void>;
  /** Counts each finished scan for the metrics (#50). */
  onScanCounted?: (scan: FinishedScan) => void;
};

/**
 * A scan in progress. `hostKeys` and `unread` collect what webhooks report
 * (#42): addresses whose SSH host key changed, and cloud scopes (regions,
 * subscriptions, projects) that could not be read. `cancelled` stops it;
 * `byUser` says a user cancelled it, `stopping` that NerdPoll is stopping, so
 * it halts at a checkpoint and resumes when NerdPoll starts again (#110).
 */
type ActiveScan = { runId: number; cancelled: boolean; byUser: boolean; stopping: boolean; promise: Promise<void>; hostKeys: string[]; unread: string[] };

type PollResult = {
  snapshot: DeviceSnapshot;
  identity: Identity;
  /** The SNMP credential that answered, or null for a device polled over SSH alone. */
  snmpCredential: SnmpCredential | null;
  sshCredentialId: number | null;
  sshHostKey: string;
  /** The gNMI credential that answered, for a device read over gNMI (#156). */
  gnmiCredentialId?: number | null;
};

/**
 * A device that answered SNMP, then stopped answering partway through its
 * tables (#107): what was not read, and the snapshot when one was built
 * (with those tables empty or cut short).
 */
type IncompletePoll = { incomplete: string[]; snapshot: DeviceSnapshot | null; snmpCredential: SnmpCredential };

export type CredentialTestResult = { ok: boolean; message: string; details?: Record<string, string> };

/**
 * Runs scans. A scan walks the network's targets with a bounded number of
 * hosts in flight. Each host gets the SNMP credentials in the order the
 * network lists them; the first that answers is used for the full poll.
 */
export class DiscoveryService {
  readonly #queue: number[] = [];
  readonly #active = new Map<number, ActiveScan>();
  #stopped = false;

  constructor(private readonly deps: DiscoveryDeps) {}

  /** Queue a scan. Returns the run, or the run already queued or running for this network. */
  request(networkId: number, trigger: "manual" | "schedule", requestedBy: string): { run: ScanRunRow; alreadyRunning: boolean } {
    const existing = this.deps.scans.active(networkId);
    if (existing) return { run: existing, alreadyRunning: true };
    const run = this.deps.scans.create(networkId, trigger, requestedBy);
    this.deps.networks.markRun(networkId, run.created_at);
    this.#queue.push(run.id);
    this.pump();
    return { run, alreadyRunning: false };
  }

  cancel(runId: number): boolean {
    const active = [...this.#active.values()].find((scan) => scan.runId === runId);
    if (active) {
      active.cancelled = true;
      active.byUser = true;
      return true;
    }
    const index = this.#queue.indexOf(runId);
    if (index >= 0) {
      this.#queue.splice(index, 1);
      this.deps.scans.finish(runId, "cancelled", "Cancelled before it started.");
      const run = this.deps.scans.byId(runId);
      this.count(run, run ? this.deps.networks.byId(run.network_id) : undefined, null);
      return true;
    }
    return false;
  }

  /** Wait for every running scan. Tests use it; shutdown cancels first. */
  async idle(): Promise<void> {
    while (this.#active.size > 0 || this.#queue.length > 0) {
      await Promise.all([...this.#active.values()].map((scan) => scan.promise));
      if (this.#active.size === 0 && this.#queue.length > 0) this.pump();
    }
  }

  /**
   * Stop for shutdown (#110): a queued scan stays queued, and a running one
   * halts at a checkpoint; both go on when NerdPoll starts again.
   */
  async stop(): Promise<void> {
    this.#stopped = true;
    this.#queue.splice(0);
    for (const scan of this.#active.values()) {
      scan.stopping = true;
      scan.cancelled = true;
    }
    await Promise.all([...this.#active.values()].map((scan) => scan.promise));
  }

  /** On start: run the scans a stopped NerdPoll left queued, and resume the ones it left running (#110). Returns how many. */
  resumeInterrupted(): number {
    const runs = this.deps.scans.interrupted();
    for (const run of runs) {
      if (!this.#queue.includes(run.id) && !this.#active.has(run.id)) this.#queue.push(run.id);
    }
    this.pump();
    return runs.length;
  }

  private pump(): void {
    if (this.#stopped) return;
    const limit = this.deps.settings.get().maxConcurrentScans;
    while (this.#active.size < limit && this.#queue.length > 0) {
      const runId = this.#queue.shift()!;
      const scan: ActiveScan = { runId, cancelled: false, byUser: false, stopping: false, promise: Promise.resolve(), hostKeys: [], unread: [] };
      this.#active.set(runId, scan);
      scan.promise = this.execute(scan)
        .catch((error) => logger.error("Scan crashed", { runId, error: errorSummary(error) }))
        .finally(() => {
          this.#active.delete(runId);
          const finished = this.deps.scans.byId(runId);
          // A scan halted for shutdown is still running: it resumes on the next start (#110).
          if (finished && finished.status !== "queued" && finished.status !== "running") {
            this.deps.scans.prune(finished.network_id, this.deps.settings.get().scanHistoryPerNetwork);
            void Promise.resolve(this.deps.onScanFinished?.(finished)).catch((error) =>
              logger.warn("After-scan hook failed", { runId, error: errorSummary(error) }),
            );
          }
          this.pump();
        });
    }
  }

  private resolveCredentials<K extends ResolvedCredential["kind"]>(ids: number[], kinds: K[]): Extract<ResolvedCredential, { kind: K }>[] {
    return ids
      .map((id) => this.deps.credentials.resolve(id))
      .filter((credential): credential is Extract<ResolvedCredential, { kind: K }> => !!credential && kinds.includes(credential.kind as K));
  }

  private async execute(scan: ActiveScan): Promise<void> {
    const run = this.deps.scans.byId(scan.runId);
    if (!run) return;
    const network = this.deps.networks.byId(run.network_id);
    if (!network) {
      this.deps.scans.finish(run.id, "failed", "The network was deleted.");
      return;
    }
    const pendingLog: string[] = [];
    const log = (line: string) => pendingLog.push(line);
    const flush = () => this.deps.scans.appendLog(run.id, pendingLog.splice(0));
    // A run still marked running was halted when NerdPoll stopped: it resumes (#110).
    const resuming = run.status === "running";
    const stored = resuming ? readStored<DiscoveryResumeState>(run.resume_state, 1) : null;
    // Change history: the network as it was before this scan, compared with it afterwards. A resumed scan
    // compares with the network as it was when the scan first began.
    let since = nowIso();
    let before: NetworkState;
    if (stored) {
      since = stored.since;
      before = stateFromJson(stored.before);
    } else {
      before = this.deps.devices.networkState(network.id);
      const state: DiscoveryResumeState = { v: 1, since, before: stateToJson(before) };
      this.deps.scans.saveResumeState(run.id, JSON.stringify(state));
    }
    if (resuming) {
      const times = this.deps.scans.markResumed(run.id);
      log(`NerdPoll stopped while this scan ran, and started again: the scan resumes${times > 1 ? ` (resume ${times})` : ""}.`);
    }
    let changes: ChangeEvent[] = [];
    let failure = "";
    try {
      if (network.kind === "devices") await this.scanNetwork(scan, run, network, log, flush, resuming);
      else {
        if (resuming) log("A cloud scan reads the account again from the start.");
        if (network.kind === "azure") await this.scanAzure(scan, run, network, log, flush);
        else if (network.kind === "gcp") await this.scanGcp(scan, run, network, log, flush);
        else await this.scanAws(scan, run, network, log, flush);
      }
      if (scan.stopping && !scan.byUser) {
        log("NerdPoll is stopping: this scan stops here, and resumes where it left off when NerdPoll starts again.");
        flush();
        return;
      }
      // Where this network meets another: cloud links and BGP sessions that end on a polled device.
      if (!scan.cancelled) for (const line of this.deps.devices.hybridLog(network.id)) log(line);
      changes = this.recordChanges(network.id, run.id, before, since, log, !scan.cancelled);
      this.deps.scans.appendLog(run.id, pendingLog.splice(0));
      this.deps.scans.finish(run.id, scan.cancelled ? "cancelled" : "completed", scan.cancelled ? "Cancelled." : "");
    } catch (error) {
      failure = errorSummary(error);
      pendingLog.push(`Scan failed: ${failure}`);
      // What the scan stored before it failed is history too.
      try {
        changes = this.recordChanges(network.id, run.id, before, since, (line) => pendingLog.push(line));
      } catch (problem) {
        logger.warn("change history not recorded", { runId: run.id, error: errorSummary(problem) });
      }
      this.deps.scans.appendLog(run.id, pendingLog.splice(0));
      this.deps.scans.finish(run.id, "failed", failure);
    }
    try {
      this.notify(scan, network, changes, failure);
    } catch (problem) {
      logger.warn("webhook events not queued", { runId: run.id, error: errorSummary(problem) });
    }
    this.count(this.deps.scans.byId(run.id), network, network.kind === "devices" ? null : { failed: failure !== "", unread: scan.unread.length });
  }

  /** Count a finished scan for the metrics (#50). A metrics problem never fails a scan. */
  private count(run: ScanRunRow | undefined, network: NetworkRow | undefined, cloud: FinishedScan["cloud"] | null): void {
    if (!this.deps.onScanCounted || !run || !network || !["completed", "failed", "cancelled"].includes(run.status)) return;
    const started = run.started_at ? Date.parse(run.started_at) : NaN;
    const finished = run.finished_at ? Date.parse(run.finished_at) : NaN;
    const seconds = Number.isNaN(started) || Number.isNaN(finished) ? null : (finished - started) / 1000;
    try {
      this.deps.onScanCounted({ networkId: run.network_id, networkCreatedAt: network.created_at, status: run.status as FinishedScan["status"], seconds, ...(cloud ? { cloud } : {}) });
    } catch (problem) {
      logger.warn("scan not counted", { runId: run.id, error: errorSummary(problem) });
    }
  }

  /** Tell the webhooks (#42) what this scan found: changes, changed host keys, a failure, cloud scopes not read. */
  private notify(scan: ActiveScan, network: NetworkRow, changes: ChangeEvent[], failure: string): void {
    if (!this.deps.notify) return;
    const status = failure ? "failed" : scan.cancelled ? "cancelled" : "completed";
    const events = eventsFromChanges(changes, (id) => this.deps.devices.byId(id)?.management_ip ?? "");
    for (const address of new Set(scan.hostKeys)) {
      const device = this.deps.devices.byIp(address);
      const name = device?.sys_name || address;
      events.push({
        event: "host_key.changed",
        text: `${name}: presented a different SSH host key than the one stored. NerdPoll did not sign in.`,
        device: { id: device?.id ?? null, name, address },
      });
    }
    // A plain Error's name says nothing.
    if (failure) events.push({ event: "scan.failed", text: `Scan failed: ${failure.replace(/^Error: /, "")}` });
    if (network.kind !== "devices" && (failure || scan.unread.length > 0)) {
      const where = scan.unread.length > 0 ? `could not read ${scan.unread.join(", ")}` : "could not read the cloud account";
      events.push({ event: "cloud.failing", text: `${network.name}: ${where}. See the scan's log.`, ...(scan.unread.length > 0 ? { subject: scan.unread.join(", ") } : {}) });
    }
    this.deps.notify({ network: { id: network.id, name: network.name }, run: { id: scan.runId, status }, events });
  }

  /**
   * Compare the network now with `before`, store the differences, log them, and
   * prune change history past its retention. With `age` (a completed scan,
   * not a failed or cancelled one), first age the network's devices (#40):
   * remove those its Remove after timer passed, and mark stale those its
   * Stale after timer passed.
   */
  private recordChanges(networkId: number, runId: number, before: NetworkState, since: string, log: (line: string) => void, age = false): ChangeEvent[] {
    const network = age ? this.deps.networks.byId(networkId) : undefined;
    const ageing: Ageing = { staleDays: network?.stale_after_days ?? 0, removeDays: network?.remove_after_days ?? 0, removed: new Set() };
    if (ageing.staleDays > 0 || ageing.removeDays > 0) {
      const aged = this.deps.devices.age(networkId, ageing.staleDays, ageing.removeDays);
      ageing.removed = new Set(aged.removed);
    }
    const after = this.deps.devices.networkState(networkId);
    const found = diffStates(before, after, since, (id) => this.deps.devices.byId(id) !== undefined, ageing);
    const events = found.slice(0, CHANGES_PER_SCAN);
    this.deps.changes.record(events, { networkId, runId });
    this.deps.scans.setChanges(runId, found.length, summarizeChanges(found));
    if (events.length === 0) {
      log("No changes since the last scan.");
    } else {
      log(`Changes since the last scan: ${summarizeChanges(found)}.`);
      for (const event of events.slice(0, CHANGES_LISTED)) log(`  ${event.deviceName ? `${event.deviceName}: ` : ""}${describeChange(event)}.`);
      if (events.length > CHANGES_LISTED) log(`  and ${events.length - CHANGES_LISTED} more.`);
      if (found.length > events.length) log(`${found.length - events.length} changes past the first ${CHANGES_PER_SCAN} were not recorded.`);
    }
    const days = this.deps.settings.get().changeRetentionDays;
    const pruned = this.deps.changes.prune(days);
    this.deps.devices.pruneAgedOut(days);
    if (pruned > 0) log(`${count(pruned, "change")} older than ${count(days, "day")} ${pruned === 1 ? "was" : "were"} deleted from the change history.`);
    return found;
  }

  private async scanNetwork(scan: ActiveScan, run: ScanRunRow, network: NetworkRow, log: (line: string) => void, flush: () => void, resuming = false): Promise<void> {
    const parsed = parseTargets(network.targets);
    if (parsed.errors.length > 0) throw new Error(parsed.errors.join(" "));
    const exclusions = AddressSet.fromText(network.exclusions);
    const crawlScope = AddressSet.fromText(network.crawl_scope.trim() || PRIVATE_SCOPE);
    const snmpCredentials = this.resolveCredentials(JSON.parse(network.snmp_credential_ids) as number[], ["snmp_v2c", "snmp_v3"]) as SnmpCredential[];
    const sshCredentials = this.resolveCredentials(JSON.parse(network.ssh_credential_ids) as number[], ["ssh"]) as SshCredential[];
    const sshDiscovery = network.ssh_discovery === 1 && sshCredentials.length > 0;
    // gNMI (#156): prefer reads a device over gNMI first and over SNMP when gNMI does not answer; fallback the other way round.
    const gnmiCredentials = this.resolveCredentials(JSON.parse(network.gnmi_credential_ids) as number[], ["gnmi"]) as GnmiCredential[];
    const gnmiMode = gnmiCredentials.length > 0 ? network.gnmi_mode : "off";
    if (snmpCredentials.length === 0 && !sshDiscovery && gnmiMode === "off") {
      throw new Error("The network has no SNMP credential. Add one, or turn on SSH discovery or gNMI with a credential.");
    }
    const crawl = network.crawl_neighbors === 1;
    // Endpoints (#34): read the forwarding table, and the ARP table for the hosts' addresses.
    const collectEndpoints = network.collect_endpoints === 1;
    const reads = { arp: crawl || collectEndpoints, fdb: collectEndpoints };
    // Configuration backups (#134): over SSH, so only with an SSH credential.
    const configBackups = network.config_backups === 1 && sshCredentials.length > 0;
    const settings = this.deps.settings.get();
    // Each device's ARP table is merged as it is read (#108), not kept whole until the end.
    let arpAddresses = new ArpAddresses();
    const endpointDevices = new Set<number>();

    const queue: { host: string; depth: number }[] = [...expandTargets(parsed.specs, exclusions)].map((host) => ({ host, depth: 0 }));
    const queued = new Set(queue.map((item) => item.host));
    const probed = new Set<string>();
    const answered = new Set<number>();
    // Addresses that answered neither SNMP nor SSH but answer TCP, with what answered ("22 open, 443 refused").
    const tcpAnswers = new Map<string, string>();
    const names = new Map<string, Promise<string[]>>();
    const resolve = (name: string) => {
      const key = name.toLowerCase();
      if (!names.has(key)) names.set(key, this.deps.resolver(name).catch(() => []));
      return names.get(key)!;
    };
    let hostsDone = 0;
    let devicesFound = 0;
    let devicesNew = 0;
    let lastProgress = 0;

    // Resume (#110): the queue as the targets give it, then the neighbors the crawl had added; the items
    // before the checkpoint's mark are done. A checkpoint is used only for the same targets and crawl.
    const initial = queue.length;
    const targetsPrint = fingerprint([network.targets, network.exclusions, network.crawl_scope, network.crawl_neighbors, network.crawl_depth, initial]);
    const saved = resuming ? readStored<DiscoveryCheckpoint>(run.checkpoint, 1) : null;
    const fits = saved !== null && saved.fingerprint === targetsPrint && saved.initial === initial && saved.done <= initial + saved.crawled.length;
    let water = new LowWater(0);
    if (fits) {
      for (const item of saved.crawled) {
        if (queued.has(item.host)) continue;
        queued.add(item.host);
        queue.push(item);
      }
      for (const id of saved.answered) answered.add(id);
      for (const [ip, answer] of saved.tcp) tcpAnswers.set(ip, answer);
      for (const id of saved.endpointDevices) endpointDevices.add(id);
      arpAddresses = ArpAddresses.from(saved.arp);
      scan.hostKeys.push(...saved.hostKeys);
      devicesFound = saved.devicesFound;
      devicesNew = saved.devicesNew;
      hostsDone = saved.done;
      water = new LowWater(saved.done);
      // What was probed before the restart, for marking silent devices at the end.
      for (const item of queue.slice(0, saved.done)) {
        if (isIP(item.host)) probed.add(canonicalIp(item.host));
        else for (const address of await resolve(item.host)) if (!exclusions.has(address)) probed.add(address);
      }
      const next = queue[saved.done];
      log(
        `${count(saved.done, "address", "addresses")} of ${queue.length.toLocaleString("en-US")} ${saved.done === 1 ? "was" : "were"} done before the restart, ` +
          `with ${count(devicesFound, "device")} found; ${next ? `carrying on from ${next.host}` : "every address is done"}.`,
      );
      this.deps.scans.progress(run.id, { hostsTotal: queued.size, hostsDone, devicesFound, devicesNew });
    } else {
      if (resuming) {
        log(
          saved
            ? "The network's targets, exclusions, or crawl settings changed while NerdPoll was stopped, so the scan starts again from the first address."
            : "The scan had saved no checkpoint yet, so it starts again from the first address.",
        );
      }
      this.deps.scans.start(run.id, queue.length);
      const methods = [
        ...(snmpCredentials.length > 0 ? [count(snmpCredentials.length, "SNMP credential")] : []),
        ...(sshDiscovery ? [`SSH discovery (${count(sshCredentials.length, "SSH credential")})`] : []),
        ...(gnmiMode !== "off" ? [`gNMI on port ${network.gnmi_port}${gnmiMode === "prefer" ? " first" : " when SNMP does not answer"} (${count(gnmiCredentials.length, "gNMI credential")})`] : []),
      ];
      log(`Scanning ${count(queue.length, "address", "addresses")} with ${methods.join(" and ")}${configBackups ? ", backing up configurations over SSH" : ""}.`);
    }

    let lastCheckpoint = Date.now();
    const checkpoint = (force = false) => {
      const now = Date.now();
      if (!force && now - lastCheckpoint < CHECKPOINT_INTERVAL_MS) return;
      lastCheckpoint = now;
      const data: DiscoveryCheckpoint = {
        v: 1,
        fingerprint: targetsPrint,
        done: water.done,
        initial,
        crawled: queue.slice(initial),
        answered: [...answered],
        tcp: [...tcpAnswers],
        devicesFound,
        devicesNew,
        endpointDevices: [...endpointDevices],
        arp: arpAddresses.entries(),
        hostKeys: [...new Set(scan.hostKeys)],
      };
      this.deps.scans.saveCheckpoint(run.id, JSON.stringify(data));
    };

    const progress = (force = false) => {
      const now = Date.now();
      if (!force && now - lastProgress < PROGRESS_INTERVAL_MS) return;
      lastProgress = now;
      this.deps.scans.progress(run.id, { hostsTotal: queued.size, hostsDone, devicesFound, devicesNew });
      flush();
      checkpoint();
    };

    const options = { port: network.snmp_port, timeoutMs: network.snmp_timeout_ms, retries: network.snmp_retries };

    /** Fill in the address of a neighbor that reported none: the ARP entry for its chassis MAC, else its name in DNS. */
    const recoverAddresses = async (address: string, snapshot: DeviceSnapshot) => {
      const arp = new Map(snapshot.arp.map((entry) => [entry.mac, entry.ip]));
      for (const neighbor of snapshot.neighbors) {
        if (neighbor.remoteIp) continue;
        const label = neighbor.remoteName || neighbor.remoteChassisId;
        const mac = normalizeMac(neighbor.remoteChassisId);
        const fromArp = mac ? arp.get(mac) : undefined;
        if (fromArp) {
          neighbor.remoteIp = fromArp;
          neighbor.remoteIpSource = "arp";
          log(`${address}: ${neighbor.protocol.toUpperCase()} neighbor ${label} reports no management address; its MAC ${mac} is ${fromArp} in the ARP table.`);
          continue;
        }
        const name = neighbor.remoteName.replace(/\(.*\)$/, "").trim();
        if (!isHostName(name)) continue;
        const found = await resolve(name);
        const pick = found.find((candidate) => crawlScope.has(candidate) && !exclusions.has(candidate)) ?? found[0];
        if (pick) {
          neighbor.remoteIp = pick;
          neighbor.remoteIpSource = "dns";
          log(`${address}: ${neighbor.protocol.toUpperCase()} neighbor ${name} reports no management address; DNS gives ${pick}.`);
        } else {
          log(`${address}: ${neighbor.protocol.toUpperCase()} neighbor ${name} reports no management address, is not in the ARP table, and does not resolve.`);
        }
      }
    };

    const follow = (address: string, item: { depth: number }, snapshot: DeviceSnapshot) => {
      // Say why a neighbor is not followed, so an empty crawl is never a mystery.
      const outside: string[] = [];
      const excluded: string[] = [];
      const candidates = [
        ...snapshot.neighbors.map((neighbor) => ({ ip: neighbor.remoteIp, name: neighbor.remoteName, kind: `${neighbor.protocol.toUpperCase()} neighbor` })),
        // An OSPFv3 neighbor's link-local address (fe80::/10) is no place to poll it at.
        ...snapshot.routingPeers
          .filter((peer) => peer.up && !(ipFamily(peer.remoteAddress) === 6 && isLocalOnly(peer.remoteAddress)))
          .map((peer) => ({ ip: peer.remoteAddress, name: "", kind: `${peer.protocol.toUpperCase()} ${peer.protocol === "bgp" ? "peer" : "neighbor"}` })),
      ];
      for (const candidate of candidates) {
        const ip = candidate.ip;
        if (!ip || queued.has(ip)) continue;
        const label = candidate.name ? `${candidate.name} (${ip})` : ip;
        if (exclusions.has(ip)) {
          excluded.push(label);
          continue;
        }
        if (!crawlScope.has(ip)) {
          outside.push(label);
          continue;
        }
        queued.add(ip);
        queue.push({ host: ip, depth: item.depth + 1 });
        log(`${address}: following ${candidate.kind} ${candidate.name || ip}${candidate.name ? ` at ${ip}` : ""}.`);
      }
      if (outside.length > 0) log(`${address}: not following ${count(outside.length, "neighbor")} outside the crawl scope: ${outside.join(", ")}.`);
      if (excluded.length > 0) log(`${address}: not following ${count(excluded.length, "excluded neighbor")}: ${excluded.join(", ")}.`);
    };

    const scanHost = async (item: { host: string; depth: number }) => {
      let addresses: string[] = [canonicalIp(item.host)];
      if (!isIP(item.host)) {
        addresses = (await resolve(item.host)).filter((address) => !exclusions.has(address));
        if (addresses.length === 0) {
          log(`${item.host}: the name did not resolve, or every address it resolves to is excluded.`);
          return;
        }
        if (addresses.length > 1) log(`${item.host}: resolves to ${addresses.join(", ")}; trying each until one answers.`);
      }
      for (const address of addresses) {
        probed.add(address);
        let found: PollResult | IncompletePoll | null = null;
        if (gnmiMode === "prefer") found = await this.gnmiPoll(address, network, gnmiCredentials, options.timeoutMs, log, scan);
        if (!found && snmpCredentials.length > 0) found = await this.pollHost(address, network, snmpCredentials, sshCredentials, options, reads, log, scan);
        if (!found && gnmiMode === "fallback" && !scan.cancelled) found = await this.gnmiPoll(address, network, gnmiCredentials, options.timeoutMs, log, scan);
        if (!found) {
          if (scan.cancelled || this.#stopped) continue;
          // Down, or up with SNMP blocked? A TCP answer on a management port says up (#108: before SSH, so a
          // silent address is not also kept waiting for an SSH connection).
          const answer = await probeManagementPorts(this.deps.tcpProbe, address);
          if (sshDiscovery && sshListens(answer)) found = await this.sshPoll(address, sshCredentials, reads.arp, log, scan);
          if (!found) {
            if (answer) tcpAnswers.set(address, answer);
            continue;
          }
        }
        if ("incomplete" in found) {
          const partial = found.snapshot;
          const known = (partial ? this.deps.devices.match(partial) : undefined) ?? this.deps.devices.byIp(address);
          const what = found.incomplete.join(", ");
          if (known) {
            // What NerdPoll stored before stands: a partial read would look like interfaces, neighbors, and links removed.
            if (!answered.has(known.id)) {
              answered.add(known.id);
              devicesFound += 1;
              this.deps.devices.markAnswered(known.id, run.id);
            }
            log(
              `${address}: ${known.sys_name || "(no name)"} answered SNMP, then stopped answering while NerdPoll read ${what}. ` +
                "Kept what NerdPoll stored before; it is read again on the next scan.",
            );
            if (partial && crawl && item.depth < network.crawl_depth) follow(address, item, partial);
            return;
          }
          if (!partial) {
            log(`${address}: answered SNMP, then stopped answering before NerdPoll could read it.`);
            return;
          }
          log(`${address}: answered SNMP, then stopped answering while NerdPoll read ${what}. Stored what was read; the next scan reads it in full.`);
          found = { snapshot: partial, identity: identify(partial.sysObjectId, partial.sysDescr, partial.sysServices), snmpCredential: found.snmpCredential, sshCredentialId: null, sshHostKey: "" };
        }
        const { snapshot, identity } = found;
        if (crawl) await recoverAddresses(address, snapshot);
        const existing = this.deps.devices.match(snapshot);
        if (existing && answered.has(existing.id)) {
          log(`${address}: same device as ${existing.sys_name || existing.management_ip}, already polled at ${existing.management_ip}.`);
          return;
        }
        const result = this.deps.devices.upsert(
          snapshot,
          {
            networkId: network.id,
            runId: run.id,
            site: network.site,
            snmpCredentialId: found.snmpCredential?.id ?? null,
            snmpVersion: found.snmpCredential ? (found.snmpCredential.kind === "snmp_v2c" ? "v2c" : "v3") : "",
            polledVia: found.snmpCredential ? "snmp" : found.gnmiCredentialId ? "gnmi" : "ssh",
            gnmiCredentialId: found.gnmiCredentialId ?? null,
            sshCredentialId: found.sshCredentialId,
            sshHostKey: found.sshHostKey,
            identity,
            productName: snapshot.sysObjectId ? this.deps.mibs.productName(snapshot.sysObjectId) : "",
          },
          existing,
        );
        answered.add(result.id);
        devicesFound += 1;
        if (result.isNew) devicesNew += 1;
        const peers = snapshot.routingPeers.length > 0 ? `, ${count(snapshot.routingPeers.length, "routing neighbor")}` : "";
        log(
          `${address}: ${snapshot.sysName || "(no name)"}${identity.platform ? `, ${identity.platform}` : ""}${found.snmpCredential ? "" : found.gnmiCredentialId ? ", over gNMI" : ", over SSH"}, ` +
            `${count(snapshot.interfaces.length, "interface")}, ${count(snapshot.neighbors.length, "neighbor")}${peers}${result.isNew ? " (new)" : ""}.`,
        );
        if (configBackups && !scan.cancelled) await this.backupConfig(address, result.id, identity.platform, found, sshCredentials, run.id, log, scan);
        if (collectEndpoints) {
          arpAddresses.add(snapshot.arp);
          if (snapshot.fdb) {
            const edge = edgeEndpoints(snapshot);
            const kept = this.deps.devices.storeEndpoints(result.id, edge, settings.endpointsPerDevice);
            endpointDevices.add(result.id);
            if (edge.length > kept) {
              log(`${address}: ${edge.length} endpoints on its access ports; kept ${kept}, the limit in Settings (Endpoints kept per device).`);
            } else if (kept > 0) {
              log(`${address}: ${count(kept, "endpoint")} on its access ports.`);
            }
          }
        }
        if (crawl && item.depth < network.crawl_depth) follow(address, item, snapshot);
        return;
      }
      if (addresses.length > 1) log(`${item.host}: none of its addresses answered.`);
    };

    const workers = Math.max(1, Math.min(network.concurrency, 256));
    let cursor = water.done;
    const worker = async () => {
      while (!scan.cancelled && !this.#stopped) {
        const index = cursor;
        const item = queue[index];
        if (!item) return;
        cursor += 1;
        try {
          await scanHost(item);
        } catch (error) {
          log(`${item.host}: ${errorSummary(error)}`);
        }
        // An address cut short by a stop is not done: a resumed scan probes it again.
        if (!scan.cancelled) water.finish(index);
        hostsDone += 1;
        progress();
      }
    };
    // Workers exit when the queue is empty, but crawling can add work after
    // some have exited. Loop until a pass adds nothing.
    while (cursor < queue.length && !scan.cancelled && !this.#stopped) {
      await Promise.all(Array.from({ length: Math.min(workers, queue.length - cursor) }, worker));
    }
    if (scan.stopping && !scan.byUser) {
      hostsDone = water.done;
      progress(true);
      checkpoint(true);
      return;
    }

    // Endpoint collection turned off while the scan ran: delete what it stored.
    if (collectEndpoints && this.deps.networks.byId(network.id)?.collect_endpoints !== 1) {
      this.deps.devices.purgeEndpoints(network.id);
    } else if (!scan.cancelled && collectEndpoints) {
      const addresses = arpAddresses.result();
      const named = this.deps.devices.fillEndpointAddresses([...endpointDevices], addresses);
      const totals = this.deps.devices.endpointTotals([...endpointDevices]);
      log(`Endpoints: ${count(totals.endpoints, "endpoint")} on ${count(totals.devices, "device")}, ${named} with an IP address from the ARP tables.`);
    }
    if (!scan.cancelled) {
      const pruned = this.deps.devices.pruneEndpoints(settings.endpointRetentionDays);
      if (pruned > 0) log(`${count(pruned, "endpoint")} not seen for ${count(settings.endpointRetentionDays, "day")} ${pruned === 1 ? "was" : "were"} deleted.`);
    }
    if (!scan.cancelled) {
      const silent = this.deps.devices.markSilent(network.id, probed, answered, tcpAnswers);
      for (const device of silent.reachable) {
        log(`${device.ip}: ${device.name} answered neither SNMP nor SSH, but answers TCP (${device.answer}); marked no management access.`);
      }
      const lost = silent.unreachable;
      if (lost > 0) log(`${lost} known device${lost === 1 ? "" : "s"} did not answer and ${lost === 1 ? "is" : "are"} marked unreachable.`);
      const known = new Set(silent.reachable.map((device) => device.ip));
      const others = [...tcpAnswers].filter(([ip]) => !known.has(ip)).map(([ip, answer]) => `${ip} (${answer})`);
      if (others.length > 0) {
        const shown = others.slice(0, TCP_ONLY_LISTED);
        const more = others.length > shown.length ? `, and ${others.length - shown.length} more` : "";
        log(
          `${count(others.length, "address", "addresses")} answer${others.length === 1 ? "s" : ""} TCP but neither SNMP nor SSH, so NerdPoll cannot read ${others.length === 1 ? "it" : "them"}: ` +
            `${shown.join(", ")}${more}. If one is a network device, check its credentials and access lists.`,
        );
      }
    }
    progress(true);
    log(`Done: ${devicesFound} device${devicesFound === 1 ? "" : "s"} answered, ${devicesNew} new.`);
  }

  /**
   * Read an AWS network: sign in, then read each region in turn. A region that
   * fails (no permission, the region is not enabled) is logged and skipped, and
   * the devices NerdPoll already has there are kept. The scan fails only when
   * NerdPoll cannot sign in, or no region can be read.
   */
  private async scanAws(scan: ActiveScan, run: ScanRunRow, network: NetworkRow, log: (line: string) => void, flush: () => void): Promise<void> {
    const credential = network.cloud_credential_id === null ? undefined : this.deps.credentials.resolve(network.cloud_credential_id);
    if (credential?.kind !== "aws") throw new Error("The network has no AWS credential. Choose one on the network's form.");
    const regions = network.cloud_scope
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    if (regions.length === 0) throw new Error("The network lists no region. Add one on the network's form.");
    this.deps.scans.start(run.id, regions.length);
    log(`Reading ${count(regions.length, "AWS region")} with ${credential.name}${credential.roleArn ? `, as the role ${credential.roleArn}` : ""}.`);
    flush();
    const api = this.deps.awsApi(credential, stsRegion(regions));
    try {
      let identity: { account: string; arn: string };
      try {
        identity = await api.callerIdentity();
      } catch (error) {
        throw new Error(`AWS sign-in failed: ${awsErrorText(error)}`, { cause: error });
      }
      log(`Signed in to AWS account ${identity.account}.`);
      const resources: CloudResource[] = [];
      const seen = new Set<string>();
      const read: string[] = [];
      let done = 0;
      for (const region of regions) {
        if (scan.cancelled || this.#stopped) break;
        try {
          const result = await collectAwsRegion(api.region(region), region, identity.account, { includeInstances: network.include_instances === 1 });
          read.push(region);
          // A resource seen in two regions (a Direct Connect gateway is global) is stored once.
          for (const resource of result.resources) {
            if (seen.has(resource.resourceId)) continue;
            seen.add(resource.resourceId);
            resources.push(resource);
          }
          const parts = Object.entries(result.summary)
            .filter(([, n]) => n > 0)
            .map(([noun, n]) => count(n, noun));
          log(`${region}: ${count(result.resources.length, "resource")}${parts.length ? ` (${parts.join(", ")})` : ""}.`);
        } catch (error) {
          log(`${region}: could not be read: ${awsErrorText(error)} NerdPoll keeps what it found there before.`);
          scan.unread.push(region);
        }
        done += 1;
        this.deps.scans.progress(run.id, { hostsTotal: regions.length, hostsDone: done, devicesFound: resources.length, devicesNew: 0 });
        flush();
      }
      if (scan.cancelled) return;
      if (read.length === 0) throw new Error("No region could be read. See the log for each region's error.");
      const stored = this.deps.devices.syncCloud(resources, { column: "cloud_region", values: read }, { networkId: network.id, runId: run.id, site: network.site, provider: "aws" });
      this.deps.scans.progress(run.id, { hostsTotal: regions.length, hostsDone: done, devicesFound: stored.found, devicesNew: stored.added });
      if (stored.removed > 0) log(`${count(stored.removed, "resource")} no longer in AWS ${stored.removed === 1 ? "was" : "were"} removed.`);
      log(`Done: ${count(read.length, "region")} of ${regions.length} read, ${count(stored.found, "resource")}, ${stored.added} new.`);
    } finally {
      api.close();
    }
  }

  /**
   * Read an Azure network: sign in by listing the subscriptions the credential
   * can read, then read each of the network's subscriptions (or all of them
   * when it lists none) in turn. A subscription that fails, or that the
   * credential cannot see, is logged and skipped, and the devices NerdPoll
   * already has there are kept. The scan fails only when NerdPoll cannot sign
   * in, or no subscription can be read.
   */
  private async scanAzure(scan: ActiveScan, run: ScanRunRow, network: NetworkRow, log: (line: string) => void, flush: () => void): Promise<void> {
    const credential = network.cloud_credential_id === null ? undefined : this.deps.credentials.resolve(network.cloud_credential_id);
    if (credential?.kind !== "azure") throw new Error("The network has no Azure credential. Choose one on the network's form.");
    const listed = network.cloud_scope
      .split("\n")
      .map((line) => line.trim().toLowerCase())
      .filter(Boolean);
    log(`Signing in to Azure tenant ${credential.tenantId} with ${credential.name}.`);
    flush();
    const api = this.deps.azureApi({ tenantId: credential.tenantId, clientId: credential.clientId, clientSecret: credential.clientSecret });
    try {
      let visible: { id: string; name: string; state: string }[];
      try {
        visible = await api.subscriptions();
      } catch (error) {
        throw new Error(`Azure sign-in failed: ${azureErrorText(error)}`, { cause: error });
      }
      log(`Signed in. The credential can read ${count(visible.length, "subscription")}.`);
      const names = new Map(visible.map((item) => [item.id, item.name]));
      const targets = listed.length > 0 ? listed : visible.map((item) => item.id);
      if (targets.length === 0) throw new Error("The credential can read no subscription. Give its service principal the Reader role on a subscription.");
      this.deps.scans.start(run.id, targets.length);
      const label = (id: string) => (names.get(id) ? `${names.get(id)} (${id})` : id);
      const rows: Awaited<ReturnType<typeof api.resources>> = [];
      const read: string[] = [];
      const types = network.include_instances === 1 ? AZURE_TYPES : AZURE_NETWORK_TYPES;
      let done = 0;
      for (const subscription of targets) {
        if (scan.cancelled || this.#stopped) break;
        if (!names.has(subscription)) {
          log(`${subscription}: could not be read: the credential cannot see this subscription. NerdPoll keeps what it found there before.`);
          scan.unread.push(subscription);
        } else {
          try {
            rows.push(...(await api.resources(subscription, types)));
            read.push(subscription);
          } catch (error) {
            log(`${label(subscription)}: could not be read: ${azureErrorText(error)} NerdPoll keeps what it found there before.`);
            scan.unread.push(label(subscription));
          }
        }
        done += 1;
        this.deps.scans.progress(run.id, { hostsTotal: targets.length, hostsDone: done, devicesFound: 0, devicesNew: 0 });
        flush();
      }
      if (scan.cancelled) return;
      if (read.length === 0) throw new Error("No subscription could be read. See the log for each subscription's error.");
      const result = collectAzure(rows, { includeInstances: network.include_instances === 1 });
      for (const subscription of read) {
        const found = result.resources.filter((resource) => resource.account === subscription).length;
        const parts = Object.entries(result.summaries.get(subscription) ?? {})
          .filter(([, n]) => n > 0)
          .map(([noun, n]) => count(n, noun));
        log(`${label(subscription)}: ${count(found, "resource")}${parts.length ? ` (${parts.join(", ")})` : ""}.`);
      }
      const stored = this.deps.devices.syncCloud(result.resources, { column: "cloud_account", values: read }, { networkId: network.id, runId: run.id, site: network.site, provider: "azure" });
      this.deps.scans.progress(run.id, { hostsTotal: targets.length, hostsDone: done, devicesFound: stored.found, devicesNew: stored.added });
      if (stored.removed > 0) log(`${count(stored.removed, "resource")} no longer in Azure ${stored.removed === 1 ? "was" : "were"} removed.`);
      log(`Done: ${count(read.length, "subscription")} of ${targets.length} read, ${count(stored.found, "resource")}, ${stored.added} new.`);
    } finally {
      api.close();
    }
  }

  /**
   * Read a GCP network: sign in with the service account's key, then read
   * each of the network's projects in turn: every list GCP_LISTS names (VM
   * instances only when the network includes them) and each Cloud Router's
   * status. A project that fails is logged and skipped, and the devices
   * NerdPoll already has there are kept. The scan fails only when NerdPoll
   * cannot sign in, or no project can be read.
   */
  private async scanGcp(scan: ActiveScan, run: ScanRunRow, network: NetworkRow, log: (line: string) => void, flush: () => void): Promise<void> {
    const credential = network.cloud_credential_id === null ? undefined : this.deps.credentials.resolve(network.cloud_credential_id);
    if (credential?.kind !== "gcp") throw new Error("The network has no GCP credential. Choose one on the network's form.");
    const projects = network.cloud_scope
      .split("\n")
      .map((line) => line.trim().toLowerCase())
      .filter(Boolean);
    if (projects.length === 0) throw new Error("The network lists no project. Add one on the network's form.");
    this.deps.scans.start(run.id, projects.length);
    log(`Signing in to GCP as ${credential.clientEmail} with ${credential.name}.`);
    flush();
    const api = this.deps.gcpApi({ clientEmail: credential.clientEmail, privateKey: credential.privateKey, projectId: credential.projectId });
    try {
      try {
        await api.signIn();
      } catch (error) {
        throw new Error(`GCP sign-in failed: ${gcpErrorText(error)}`, { cause: error });
      }
      log("Signed in.");
      const lists: GcpList[] = network.include_instances === 1 ? (Object.keys(GCP_LISTS) as GcpList[]) : GCP_NETWORK_LISTS;
      const data: GcpProjectData[] = [];
      let done = 0;
      for (const project of projects) {
        if (scan.cancelled || this.#stopped) break;
        try {
          data.push(await readGcpProject(api, project, lists));
        } catch (error) {
          log(`${project}: could not be read: ${gcpErrorText(error)} NerdPoll keeps what it found there before.`);
          scan.unread.push(project);
        }
        done += 1;
        this.deps.scans.progress(run.id, { hostsTotal: projects.length, hostsDone: done, devicesFound: 0, devicesNew: 0 });
        flush();
      }
      if (scan.cancelled) return;
      if (data.length === 0) throw new Error("No project could be read. See the log for each project's error.");
      const read = data.map((item) => item.project);
      const result = collectGcp(data, { includeInstances: network.include_instances === 1 });
      for (const project of read) {
        const found = result.resources.filter((resource) => resource.account === project).length;
        const parts = Object.entries(result.summaries.get(project) ?? {})
          .filter(([, n]) => n > 0)
          .map(([noun, n]) => count(n, noun));
        log(`${project}: ${count(found, "resource")}${parts.length ? ` (${parts.join(", ")})` : ""}.`);
      }
      const stored = this.deps.devices.syncCloud(result.resources, { column: "cloud_account", values: read }, { networkId: network.id, runId: run.id, site: network.site, provider: "gcp" });
      this.deps.scans.progress(run.id, { hostsTotal: projects.length, hostsDone: done, devicesFound: stored.found, devicesNew: stored.added });
      if (stored.removed > 0) log(`${count(stored.removed, "resource")} no longer in GCP ${stored.removed === 1 ? "was" : "were"} removed.`);
      log(`Done: ${count(read.length, "project")} of ${projects.length} read, ${count(stored.found, "resource")}, ${stored.added} new.`);
    } finally {
      api.close();
    }
  }

  /** Sign in to a cloud account with a credential, for the Credentials page. */
  async testCloudCredential(credential: Extract<ResolvedCredential, { kind: "aws" | "azure" | "gcp" }>): Promise<CredentialTestResult> {
    if (credential.kind === "gcp") {
      const api = this.deps.gcpApi({ clientEmail: credential.clientEmail, privateKey: credential.privateKey, projectId: credential.projectId });
      try {
        await api.signIn();
        const networks = await api.list(credential.projectId, "networks");
        return {
          ok: true,
          message: `Signed in to GCP as ${credential.clientEmail}. Project ${credential.projectId} has ${count(networks.length, "VPC network")}.`,
          details: { project: credential.projectId, "service account": credential.clientEmail },
        };
      } catch (error) {
        return { ok: false, message: `GCP sign-in failed: ${gcpErrorText(error)}` };
      } finally {
        api.close();
      }
    }
    if (credential.kind === "azure") {
      const api = this.deps.azureApi({ tenantId: credential.tenantId, clientId: credential.clientId, clientSecret: credential.clientSecret });
      try {
        const subscriptions = await api.subscriptions();
        return {
          ok: true,
          message: `Signed in to Azure tenant ${credential.tenantId}. The credential can read ${count(subscriptions.length, "subscription")}.`,
          details: Object.fromEntries(subscriptions.slice(0, 50).map((item) => [item.name || item.id, item.id])),
        };
      } catch (error) {
        return { ok: false, message: `Azure sign-in failed: ${azureErrorText(error)}` };
      } finally {
        api.close();
      }
    }
    const api = this.deps.awsApi(credential, stsRegion([]));
    try {
      const identity = await api.callerIdentity();
      return {
        ok: true,
        message: `Signed in to AWS account ${identity.account}${credential.roleArn ? " with the role" : ""}.`,
        details: { account: identity.account, arn: identity.arn },
      };
    } catch (error) {
      return { ok: false, message: `AWS sign-in failed: ${awsErrorText(error)}` };
    } finally {
      api.close();
    }
  }

  /**
   * Try each SNMP credential and poll with the first that answers, adding SSH
   * neighbors if the network asks for them. When SNMP is silent and the
   * network has SSH discovery on, poll the device over SSH instead.
   */
  private async pollHost(
    address: string,
    network: NetworkRow,
    snmpCredentials: SnmpCredential[],
    sshCredentials: SshCredential[],
    options: { port: number; timeoutMs: number; retries: number },
    reads: { arp: boolean; fdb: boolean },
    log: (line: string) => void,
    scan: ActiveScan,
  ): Promise<PollResult | IncompletePoll | null> {
    // A device NerdPoll knows is asked first with the credential that answered last time (#108): no timeout per
    // wrong credential on every known device, and fewer authentication failures in its log.
    const last = this.deps.devices.byIp(address)?.snmp_credential_id ?? null;
    const ordered = last === null ? snmpCredentials : [...snmpCredentials.filter((item) => item.id === last), ...snmpCredentials.filter((item) => item.id !== last)];
    for (const credential of ordered) {
      const client = this.deps.snmpFactory(address, credential, options);
      try {
        const system = await collectSystem(client);
        // The credential answered. From here a timeout is the device going quiet partway through (#107), not a wrong credential.
        const tracker = new ReadTracker(client);
        // A switch that indexes BRIDGE-MIB per VLAN (Cisco) answers community@vlan, or SNMPv3 context vlan-N.
        const vlanClient = (vlan: number) => tracker.wrap(this.deps.snmpFactory(address, perVlanCredential(credential, vlan), options));
        let snapshot: DeviceSnapshot | null = null;
        try {
          snapshot = await collectDevice(tracker.wrap(), address, system, { arp: reads.arp, fdb: reads.fdb, vlanClient });
        } catch (error) {
          if (!(error instanceof SnmpTimeoutError)) throw error;
          tracker.note("the device");
        }
        if (tracker.incomplete.length > 0) return { incomplete: tracker.incomplete, snapshot, snmpCredential: credential };
        if (!snapshot) continue;
        const identity = identify(snapshot.sysObjectId, snapshot.sysDescr, snapshot.sysServices);
        let sshCredentialId: number | null = null;
        let sshHostKey = "";
        const wantSsh = network.ssh_mode === "always" || (network.ssh_mode === "fallback" && snapshot.neighbors.length === 0);
        const profile = profileFor(identity.platform);
        // FortiOS has no neighbor command NerdPoll runs, so SSH would add nothing.
        if (wantSsh && sshCredentials.length > 0 && neighborCommands(profile).length > 0) {
          const ssh = await this.sshNeighbors(address, sshCredentials, this.deps.devices.byIp(address)?.ssh_host_key ?? "", profile, log, scan);
          if (ssh) {
            sshCredentialId = ssh.credentialId;
            sshHostKey = ssh.hostKey;
            snapshot.neighbors = mergeNeighbors(snapshot.neighbors, ssh.neighbors);
          }
        }
        return { snapshot, identity, snmpCredential: credential, sshCredentialId, sshHostKey };
      } catch (error) {
        if (!(error instanceof SnmpTimeoutError)) log(`${address}: SNMP with ${credential.name} failed: ${errorSummary(error)}`);
      } finally {
        client.close();
      }
    }
    return null;
  }

  /**
   * Read a device over gNMI (#156): Capabilities, then one Get per OpenConfig path (OPENCONFIG_PATHS), so a path the
   * device does not serve costs only itself. JSON_IETF when the device offers it, else JSON. Only Capabilities and Get
   * are ever sent: the seam has no other call. Each credential is tried in order, the one that answered last time
   * first; an address that refuses the connection or does not answer is not asked again with the next credential.
   */
  private async gnmiPoll(
    address: string,
    network: NetworkRow,
    credentials: GnmiCredential[],
    snmpTimeoutMs: number,
    log: (line: string) => void,
    scan: ActiveScan,
  ): Promise<PollResult | null> {
    const last = this.deps.devices.byIp(address)?.gnmi_credential_id ?? null;
    const ordered = last === null ? credentials : [...credentials.filter((item) => item.id === last), ...credentials.filter((item) => item.id !== last)];
    // A gNMI answer is larger than an SNMP one, and a device builds it before it sends anything: at least 5 seconds.
    const target = { host: address, port: network.gnmi_port, timeoutMs: Math.min(60_000, Math.max(5_000, snmpTimeoutMs * 3)) };
    for (const credential of ordered) {
      if (scan.cancelled || this.#stopped) return null;
      const client = this.deps.gnmiFactory(target, credential);
      try {
        const capabilities = await client.capabilities();
        const encoding: GnmiEncoding | null = capabilities.encodings.includes("JSON_IETF") ? "JSON_IETF" : capabilities.encodings.includes("JSON") ? "JSON" : null;
        if (!encoding) {
          log(`${address}: gNMI answered with ${credential.name}, but offers neither JSON_IETF nor JSON (${capabilities.encodings.join(", ") || "no encodings"}), so NerdPoll cannot read it.`);
          return null;
        }
        const updates = [];
        const missing: string[] = [];
        for (const path of OPENCONFIG_PATHS) {
          if (scan.cancelled || this.#stopped) return null;
          try {
            updates.push(...(await client.get([path], encoding)));
          } catch (error) {
            const kind = error instanceof GnmiError ? error.kind : "failed";
            if (kind === "invalid" || kind === "unsupported" || kind === "failed") {
              missing.push(path);
              continue;
            }
            throw error;
          }
        }
        if (missing.length === OPENCONFIG_PATHS.length) {
          log(`${address}: gNMI answered with ${credential.name}, but none of the OpenConfig paths NerdPoll reads (${missing.join(", ")}).`);
          return null;
        }
        if (missing.length > 0) log(`${address}: over gNMI, no answer for ${missing.join(", ")}; read the rest.`);
        const { snapshot, identity: read } = snapshotFromGnmi(address, mergeUpdates(updates), capabilities);
        const identity: Identity = { vendor: read.vendor, platform: read.platform, osVersion: read.osVersion, role: read.role, enterprise: null };
        return { snapshot, identity, snmpCredential: null, sshCredentialId: null, sshHostKey: "", gnmiCredentialId: credential.id };
      } catch (error) {
        const failure = error instanceof GnmiError ? error : new GnmiError(errorSummary(error), "failed");
        // Nothing listening, or nothing answering: another credential would not change that.
        if (failure.kind === "refused" || failure.kind === "unreachable" || failure.kind === "timeout") {
          if (network.gnmi_mode === "prefer" || this.deps.devices.byIp(address)?.polled_via === "gnmi") log(`${address}: ${failure.message}`);
          return null;
        }
        log(`${address}: gNMI with ${credential.name} failed: ${failure.message}`);
      } finally {
        client.close();
      }
    }
    return null;
  }

  /**
   * Poll a device that answers SSH but not SNMP: the version commands are
   * tried in turn (VERSION_PROBES) until one names a platform, which picks the
   * command set; then one pass reads the rest.
   */
  private async sshPoll(address: string, credentials: SshCredential[], arp: boolean, log: (line: string) => void, scan: ActiveScan): Promise<PollResult | null> {
    const known = this.deps.devices.byIp(address)?.ssh_host_key ?? "";
    const runner = this.deps.sshRunner;
    for (const credential of credentials) {
      try {
        let hostKey = known;
        let versionText = "";
        let platform = "";
        for (const command of VERSION_PROBES) {
          const probe = await runner.run(address, 22, credential, [command], hostKey, SSH_TIMEOUT_MS, SSH_CONNECT_TIMEOUT_MS);
          hostKey = probe.hostKey || hostKey;
          versionText = probe.outputs[command] ?? "";
          platform = parseVersion(versionText).platform;
          if (platform) break;
        }
        if (!platform) {
          log(`${address}: signed in over SSH with ${credential.name}, but no version command (${VERSION_PROBES.join(", ")}) names a network operating system NerdPoll knows. Skipped.`);
          return null;
        }
        const profile = profileFor(platform);
        const rest = await runner.run(address, 22, credential, pollCommands(profile, { arp }), hostKey, SSH_TIMEOUT_MS, SSH_CONNECT_TIMEOUT_MS);
        const { snapshot, facts } = snapshotFromSsh(address, profile, versionText, rest.outputs);
        log(`${address}: no SNMP answer; signed in over SSH with ${credential.name} and read it with the ${profile.label} commands.`);
        const role = facts.role || (snapshot.routingPeers.length > 0 ? "router" : "");
        return {
          snapshot,
          identity: { vendor: facts.vendor, platform: facts.platform, osVersion: facts.osVersion, role, enterprise: null },
          snmpCredential: null,
          sshCredentialId: credential.id,
          sshHostKey: rest.hostKey || hostKey,
        };
      } catch (error) {
        if (error instanceof HostKeyMismatchError) {
          log(`${address}: ${error.message}`);
          scan.hostKeys.push(address);
          return null;
        }
        // Nothing listens on port 22: every credential would fail the same way, and a silent address is not worth a log line.
        if (isUnreachable(error)) return null;
        log(`${address}: SSH with ${credential.name} failed: ${errorSummary(error)}`);
      }
    }
    return null;
  }

  private async sshNeighbors(
    address: string,
    credentials: SshCredential[],
    knownHostKey: string,
    profile: SshProfile,
    log: (line: string) => void,
    scan: ActiveScan,
  ): Promise<{ credentialId: number; hostKey: string; neighbors: NeighborSnapshot[] } | null> {
    for (const credential of credentials) {
      try {
        const result = await this.deps.sshRunner.run(address, 22, credential, neighborCommands(profile), knownHostKey, SSH_TIMEOUT_MS);
        const neighbors = parseNeighbors(profile, result.outputs);
        log(`${address}: SSH with ${credential.name} (${profile.label} commands) found ${count(neighbors.length, "neighbor")}.`);
        return { credentialId: credential.id, hostKey: result.hostKey, neighbors };
      } catch (error) {
        if (error instanceof HostKeyMismatchError) {
          log(`${address}: ${error.message}`);
          scan.hostKeys.push(address);
          return null;
        }
        log(`${address}: SSH with ${credential.name} failed: ${errorSummary(error)}`);
      }
    }
    return null;
  }

  /**
   * Back up a device's configuration over SSH (#134): the credential that signed in to it this scan, or before,
   * goes first, then the network's others. The configuration is kept only if its masked text changed.
   */
  private async backupConfig(
    address: string,
    deviceId: number,
    platform: string,
    found: PollResult,
    credentials: SshCredential[],
    runId: number,
    log: (line: string) => void,
    scan: ActiveScan,
  ): Promise<void> {
    const command = profileFor(platform).config;
    if (!command) {
      log(`${address}: configuration not backed up: NerdPoll has no configuration command for ${platform || "this platform"}.`);
      return;
    }
    const device = this.deps.devices.byId(deviceId);
    const preferred = found.sshCredentialId ?? device?.ssh_credential_id ?? null;
    const ordered = [...credentials.filter((item) => item.id === preferred), ...credentials.filter((item) => item.id !== preferred)];
    const knownHostKey = found.sshHostKey || device?.ssh_host_key || "";
    for (const credential of ordered) {
      try {
        const result = await this.deps.sshRunner.run(address, 22, credential, [command], knownHostKey, SSH_CONFIG_TIMEOUT_MS, SSH_CONNECT_TIMEOUT_MS);
        // A device first reached over SSH here keeps the key it presented, as neighbor collection does.
        if (!knownHostKey && result.hostKey) this.deps.devices.setHostKey(deviceId, result.hostKey);
        const text = result.outputs[command] ?? "";
        const problem = configProblem(text, MAX_OUTPUT);
        if (problem) {
          log(`${address}: configuration not backed up with ${credential.name} (${command}): ${problem}`);
          return;
        }
        const kept = this.deps.configs.record(deviceId, runId, command, text, this.deps.settings.get().configBackupsPerDevice);
        if (!kept.stored) log(`${address}: configuration unchanged since backup ${kept.latestId}.`);
        else {
          const { backup } = kept;
          const change = backup.added === null || backup.removed === null ? "" : `, +${backup.added} −${backup.removed} lines since the last`;
          log(`${address}: configuration backed up as backup ${backup.id} (${count(backup.lines, "line")}, ${count(backup.masked, "secret")} masked${change}).`);
        }
        return;
      } catch (error) {
        if (error instanceof HostKeyMismatchError) {
          log(`${address}: configuration not backed up: ${error.message}`);
          scan.hostKeys.push(address);
          return;
        }
        if (isUnreachable(error)) {
          log(`${address}: configuration not backed up: nothing answers SSH on port 22.`);
          return;
        }
        log(`${address}: configuration backup with ${credential.name} failed: ${errorSummary(error)}`);
      }
    }
  }

  /** Check one credential against one host, for the Credentials page. */
  async testCredential(credential: Exclude<ResolvedCredential, { kind: "aws" | "azure" | "gcp" }>, host: string, port?: number): Promise<CredentialTestResult> {
    if (credential.kind === "gnmi") {
      const target = { host, port: port ?? GNMI_DEFAULT_PORT, timeoutMs: 10000 };
      const client = this.deps.gnmiFactory(target, credential);
      try {
        const answer = await client.capabilities();
        const openconfig = answer.models.filter((model) => model.name.startsWith("openconfig-")).length;
        return {
          ok: true,
          message: `gNMI answered${answer.version ? `: version ${answer.version}` : ""}, ${count(answer.models.length, "model")} (${openconfig} OpenConfig).`,
          details: {
            transport: answer.tls ? (credential.caCertificate ? "TLS, the certificate checked against the credential's CA" : "TLS, the certificate checked against the system's trusted roots") : "Plain text, without TLS",
            "gNMI version": answer.version || "(not given)",
            encodings: answer.encodings.join(", ") || "(none listed)",
            models: answer.models
              .slice(0, 12)
              .map((model) => (model.version ? `${model.name} ${model.version}` : model.name))
              .join(", ") + (answer.models.length > 12 ? `, and ${answer.models.length - 12} more` : ""),
          },
        };
      } catch (error) {
        return { ok: false, message: gnmiTestMessage(error, credential.plaintext) };
      } finally {
        client.close();
      }
    }
    if (credential.kind === "ssh") {
      try {
        const known = this.deps.devices.byIp(host)?.ssh_host_key ?? "";
        const result = await this.deps.sshRunner.run(host, port ?? 22, credential, [SSH_COMMANDS.cdp], known, 10000);
        const neighbors = parseCdpDetail(result.outputs[SSH_COMMANDS.cdp] ?? "").length;
        return { ok: true, message: `Signed in over SSH. ${neighbors} CDP neighbor${neighbors === 1 ? "" : "s"} in the output.`, details: { hostKey: result.hostKey } };
      } catch (error) {
        return { ok: false, message: error instanceof HostKeyMismatchError ? error.message : `SSH failed: ${errorSummary(error)}` };
      }
    }
    const client = this.deps.snmpFactory(host, credential, { port: port ?? 161, timeoutMs: 3000, retries: 1 });
    try {
      const system = await collectSystem(client);
      const identity = identify(system.sysObjectId, system.sysDescr, system.sysServices);
      return {
        ok: true,
        message: `SNMP answered: ${system.sysName || "(no sysName)"}.`,
        details: { sysName: system.sysName, sysObjectID: system.sysObjectId, vendor: identity.vendor, platform: identity.platform, version: identity.osVersion },
      };
    } catch (error) {
      return {
        ok: false,
        message:
          error instanceof SnmpTimeoutError
            ? "No SNMP answer. Check the address, the credential, the device's SNMP access list, and any firewall on UDP 161."
            : `SNMP failed: ${errorSummary(error)}`,
      };
    } finally {
      client.close();
    }
  }
}

/**
 * An AWS error as one line: its code and message, such as
 * "UnauthorizedOperation: You are not authorized to perform this operation."
 * AWS messages name actions and ARNs, never a key.
 */
export function awsErrorText(error: unknown): string {
  const code = error instanceof Error && error.name && error.name !== "Error" ? error.name : "";
  const message = errorSummary(error).replace(/\s*Encoded authorization failure message:.*$/s, "");
  const text = code && !message.startsWith(code) ? `${code}: ${message}` : message;
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/**
 * An Azure error as one line: its code and message, without the trace and
 * correlation IDs and timestamps Microsoft Entra ID appends. Azure messages
 * name resources and roles, never a secret.
 */
export function azureErrorText(error: unknown): string {
  const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "";
  const message = errorSummary(error)
    // errorSummary leads with the error's class and code, such as "RestError (AuthorizationFailed): ".
    .replace(/^\w*Error(?: \([^)]*\))?: /, "")
    .replace(/\s*Trace ID:.*$/s, "")
    .replace(/\s*Correlation ID:.*$/s, "")
    .replace(/\s*Timestamp:.*$/s, "")
    .trim();
  const text = code && !message.startsWith(code) ? `${code}: ${message}` : message;
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** gRPC status codes the Compute Engine client reports, by name. */
const GRPC_CODES: Record<number, string> = {
  3: "INVALID_ARGUMENT",
  4: "DEADLINE_EXCEEDED",
  5: "NOT_FOUND",
  7: "PERMISSION_DENIED",
  8: "RESOURCE_EXHAUSTED",
  13: "INTERNAL",
  14: "UNAVAILABLE",
  16: "UNAUTHENTICATED",
};

/**
 * A GCP error as one line: its status and message, such as
 * "PERMISSION_DENIED: Required 'compute.networks.list' permission for
 * 'projects/example-project'." Google's messages name permissions and
 * resources, never a key.
 */
export function gcpErrorText(error: unknown): string {
  const code = error && typeof error === "object" && "code" in error && typeof error.code === "number" ? (GRPC_CODES[error.code] ?? "") : "";
  const message = errorSummary(error)
    // errorSummary leads with the error's class, such as "GoogleError: " or "GaxiosError (ERR_...): ".
    .replace(/^\w*Error(?: \([^)]*\))?: /, "")
    .trim();
  const text = code && !message.startsWith(code) ? `${code}: ${message}` : message;
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** Read one project: each list, then the status of each Cloud Router. Any failure fails the project. */
async function readGcpProject(api: GcpApi, project: string, lists: GcpList[]): Promise<GcpProjectData> {
  const items: GcpProjectData["items"] = {};
  for (const list of lists) items[list] = await api.list(project, list);
  const routerStatus = new Map<string, Record<string, unknown>>();
  for (const router of items.routers ?? []) {
    const id = gcpId(router.selfLink);
    const region = typeof router.region === "string" ? (router.region.split("/").pop() ?? "") : "";
    if (!id || !region || typeof router.name !== "string") continue;
    routerStatus.set(id, await api.routerStatus(project, region, router.name));
  }
  return { project, items, routerStatus };
}

/** The same SNMP credential, looking at one VLAN's view of BRIDGE-MIB: community@vlan (v2c) or the context vlan-N (v3). */
export function perVlanCredential(credential: SnmpCredential, vlan: number): SnmpCredential {
  return credential.kind === "snmp_v2c" ? { ...credential, community: `${credential.community}@${vlan}` } : { ...credential, context: `vlan-${vlan}` };
}

/** How many changes the scan log names one by one; it counts the rest. */
const CHANGES_LISTED = 20;

/** How many addresses that answer only TCP the scan log names; it counts the rest. */
const TCP_ONLY_LISTED = 20;

function count(n: number, noun: string, plural = `${noun}s`): string {
  return `${n} ${n === 1 ? noun : plural}`;
}

/** SSH output can repeat what SNMP found. Keep one entry per protocol, local port, and remote name. */
export function mergeNeighbors(snmp: NeighborSnapshot[], ssh: NeighborSnapshot[]): NeighborSnapshot[] {
  const key = (item: NeighborSnapshot) => `${item.protocol}|${item.localInterface.toLowerCase()}|${item.remoteName.toLowerCase()}`;
  const seen = new Set(snmp.map(key));
  return [...snmp, ...ssh.filter((item) => !seen.has(key(item)))];
}

/** What a failed gNMI test says, with what to check for the kind of failure. */
function gnmiTestMessage(error: unknown, plaintext: boolean): string {
  const text = error instanceof GnmiError ? error.message : `gNMI failed: ${errorSummary(error)}`;
  if (!(error instanceof GnmiError)) return text;
  switch (error.kind) {
    case "tls":
      return `${text}. Check the CA certificate and the TLS name on the credential${plaintext ? "" : ", and that the device serves gNMI over TLS"}.`;
    case "unreachable":
      return plaintext ? `${text}. If the device serves gNMI over TLS, turn plain text off on the credential.` : `${text}. Check the address, the port, and any firewall.`;
    case "refused":
      return `${text} Check the port (9339, 57400, and 6030 are common) and that gNMI is turned on.`;
    case "auth":
      return `${text}. Check the user name and password, and the user's gNMI access on the device.`;
    default:
      return text;
  }
}
