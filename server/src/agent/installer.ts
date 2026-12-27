/**
 * Installs, updates, and removes the polling agent on a Cisco Catalyst (#207).
 * This is the one part of NerdPoll that changes a device, and it does so only
 * when an administrator asked for this device, saw the commands, and gave a
 * code from their authenticator app (routes.ts).
 *
 * Each run checks the switch again, and starts only if the commands are the
 * ones that were shown. It keeps a log, in which the join token is masked.
 */
import { createHash } from "node:crypto";
import type { AuditLog } from "../audit.js";
import { parseAddress } from "../cluster/address.js";
import type { ClusterService } from "../cluster/service.js";
import type { CredentialStore } from "../credentials/store.js";
import type { DeviceStore } from "../devices/store.js";
import { HostKeyMismatchError, isUnreachable, type SshCredential } from "../discovery/ssh.js";
import { errorSummary, HttpError, httpFail } from "../http.js";
import { logger } from "../logger.js";
import {
  CHECK_COMMANDS,
  COMMANDS,
  configLines,
  installSteps,
  ioxRuns,
  packagePath,
  readApps,
  readCheck,
  refusal,
  rejoinLines,
  removeSteps,
  runOptions,
  signaturesChecked,
  takeDown,
  TOKEN_PLACEHOLDER,
  APP_ID,
  updateSteps,
  type AgentSettings,
  type CheckOutput,
  type Finding,
  type Step,
  type SwitchFacts,
} from "./iosxe.js";
import type { AgentPackage, PackageInfo } from "./package.js";
import type { DeviceAccess, DeviceSession, DeviceTarget } from "./session.js";
import type { InstallAction, InstallRow, InstallStore } from "./store.js";

export type InstallerTimings = { commandMs: number; pollMs: number; ioxMs: number; installMs: number; stateMs: number; joinMs: number };
export const INSTALLER_TIMINGS: InstallerTimings = { commandMs: 90_000, pollMs: 5_000, ioxMs: 10 * 60_000, installMs: 15 * 60_000, stateMs: 5 * 60_000, joinMs: 5 * 60_000 };
/** Runs at one time. Each reads the whole file and holds a connection. */
const MAX_RUNS = 4;

export type InstallerDeps = {
  store: InstallStore;
  cluster: ClusterService;
  credentials: CredentialStore;
  devices: DeviceStore;
  audit: AuditLog;
  file: AgentPackage;
  access: DeviceAccess;
  timings?: InstallerTimings;
};

export type Checked = { hostKey: string; hostKeyKnown: boolean; facts: SwitchFacts; findings: Finding[]; steps: Step[]; ready: boolean; plan: string; file: PackageInfo };
type Actor = { id: number; username: string };

const planOf = (action: InstallAction, address: string, hostKey: string, steps: Step[]) => createHash("sha256").update(JSON.stringify([action, address, hostKey, steps])).digest("base64url").slice(0, 22);
const SSH_PORT = 22;
/** `192.0.2.1`, or `192.0.2.1:2222` for a switch whose SSH is on another port. */
function sshAt(address: string): { host: string; port: number } {
  return parseAddress(address, SSH_PORT) ?? httpFail("invalid", "address: Enter the switch's IP address or name.");
}

export const LOCAL_ONLY = (address: string) => `The master's address is ${address}, which no other machine reaches. Change it on the Cluster page first.`;

/** A sentence for a person, from an error on the way to the switch. */
function explain(error: unknown): string {
  if (error instanceof HostKeyMismatchError) return "The switch shows another SSH host key than before. If the switch was replaced or its key was made anew, clear the stored key on its device page, then check again.";
  if (isUnreachable(error)) return "The switch does not answer SSH at this address.";
  if (/authentication methods failed/i.test(error instanceof Error ? error.message : "")) return "The switch refused the credential.";
  // Sentences of ours, without the name of the error. errorSummary takes out paths.
  return errorSummary(error).replace(/^Error: /, "");
}

