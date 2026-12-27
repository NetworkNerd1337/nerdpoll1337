import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { InstallerTimings } from "../src/agent/installer.js";
import { APP_ID, atLeast, CHECK_COMMANDS, configLines, familyOf, readAppPorts, readApps, readFree, readStorage, readVlans, refusal, runOptions, settingsProblem, type AgentSettings } from "../src/agent/iosxe.js";
import { joinTokenFrom, startAgent, type RunningAgent } from "../src/agent/main.js";
import { ssh2Access, type DeviceAccess, type DeviceTarget } from "../src/agent/session.js";
import { readJoinToken, writeJoinToken } from "../src/cluster/joinToken.js";
import { loadConfig } from "../src/config.js";
import { testPackage } from "./agentRuntime.js";
import { closeNodes, FAST, master, node, restart, until, type Node } from "./clusterNodes.js";
import { ed25519HostKey } from "./cryptoLab.js";
import { FakeSwitch, SWITCH_PASSWORD, SWITCH_USER, type SwitchOptions } from "./fakeSwitch.js";
import { adminCode, apiToken } from "./helpers.js";

const QUICK: InstallerTimings = { commandMs: 5_000, pollMs: 15, ioxMs: 3_000, installMs: 3_000, stateMs: 3_000, joinMs: 5_000 };
const SWITCH = "192.0.2.1";
const SETTINGS = { name: "branch-sw1", port: "app", vlan: 10, address: "192.0.2.50", prefix: 24, gateway: "192.0.2.254" };
const FULL: AgentSettings = { ...SETTINGS, port: "app", dns: "", allowUnsigned: false, save: true };

const switches: FakeSwitch[] = [];
const agents = new Set<RunningAgent>();
let hub: Node;
let device: FakeSwitch;
let data = "";

/** The documentation address of the switch leads to the synthetic one on loopback. */
/** Called as a copy begins. */
let atCopy: (() => void) | null = null;
const access = (): DeviceAccess => {
  const there = (target: DeviceTarget) => {
    expect(target.host).toBe(SWITCH);
    return { ...target, host: "127.0.0.1", port: device.port };
  };
  return {
    open: (target, signal) => ssh2Access.open(there(target), signal),
    copy: (target, file, onProgress, signal) => {
      atCopy?.();
      return ssh2Access.copy(there(target), file, onProgress, signal);
    },
  };
};

/** A real agent, as the container starts one. */
async function boot(env: Record<string, string>, fresh: boolean, version = "0.0.0-test"): Promise<RunningAgent> {
  if (fresh || !data) data = mkdtempSync(join(tmpdir(), "nerdpoll-agent-"));
  const agent = await startAgent(loadConfig({ ...env, NERDPOLL_DATA_DIR: data, NERDPOLL_JOIN: joinTokenFrom(env) }, version), { timings: FAST, statusEveryMs: 20 });
  agents.add(agent);
  return { ...agent, stop: async () => (agents.delete(agent) ? agent.stop() : undefined) };
}

async function useSwitch(options: Partial<SwitchOptions> = {}): Promise<FakeSwitch> {
  device = await new FakeSwitch({ hostKey: ed25519HostKey(), onStart: boot, ...options }).start();
  switches.push(device);
  return device;
}

const code = () => adminCode(hub.app);

let credentialId = 0;
const check = (settings: object = SETTINGS, address = SWITCH) => hub.admin.post("/api/agents/check").send({ address, credentialId, settings });
async function install(settings: object = SETTINGS) {
  const checked = await check(settings);
  expect(checked.status, JSON.stringify(checked.body)).toBe(200);
  return hub.admin.post("/api/agents").send({ address: SWITCH, credentialId, settings, plan: checked.body.plan, code: code() });
}
const list = async () => (await hub.admin.get("/api/agents")).body.installs as { id: number; status: string; error: string; version: string; outdated: boolean; node: { id: string; name: string; state: string } | null }[];
const done = (id: number) =>
  until("the work on the switch ended", async () => {
    const res = await hub.admin.get(`/api/agents/${id}`);
    return res.status === 404 || res.body.status !== "working" ? res : null;
  }, 15_000);
