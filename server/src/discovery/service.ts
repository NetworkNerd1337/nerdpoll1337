import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { CredentialStore, ResolvedCredential } from "../credentials/store.js";
import type { DeviceStore } from "../devices/store.js";
import { errorSummary } from "../http.js";
import { logger } from "../logger.js";
import type { MibService } from "../mibs/store.js";
import { identify } from "../mibs/vendors.js";
import type { NetworkRow, NetworkStore } from "../networks/store.js";
import type { ScanRunRow, ScanRunStore } from "../scans/store.js";
import type { SettingsStore } from "../settings/store.js";
import { collectDevice, collectSystem, type DeviceSnapshot, type NeighborSnapshot } from "./collect.js";
import { parseCdpDetail, parseLldpDetail } from "./neighborText.js";
import { SnmpTimeoutError, type SnmpClientFactory, type SnmpCredential } from "./snmp.js";
import { HostKeyMismatchError, type SshCredential, type SshRunner } from "./ssh.js";
import { AddressSet, expandTargets, parseTargets, PRIVATE_SCOPE } from "./targets.js";

export const SSH_COMMANDS = { cdp: "show cdp neighbors detail", lldp: "show lldp neighbors detail" } as const;
const SSH_TIMEOUT_MS = 20000;
const PROGRESS_INTERVAL_MS = 1000;

export type DiscoveryDeps = {
  networks: NetworkStore;
  scans: ScanRunStore;
  devices: DeviceStore;
  credentials: CredentialStore;
  mibs: MibService;
  settings: SettingsStore;
  snmpFactory: SnmpClientFactory;
  sshRunner: SshRunner;
  /** Called after a scan finishes, completed or not. */
  onScanFinished?: (run: ScanRunRow) => void | Promise<void>;
};

