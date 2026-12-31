import { isIP } from "node:net";
import type { AwsApiFactory } from "../cloud/aws/api.js";
import { collectAwsRegion } from "../cloud/aws/collect.js";
import { stsRegion } from "../cloud/aws/regions.js";
import { collectAzure } from "../cloud/azure/collect.js";
import { AZURE_CLOUDS, AZURE_NETWORK_TYPES, AZURE_TYPES, type AzureApiFactory } from "../cloud/azure/api.js";
import { GCP_LISTS, GCP_NETWORK_LISTS, type GcpApi, type GcpApiFactory, type GcpList } from "../cloud/gcp/api.js";
import { collectGcp, gcpId, type GcpProjectData } from "../cloud/gcp/collect.js";
import type { CloudResource } from "../cloud/model.js";
import { ControllerError, type ControllerGet, type ControllerSignIn } from "../controllers/http.js";
import type { ControllerScope } from "../controllers/model.js";
import { openController, type ControllerCredential } from "../controllers/open.js";
import { CONTROLLERS, isController, isHypervisor, type ControllerKind } from "../controllers/products.js";
import type { ChangeStore } from "../changes/store.js";
import type { CredentialStore, ResolvedCredential } from "../credentials/store.js";
import { CHANGES_PER_SCAN, describeChange, diffStates, summarizeChanges, type Ageing, type ChangeEvent, type NetworkState } from "../devices/changes.js";
import type { DeviceStore } from "../devices/store.js";
import { errorSummary } from "../http.js";
import { nowIso } from "../db/database.js";
import { logger } from "../logger.js";
import type { FinishedScan } from "../metrics/metrics.js";
import type { MibService } from "../mibs/store.js";
import { identifyDevice } from "./vendorFacts.js";
import { NodeLostError, type WorkNode } from "../cluster/work.js";
import type { NetworkRow, NetworkStore } from "../networks/store.js";
import { CHECKPOINT_INTERVAL_MS, fingerprint, LowWater, readStored, stateFromJson, stateToJson, type DiscoveryCheckpoint, type DiscoveryResumeState } from "../scans/resume.js";
import type { ScanRunRow, ScanRunStore } from "../scans/store.js";
import type { SettingsStore } from "../settings/store.js";
import { eventsFromChanges, type WebhookBatch } from "../webhooks/events.js";
import { PROTOCOL_NAME, type DeviceSnapshot } from "./collect.js";
import { canonicalIp, ipFamily, isLocalOnly, normalizeMac } from "./ip.js";
import { HostPoller, type CredentialTestResult, type DeviceCredential, type FoundDevice, type PollJob, type PollerDeps, type Stop } from "./poller.js";
import { ArpAddresses, edgeEndpoints, sightingsOf } from "./endpoints.js";
import type { SnmpCredential } from "./snmp.js";
import type { GnmiCredential } from "./gnmi.js";
import { MAX_OUTPUT, type SshCredential } from "./ssh.js";
import { configProblem, type ConfigStore } from "../configs/store.js";
import { profileFor } from "./sshProfiles.js";
import { AddressSet, expandTargets, isHostName, parseTargets, PRIVATE_SCOPE } from "./targets.js";

/** What a scan's log calls the devices of each role a controller has. */
const CONTROLLER_NOUN: Record<string, string> = { firewall: "gateway", switch: "switch", wireless: "access point", router: "cellular gateway", power: "power device" };
const controllerProblem = (error: unknown) => (error instanceof ControllerError ? error.message : errorSummary(error));

const PROGRESS_INTERVAL_MS = 1000;
/** How long a scan waits when none of its nodes (#163) is online, before it fails. */
export const NODE_WAIT_MS = 60_000;

/** The nodes a network is polled from: those online now, and the names of all that were chosen. `clustered` when others than this one can be; `others`, the online nodes that were not chosen. */
export type Pollers = { online: WorkNode[]; chosen: string[]; clustered: boolean; others?: string[] };

