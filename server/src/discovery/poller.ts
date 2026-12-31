/**
 * The part of NerdPoll that touches the network (#163): it reads one address
 * for a job and answers with what it found, and knows nothing of the
 * inventory, the scan, or the other nodes. The master makes the jobs and
 * stores the answers; a job runs on the master itself or on a slave of its
 * cluster, so jobs and answers are plain JSON.
 *
 * A job holds the credentials it needs, and nothing more. They are in memory
 * only while it runs, and never in an answer or a log.
 */
import type { CloudProvider } from "../cloud/model.js";
import type { ControllerKind } from "../controllers/products.js";
import type { CryptoProbe } from "../crypto/probe.js";
import { CryptoReader, type CryptoAnswer, type CryptoJob } from "../crypto/reader.js";
import type { ResolvedCredential } from "../credentials/store.js";
import { errorSummary } from "../http.js";
import { identify, type Identity } from "../mibs/vendors.js";
import { parseVersion } from "./cli.js";
import { collectDevice, collectSystem, type DeviceSnapshot, type NeighborSnapshot } from "./collect.js";
import { GNMI_DEFAULT_PORT, GnmiError, type GnmiClientFactory, type GnmiCredential, type GnmiEncoding } from "./gnmi.js";
import { parseCdpDetail } from "./neighborText.js";
import { mergeUpdates, OPENCONFIG_PATHS, snapshotFromGnmi } from "./openconfig.js";
import { ReadTracker } from "./reads.js";
import type { Resolver } from "./resolve.js";
import { SnmpTimeoutError, type SnmpClientFactory, type SnmpCredential, type SnmpOptions } from "./snmp.js";
import { HostKeyMismatchError, isUnreachable, type SshCredential, type SshRunner } from "./ssh.js";
import { applyIpsec, applyMlag, neighborCommands, parseNeighbors, pollCommands, profileFor, snapshotFromSsh, VERSION_PROBES, type SshProfile } from "./sshProfiles.js";
import { probeManagementPorts, sshListens, type TcpProbe } from "./tcp.js";
import { identifyDevice } from "./vendorFacts.js";

export const SSH_COMMANDS = { cdp: "show cdp neighbors detail", lldp: "show lldp neighbors detail" } as const;
const SSH_TIMEOUT_MS = 20000;
/** How long SSH discovery waits for a connection and sign-in at an address that did not answer SNMP. */
const SSH_CONNECT_TIMEOUT_MS = 8000;
/** How long a device has to print its configuration (#134): longer than other commands, as a large one takes a while. */
const SSH_CONFIG_TIMEOUT_MS = 60000;

/** Read one address. Each list of credentials is in the order to try them. */
export type PollJob = {
  kind: "poll";
  address: string;
  snmp: SnmpCredential[];
  snmpOptions: SnmpOptions;
  ssh: SshCredential[];
  /** When a device that answers SNMP is also asked for its neighbors over SSH. */
  sshMode: string;
  /** Read a device over SSH when it does not answer SNMP. */
  sshDiscovery: boolean;
  gnmi: GnmiCredential[];
  gnmiMode: "off" | "fallback" | "prefer";
  gnmiPort: number;
  /** Say so when gNMI does not answer: it is the network's first choice, or it read this device before. */
  gnmiExpected: boolean;
  /** The SSH host key stored for the device at this address, or "". */
  hostKey: string;
  reads: { arp: boolean; fdb: boolean };
};

export type FoundDevice = {
  kind: "device";
  snapshot: DeviceSnapshot;
  identity: Identity;
  /** The credential that answered: SNMP, or gNMI, or SSH alone. */
  snmpCredentialId: number | null;
  gnmiCredentialId: number | null;
  sshCredentialId: number | null;
  sshHostKey: string;
};

/**
 * A device that answered SNMP, then stopped answering partway through its
 * tables (#107): what was not read, and the snapshot when one was built
 * (with those tables empty or cut short).
 */
export type IncompleteDevice = { kind: "incomplete"; incomplete: string[]; snapshot: DeviceSnapshot | null; snmpCredentialId: number };
type Found = FoundDevice | IncompleteDevice;

export type PollAnswer = {
  log: string[];
  found: Found | null;
  /** What answered TCP at an address that nothing else read ("22 open, 443 refused"), or "". */
  tcp: string;
  /** The device presented another SSH host key than the one stored. */
  hostKeyChanged: boolean;
};