type ActiveScan = { runId: number; cancelled: boolean; promise: Promise<void> };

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
      return true;
    }
    const index = this.#queue.indexOf(runId);
    if (index >= 0) {
      this.#queue.splice(index, 1);
      this.deps.scans.finish(runId, "cancelled", "Cancelled before it started.");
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

  async stop(): Promise<void> {
    this.#stopped = true;
    for (const runId of this.#queue.splice(0)) this.deps.scans.finish(runId, "cancelled", "NerdPoll is shutting down.");
    for (const scan of this.#active.values()) scan.cancelled = true;
    await Promise.all([...this.#active.values()].map((scan) => scan.promise));
  }

  private pump(): void {
    if (this.#stopped) return;
    const limit = this.deps.settings.get().maxConcurrentScans;
    while (this.#active.size < limit && this.#queue.length > 0) {
      const runId = this.#queue.shift()!;
      const scan: ActiveScan = { runId, cancelled: false, promise: Promise.resolve() };
      this.#active.set(runId, scan);
      scan.promise = this.execute(scan)
        .catch((error) => logger.error("Scan crashed", { runId, error: errorSummary(error) }))
        .finally(() => {
          this.#active.delete(runId);
          const finished = this.deps.scans.byId(runId);
          if (finished) {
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
    try {
      await this.scanNetwork(scan, run, network, log, () => {
        this.deps.scans.appendLog(run.id, pendingLog.splice(0));
      });
      this.deps.scans.appendLog(run.id, pendingLog.splice(0));
      this.deps.scans.finish(run.id, scan.cancelled ? "cancelled" : "completed", scan.cancelled ? "Cancelled." : "");
    } catch (error) {
      pendingLog.push(`Scan failed: ${errorSummary(error)}`);
      this.deps.scans.appendLog(run.id, pendingLog.splice(0));
      this.deps.scans.finish(run.id, "failed", errorSummary(error));
    }
  }

  private async scanNetwork(scan: ActiveScan, run: ScanRunRow, network: NetworkRow, log: (line: string) => void, flush: () => void): Promise<void> {
    const parsed = parseTargets(network.targets);
    if (parsed.errors.length > 0) throw new Error(parsed.errors.join(" "));
    const exclusions = AddressSet.fromText(network.exclusions);
    const crawlScope = AddressSet.fromText(network.crawl_scope.trim() || PRIVATE_SCOPE);
    const snmpCredentials = this.resolveCredentials(JSON.parse(network.snmp_credential_ids) as number[], ["snmp_v2c", "snmp_v3"]) as SnmpCredential[];
    const sshCredentials = this.resolveCredentials(JSON.parse(network.ssh_credential_ids) as number[], ["ssh"]) as SshCredential[];
    if (snmpCredentials.length === 0) throw new Error("The network has no SNMP credential. Add one to the network first.");

    const queue: { host: string; depth: number }[] = [...expandTargets(parsed.specs, exclusions)].map((host) => ({ host, depth: 0 }));
    const queued = new Set(queue.map((item) => item.host));
    const probed = new Set<string>();
    const answered = new Set<number>();
    let hostsDone = 0;
    let devicesFound = 0;
    let devicesNew = 0;
    let lastProgress = 0;

    this.deps.scans.start(run.id, queue.length);
    log(`Scanning ${queue.length} address${queue.length === 1 ? "" : "es"} with ${snmpCredentials.length} SNMP credential${snmpCredentials.length === 1 ? "" : "s"}.`);

    const progress = (force = false) => {
      const now = Date.now();
      if (!force && now - lastProgress < PROGRESS_INTERVAL_MS) return;
      lastProgress = now;
      this.deps.scans.progress(run.id, { hostsTotal: queued.size, hostsDone, devicesFound, devicesNew });
      flush();
    };

    const options = { port: network.snmp_port, timeoutMs: network.snmp_timeout_ms, retries: network.snmp_retries };

    const scanHost = async (item: { host: string; depth: number }) => {
      let addresses: string[] = [item.host];
      if (!isIP(item.host)) {
        try {
          addresses = (await lookup(item.host, { all: true, family: 4 })).map((entry) => entry.address);
        } catch {
          log(`${item.host}: the name did not resolve.`);
          return;
        }
      }
      for (const address of addresses.slice(0, 1)) {
        probed.add(address);
        const found = await this.pollHost(address, network, snmpCredentials, sshCredentials, options, log);
        if (!found) continue;
        const { snapshot, credential, sshCredentialId, sshHostKey } = found;
        const existing = this.deps.devices.match(snapshot);
        if (existing && answered.has(existing.id)) {
          log(`${address}: same device as ${existing.sys_name || existing.management_ip}, already polled at ${existing.management_ip}.`);
          continue;
        }
        const identity = identify(snapshot.sysObjectId, snapshot.sysDescr, snapshot.sysServices);
        const result = this.deps.devices.upsert(
          snapshot,
          {
            networkId: network.id,
            runId: run.id,
            site: network.site,
            snmpCredentialId: credential.id,
            snmpVersion: credential.kind === "snmp_v2c" ? "v2c" : "v3",
            sshCredentialId,
            sshHostKey,
            identity,
            productName: this.deps.mibs.productName(snapshot.sysObjectId),
          },
          existing,
        );
        answered.add(result.id);
        devicesFound += 1;
        if (result.isNew) devicesNew += 1;
        log(
          `${address}: ${snapshot.sysName || "(no name)"}${identity.platform ? `, ${identity.platform}` : ""}, ` +
            `${count(snapshot.interfaces.length, "interface")}, ${count(snapshot.neighbors.length, "neighbor")}${result.isNew ? " (new)" : ""}.`,
        );
        if (network.crawl_neighbors && item.depth < network.crawl_depth) {
          // Say why a neighbor is not followed, so an empty crawl is never a mystery.
          const outside: string[] = [];
          const excluded: string[] = [];
          for (const neighbor of snapshot.neighbors) {
            const ip = neighbor.remoteIp;
            if (!ip || queued.has(ip)) continue;
            const label = `${neighbor.remoteName || ip} (${ip})`;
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
            log(`${address}: following ${neighbor.protocol.toUpperCase()} neighbor ${neighbor.remoteName || ip} at ${ip}.`);
          }
          if (outside.length > 0) log(`${address}: not following ${count(outside.length, "neighbor")} outside the crawl scope: ${outside.join(", ")}.`);
          if (excluded.length > 0) log(`${address}: not following ${count(excluded.length, "excluded neighbor")}: ${excluded.join(", ")}.`);
        }
      }
    };

    const workers = Math.max(1, Math.min(network.concurrency, 256));
    let cursor = 0;
    const worker = async () => {
      while (!scan.cancelled && !this.#stopped) {
        const item = queue[cursor];
        if (!item) return;
        cursor += 1;
        try {
          await scanHost(item);
        } catch (error) {
          log(`${item.host}: ${errorSummary(error)}`);
        }
        hostsDone += 1;
        progress();
      }
    };
    // Workers exit when the queue is empty, but crawling can add work after
    // some have exited. Loop until a pass adds nothing.
    while (cursor < queue.length && !scan.cancelled && !this.#stopped) {
      await Promise.all(Array.from({ length: Math.min(workers, queue.length - cursor) }, worker));
    }

    if (!scan.cancelled) {
      const lost = this.deps.devices.markUnreachable(network.id, probed, answered);
      if (lost > 0) log(`${lost} known device${lost === 1 ? "" : "s"} did not answer and ${lost === 1 ? "is" : "are"} marked unreachable.`);
    }
    progress(true);
    log(`Done: ${devicesFound} device${devicesFound === 1 ? "" : "s"} answered, ${devicesNew} new.`);
  }

  /** Try each SNMP credential, poll with the first that answers, then add SSH neighbors if the network asks for them. */
  private async pollHost(
    address: string,
    network: NetworkRow,
    snmpCredentials: SnmpCredential[],
    sshCredentials: SshCredential[],
    options: { port: number; timeoutMs: number; retries: number },
    log: (line: string) => void,
  ): Promise<{ snapshot: DeviceSnapshot; credential: SnmpCredential; sshCredentialId: number | null; sshHostKey: string } | null> {
    for (const credential of snmpCredentials) {
      const client = this.deps.snmpFactory(address, credential, options);
      try {
        const system = await collectSystem(client);
        const snapshot = await collectDevice(client, address, system);
        let sshCredentialId: number | null = null;
        let sshHostKey = "";
        const wantSsh = network.ssh_mode === "always" || (network.ssh_mode === "fallback" && snapshot.neighbors.length === 0);
        if (wantSsh && sshCredentials.length > 0) {
          const ssh = await this.sshNeighbors(address, sshCredentials, this.deps.devices.byIp(address)?.ssh_host_key ?? "", log);
          if (ssh) {
            sshCredentialId = ssh.credentialId;
            sshHostKey = ssh.hostKey;
            snapshot.neighbors = mergeNeighbors(snapshot.neighbors, ssh.neighbors);
          }
        }
        return { snapshot, credential, sshCredentialId, sshHostKey };
      } catch (error) {
        if (!(error instanceof SnmpTimeoutError)) log(`${address}: SNMP with ${credential.name} failed: ${errorSummary(error)}`);
      } finally {
        client.close();
      }
    }
    return null;
  }

  private async sshNeighbors(
    address: string,
    credentials: SshCredential[],
    knownHostKey: string,
    log: (line: string) => void,
  ): Promise<{ credentialId: number; hostKey: string; neighbors: NeighborSnapshot[] } | null> {
    for (const credential of credentials) {
      try {
        const result = await this.deps.sshRunner.run(address, 22, credential, [SSH_COMMANDS.cdp, SSH_COMMANDS.lldp], knownHostKey, SSH_TIMEOUT_MS);
        const neighbors = [...parseCdpDetail(result.outputs[SSH_COMMANDS.cdp] ?? ""), ...parseLldpDetail(result.outputs[SSH_COMMANDS.lldp] ?? "")];
        log(`${address}: SSH with ${credential.name} found ${neighbors.length} neighbor${neighbors.length === 1 ? "" : "s"}.`);
        return { credentialId: credential.id, hostKey: result.hostKey, neighbors };
      } catch (error) {
        if (error instanceof HostKeyMismatchError) {
          log(`${address}: ${error.message}`);
          return null;
        }
        log(`${address}: SSH with ${credential.name} failed: ${errorSummary(error)}`);
      }
    }
    return null;
  }

  /** Check one credential against one host, for the Credentials page. */
  async testCredential(credential: ResolvedCredential, host: string, port?: number): Promise<CredentialTestResult> {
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

/** SSH output can repeat what SNMP found. Keep one entry per protocol, local port, and remote name. */
function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

export function mergeNeighbors(snmp: NeighborSnapshot[], ssh: NeighborSnapshot[]): NeighborSnapshot[] {
  const key = (item: NeighborSnapshot) => `${item.protocol}|${item.localInterface.toLowerCase()}|${item.remoteName.toLowerCase()}`;
  const seen = new Set(snmp.map(key));
  return [...snmp, ...ssh.filter((item) => !seen.has(key(item)))];
}