export type DiscoveryDeps = PollerDeps & {
  networks: NetworkStore;
  scans: ScanRunStore;
  devices: DeviceStore;
  changes: ChangeStore;
  credentials: CredentialStore;
  mibs: MibService;
  settings: SettingsStore;
  /** Configuration backups (#134). */
  configs: ConfigStore;
  /** The nodes that poll a network (#163), for the scan to share its addresses among. Absent: this one does it all. */
  pollers?: (network: NetworkRow) => Pollers;
  /** How long a scan waits when none of its nodes is online. */
  nodeWaitMs?: number;
  /** Opens the AWS API for a credential. */
  awsApi: AwsApiFactory;
  /** Opens Azure Resource Graph for a credential. */
  azureApi: AzureApiFactory;
  /** Asks a controller (#305). */
  controllerGet: ControllerGet;
  controllerSignIn: ControllerSignIn;
  /** Opens the Compute Engine API for a GCP service account. */
  gcpApi: GcpApiFactory;
  /** Hands a scan's webhook events (#42) to the webhook store. */
  notify?: (batch: WebhookBatch) => void;
  /** A running scan was told to stop: take back the jobs it gave to other nodes. */
  onStopped?: () => void;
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
 * `stopped` is what its jobs watch.
 */
type ActiveScan = { runId: number; cancelled: boolean; readonly stopped: boolean; byUser: boolean; stopping: boolean; promise: Promise<void>; hostKeys: string[]; unread: string[] };

const STOPPING = "NerdPoll is stopping: this scan stops here, and resumes where it left off when NerdPoll starts again.";

/**
 * Runs scans. A scan walks the network's targets with a bounded number of
 * hosts in flight. Each host gets the SNMP credentials in the order the
 * network lists them; the first that answers is used for the full poll.
 */
export class DiscoveryService {
  readonly #queue: number[] = [];
  readonly #active = new Map<number, ActiveScan>();
  #stopped = false;
  #why = STOPPING;
  /** This node, which reads devices itself. */
  readonly #here: WorkNode;
  /** Wakes the scans that wait for a node, when one comes online or goes. */
  readonly #waiting = new Set<() => void>();

  constructor(private readonly deps: DiscoveryDeps) {
    const poller = new HostPoller(deps);
    this.#here = { id: "", name: "", available: () => true, run: (job, stop) => poller.run(job, stop) };
  }

  /** This node as one that takes jobs, for the cluster to name among the others. */
  get here(): WorkNode {
    return this.#here;
  }

  /** A node came online, went offline, or was removed: running scans look at their nodes again. */
  nodesChanged(): void {
    for (const wake of this.#waiting) wake();
  }

  /** Queue a scan. Returns the run, or the run already queued or running for this network. */
  request(networkId: number, trigger: "manual" | "schedule", requestedBy: string): { run: ScanRunRow; alreadyRunning: boolean } {
    // One of single devices (#309) is not what was asked for: this scan waits until it is done.
    const existing = this.deps.scans.activeWhole(networkId);
    if (existing) return { run: existing, alreadyRunning: true };
    const run = this.deps.scans.create(networkId, trigger, requestedBy);
    this.deps.networks.markRun(networkId, run.created_at);
    this.#queue.push(run.id);
    this.pump();
    return { run, alreadyRunning: false };
  }

  /**
   * Queue a scan of single devices, which said that something changed (#309). Nothing else of the network is touched: no
   * other device is probed, aged, or marked, and its schedule stays as it is. Returns none when the devices are gone.
   */
  requestDevices(networkId: number, deviceIds: number[], topics: string): ScanRunRow | undefined {
    const ids = deviceIds.filter((id) => this.deps.devices.byId(id)?.network_id === networkId);
    if (ids.length === 0) return undefined;
    const run = this.deps.scans.create(networkId, "manual", topics, ids);
    this.#queue.push(run.id);
    this.pump();
    return run;
  }

  cancel(runId: number): boolean {
    const active = [...this.#active.values()].find((scan) => scan.runId === runId);
    if (active) {
      active.cancelled = true;
      active.byUser = true;
      this.deps.onStopped?.();
      // A scan that waits for a node sees the cancel now, not when the wait is over.
      this.nodesChanged();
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
  /** Halt the scans where they are, for another master to go on with (#165). This one may take them up again. */
  async halt(): Promise<void> {
    this.#why = "The master role moves to another node: this scan stops here, and resumes where it left off there.";
    await this.stop();
    this.#why = STOPPING;
    this.#stopped = false;
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#queue.splice(0);
    for (const scan of this.#active.values()) {
      scan.stopping = true;
      scan.cancelled = true;
    }
    this.deps.onStopped?.();
    this.nodesChanged();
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
    while (this.#active.size < limit) {
      // Two scans of one network never run together: a scan of single devices and one of all of it can both be asked for (#309).
      const busy = new Set([...this.#active.keys()].map((id) => this.deps.scans.byId(id)?.network_id));
      const at = this.#queue.findIndex((id) => !busy.has(this.deps.scans.byId(id)?.network_id));
      if (at < 0) return;
      const [runId] = this.#queue.splice(at, 1) as [number];
      const scan: ActiveScan = {
        runId,
        cancelled: false,
        get stopped() {
          return this.cancelled;
        },
        byUser: false,
        stopping: false, promise: Promise.resolve(),
        hostKeys: [],
        unread: [],
      };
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
        if (resuming) log(`A scan of a ${isController(network.kind) ? "controller reads it" : "cloud reads the account"} again from the start.`);
        if (isController(network.kind)) await this.scanController(scan, run, network, network.kind, log, flush);
        else if (network.kind === "azure") await this.scanAzure(scan, run, network, log, flush);
        else if (network.kind === "gcp") await this.scanGcp(scan, run, network, log, flush);
        else await this.scanAws(scan, run, network, log, flush);
      }
      if (scan.stopping && !scan.byUser) {
        log(this.#why);
        flush();
        return;
      }
      // Where this network meets another: cloud links and BGP sessions that end on a polled device.
      const partial = run.only_devices !== "";
      if (!scan.cancelled && !partial) for (const line of this.deps.devices.hybridLog(network.id)) log(line);
      changes = this.recordChanges(network.id, run.id, before, since, log, !scan.cancelled && !partial);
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
    // The scan metrics are about whole networks (#309).
    if (!this.deps.onScanCounted || !run || run.only_devices || !network || !["completed", "failed", "cancelled"].includes(run.status)) return;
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
    const events = eventsFromChanges(
      changes,
      (id) => this.deps.devices.byId(id)?.management_ip ?? "",
      (change) => change.deviceId !== null && this.deps.changes.peerWasDown(change.deviceId, change.subject, scan.runId),
    );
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
      const where = scan.unread.length > 0 ? `could not read ${scan.unread.join(", ")}` : (isController(network.kind) ? "could not read the controller" : "could not read the cloud account");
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
    // A device that said something changed (#309) is read alone: its neighbors' addresses are looked up, and not followed.
    const only = run.only_devices ? (JSON.parse(run.only_devices) as number[]).map((id) => this.deps.devices.byId(id)).filter((device) => device !== undefined) : null;
    const crawlDepth = only ? 0 : network.crawl_depth;
    // Endpoints (#34): read the forwarding table, and the ARP table for the hosts' addresses.
    const collectEndpoints = network.collect_endpoints === 1;
    // Hypervisor hosts are looked for on every port, not only the access ports (#308).
    const hostMacs = collectEndpoints ? this.deps.devices.hostMacs() : new Set<string>();
    const reads = { arp: crawl || collectEndpoints, fdb: collectEndpoints };
    // Configuration backups (#134): over SSH, so only with an SSH credential.
    const configBackups = network.config_backups === 1 && sshCredentials.length > 0;
    const settings = this.deps.settings.get();
    // Each device's ARP table is merged as it is read (#108), not kept whole until the end.
    let arpAddresses = new ArpAddresses();
    const endpointDevices = new Set<number>();

    const queue: { host: string; depth: number }[] = (only ? only.map((device) => device.management_ip).filter((ip) => ip && !exclusions.has(ip)) : [...expandTargets(parsed.specs, exclusions)]).map((host) => ({ host, depth: 0 }));
    const queued = new Set(queue.map((item) => item.host));
    const probed = new Set<string>();
    const answered = new Set<number>();
    // Addresses that answered neither SNMP nor SSH but answer TCP, with what answered ("22 open, 443 refused").
    const tcpAnswers = new Map<string, string>();
    const pollers = (): Pollers => this.deps.pollers?.(network) ?? { online: [this.#here], chosen: [], clustered: false };
    // A name is looked up where the device is polled: a branch's own DNS may know what the master's does not.
    const names = new Map<string, Promise<string[]>>();
    const resolve = (name: string, node: WorkNode) => {
      const key = `${node.id} ${name.toLowerCase()}`;
      let found = names.get(key);
      if (!found) {
        found = node.run({ kind: "resolve", name }, scan).then((answer) => answer.addresses);
        names.set(key, found);
        // A node that went offline says nothing about the name.
        found.catch(() => names.delete(key));
      }
      return found;
    };
    // Set anew by each wait of the loop that gives out the work.
    let wake: () => void = () => {};
    const { clustered } = pollers();
    let hostsDone = 0;
    let devicesFound = 0;
    let devicesNew = 0;
    let lastProgress = 0;

    // Resume (#110): the queue as the targets give it, then the neighbors the crawl had added; the items
    // before the checkpoint's mark are done. A checkpoint is used only for the same targets and crawl.
    const initial = queue.length;
    const targetsPrint = fingerprint([network.targets, network.exclusions, network.crawl_scope, network.crawl_neighbors, network.crawl_depth, initial, ...(only ? [run.only_devices] : [])]);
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
        else {
          const node = pollers().online[0] ?? this.#here;
          for (const address of await resolve(item.host, node).catch(() => [])) if (!exclusions.has(address)) probed.add(address);
        }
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
      if (only) log(`Reading ${only.map((device) => `${device.sys_name || "(no name)"} (${device.management_ip})`).join(", ")} again: ${only.length === 1 ? "it" : "they"} sent a message about this: ${run.requested_by}. The rest of the network stays as it is.`);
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
    const recoverAddresses = async (address: string, snapshot: DeviceSnapshot, node: WorkNode) => {
      // Its IPv4 address before an IPv6 one (#299).
      const arp = new Map(snapshot.arp.toSorted((a, b) => Number(b.ip.includes(":")) - Number(a.ip.includes(":"))).map((entry) => [entry.mac, entry.ip]));
      for (const neighbor of snapshot.neighbors) {
        if (neighbor.remoteIp) continue;
        const label = neighbor.remoteName || neighbor.remoteChassisId;
        const mac = normalizeMac(neighbor.remoteChassisId);
        const fromArp = mac ? arp.get(mac) : undefined;
        if (fromArp) {
          neighbor.remoteIp = fromArp;
          neighbor.remoteIpSource = "arp";
          log(`${address}: ${neighbor.protocol.toUpperCase()} neighbor ${label} reports no management address; its MAC ${mac} is ${fromArp} in the ${fromArp.includes(":") ? "IPv6 neighbor" : "ARP"} table.`);
          continue;
        }
        const name = neighbor.remoteName.replace(/\(.*\)$/, "").trim();
        if (!isHostName(name)) continue;
        const found = await resolve(name, node);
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
          .map((peer) => ({ ip: peer.remoteAddress, name: "", kind: `${PROTOCOL_NAME[peer.protocol]} ${peer.protocol === "bgp" ? "peer" : "neighbor"}` })),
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
        wake();
        log(`${address}: following ${candidate.kind} ${candidate.name || ip}${candidate.name ? ` at ${ip}` : ""}.`);
      }
      if (outside.length > 0) log(`${address}: not following ${count(outside.length, "neighbor")} outside the crawl scope: ${outside.join(", ")}.`);
      if (excluded.length > 0) log(`${address}: not following ${count(excluded.length, "excluded neighbor")}: ${excluded.join(", ")}.`);
    };

    /** Read one address from a node, with the credential that answered there last time first. */
    const poll = (address: string, node: WorkNode) => {
      // A device NerdPoll knows is asked first with the credential that answered last time (#108): no timeout per
      // wrong credential on every known device, and fewer authentication failures in its log.
      const known = this.deps.devices.byIp(address);
      const job: PollJob = {
        kind: "poll",
        address,
        snmp: lastFirst(snmpCredentials, known?.snmp_credential_id),
        snmpOptions: options,
        ssh: sshCredentials,
        sshMode: network.ssh_mode,
        sshDiscovery,
        gnmi: lastFirst(gnmiCredentials, known?.gnmi_credential_id),
        gnmiMode,
        gnmiPort: network.gnmi_port,
        gnmiExpected: gnmiMode === "prefer" || known?.polled_via === "gnmi",
        hostKey: known?.ssh_host_key ?? "",
        reads,
      };
      return node.run(job, scan);
    };

    const scanHost = async (item: { host: string; depth: number }, node: WorkNode) => {
      let addresses: string[] = [canonicalIp(item.host)];
      if (!isIP(item.host)) {
        addresses = (await resolve(item.host, node)).filter((address) => !exclusions.has(address));
        if (addresses.length === 0) {
          log(`${item.host}: the name did not resolve, or every address it resolves to is excluded.`);
          return;
        }
        if (addresses.length > 1) log(`${item.host}: resolves to ${addresses.join(", ")}; trying each until one answers.`);
      }
      for (const address of addresses) {
        let reader = node;
        let answer = await poll(address, reader);
        // A device NerdPoll knows may be out of this node's reach, not down: the network's other nodes try too.
        if (!answer.found && !scan.cancelled && this.deps.devices.byIp(address)) {
          for (const other of pollers().online) {
            if (other.id === node.id || scan.cancelled) continue;
            const second = await poll(address, other).catch((error: unknown) => {
              if (error instanceof NodeLostError) return null;
              throw error;
            });
            if (!second?.found) continue;
            log(`${address}: ${node.name} got no answer; ${other.name} did.`);
            answer = second;
            reader = other;
            break;
          }
        }
        for (const line of answer.log) log(line);
        if (answer.hostKeyChanged) {
          scan.hostKeys.push(address);
          this.deps.devices.noteHostKeyChanged(address);
        }
        probed.add(address);
        let { found } = answer;
        if (!found) {
          if (answer.tcp) tcpAnswers.set(address, answer.tcp);
          continue;
        }
        if (found.kind === "incomplete") {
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
            if (partial && crawl && item.depth < crawlDepth) follow(address, item, partial);
            return;
          }
          if (!partial) {
            log(`${address}: answered SNMP, then stopped answering before NerdPoll could read it.`);
            return;
          }
          log(`${address}: answered SNMP, then stopped answering while NerdPoll read ${what}. Stored what was read; the next scan reads it in full.`);
          found = {
            kind: "device",
            snapshot: partial,
            identity: identifyDevice(partial),
            snmpCredentialId: found.snmpCredentialId,
            gnmiCredentialId: null,
            sshCredentialId: null,
            sshHostKey: "",
          };
        }
        const { snapshot } = found;
        // Here, not where the device was read: a slave of a cluster has no imported MIBs.
        const identity = this.deps.mibs.withVendor(found.identity, snapshot.sysObjectId);
        if (crawl) await recoverAddresses(address, snapshot, reader);
        const snmpCredential = snmpCredentials.find((credential) => credential.id === found.snmpCredentialId);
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
            snmpCredentialId: snmpCredential?.id ?? null,
            snmpVersion: snmpCredential ? (snmpCredential.kind === "snmp_v2c" ? "v2c" : "v3") : "",
            polledVia: snmpCredential ? "snmp" : found.gnmiCredentialId ? "gnmi" : "ssh",
            gnmiCredentialId: found.gnmiCredentialId,
            polledNode: reader.name,
            sshCredentialId: found.sshCredentialId,
            sshHostKey: found.sshHostKey,
            identity,
            productName: this.deps.mibs.namesOf(snapshot.sysObjectId).product,
          },
          existing,
        );
        answered.add(result.id);
        devicesFound += 1;
        if (result.isNew) devicesNew += 1;
        const peers = snapshot.routingPeers.length > 0 ? `, ${count(snapshot.routingPeers.length, "routing neighbor")}` : "";
        const managed = snapshot.accessPoints?.length ? `, ${count(snapshot.accessPoints.length, "access point")}` : "";
        log(
          `${address}: ${snapshot.sysName || "(no name)"}${identity.platform ? `, ${identity.platform}` : ""}${snmpCredential ? "" : found.gnmiCredentialId ? ", over gNMI" : ", over SSH"}${clustered ? `, by ${reader.name}` : ""}, ` +
            `${count(snapshot.interfaces.length, "interface")}, ${count(snapshot.neighbors.length, "neighbor")}${peers}${managed}${result.isNew ? " (new)" : ""}.`,
        );
        if (configBackups && !scan.cancelled) await this.backupConfig(reader, address, result.id, identity.platform, found, sshCredentials, run.id, log, scan);
        if (collectEndpoints) {
          arpAddresses.add(snapshot.arp);
          if (snapshot.fdb) {
            this.deps.devices.storeSightings(result.id, sightingsOf(snapshot, hostMacs));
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
        if (crawl && item.depth < crawlDepth) follow(address, item, snapshot);
        return;
      }
      if (addresses.length > 1) log(`${item.host}: none of its addresses answered.`);
    };

    // Each node reads up to `concurrency` addresses at a time, taking the next from the one queue as it finishes: a
    // fast node does more of them. An address whose node was lost goes back, for the next that is free.
    const perNode = Math.max(1, Math.min(network.concurrency, 256));
    const back: number[] = [];
    let cursor = water.done;
    const next = () => back.shift() ?? (cursor < queue.length ? cursor++ : undefined);
    const work = async (node: WorkNode) => {
      while (!scan.cancelled && !this.#stopped && !failure && node.available()) {
        const index = next();
        if (index === undefined) return;
        const item = queue[index]!;
        try {
          await scanHost(item, node);
        } catch (error) {
          if (error instanceof NodeLostError) {
            back.push(index);
            return;
          }
          log(`${item.host}: ${errorSummary(error)}`);
        }
        // An address cut short by a stop is not done: a resumed scan probes it again.
        if (!scan.cancelled) water.finish(index);
        hostsDone += 1;
        progress();
      }
    };
    // What stopped a worker that is not about one address: the network was deleted, or the disk is full. It ends the scan.
    let failure: { error: unknown } | null = null;
    const busy = new Map<string, number>();
    const online = new Map<string, string>();
    let working = 0;
    let aloneSince = 0;
    try {
      while (!scan.cancelled && !this.#stopped && !failure) {
        const waiting = back.length + queue.length - cursor;
        if (waiting === 0 && working === 0) break;
        const wakeup = new Promise<void>((resolve) => (wake = resolve));
        this.#waiting.add(wake);
        const nodes = pollers();
        // Say who comes and goes, so a slow scan has its reason in its log.
        for (const [id, name] of online) {
          if (nodes.online.some((node) => node.id === id)) continue;
          online.delete(id);
          log(`${name} went offline. Its addresses go to ${nodes.online.length > 0 ? "the other nodes" : "the next node that comes online"}.`);
        }
        for (const node of nodes.online) {
          if (nodes.clustered && !online.has(node.id)) log(`${node.name} polls this network.`);
          online.set(node.id, node.name);
        }
        let free = waiting;
        // One worker at a time to each node in turn, so few addresses are spread as well as many.
        for (let round = 0; round < perNode && free > 0; round++) {
          for (const node of nodes.online) {
            const has = busy.get(node.id) ?? 0;
            if (has >= perNode || free <= 0) continue;
            busy.set(node.id, has + 1);
            working += 1;
            free -= 1;
            void work(node)
              .catch((error: unknown) => {
                failure ??= { error };
              })
              .finally(() => {
                busy.set(node.id, busy.get(node.id)! - 1);
                working -= 1;
                wake();
              });
          }
        }
        let timer: NodeJS.Timeout | undefined;
        if (working === 0) {
          // Nobody to give work to. Waiting also covers a restart of the master: its slaves are back in seconds.
          if (nodes.chosen.length === 0) throw new Error("No node polls this network: the one that did was removed. Choose another on the network's form.");
          const wait = this.deps.nodeWaitMs ?? NODE_WAIT_MS;
          const now = Date.now();
          if (aloneSince === 0) {
            aloneSince = now;
            log(`Waiting for ${nodes.chosen.join(" or ")} to come online.`);
            progress(true);
          }
          const left = aloneSince + wait - now;
          if (left <= 0) {
            throw new Error(
              `None of the nodes that poll this network is online (${nodes.chosen.join(", ")}). ${count(waiting, "address", "addresses")} ${waiting === 1 ? "was" : "were"} not read, and no device was marked unreachable.`,
            );
          }
          timer = setTimeout(wake, left);
        } else aloneSince = 0;
        await wakeup;
        clearTimeout(timer);
        this.#waiting.delete(wake);
      }
      // Stopped: the jobs still out come back at once, or finish what they are at.
      while (working > 0) {
        await new Promise<void>((resolve) => (wake = resolve));
      }
      if (failure) throw (failure as { error: unknown }).error;
    } finally {
      this.#waiting.delete(wake);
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
      const answering = new Map([...tcpAnswers].filter(([ip]) => !known.has(ip)));
      this.deps.devices.storeAnswering(network.id, probed, answering, settings.endpointRetentionDays);
      const others = [...answering].map(([ip, answer]) => `${ip} (${answer})`);
      if (others.length > 0) {
        const shown = others.slice(0, TCP_ONLY_LISTED);
        const more = others.length > shown.length ? `, and ${others.length - shown.length} more` : "";
        log(
          `${count(others.length, "address", "addresses")} answer${others.length === 1 ? "s" : ""} TCP but neither SNMP nor SSH, so NerdPoll cannot read ${others.length === 1 ? "it" : "them"}: ` +
            `${shown.join(", ")}${more}. If one is a network device, check its credentials and access lists.`,
        );
      }
    }
    if (!scan.cancelled && devicesFound === 0 && !only) {
      // The usual reason in a cluster: another node is the one that reaches these addresses.
      const { chosen, others = [] } = pollers();
      if (others.length > 0) {
        const near = others.length > 3 ? `one of the ${others.length} other nodes` : others.join(" or ");
        log(`Nothing answered ${chosen.join(" or ")}. If ${near} reaches these addresses, choose it under Polled by on the network's form.`);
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
    log(`Signing in to ${AZURE_CLOUDS[credential.cloud].label} tenant ${credential.tenantId} with ${credential.name}.`);
    flush();
    const api = this.deps.azureApi({ cloud: credential.cloud, tenantId: credential.tenantId, clientId: credential.clientId, clientSecret: credential.clientSecret });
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
  async testController(credential: ControllerCredential): Promise<CredentialTestResult> {
    const { name, scope, who } = CONTROLLERS[credential.kind];
    try {
      const scopes = await openController(credential, { get: this.deps.controllerGet, signIn: this.deps.controllerSignIn }).scopes();
      return {
        ok: scopes.length > 0,
        message: `Signed in to ${name} at ${new URL(credential.url).host}. The ${who} can read ${count(scopes.length, scope)}${scopes.length > 0 ? `: ${scopes.slice(0, 20).map((item) => item.name).join(", ")}${scopes.length > 20 ? ", …" : ""}` : ""}.`,
        details: Object.fromEntries(scopes.slice(0, 50).map((item) => [item.name || item.id, item.id])),
      };
    } catch (error) {
      return { ok: false, message: `${name}: ${controllerProblem(error)}` };
    }
  }

  /**
   * Read a network through its controller (#305): list the sites or organizations the key can read, then read those the
   * network names, or all of them. One that cannot be read is logged and skipped, and what NerdPoll has of it stays.
   */
  private async scanController(scan: ActiveScan, run: ScanRunRow, network: NetworkRow, kind: ControllerKind, log: (line: string) => void, flush: () => void): Promise<void> {
    const { name, scope: noun, who } = CONTROLLERS[kind];
    const credential = network.cloud_credential_id === null ? undefined : this.deps.credentials.resolve(network.cloud_credential_id);
    if (credential?.kind !== kind) throw new Error(`The network has no ${name} credential. Choose one on the network's form.`);
    const api = openController(credential as ControllerCredential, { get: this.deps.controllerGet, signIn: this.deps.controllerSignIn }, { stopped: () => scan.cancelled || this.#stopped });
    log(`Reading ${name} at ${new URL((credential as ControllerCredential).url).host} with ${credential.name}.`);
    flush();
    const lines = network.cloud_scope.split("\n").map((line) => line.trim()).filter(Boolean);
    let scopes: ControllerScope[];
    let targets: ControllerScope[];
    try {
      scopes = await api.scopes();
      log(`Signed in. The ${who} can read ${count(scopes.length, noun)}.`);
      targets = scopes;
      if (lines.length > 0) {
        const { chosen, unknown } = await api.choose(lines, scopes);
        targets = chosen;
        for (const line of unknown) {
          log(`${line}: could not be read: the ${who} sees no such ${noun}. NerdPoll keeps what it found there before.`);
          scan.unread.push(line);
        }
      }
    } catch (error) {
      if (scan.cancelled) return;
      throw new Error(`${name}: ${controllerProblem(error)}`, { cause: error });
    }
    if (targets.length === 0) throw new Error(lines.length > 0 ? `The ${who} can read none of what the network lists.` : `The ${who} can read no ${noun}.`);
    this.deps.scans.start(run.id, targets.length);
    const settings = this.deps.settings.get();
    const endpoints = network.collect_endpoints === 1;
    const totals = { found: 0, added: 0, offline: 0, endpoints: 0 };
    const whole: string[] = [];
    const seen = new Set<string>();
    const elsewhere = new Map<string, string[]>();
    let read = 0;
    let done = 0;
    for (const target of targets) {
      if (scan.cancelled || this.#stopped) break;
      try {
        const { devices, scopes } = await api.read(target, { endpoints, log });
        if (scan.cancelled || this.#stopped) break;
        const stored = this.deps.devices.syncController(devices, {
          networkId: network.id,
          runId: run.id,
          site: network.site,
          product: kind,
          // Turned off while the scan ran: store none.
          endpointCap: endpoints && this.deps.networks.byId(network.id)?.collect_endpoints === 1 ? settings.endpointsPerDevice : null,
        });
        read += 1;
        whole.push(...scopes);
        for (const device of devices) seen.add(device.id);
        for (const key of ["found", "added", "offline", "endpoints"] as const) totals[key] += stored[key];
        for (const item of stored.elsewhere) elsewhere.set(item.network, [...(elsewhere.get(item.network) ?? []), item.name]);
        const roles = new Map<string, number>();
        for (const device of devices) {
          const called = device.noun ?? CONTROLLER_NOUN[device.identity.role] ?? "other device";
          roles.set(called, (roles.get(called) ?? 0) + 1);
        }
        const parts = [...roles].map(([called, n]) => count(n, called, called === "switch" ? "switches" : undefined));
        log(`${target.name}: ${count(devices.length, "device")}${parts.length > 0 ? ` (${parts.join(", ")})` : ""}${isHypervisor(kind) ? `, ${count(devices.reduce((n, device) => n + (device.snapshot.virtualMachines?.length ?? 0), 0), "virtual machine")}` : ""}${stored.offline > 0 ? `, ${stored.offline} offline` : ""}.`);
      } catch (error) {
        if (scan.cancelled) break;
        if (!(error instanceof ControllerError)) throw error;
        log(`${target.name}: could not be read: ${error.message} NerdPoll keeps what it found there before.`);
        scan.unread.push(target.name);
      }
      done += 1;
      this.deps.scans.progress(run.id, { hostsTotal: targets.length, hostsDone: done, devicesFound: totals.found, devicesNew: totals.added });
      flush();
    }
    if (scan.cancelled || this.#stopped) return;
    if (read === 0) throw new Error(`No ${noun} could be read. See the log for each one's error.`);
    for (const [where, names] of elsewhere) {
      log(`${where} already has ${names.slice(0, 10).join(", ")}${names.length > 10 ? `, and ${names.length - 10} more` : ""}. NerdPoll leaves ${names.length === 1 ? "it" : "them"} there, and ${isHypervisor(kind) ? "adds the virtual machines" : `links to ${names.length === 1 ? "it" : "them"}`}.`);
    }
    if (endpoints) {
      log(`Endpoints: ${count(totals.endpoints, "endpoint")} on the ports of ${name} devices.`);
      const pruned = this.deps.devices.pruneEndpoints(settings.endpointRetentionDays);
      if (pruned > 0) log(`${count(pruned, "endpoint")} not seen for ${count(settings.endpointRetentionDays, "day")} ${pruned === 1 ? "was" : "were"} deleted.`);
    }
    const links = isHypervisor(kind) ? this.deps.devices.hostLinkCount(network.id) : 0;
    if (links > 0) log(`${count(links, "link")} from these hosts to switch ports, by MAC address.`);
    // Everything was read: a device of a site that no longer exists, or that the controller no longer lists, is gone too.
    const removed = this.deps.devices.removeGoneFromController(network.id, kind, lines.length === 0 && read === targets.length ? null : whole, seen);
    if (removed > 0) log(`${count(removed, "device")} no longer in ${name} ${removed === 1 ? "was" : "were"} removed.`);
    log(`Done: ${count(read, noun)} of ${targets.length} read, ${count(totals.found, "device")}, ${totals.added} new.`);
  }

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
      const api = this.deps.azureApi({ cloud: credential.cloud, tenantId: credential.tenantId, clientId: credential.clientId, clientSecret: credential.clientSecret });
      try {
        const subscriptions = await api.subscriptions();
        return {
          ok: true,
          message: `Signed in to ${AZURE_CLOUDS[credential.cloud].label} tenant ${credential.tenantId}. The credential can read ${count(subscriptions.length, "subscription")}.`,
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
   * Back up a device's configuration over SSH (#134), from the node that read the device: the credential that signed
   * in to it this scan, or before, goes first, then the network's others. The configuration is kept only if its
   * masked text changed.
   */
  private async backupConfig(node: WorkNode, address: string, deviceId: number, platform: string, found: FoundDevice, credentials: SshCredential[], runId: number, log: (line: string) => void, scan: ActiveScan): Promise<void> {
    if (!profileFor(platform).config) {
      log(`${address}: configuration not backed up: NerdPoll has no configuration command for ${platform || "this platform"}.`);
      return;
    }
    const device = this.deps.devices.byId(deviceId);
    const hostKey = found.sshHostKey || device?.ssh_host_key || "";
    const answer = await node.run({ kind: "config", address, platform, ssh: lastFirst(credentials, found.sshCredentialId ?? device?.ssh_credential_id), hostKey }, scan).catch((error: unknown) => {
      // The device is stored; only its configuration waits for the next scan.
      if (error instanceof NodeLostError && !scan.cancelled) return null;
      throw error;
    });
    if (!answer) {
      log(`${address}: configuration not backed up: ${node.name} went offline while it read it.`);
      return;
    }
    for (const line of answer.log) log(line);
    if (answer.hostKeyChanged) {
      scan.hostKeys.push(address);
      this.deps.devices.noteHostKeyChanged(address);
    }
    if (!answer.read) return;
    // A device first reached over SSH here keeps the key it presented, as neighbor collection does. A stored key it presented again ends a changed one.
    if (answer.hostKey) this.deps.devices.setHostKey(deviceId, answer.hostKey);
    const { text, command, credential } = answer.read;
    const problem = configProblem(text, MAX_OUTPUT);
    if (problem) {
      log(`${address}: configuration not backed up with ${credential} (${command}): ${problem}`);
      return;
    }
    const kept = this.deps.configs.record(deviceId, runId, command, text, this.deps.settings.get().configBackupsPerDevice);
    if (!kept.stored) log(`${address}: configuration unchanged since backup ${kept.latestId}.`);
    else {
      const { backup } = kept;
      const change = backup.added === null || backup.removed === null ? "" : `, +${backup.added} −${backup.removed} lines since the last`;
      log(`${address}: configuration backed up as backup ${backup.id} (${count(backup.lines, "line")}, ${count(backup.masked, "secret")} masked${change}).`);
    }
  }

  /** Check one credential against one host, for the Credentials page: from this node, or from one of the cluster's (#164). */
  testCredential(credential: DeviceCredential, host: string, port?: number, node: WorkNode = this.#here, stop: Stop = { stopped: false }): Promise<CredentialTestResult> {
    const hostKey = credential.kind === "ssh" ? (this.deps.devices.byIp(host)?.ssh_host_key ?? "") : "";
    return node.run({ kind: "test", credential, host, ...(port === undefined ? {} : { port }), hostKey }, stop);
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

/** The credential that answered last time first, then the others in their order. */
function lastFirst<T extends { id: number }>(credentials: T[], last: number | null | undefined): T[] {
  return last ? [...credentials.filter((item) => item.id === last), ...credentials.filter((item) => item.id !== last)] : credentials;
}

/** How many changes the scan log names one by one; it counts the rest. */
const CHANGES_LISTED = 20;

/** How many addresses that answer only TCP the scan log names; it counts the rest. */
const TCP_ONLY_LISTED = 20;

function count(n: number, noun: string, plural = `${noun}s`): string {
  return `${n} ${n === 1 ? noun : plural}`;
}