/** Back up one device's configuration (#134). The node picks the command for the platform; a job never names one. */
export type ConfigJob = { kind: "config"; address: string; platform: string; ssh: SshCredential[]; hostKey: string };
export type ConfigAnswer = {
  log: string[];
  /** What the device printed, with the credential and command that did it; null when it could not be read. */
  read: { text: string; command: string; credential: string } | null;
  hostKey: string;
  hostKeyChanged: boolean;
};

/** Look a host name up in the DNS the node uses. */
export type ResolveJob = { kind: "resolve"; name: string };
export type ResolveAnswer = { addresses: string[] };

export type DeviceCredential = Exclude<ResolvedCredential, { kind: CloudProvider | ControllerKind }>;
export type TestJob = { kind: "test"; credential: DeviceCredential; host: string; port?: number; hostKey: string };
export type CredentialTestResult = { ok: boolean; message: string; details?: Record<string, string> };

/** Every job a node runs, and its answer. All of them only read. */
export type JobAnswers = { poll: PollAnswer; config: ConfigAnswer; resolve: ResolveAnswer; test: CredentialTestResult; crypto: CryptoAnswer };
export type Job = PollJob | ConfigJob | ResolveJob | TestJob | CryptoJob;
export type AnswerTo<J extends Job> = JobAnswers[J["kind"]];

/** Set to stop a job early: its scan was cancelled, or NerdPoll is stopping. */
export type Stop = { readonly stopped: boolean };

export type PollerDeps = {
  snmpFactory: SnmpClientFactory;
  sshRunner: SshRunner;
  resolver: Resolver;
  tcpProbe: TcpProbe;
  /** Opens a gNMI client to a device (#155): Capabilities and Get only. */
  gnmiFactory: GnmiClientFactory;
  /** What a crypto scan opens (#88). Discovery never uses it. */
  cryptoProbe: CryptoProbe;
};

type Run = { log: (line: string) => void; stop: Stop; hostKeyChanged: boolean };

export class HostPoller {
  readonly #crypto: CryptoReader;

  constructor(private readonly deps: PollerDeps) {
    this.#crypto = new CryptoReader(deps.cryptoProbe);
  }

  run<J extends Job>(job: J, stop: Stop): Promise<AnswerTo<J>>;
  run(job: Job, stop: Stop): Promise<JobAnswers[keyof JobAnswers]> {
    switch (job.kind) {
      case "poll":
        return this.#poll(job, stop);
      case "config":
        return this.#config(job, stop);
      case "resolve":
        return this.deps.resolver(job.name).then(
          (addresses) => ({ addresses }),
          () => ({ addresses: [] }),
        );
      case "test":
        return this.#test(job);
      case "crypto":
        return this.#crypto.run(job, stop);
    }
  }