async function change(id: number, body: { action: "update" | "remove"; save?: boolean; allowUnsigned?: boolean }) {
  const checked = await hub.admin.post(`/api/agents/${id}/check`).send({ credentialId, ...body });
  expect(checked.status, JSON.stringify(checked.body)).toBe(200);
  return hub.admin.post(`/api/agents/${id}/change`).send({ credentialId, ...body, plan: checked.body.plan, code: code() });
}

beforeEach(async () => {
  data = "";
  atCopy = null;
  hub = await master({ agentFile: testPackage(), deviceAccess: access(), installerTimings: QUICK, signIn: true });
  const made = await hub.admin.post("/api/credentials").send({ kind: "ssh", name: "Switches", username: SWITCH_USER, secrets: { secret: SWITCH_PASSWORD } });
  credentialId = made.body.credential.id as number;
});

afterEach(async () => {
  for (const each of switches.splice(0)) await each.stop();
  for (const each of agents) await each.stop();
  agents.clear();
  await closeNodes();
});

describe("installing the polling agent on a Catalyst (#207)", () => {
  it("checks without changing anything, shows the commands, then installs, and the agent joins as an agent", async () => {
    await useSwitch();
    const checked = (await check()).body;
    expect(checked).toMatchObject({ ready: true, hostKeyKnown: false, facts: { model: "C9300-48UXM", version: "17.12.4", storage: "usbflash1:", iox: false, scpServer: false } });
    expect(checked.hostKey).toMatch(/^SHA256:/);
    // The check typed only its own commands, each of which reads.
    expect(device.typed.filter((line) => !line.startsWith("terminal "))).toEqual(Object.values(CHECK_COMMANDS));
    expect(Object.values(CHECK_COMMANDS).every((line) => line.startsWith("show "))).toBe(true);
    const shown = checked.steps.flatMap((step: { commands: string[] }) => step.commands) as string[];
    expect(shown.join("\n")).toContain("<join token>");
    expect(shown.join("\n")).not.toContain("npj_");

    device.typed.length = 0;
    const started = await hub.admin.post("/api/agents").send({ address: SWITCH, credentialId, settings: SETTINGS, plan: checked.plan, code: code() });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    expect(started.body).toMatchObject({ status: "working", action: "install", address: SWITCH });
    const { body } = await done(started.body.id);
    expect(body, body.log).toMatchObject({ status: "installed", error: "", name: "branch-sw1", outdated: false, node: { name: "branch-sw1", state: "online" } });

    // What was typed is what was shown, beside the reading.
    const typed = device.typed.filter((line) => !/^(show|terminal) /.test(line)).map((line) => line.replace(/NERDPOLL_JOIN_1=\S+(?=")/, "NERDPOLL_JOIN_1=<join token>").trim());
    const wanted = shown.map((line) => line.trim()).filter((line) => !line.startsWith("show "));
    expect(typed.filter((line) => !/NERDPOLL_JOIN_2=/.test(line))).toEqual(wanted);
    expect(device.files.get("usbflash1:nerdpoll-agent-0.0.0-test-amd64.tar")!.length).toBe(checked.file.size);
    expect(device.app!.state).toBe("RUNNING");
    expect(device.scp).toBe(false);
    expect(device.saved).toBe(true);
    expect(device.appPort).toEqual(["switchport mode trunk", "switchport trunk allowed vlan 10"]);

    // The token is nowhere in the log or the list, and it is spent.
    const token = joinTokenFrom(device.environment())!;
    expect(body.log).toContain("<join token>");
    expect(body.log).not.toContain(token.slice(0, 40));
    expect(body.log).not.toContain(token.slice(-40));
    expect(body.log).not.toContain(SWITCH_PASSWORD);
    expect(hub.app.ctx.cluster.status().joinTokens).toEqual([]);

    const mine = hub.app.ctx.cluster.nodes().find(({ role }) => role === "slave")!;
    expect(mine.agent).toBe(true);
    // Its folder holds its place in the cluster, and nothing that was discovered.
    expect(readdirSync(data).sort()).toEqual(["node.json", "secret.key", "status.json"]);
    await until("the status says so", () => readFileSync(join(data, "status.json"), "utf8").includes("State: connected"));
    const job = await hub.app.ctx.cluster.nodeForJob(mine.id)!.run({ kind: "resolve", name: "localhost" }, { stopped: false });
    expect(job).toMatchObject({ addresses: expect.arrayContaining(["127.0.0.1"]) });

    const audit = (await hub.admin.get("/api/audit?pageSize=100")).body.items.map((each: { action: string }) => each.action);
    expect(audit).toEqual(expect.arrayContaining(["agent.check", "agent.install_start", "cluster.node_joined", "agent.install"]));
    // A second one for the same switch is refused before anything is asked of it.
    expect((await install()).body.error).toMatch(/already/);
  });

  it("installs on the management port, and lets unsigned applications run only when it was told to", async () => {
    await useSwitch({ model: "C9606R", version: "17.6.5", ssd: "disk0:", iox: true, scp: true, signed: true, verificationIn: "config" });
    const settings = { ...SETTINGS, port: "management", vlan: null };
    const refused = (await check(settings)).body;
    expect(refused.ready).toBe(false);
    expect(refused.findings.filter((each: { level: string }) => each.level === "problem")).toEqual([expect.objectContaining({ title: "The switch runs signed applications only" })]);
    const no = await install(settings);
    expect(no.status).toBe(409);
    expect(device.typed.some((line) => line.startsWith("configure"))).toBe(false);

    const yes = await install({ ...settings, allowUnsigned: true, save: false });
    expect(yes.status, JSON.stringify(yes.body)).toBe(201);
    const { body } = await done(yes.body.id);
    expect(body.status, body.log).toBe("installed");
    expect(device.signed).toBe(false);
    expect(device.saved).toBe(false);
    // It was on before, so it stays on.
    expect(device.scp).toBe(true);
    expect(device.appConfig).toContain("app-vnic management guest-interface 0");
    expect([...device.files.keys()]).toEqual(["disk0:nerdpoll-agent-0.0.0-test-amd64.tar"]);
  });

  it("stops before it changes anything when the switch cannot run it", async () => {
    const problems = async (options: Partial<SwitchOptions>, settings: object = SETTINGS) => {
      await useSwitch(options);
      const { body } = await check(settings);
      expect(body.ready).toBe(false);
      return body.findings.filter((each: { level: string }) => each.level === "problem").map((each: { title: string }) => each.title);
    };
    expect(await problems({ model: "C9200L-48P-4X", ssd: null })).toEqual(expect.arrayContaining(["C9200L-48P-4X does not run containers", "No SSD"]));
    expect(await problems({ version: "16.9.4" })).toEqual(["IOS XE 16.9.4 is too old"]);
    expect(await problems({ freeMemory: 512 })).toEqual(["Another application uses the resources"]);
    expect(await problems({ appPort: ["switchport mode access", "switchport access vlan 20"] })).toEqual(["AppGigabitEthernet1/0/1 is an access port"]);
    expect(await problems({}, { ...SETTINGS, vlan: 77 })).toEqual(["VLAN 77 is not on this switch"]);
    expect(await problems({ privilege: 1 })).toEqual(["The credential may not configure the switch"]);
    expect(await problems({ model: "C9606R", ssd: "disk0:" })).toEqual(["No application port"]);
    expect(switches.every((each) => each.typed.every((line) => /^(show|terminal) /.test(line)))).toBe(true);
  });

  it("does not run commands that differ from the ones that were shown", async () => {
    await useSwitch();
    const checked = (await check()).body;
    device.iox = true;
    const late = await hub.admin.post("/api/agents").send({ address: SWITCH, credentialId, settings: SETTINGS, plan: checked.plan, code: code() });
    expect(late.status).toBe(409);
    expect(late.body.error).toMatch(/changed since you looked/);
    expect(await list()).toEqual([]);
  });

  it("says what the switch logged when the installation fails, and removes what is left", async () => {
    await useSwitch({ installFails: "package signature is missing" });
    const started = await install();
    const { body } = await done(started.body.id);
    expect(body.status).toBe("failed");
    expect(body.error).toContain("package signature is missing");
    expect(body.node).toBeNull();
    const removed = await change(started.body.id, { action: "remove" });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect((await done(started.body.id)).status).toBe(404);
    expect(device.appConfig).toBeNull();
    expect(device.files.size).toBe(0);
    // Its unused join token went with it.
    expect(hub.app.ctx.cluster.status().joinTokens).toEqual([]);
  });

  it("says that the SCP server is still on when NerdPoll is stopped during the copy", async () => {
    await useSwitch();
    atCopy = () => void hub.app.ctx.agents.stop();
    const started = await install();
    const after = (await done(started.body.id)).body;
    expect(after).toMatchObject({ status: "failed" });
    expect(after.log).toContain("The switch's SCP server is still on. Turn it off yourself: no ip scp server enable");
    expect(device.scp).toBe(true);
  });

  it("removes what is left when the file never arrived, and one can be installed after", async () => {
    await useSwitch({ installFails: "disk quota exceeded" });
    const started = await install();
    await done(started.body.id);
    device.files.clear();
    expect((await change(started.body.id, { action: "remove" })).status).toBe(200);
    expect((await done(started.body.id)).status).toBe(404);
    expect(device.appConfig).toBeNull();
  });

  it("says so when the agent runs but does not join, and corrects that when it does", async () => {
    let late: (() => Promise<unknown>) | undefined;
    await useSwitch({ onStart: (env, fresh) => ((late = () => boot(env, fresh)), { stop: () => undefined }) });
    QUICK.joinMs = 200;
    try {
      const started = await install();
      const { body } = await done(started.body.id);
      expect(body.error).toMatch(/runs on the switch but has not joined. It must reach 127\.0\.0\.1:\d+ from 192\.0\.2\.50/);
      await late!();
      await until("the list knows", async () => (await list())[0]!.status === "installed");
      expect((await list())[0]).toMatchObject({ error: "", node: { name: "branch-sw1" } });
    } finally {
      QUICK.joinMs = 5_000;
    }
  });

  for (const keepsData of [true, false]) {
    it(`updates it in place, whether or not its data outlives the uninstall (${keepsData ? "kept" : "gone"})`, async () => {
      await useSwitch({ keepsData });
      const id = (await install()).body.id as number;
      await done(id);
      const before = (await list())[0]!;
      hub.app.ctx.db.run("UPDATE agent_installs SET version = '0.0.0-older', file = 'usbflash1:nerdpoll-agent-0.0.0-older-amd64.tar'");
      device.files.set("usbflash1:nerdpoll-agent-0.0.0-older-amd64.tar", Buffer.alloc(1));
      expect((await list())[0]!.outdated).toBe(true);
      const changed = await change(id, { action: "update" });
      expect(changed.status, JSON.stringify(changed.body)).toBe(200);
      const { body } = await done(id);
      expect(body, body.log).toMatchObject({ status: "installed", action: "update", outdated: false, node: { id: before.node!.id, name: "branch-sw1", state: "online" } });
      expect([...device.files.keys()]).toEqual(["usbflash1:nerdpoll-agent-0.0.0-test-amd64.tar"]);
      expect(hub.app.ctx.cluster.nodes()).toHaveLength(2);
      expect(hub.app.ctx.cluster.status().joinTokens).toEqual([]);
      expect(device.appConfig!.filter((line) => line.startsWith("run-opts 1 "))).toHaveLength(1);
    });
  }

  it("removes it from the switch and the cluster, and leaves what others may use", async () => {
    await useSwitch();
    const id = (await install()).body.id as number;
    await done(id);
    device.saved = false;
    expect((await change(id, { action: "remove" })).status).toBe(200);
    expect((await done(id)).status).toBe(404);
    expect(device.app).toBeNull();
    expect(device.appConfig).toBeNull();
    expect(device.files.size).toBe(0);
    expect(device.saved).toBe(true);
    expect(device.iox).toBe(true);
    expect(device.appPort).toContain("switchport mode trunk");
    expect(hub.app.ctx.cluster.nodes()).toHaveLength(1);
  });

  it("marks what a restart interrupted, and drops an entry without touching the switch", async () => {
    await useSwitch({ onStart: () => ({ stop: () => undefined }) });
    const id = (await install()).body.id as number;
    await until("it waits for the agent", async () => (await hub.admin.get(`/api/agents/${id}`)).body.log.includes("Waiting for the agent to join"));
    expect((await hub.admin.delete(`/api/agents/${id}`)).status).toBe(409);
    await restart(hub);
    const after = (await list())[0]!;
    expect(after.status).toBe("failed");
    expect(after.error).toMatch(/stopped/);
    const typed = device.typed.length;
    expect((await hub.admin.delete(`/api/agents/${id}`)).body).toEqual({ ok: true });
    expect(await list()).toEqual([]);
    expect(device.typed).toHaveLength(typed);
  });

  it("refuses another host key, a wrong password, and a silent address, each in words", async () => {
    await useSwitch();
    hub.app.ctx.db.run("INSERT INTO agent_installs (name, platform, address, host_key, settings, status, action, started_by, started_at) VALUES ('old', 'iosxe', ?, 'SHA256:other', '{}', 'failed', 'install', 'admin', '2026-01-01T00:00:00.000Z')", [SWITCH]);
    const key = await check();
    expect(key.status).toBe(502);
    expect(key.body.error).toMatch(/another SSH host key/);
    expect(device.typed).toEqual([]);
    hub.app.ctx.db.run("DELETE FROM agent_installs");
    const other = await hub.admin.post("/api/credentials").send({ kind: "ssh", name: "Wrong", username: SWITCH_USER, secrets: { secret: "placeholder-wrong" } });
    const wrong = await hub.admin.post("/api/agents/check").send({ address: SWITCH, credentialId: other.body.credential.id, settings: SETTINGS });
    expect(wrong.body.error).toBe("The switch refused the credential.");
    await device.stop();
    switches.splice(0);
    expect((await check()).body.error).toBe("The switch does not answer SSH at this address.");
    const snmp = await hub.admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Community", secrets: { secret: "placeholder-community" } });
    expect((await hub.admin.post("/api/agents/check").send({ address: SWITCH, credentialId: snmp.body.credential.id, settings: SETTINGS })).status).toBe(400);
  });
});

describe("the agent's file and commands over the API (#206)", () => {
  it("gives the file to an administrator, with the size and SHA-256 the list shows", async () => {
    const shown = (await hub.admin.get("/api/agents")).body.file;
    const res = await hub.admin.get("/api/agents/package").buffer(true).parse((stream, end) => {
      const pieces: Buffer[] = [];
      stream.on("data", (piece: Buffer) => pieces.push(piece));
      stream.on("end", () => end(null, Buffer.concat(pieces)));
    });
    expect(res.status).toBe(200);
    expect(res.headers["content-disposition"]).toBe(`attachment; filename="${shown.name}"`);
    expect((res.body as Buffer).length).toBe(shown.size);
  });

  it("writes the commands for a switch and for a Docker host, with a new join token in parts that fit", async () => {
    const res = await hub.admin.post("/api/agents/commands").send({ platform: "iosxe", settings: SETTINGS, code: code() });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const lines = (res.body.steps as { commands: string[] }[]).flatMap((step) => step.commands);
    const options = lines.map((line) => /run-opts \d+ "(.*)"/.exec(line)?.[1]).filter((option) => option !== undefined);
    expect(options.every((option) => option.length <= 235)).toBe(true);
    const env = Object.fromEntries(options.flatMap((option) => /-e (\w+)=(\S+)/.exec(option)?.slice(1, 3) ? [[/-e (\w+)=(\S+)/.exec(option)![1]!, /-e (\w+)=(\S+)/.exec(option)![2]!]] : []));
    expect(readJoinToken(joinTokenFrom(env)!)).toMatchObject({ addresses: [hub.app.ctx.cluster.status().listener!.address], role: "slave" });
    expect(lines).toContain("app-hosting install appid nerdpoll package usbflash1:nerdpoll-agent-0.0.0-test-amd64.tar");

    const docker = await hub.admin.post("/api/agents/commands").send({ platform: "docker", name: "site-7", code: code() });
    expect(docker.status).toBe(201);
    const run = docker.body.steps[1].commands[0] as string;
    expect(run).toMatch(/^docker run -d --name nerdpoll-agent .*-e NERDPOLL_NODE_NAME=site-7 -e NERDPOLL_JOIN_1=npj_\S+.* nerdpoll-agent:0\.0\.0-test$/);
    expect(hub.app.ctx.cluster.status().joinTokens).toHaveLength(2);
  });

  it("needs a cluster, the right code, addresses that fit together, and names that are safe in a command", async () => {
    await useSwitch();
    const bad = async (settings: object, message: RegExp) => {
      const res = await check({ ...SETTINGS, ...settings });
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.error).toMatch(message);
    };
    await bad({ gateway: "198.51.100.1" }, /gateway is not in the agent's subnet/);
    await bad({ address: "192.0.2.254" }, /address of its own/);
    await bad({ vlan: null }, /Enter the VLAN/);
    await bad({ address: "2001:db8::5" }, /IPv4 address for the agent/);
    for (const name of ["two words", 'x" y', "a;b", "-e", "x\nreload"]) await bad({ name }, /name/);
    expect(device.typed).toEqual([]);

    const wrong = await hub.admin.post("/api/agents/commands").send({ platform: "docker", name: "site-7", code: "000000" });
    expect(wrong.status).toBe(400);
    expect(hub.app.ctx.cluster.status().joinTokens).toEqual([]);

    const alone = await node({ agentFile: testPackage(), deviceAccess: access() });
    const refused = await alone.admin.post("/api/agents/commands").send({ platform: "docker", name: "site-7", code: "123456" });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/Make this NerdPoll the master/);
  });

  it("lets an API token read the list and fetch the file, and never install", async () => {
    const { secret } = await apiToken(hub.app, hub.admin, "admin");
    const as = (method: "get" | "post" | "delete", path: string) => request(hub.app.app)[method](path).set("Authorization", `Bearer ${secret}`);
    expect((await as("get", "/api/agents")).status).toBe(200);
    expect((await as("get", "/api/agents/package").buffer(false)).status).toBe(200);
    for (const [method, path] of [["post", "/api/agents/commands"], ["post", "/api/agents/check"], ["post", "/api/agents"], ["get", "/api/agents/1"], ["post", "/api/agents/1/check"], ["post", "/api/agents/1/change"], ["delete", "/api/agents/1"]] as const) expect((await as(method, path)).status, path).toBe(403);
  });
});

describe("the agent process (#205)", () => {
  it("takes no place but a slave's, and is not taken for the HA master", async () => {
    const config = (token: string) => loadConfig({ NERDPOLL_DATA_DIR: mkdtempSync(join(tmpdir(), "nerdpoll-agent-")), NERDPOLL_JOIN: token, NERDPOLL_NODE_NAME: "sw" }, "0.0.0-test");
    const { token } = hub.app.ctx.cluster.createJoinToken("master", "admin");
    await expect(startAgent(config(token), { timings: FAST })).rejects.toThrow(/can only be a slave/);
    // The master refuses too, should another build of the agent not check.
    const sly = await startAgent(config(writeJoinToken({ ...readJoinToken(token)!, role: "slave" })), { timings: FAST });
    agents.add(sly);
    await until("the master refused", () => sly.cluster.status().joining?.error);
    expect(sly.cluster.status().joining!.error).toMatch(/can only be a slave/);
    expect(hub.app.ctx.cluster.nodes()).toHaveLength(1);
  });

  it("puts a join token together from its parts", () => {
    expect(joinTokenFrom({ NERDPOLL_JOIN_1: "npj_a", NERDPOLL_JOIN_2: "bc", NERDPOLL_JOIN_4: "no" })).toBe("npj_abc");
    expect(joinTokenFrom({ NERDPOLL_JOIN: "npj_whole", NERDPOLL_JOIN_1: "npj_a" })).toBe("npj_whole");
    expect(joinTokenFrom({})).toBeUndefined();
    const token = `npj_${"x".repeat(700)}`;
    const env = Object.fromEntries(runOptions("sw", token).slice(2).map((option) => /^-e (\w+)=(.*)$/.exec(option)!.slice(1, 3)));
    expect(joinTokenFrom(env)).toBe(token);
  });
});

describe("reading IOS XE", () => {
  it("reads its tables", () => {
    expect(readApps("App id                                   State\n-----\nthousandeyes_enterprise_agent            RUNNING\r\nnerdpoll    DEPLOYED\n")).toEqual([{ id: "thousandeyes_enterprise_agent", state: "RUNNING" }, { id: "nerdpoll", state: "DEPLOYED" }]);
    expect(readApps("No App found")).toEqual([]);
    expect(readVlans("VLAN Name  Status  Ports\n---- ---- ----\n1    default                          active    Gi1/0/1\n20   VOICE active\n30   OLD    suspended")).toEqual([1, 20]);
    expect(readFree("Disk space:\n  Total: 115300 MB\n  Available: 111282 MB\nMemory:\n  Total: 2048 MB\n  Available: 0 MB\nCPU:\n  Total: 7400 units\n  Available: 3400 units")).toEqual({ cpu: 3400, memory: 0 });
    expect(readFree("CPU:\n  Quota: 25(Percentage)\n  Available: 25(Percentage)\nMemory:\n  Available: 2048(MB)")).toEqual({ cpu: null, memory: 2048 });
    expect(readStorage("*  11353194496    9380405248      disk     rw   bootflash: flash:\n  118014062592  105824313344      disk     rw   usbflash1:\n")).toEqual({ name: "usbflash1:", free: 105824313344 });
    expect(readStorage("*  11353194496    9380405248      disk     rw   bootflash: flash:\n")).toBeNull();
    expect(readAppPorts("interface AppGigabitEthernet1/0/1\n switchport trunk allowed vlan 5,10-12\n switchport trunk allowed vlan add 20\n switchport mode trunk\ninterface AppGigabitEthernet2/0/1\n")).toEqual([{ name: "AppGigabitEthernet1/0/1", mode: "trunk", allowed: [5, 10, 11, 12, 20] }, { name: "AppGigabitEthernet2/0/1", mode: null, allowed: "all" }]);
    expect(refusal("              ^\n% Invalid input detected at '^' marker.\n")).toMatch(/Invalid input/);
    expect(refusal("nerdpoll started successfully\nCurrent state is: RUNNING")).toBeNull();
  });

  it("knows which models run containers, and since when", () => {
    expect(familyOf("C9200CX-12P-2X2G")!.since).toBeNull();
    expect(familyOf("C9500-16X")!.since).toBeNull();
    expect(familyOf("C9500-48Y4C")!.name).toBe("Catalyst 9500 High Performance");
    expect(familyOf("C9300X-24Y")!.name).toBe("Catalyst 9300X");
    expect(familyOf("C9410R")).toMatchObject({ since: "17.5.1" });
    expect(familyOf("C9407R")).toMatchObject({ since: "17.1.1" });
    expect(familyOf("ISR4331/K9")).toBeUndefined();
    expect(atLeast("17.12.4", "17.9.1")).toBe(true);
    expect(atLeast("16.9.4", "16.12.1")).toBe(false);
    expect(atLeast("17.06.05a", "17.6.1")).toBe(true);
  });

  it("adds a VLAN to a trunk that has others, and leaves one that carries it alone", () => {
    const port = (allowed: number[] | "all") => ({ iox: true, appPorts: [{ name: "AppGigabitEthernet1/0/1", mode: "trunk" as const, allowed }] });
    expect(configLines(FULL, port([5]), "npj_x")).toContain(" switchport trunk allowed vlan add 10");
    expect(configLines(FULL, port([5]), "npj_x")).not.toContain(" switchport mode trunk");
    expect(configLines(FULL, port("all"), "npj_x")[0]).toBe(`app-hosting appid ${APP_ID}`);
    expect(configLines({ ...FULL, prefix: 27, dns: "192.0.2.53" }, port("all"), "npj_x")).toEqual(expect.arrayContaining(["   guest-ipaddress 192.0.2.50 netmask 255.255.255.224", " name-server0 192.0.2.53"]));
  });

  it("configures the application port of every switch in a stack, and only the first port of each", () => {
    const names = ["AppGigabitEthernet1/0/1", "AppGigabitEthernet1/0/2", "AppGigabitEthernet2/0/1"];
    const typed = configLines(FULL, { iox: true, appPorts: names.map((name) => ({ name, mode: null, allowed: "all" as const })) }, "npj_x");
    expect(typed.filter((line) => line.startsWith("interface "))).toEqual(["interface AppGigabitEthernet1/0/1", "interface AppGigabitEthernet2/0/1"]);
    expect(typed.filter((line) => line === " switchport trunk allowed vlan 10")).toHaveLength(2);
  });

  it("asks for a DNS server when the master is known by name, and for IPv4", () => {
    expect(settingsProblem(FULL, ["192.0.2.10:8791"])).toBeNull();
    expect(settingsProblem(FULL, ["poller.example.com:8791"])).toMatch(/needs a DNS server/);
    expect(settingsProblem({ ...FULL, dns: "192.0.2.53" }, ["poller.example.com:8791"])).toBeNull();
    expect(settingsProblem(FULL, ["[2001:db8::5]:8791"])).toMatch(/IPv4 only/);
  });
});