export class AgentInstaller {
  readonly #running = new Map<number, AbortController>();
  readonly #timings: InstallerTimings;

  constructor(private readonly deps: InstallerDeps) {
    this.#timings = deps.timings ?? INSTALLER_TIMINGS;
  }

  #credential(id: number): SshCredential {
    const credential = this.deps.credentials.resolve(id) ?? httpFail("not_found", "Credential not found.");
    if (credential.kind !== "ssh") httpFail("invalid", "credentialId: Choose an SSH credential.");
    return credential;
  }

  #target(address: string, credentialId: number, knownHostKey: string): DeviceTarget {
    return { ...sshAt(address), credential: this.#credential(credentialId), knownHostKey };
  }

  #knownKey(address: string): string {
    return this.deps.store.byAddress(address)?.host_key || this.deps.devices.byIp(sshAt(address).host)?.ssh_host_key || "";
  }

  /** Read the switch, and say what would be done. Changes nothing. */
  async check(input: { action: InstallAction; address: string; credentialId: number; settings: AgentSettings; file?: string }): Promise<Checked> {
    const known = this.#knownKey(input.address);
    const file = await this.deps.file.info();
    const target = this.#target(input.address, input.credentialId, known);
    const abort = new AbortController();
    const out = {} as CheckOutput;
    let hostKey = "";
    try {
      const session = await this.deps.access.open(target, abort.signal);
      hostKey = session.hostKey;
      try {
        for (const [key, command] of Object.entries(CHECK_COMMANDS) as [keyof CheckOutput, string][]) out[key] = await session.run(command, this.#timings.commandMs);
      } finally {
        session.close();
      }
    } catch (error) {
      throw new HttpError("upstream", explain(error));
    }
    const { facts, findings } = readCheck(out, input.settings, { fileSize: input.action === "remove" ? 0 : file.size, installing: input.action === "install" });
    const listener = this.deps.cluster.status().listener;
    if (listener?.localOnly) findings.push({ level: "warning", title: "The agent will not reach the master", detail: LOCAL_ONLY(listener.address) });
    const steps =
      input.action === "install"
        ? installSteps(input.settings, facts, file, TOKEN_PLACEHOLDER)
        : input.action === "update"
          ? updateSteps(input.settings, facts, file, input.file ?? "", TOKEN_PLACEHOLDER)
          : removeSteps(input.settings, facts, input.file ?? "");
    // To take the agent away, only being able to configure the switch matters.
    const relevant = input.action === "remove" ? findings.filter(({ title }) => /privilege|configure the switch|No application named/i.test(title)) : findings;
    return { hostKey, hostKeyKnown: known !== "", facts, findings: relevant, steps, ready: !relevant.some(({ level }) => level === "problem"), plan: planOf(input.action, input.address, hostKey, steps), file };
  }

  /** Check once more, then start. Answers as soon as the work begins. */
  async install(input: { address: string; credentialId: number; settings: AgentSettings; plan: string }, by: Actor): Promise<InstallRow> {
    this.#free(input.address);
    const checked = await this.#asShown({ action: "install", ...input });
    this.#free(input.address);
    const row = this.deps.store.add({
      name: input.settings.name,
      platform: "iosxe",
      address: input.address,
      credentialId: input.credentialId,
      hostKey: checked.hostKey,
      device: [checked.facts.hostname, checked.facts.model, checked.facts.version && `IOS XE ${checked.facts.version}`].filter(Boolean).join(", "),
      settings: input.settings,
      startedBy: by.username,
    });
    this.#start(row, by, (run) => this.#doInstall(run, checked));
    return this.deps.store.byId(row.id)!;
  }

  async change(id: number, action: "update" | "remove", input: { credentialId: number; save: boolean; allowUnsigned: boolean; plan: string }, by: Actor): Promise<InstallRow> {
    const before = this.deps.store.byId(id) ?? httpFail("not_found", "Polling agent not found.");
    this.#free(before.address, id);
    const settings = this.settingsOf(before, input);
    const checked = await this.#asShown({ action, address: before.address, credentialId: input.credentialId, settings, file: before.file, plan: input.plan });
    this.#free(before.address, id);
    const row = this.deps.store.begin(id, action, by.username, input.credentialId, settings);
    this.#start(row, by, (run) => (action === "update" ? this.#doUpdate(run, checked) : this.#doRemove(run, checked)));
    return row;
  }

  settingsOf(row: InstallRow, over: { save: boolean; allowUnsigned: boolean }): AgentSettings {
    // The node may have been renamed since. The master keeps that name whatever the agent says.
    return { ...(JSON.parse(row.settings) as AgentSettings), save: over.save, allowUnsigned: over.allowUnsigned };
  }

  #free(address: string, id?: number): void {
    const there = this.deps.store.byAddress(address);
    if (there?.status === "working") httpFail("conflict", "NerdPoll is working on this switch already.");
    if (there && id === undefined && there.status !== "failed") httpFail("conflict", `The polling agent ${there.name} is already on this switch. Update it or remove it in the list.`);
    if (this.#running.size >= MAX_RUNS) httpFail("conflict", `NerdPoll works on ${MAX_RUNS} switches at a time. Wait until one is done.`);
  }

  async #asShown(input: { action: InstallAction; address: string; credentialId: number; settings: AgentSettings; file?: string; plan: string }): Promise<Checked> {
    const checked = await this.check(input);
    if (!checked.ready) httpFail("conflict", `${checked.findings.find(({ level }) => level === "problem")!.title}. Check the switch again.`);
    if (checked.plan !== input.plan) httpFail("conflict", "The switch or NerdPoll changed since you looked, so the commands would be different. Check the switch again.");
    return checked;
  }

  #start(row: InstallRow, by: Actor, work: (run: Run) => Promise<void>): void {
    const { store, audit } = this.deps;
    const abort = new AbortController();
    this.#running.set(row.id, abort);
    const run = new Run(this.deps, row, this.#timings, abort.signal, by);
    const record = (action: string, detail: string) => audit.record(null, action, row.name, detail, by);
    void work(run)
      .then(() => {
        if (row.action === "remove") store.remove(row.id);
        else store.finish(row.id);
        record(`agent.${row.action}`, `done on ${row.address}`);
        logger.info("Worked on a polling agent", { action: row.action, name: row.name, device: row.address });
      })
      .catch((error: unknown) => {
        const why = run.mask(explain(error));
        run.log(`Stopped: ${why}`);
        store.finish(row.id, why);
        record("agent.failed", `${row.action} on ${row.address}: ${why}`.slice(0, 400));
        logger.warn("A polling agent could not be changed", { action: row.action, name: row.name, device: row.address, problem: why });
      })
      .finally(() => this.#running.delete(row.id));
  }

  async #doInstall(run: Run, checked: Checked): Promise<void> {
    const { facts, file } = checked;
    const { settings } = run;
    const path = packagePath(facts.storage, file.name);
    await run.copy(facts, file, path);
    const token = run.newToken("");
    await run.session(async (at) => {
      run.log("Configuring the application");
      await at.configure(configLines(settings, facts, token));
      await at.waitForIox();
      if (facts.unsignedAllowed === false && settings.allowUnsigned) await at.allowUnsigned();
      await at.bringUp(path);
      if (settings.save) await at.run(COMMANDS.save);
    });
    await run.joined(file.version, "");
  }

  async #doUpdate(run: Run, checked: Checked): Promise<void> {
    const { facts, file } = checked;
    const { settings, row } = run;
    const path = packagePath(facts.storage, file.name);
    await run.copy(facts, file, path);
    const node = this.deps.cluster.store.node(row.node_id);
    const since = Date.now();
    await run.session(async (at) => {
      await at.waitForIox();
      await at.takeDown(facts.installed);
      const token = run.newToken(node ? row.node_id : "");
      run.log("Giving it a new join token");
      await at.configure(rejoinLines(settings.name, token));
      if (facts.unsignedAllowed === false && settings.allowUnsigned) await at.allowUnsigned();
      await at.bringUp(path);
      if (row.file && row.file !== path) await at.deleteFile(row.file);
      if (settings.save) await at.run(COMMANDS.save);
    });
    await run.joined(file.version, node ? row.node_id : "", since);
  }

  async #doRemove(run: Run, checked: Checked): Promise<void> {
    const { facts } = checked;
    const { row, settings } = run;
    await run.session(async (at) => {
      await at.takeDown(facts.installed);
      if (facts.installed) await at.configure([COMMANDS.unconfigure]);
      if (row.file) await at.deleteFile(row.file);
      if (settings.save) await at.run(COMMANDS.save);
    });
    run.withdrawToken();
    if (this.deps.cluster.store.node(row.node_id)) {
      const node = this.deps.cluster.removeNode(row.node_id);
      this.deps.audit.record(null, "cluster.node_remove", node.name, "slave, with its polling agent", run.by);
    }
  }

  /** The list, with an agent that joined after NerdPoll stopped waiting for it put right. */
  list(): InstallRow[] {
    for (const row of this.deps.store.list()) {
      const node = row.status === "failed" && !row.node_id && row.join_token ? this.deps.cluster.joinedWith(row.join_token) : undefined;
      if (!node) continue;
      this.deps.store.note(row.id, { node_id: node, version: this.deps.cluster.store.node(node)?.version ?? "" });
      this.deps.store.finish(row.id);
    }
    return this.deps.store.list();
  }

  /** Drop an entry without touching the switch. */
  forget(id: number): InstallRow {
    const row = this.deps.store.byId(id) ?? httpFail("not_found", "Polling agent not found.");
    if (row.status === "working") httpFail("conflict", "NerdPoll is working on this switch. Wait until it is done.");
    this.deps.store.remove(id);
    return row;
  }

  async stop(): Promise<void> {
    for (const abort of this.#running.values()) abort.abort();
    for (let i = 0; i < 100 && this.#running.size; i += 1) await new Promise((done) => setTimeout(done, 20));
  }
}

/** The commands of one session on the switch, each logged and each checked for a refusal. */
class Console {
  constructor(
    private readonly session: DeviceSession,
    private readonly job: Run,
    private readonly timings: InstallerTimings,
  ) {}

  async run(command: string, quiet = false): Promise<string> {
    if (!quiet) this.job.log(`> ${command.trim()}`);
    const output = await this.session.run(command.trim(), this.timings.commandMs);
    const refused = refusal(output);
    if (refused) throw new Error(`The switch refused "${this.job.mask(command.trim())}": ${refused}`);
    const said = output.trim();
    if (said && !quiet) for (const line of said.split("\n").slice(0, 20)) this.job.log(`  ${line.trimEnd()}`);
    return output;
  }

  /** A file that is not there, after a copy that broke off or a person who deleted it, is what this is for. */
  async deleteFile(path: string): Promise<void> {
    await this.run(COMMANDS.deleteFile(path)).catch((error: unknown) => {
      if (!/no such file/i.test(String(error))) throw error;
      this.job.log(`  ${path} is not there.`);
    });
  }

  async configure(lines: string[]): Promise<void> {
    await this.run("configure terminal");
    try {
      for (const line of lines) await this.run(line);
    } finally {
      await this.session.run("end", this.timings.commandMs).catch(() => undefined);
    }
  }

  /** `before`: what IOx had logged as failed before the command this waits for. */
  async #until(what: string, limitMs: number, before: string[], check: () => Promise<boolean>): Promise<void> {
    const end = Date.now() + limitMs;
    this.job.log(`Waiting: ${what}`);
    for (;;) {
      if (await check()) return;
      const failed = (await this.#failures()).slice(before.length);
      if (failed.length) throw new Error(`The switch says: ${failed[failed.length - 1]}`);
      if (Date.now() > end) throw new Error(`It took too long: ${what}. On the switch, show app-hosting list and show logging say more.`);
      await this.job.pause(this.timings.pollMs);
    }
  }

  /** What IOx logged as failed. The switch gives the reason nowhere else. */
  async #failures(): Promise<string[]> {
    const text = await this.session.run("show logging | include app-hosting: .*[Ff]ail", this.timings.commandMs).catch(() => "");
    return text
      .replace(/\r/g, "")
      .split("\n")
      .filter((line) => /app-hosting: .*fail/i.test(line) && line.includes(APP_ID))
      .map((line) => line.slice(line.indexOf("app-hosting:")).slice(0, 240));
  }

  async waitForIox(): Promise<void> {
    if (ioxRuns(await this.run(CHECK_COMMANDS.service, true))) return;
    await this.#until("IOx starts", this.timings.ioxMs, await this.#failures(), async () => ioxRuns(await this.run(CHECK_COMMANDS.service, true)));
  }

  /** Cisco's sources give this command in two modes, so the second is tried when the first refuses it. What counts is what the switch says after. */
  async allowUnsigned(): Promise<void> {
    await this.run(COMMANDS.allowUnsigned).catch(() => this.configure([COMMANDS.allowUnsigned]));
    if (signaturesChecked(await this.run(CHECK_COMMANDS.infra, true))) throw new Error("The switch still runs signed applications only.");
  }

  async #state(): Promise<string> {
    return readApps(await this.run(CHECK_COMMANDS.apps, true)).find(({ id }) => id === APP_ID)?.state ?? "";
  }

  /** Run a command, and wait until the application is in `state`. "" is gone. */
  async #reach(command: string, state: string, limitMs: number): Promise<void> {
    const before = await this.#failures();
    await this.run(command);
    await this.#until(state ? `the application is ${state}` : "the application is gone", limitMs, before, async () => (await this.#state()) === state);
  }

  async bringUp(path: string): Promise<void> {
    await this.#reach(COMMANDS.install(path), "DEPLOYED", this.timings.installMs);
    await this.#reach(COMMANDS.activate, "ACTIVATED", this.timings.stateMs);
    await this.#reach(COMMANDS.start, "RUNNING", this.timings.stateMs);
  }

  async takeDown(state: string): Promise<void> {
    for (const command of takeDown(state)) {
      await this.#reach(command, command === COMMANDS.stop ? "STOPPED" : command === COMMANDS.deactivate ? "DEPLOYED" : "", this.timings.stateMs);
    }
  }
}