  async #poll(job: PollJob, stop: Stop): Promise<PollAnswer> {
    const lines: string[] = [];
    const run: Run = { log: (line) => lines.push(line), stop, hostKeyChanged: false };
    let tcp = "";
    let found: Found | null = null;
    if (job.gnmiMode === "prefer") found = await this.#gnmi(job, run);
    if (!found) found = await this.#snmp(job, run);
    if (!found && job.gnmiMode === "fallback") found = await this.#gnmi(job, run);
    if (!found && !stop.stopped) {
      // Down, or up with SNMP blocked? A TCP answer on a management port says up (#108: before SSH, so a
      // silent address is not also kept waiting for an SSH connection).
      tcp = await probeManagementPorts(this.deps.tcpProbe, job.address);
      if (job.sshDiscovery && sshListens(tcp)) found = await this.#ssh(job, run);
    }
    return { log: lines, found, tcp: found ? "" : tcp, hostKeyChanged: run.hostKeyChanged };
  }

  /**
   * Try each SNMP credential and poll with the first that answers, adding SSH
   * neighbors if the network asks for them.
   */
  async #snmp(job: PollJob, run: Run): Promise<Found | null> {
    const { address, reads, snmpOptions: options } = job;
    const { log } = run;
    for (const credential of job.snmp) {
      if (run.stop.stopped) return null;
      const client = this.deps.snmpFactory(address, credential, options);
      try {
        const system = await collectSystem(client);
        // The credential answered. From here a timeout is the device going quiet partway through (#107), not a wrong credential.
        const tracker = new ReadTracker(client);
        // A switch that indexes BRIDGE-MIB per VLAN (Cisco) answers community@vlan, or SNMPv3 context vlan-N.
        const vlanClient = (vlan: number) => tracker.wrap(this.deps.snmpFactory(address, perVlanCredential(credential, vlan), options));
        // A VRF's OSPF neighbors on Cisco are in a context of SNMPv3. One the user may not read says nothing, so it is not tracked.
        const contextClient = credential.kind === "snmp_v3" ? (context: string) => this.deps.snmpFactory(address, { ...credential, context }, options) : undefined;
        let snapshot: DeviceSnapshot | null = null;
        try {
          snapshot = await collectDevice(tracker.wrap(), address, system, { arp: reads.arp, fdb: reads.fdb, vlanClient, ...(contextClient ? { contextClient } : {}) });
        } catch (error) {
          if (!(error instanceof SnmpTimeoutError)) throw error;
          tracker.note("the device");
        }
        if (tracker.incomplete.length > 0) return { kind: "incomplete", incomplete: tracker.incomplete, snapshot, snmpCredentialId: credential.id };
        if (!snapshot) continue;
        const identity = identifyDevice(snapshot);
        let sshCredentialId: number | null = null;
        let sshHostKey = "";
        const wantSsh = job.sshMode === "always" || (job.sshMode === "fallback" && snapshot.neighbors.length === 0);
        const profile = profileFor(identity.platform);
        // A platform with no neighbor command: SSH would add nothing.
        if (wantSsh && job.ssh.length > 0 && neighborCommands(profile).length > 0) {
          const ssh = await this.#sshNeighbors(job, profile, run);
          if (ssh) {
            sshCredentialId = ssh.credentialId;
            sshHostKey = ssh.hostKey;
            snapshot.neighbors = mergeNeighbors(snapshot.neighbors, ssh.neighbors);
            applyMlag(snapshot, profile, ssh.outputs);
            applyIpsec(snapshot, profile, ssh.outputs);
          } else applyMlag(snapshot, profile, {});
        }
        return { kind: "device", snapshot, identity, snmpCredentialId: credential.id, sshCredentialId, sshHostKey, gnmiCredentialId: null };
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
   * are ever sent: the seam has no other call. Each credential is tried in order;
   * an address that refuses the connection or does not answer is not asked again with the next credential.
   */
  async #gnmi(job: PollJob, run: Run): Promise<Found | null> {
    const { address } = job;
    const { log } = run;
    // A gNMI answer is larger than an SNMP one, and a device builds it before it sends anything: at least 5 seconds.
    const target = { host: address, port: job.gnmiPort, timeoutMs: Math.min(60_000, Math.max(5_000, job.snmpOptions.timeoutMs * 3)) };
    for (const credential of job.gnmi) {
      if (run.stop.stopped) return null;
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
          if (run.stop.stopped) return null;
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
        const { snapshot, identity: read } = snapshotFromGnmi(address, mergeUpdates(updates), capabilities, job.reads);
        const identity: Identity = { vendor: read.vendor, platform: read.platform, osVersion: read.osVersion, role: read.role, enterprise: null };
        return { kind: "device", snapshot, identity, snmpCredentialId: null, sshCredentialId: null, sshHostKey: "", gnmiCredentialId: credential.id };
      } catch (error) {
        const failure = error instanceof GnmiError ? error : new GnmiError(errorSummary(error), "failed");
        // Nothing listening, or nothing answering: another credential would not change that.
        if (failure.kind === "refused" || failure.kind === "unreachable" || failure.kind === "timeout") {
          if (job.gnmiExpected) log(`${address}: ${failure.message}`);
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
  async #ssh(job: PollJob, run: Run): Promise<Found | null> {
    const { address, hostKey: known } = job;
    const { log } = run;
    const runner = this.deps.sshRunner;
    for (const credential of job.ssh) {
      if (run.stop.stopped) return null;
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
        const rest = await runner.run(address, 22, credential, pollCommands(profile, { ...job.reads, platform }), hostKey, SSH_TIMEOUT_MS, SSH_CONNECT_TIMEOUT_MS);
        const { snapshot, facts } = snapshotFromSsh(address, profile, versionText, rest.outputs);
        log(`${address}: no SNMP answer; signed in over SSH with ${credential.name} and read it with the ${profile.label} commands.`);
        const role = facts.role || (snapshot.accessPoints?.length ? "wireless" : "") || (snapshot.routingPeers.length > 0 ? "router" : "");
        return {
          kind: "device",
          snapshot,
          identity: { vendor: facts.vendor, platform: facts.platform, osVersion: facts.osVersion, role, enterprise: null },
          snmpCredentialId: null,
          sshCredentialId: credential.id,
          sshHostKey: rest.hostKey || hostKey,
          gnmiCredentialId: null,
        };
      } catch (error) {
        if (error instanceof HostKeyMismatchError) {
          log(`${address}: ${error.message}`);
          run.hostKeyChanged = true;
          return null;
        }
        // Nothing listens on port 22: every credential would fail the same way, and a silent address is not worth a log line.
        if (isUnreachable(error)) return null;
        log(`${address}: SSH with ${credential.name} failed: ${errorSummary(error)}`);
      }
    }
    return null;
  }

  async #sshNeighbors(job: PollJob, profile: SshProfile, run: Run): Promise<{ credentialId: number; hostKey: string; neighbors: NeighborSnapshot[]; outputs: Record<string, string> } | null> {
    const { address } = job;
    const { log } = run;
    for (const credential of job.ssh) {
      try {
        const result = await this.deps.sshRunner.run(address, 22, credential, [...neighborCommands(profile), ...(profile.mlag?.commands ?? []), ...(profile.ipsec?.commands ?? [])], job.hostKey, SSH_TIMEOUT_MS);
        const neighbors = parseNeighbors(profile, result.outputs);
        log(`${address}: SSH with ${credential.name} (${profile.label} commands) found ${count(neighbors.length, "neighbor")}.`);
        return { credentialId: credential.id, hostKey: result.hostKey, neighbors, outputs: result.outputs };
      } catch (error) {
        if (error instanceof HostKeyMismatchError) {
          log(`${address}: ${error.message}`);
          run.hostKeyChanged = true;
          return null;
        }
        log(`${address}: SSH with ${credential.name} failed: ${errorSummary(error)}`);
      }
    }
    return null;
  }

  /** Read a device's configuration with the first credential that signs in. What is kept of it is the master's to decide. */
  async #config(job: ConfigJob, stop: Stop): Promise<ConfigAnswer> {
    const { address } = job;
    const answer: ConfigAnswer = { log: [], read: null, hostKey: "", hostKeyChanged: false };
    const command = profileFor(job.platform).config;
    if (!command) return answer;
    for (const credential of job.ssh) {
      if (stop.stopped) return answer;
      try {
        const result = await this.deps.sshRunner.run(address, 22, credential, [command], job.hostKey, SSH_CONFIG_TIMEOUT_MS, SSH_CONNECT_TIMEOUT_MS);
        return { ...answer, read: { text: result.outputs[command] ?? "", command, credential: credential.name }, hostKey: result.hostKey };
      } catch (error) {
        if (error instanceof HostKeyMismatchError) {
          answer.log.push(`${address}: configuration not backed up: ${error.message}`);
          return { ...answer, hostKeyChanged: true };
        }
        if (isUnreachable(error)) {
          answer.log.push(`${address}: configuration not backed up: nothing answers SSH on port 22.`);
          return answer;
        }
        answer.log.push(`${address}: configuration backup with ${credential.name} failed: ${errorSummary(error)}`);
      }
    }
    return answer;
  }

  /** Check one credential against one host, for the Credentials page. */
  async #test(job: TestJob): Promise<CredentialTestResult> {
    const { credential, host } = job;
    if (credential.kind === "gnmi") {
      const target = { host, port: job.port ?? GNMI_DEFAULT_PORT, timeoutMs: 10000 };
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
        const result = await this.deps.sshRunner.run(host, job.port ?? 22, credential, [SSH_COMMANDS.cdp], job.hostKey, 10000);
        const neighbors = parseCdpDetail(result.outputs[SSH_COMMANDS.cdp] ?? "").length;
        return { ok: true, message: `Signed in over SSH. ${neighbors} CDP neighbor${neighbors === 1 ? "" : "s"} in the output.`, details: { hostKey: result.hostKey } };
      } catch (error) {
        return { ok: false, message: error instanceof HostKeyMismatchError ? error.message : `SSH failed: ${errorSummary(error)}` };
      }
    }
    const client = this.deps.snmpFactory(host, credential, { port: job.port ?? 161, timeoutMs: 3000, retries: 1 });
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

/** The same SNMP credential, looking at one VLAN's view of BRIDGE-MIB: community@vlan (v2c) or the context vlan-N (v3). */
export function perVlanCredential(credential: SnmpCredential, vlan: number): SnmpCredential {
  return credential.kind === "snmp_v2c" ? { ...credential, community: `${credential.community}@${vlan}` } : { ...credential, context: `vlan-${vlan}` };
}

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