/** One installation, update, or removal under way. */
class Run {
  #token = "";
  #tokenId = "";
  readonly settings: AgentSettings;

  constructor(
    private readonly deps: InstallerDeps,
    readonly row: InstallRow,
    private readonly timings: InstallerTimings,
    private readonly signal: AbortSignal,
    readonly by: Actor,
  ) {
    this.settings = JSON.parse(row.settings) as AgentSettings;
  }

  mask(text: string): string {
    if (!this.#token) return text;
    let out = text.split(this.#token).join(TOKEN_PLACEHOLDER);
    for (const option of runOptions("", this.#token).slice(2)) out = out.split(option.slice(option.indexOf("=") + 1)).join(TOKEN_PLACEHOLDER);
    return out;
  }

  log(line: string): void {
    this.deps.store.log(this.row.id, `${new Date().toISOString().slice(11, 19)} ${this.mask(line).replace(/[^\P{Cc}\t]/gu, "").slice(0, 400)}`);
  }

  async pause(ms: number): Promise<void> {
    if (this.signal.aborted) throw new Error("NerdPoll was stopped while it worked on the switch.");
    await new Promise<void>((done) => {
      const timer = setTimeout(done, ms);
      this.signal.addEventListener("abort", () => (clearTimeout(timer), done()), { once: true });
    });
    if (this.signal.aborted) throw new Error("NerdPoll was stopped while it worked on the switch.");
  }

  #target(): DeviceTarget {
    const credential = this.deps.credentials.resolve(this.row.ssh_credential_id ?? 0);
    if (credential?.kind !== "ssh") throw new Error("The SSH credential was deleted.");
    return { ...sshAt(this.row.address), credential, knownHostKey: this.row.host_key };
  }

  async session(work: (at: Console) => Promise<void>): Promise<void> {
    const session = await this.deps.access.open(this.#target(), this.signal);
    try {
      await work(new Console(session, this, this.timings));
    } finally {
      session.close();
    }
  }

  /** One use, for an hour, like every join token. */
  newToken(replaces: string): string {
    const made = this.deps.cluster.createJoinToken("slave", this.by.username, replaces);
    this.#token = made.token;
    this.#tokenId = made.id;
    this.deps.store.note(this.row.id, { join_token: made.id });
    return made.token;
  }

  withdrawToken(): void {
    const id = this.#tokenId || this.row.join_token;
    if (id) this.deps.cluster.store.deleteJoinToken(id);
  }

  /** Copy the file, with the SCP server on for as long as that takes. The session would time out meanwhile, so there is none. */
  async copy(facts: SwitchFacts, file: PackageInfo, path: string): Promise<void> {
    if (!facts.scpServer) {
      this.log("Turning on the SCP server");
      await this.session((at) => at.configure([COMMANDS.scpOn]));
    }
    try {
      this.deps.store.note(this.row.id, { file: path });
      this.log(`Copying ${file.name} to ${path}`);
      let shown = 0;
      await this.deps.access.copy(this.#target(), { path, size: file.size, data: this.deps.file.stream() }, (sent) => {
        const percent = Math.floor((sent / file.size) * 100);
        if (percent < shown + 10) return;
        shown = percent - (percent % 10);
        this.log(`  ${shown} %`);
      }, this.signal);
    } finally {
      if (!facts.scpServer && this.signal.aborted) this.log(`The switch's SCP server is still on. Turn it off yourself: ${COMMANDS.scpOff}`);
      else if (!facts.scpServer) {
        this.log("Turning the SCP server off again");
        await this.session((at) => at.configure([COMMANDS.scpOff])).catch((error: unknown) => this.log(`  This did not work: ${explain(error)} Turn it off yourself: ${COMMANDS.scpOff}`));
      }
    }
  }

  /** Wait until the agent is online, as a new node or in its old place. */
  async joined(version: string, nodeId: string, since = 0): Promise<void> {
    const { cluster, store } = this.deps;
    this.log("The application runs. Waiting for the agent to join.");
    const end = Date.now() + this.timings.joinMs;
    for (;;) {
      const id = cluster.joinedWith(this.#tokenId) ?? nodeId;
      const node = id ? cluster.nodes().find((each) => each.id === id) : undefined;
      if (node?.state === "online" && node.version === version && Date.parse(node.lastSeenAt ?? "") >= since) {
        // Kept its place without the token: that is for nobody now.
        this.withdrawToken();
        store.note(this.row.id, { node_id: node.id, version });
        this.log(`${node.name} is online.`);
        return;
      }
      if (Date.now() > end) {
        const address = cluster.status().listener?.address ?? "the master";
        throw new Error(`The agent runs on the switch but has not joined. It must reach ${address} from ${this.settings.address}: check the VLAN, the gateway, and firewalls between them. On the switch, app-hosting connect appid ${APP_ID} session opens a shell in which status says what is wrong.`);
      }
      await this.pause(Math.min(this.timings.pollMs, 2_000));
    }
  }
}
