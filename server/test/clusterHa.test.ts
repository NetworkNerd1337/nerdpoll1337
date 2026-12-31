// The HA master (#165): it copies the master, changes nothing, and takes its
// place. Every node is a real NerdPoll, talking TLS on 127.0.0.1.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { loadIdentity, NODE_FILE } from "../src/cluster/identity.js";
import { position } from "../src/cluster/replica.js";
import type { SnmpClientFactory } from "../src/discovery/snmp.js";
import { totp } from "../src/security/totp.js";
import { closeNodes, fixedMaster, freePort, haMaster, inStep, joinToken, node, restart, sessionOn, slave, status, until, type Node } from "./clusterNodes.js";
import { adminCode, fakeSnmpFactory, syntheticDevice } from "./helpers.js";

afterEach(closeNodes);

const COMMUNITY = "placeholder-community";
const agents = (count: number) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, i) => i + 1).map((n) => [
      `192.0.2.${n}`,
      syntheticDevice({ sysName: `r${n}.example.com`, sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, Version 15.1", community: COMMUNITY, interfaces: [{ ifIndex: 1, name: "Gi0/1", ip: `192.0.2.${n}`, mask: "255.255.255.0" }] }),
    ]),
  );

async function network(on: Node, fields: Record<string, unknown> = {}, credentialName = "Lab"): Promise<number> {
  const credential = await on.admin.post("/api/credentials").send({ kind: "snmp_v2c", name: credentialName, secrets: { secret: COMMUNITY } });
  const made = await on.admin.post("/api/networks").send({ name: "Branch", targets: "192.0.2.0/29", snmpCredentialIds: [credential.body.credential.id], ...fields });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.network.id as number;
}
const names = (on: Node) => on.app.ctx.networks.list().map((each) => each.name);
const actions = (on: Node) => on.app.ctx.audit.page(0, 100).items.map((entry) => entry.action);
const idOf = (on: Node, name: string) => on.app.ctx.cluster.nodes().find((each) => each.name === name)!.id;
/** The node is gone, as in a crash: its cluster port is closed and it calls nobody. */
const crash = (each: Node) => each.app.ctx.cluster.stop();
const role = (each: Node) => each.app.ctx.cluster.role;

describe("an HA master", () => {
  it("joins with a token of its own and the address the others reach it by", async () => {
    const first = await fixedMaster({ signIn: true });
    const token = await first.admin.post("/api/cluster/tokens").send({ code: adminCode(first.app), role: "master" });
    expect(token.status, JSON.stringify(token.body)).toBe(201);
    expect((await status(first)).joinTokens).toMatchObject([{ role: "master" }]);
    const second = await node();
    const without = await second.admin.post("/api/cluster/join").send({ token: token.body.token, nodeName: "poller2" });
    expect(without.status).toBe(400);
    expect(without.body.error).toContain("This token is for the HA master");
    second.app.ctx.config.clusterPort = await freePort();
    const joined = await second.admin.post("/api/cluster/join").send({ token: token.body.token, nodeName: "poller2", address: `127.0.0.1:${second.app.ctx.config.clusterPort}` });
    expect(joined.status, JSON.stringify(joined.body)).toBe(200);
    expect(joined.body).toMatchObject({ role: "standby", node: { name: "poller2" }, master: { name: "poller1" }, listener: { open: true } });
    await inStep(first, second);
    expect((await status(first)).ha).toEqual({ autoTakeover: true, standby: "poller2", copy: "in_step", behindSeconds: 0, problem: "", takeover: null, comparison: { running: false, at: null, tables: 0, rows: 0, differ: [], problem: "" } });
    const shown = (await status(first)).nodes.map(({ name, role: kind, active, state }) => ({ name, kind, active, state }));
    expect(shown).toEqual([
      { name: "poller1", kind: "master", active: true, state: "online" },
      { name: "poller2", kind: "master", active: false, state: "online" },
    ]);
    // On the HA master, the master was heard at its last answer, not when the copy last wrote it down.
    first.app.ctx.db.run("UPDATE cluster_nodes SET last_seen_at = '2020-01-01T00:00:00.000Z' WHERE name = 'poller1'");
    await inStep(first, second);
    const seen = second.app.ctx.cluster.nodes().find((each) => each.name === "poller1")!;
    expect(Date.now() - Date.parse(seen.lastSeenAt!)).toBeLessThan(10_000);
    // One HA master at most.
    expect(() => joinToken(first, "master")).toThrow("already has an HA master: poller2");
    expect((await first.admin.get("/api/auth/me")).body.node.role).toBe("master");
  });

  it("holds everything the master holds, readable with the master's key, and keeps what it had in a file", async () => {
    const first = await fixedMaster();
    await network(first);
    const second = await node({ key: Buffer.alloc(32, 9) });
    await network(second, { name: "Mine" });
    const before = second.admin;
    second.app.ctx.config.clusterPort = await freePort();
    await second.admin.post("/api/cluster/join").send({ token: joinToken(first, "master"), nodeName: "poller2", address: `127.0.0.1:${second.app.ctx.config.clusterPort}` });
    await inStep(first, second);
    expect(names(second)).toEqual(["Branch"]);
    const [credential] = second.app.ctx.credentials.list();
    expect(JSON.stringify(second.app.ctx.credentials.resolve(credential!.id))).toContain(COMMUNITY);
    expect(second.app.ctx.box.sameKey(first.app.ctx.box)).toBe(true);
    // The key file is the master's, for the next start; the old database and key are kept, readable by this account only.
    expect(readFileSync(join(second.app.dataDir, "secret.key"), "utf8").trim()).toBe("07".repeat(32));
    const kept = new DatabaseSync(join(second.app.dataDir, "before-joining.db"), { readOnly: true });
    expect(kept.prepare("SELECT name FROM networks").all()).toEqual([{ name: "Mine" }]);
    kept.close();
    expect(readFileSync(join(second.app.dataDir, "before-joining.key"), "utf8").trim()).toBe("09".repeat(32));
    for (const name of ["before-joining.db", "before-joining.key", "secret.key", NODE_FILE]) expect(statSync(join(second.app.dataDir, name)).mode & 0o777, name).toBe(0o600);
    expect(readdirSync(second.app.dataDir).filter((name) => name.startsWith("cluster-copy"))).toEqual([]);
    expect(readdirSync(first.app.dataDir).filter((name) => name.startsWith("cluster-copy"))).toEqual([]);
    // Whoever was signed in here was someone of the old database.
    expect((await before.get("/api/networks")).status).toBe(401);
    // It starts again with the new key, and goes on from where it was.
    await second.app.restart();
    await second.app.ctx.cluster.start();
    second.admin = sessionOn(second);
    await inStep(first, second);
    expect(role(second)).toBe("standby");
  });

  it("lets people sign in with the master's accounts and look, but change nothing", async () => {
    const first = await fixedMaster({ signIn: true });
    const id = await network(first);
    const second = await haMaster(first);
    // The one-time code is checked against the copied secret. An earlier code is spent, so take the one now under way.
    second.app.ctx.db.run("UPDATE users SET mfa_last_counter = 0");
    const signedIn = await second.admin.post("/api/auth/login").send({ username: "admin", password: "Placeholder-Root-Pass-2" });
    expect(signedIn.body).toEqual({ mfaRequired: true });
    const cookie = String(signedIn.headers["set-cookie"]).split(";")[0]!;
    const code = await second.admin.post("/api/auth/mfa").set("Cookie", cookie).send({ code: totp(first.app.adminTotpSecret, Date.now()) });
    expect(code.status, JSON.stringify(code.body)).toBe(200);
    // Its sign-in is in the master's audit log, with the node it was on.
    const entry = await until("the sign-in is in the master's audit log", () => first.app.ctx.audit.page(0, 50).items.find((each) => each.action === "auth.login" && each.detail.includes("on poller2")));
    expect(entry.username).toBe("admin");

    second.admin = sessionOn(second);
    expect((await second.admin.get("/api/auth/me")).body.node.role).toBe("standby");
    expect((await second.admin.get("/api/networks")).body.items.map((each: { name: string }) => each.name)).toEqual(["Branch"]);
    for (const [method, path] of [["post", `/api/networks/${id}/scan`], ["delete", `/api/networks/${id}`], ["put", "/api/settings"], ["post", "/api/users"], ["put", "/api/profile"], ["post", "/api/tokens"]] as const) {
      const refused = await second.admin[method](path).send({});
      expect(refused.status, path).toBe(409);
      expect(refused.body.error, path).toContain("This is the HA master, which holds a copy of poller1");
    }
    expect((await second.admin.put("/api/cluster/ha").send({ autoTakeover: false })).status).toBe(409);
    expect((await second.admin.get("/api/auth/oidc")).body.enabled).toBe(false);
  });

  it("follows the master about at once, and is copied again after the master restarts", async () => {
    const first = await fixedMaster();
    const second = await haMaster(first);
    await network(first);
    await until("the network is copied", () => names(second).includes("Branch"));
    await restart(first);
    await network(first, { name: "After" }, "After");
    await until("the copy goes on after the restart", () => names(second).includes("After"));
    expect([role(first), role(second)]).toEqual(["master", "standby"]);
    expect(actions(second)).not.toContain("cluster.takeover");
  });

  it("is not given a network's work, and is not offered for it", async () => {
    const first = await fixedMaster({ snmpFactory: fakeSnmpFactory(agents(2)) });
    const second = await haMaster(first, "poller2", { snmpFactory: () => {
      throw new Error("an HA master reads no device");
    } });
    const id = await network(first, { pollNodes: ["all"] });
    await first.admin.post(`/api/networks/${id}/scan`);
    await first.app.ctx.discovery.idle();
    expect(first.app.ctx.devices.page({ page: 1, pageSize: 10 }).items.map((each) => each.polledNode)).toEqual(["poller1", "poller1"]);
    const refused = await first.admin.put(`/api/networks/${id}`).send({ pollNodes: [idOf(first, "poller2")] });
    expect(refused.status).toBe(400);
    expect(second.app.ctx.cluster.pollers({ poll_nodes: '["all"]' })).toMatchObject({ online: [], chosen: ["poller1"] });
  });

  it("copies nothing from a master of another version, and says why", async () => {
    const first = await fixedMaster();
    const second = await haMaster(first);
    await crash(second);
    second.app.ctx.config.version = "9.9.9";
    await second.app.restart();
    await second.app.ctx.cluster.start();
    await until("the versions differ", () => second.app.ctx.cluster.status().ha?.problem.includes("Copying goes on once both run the same version"));
    expect(first.app.ctx.cluster.status().ha!.problem).toContain("poller2 runs another version");
  });

  it("says so when NERDPOLL_SECRET_KEY is set to another key than the master's", async () => {
    const first = await fixedMaster();
    await network(first);
    const second = await node({ key: Buffer.alloc(32, 9), env: { NERDPOLL_SECRET_KEY: "09".repeat(32) } });
    second.app.ctx.config.clusterPort = await freePort();
    await second.admin.post("/api/cluster/join").send({ token: joinToken(first, "master"), nodeName: "poller2", address: `127.0.0.1:${second.app.ctx.config.clusterPort}` });
    await until("the problem shows", () => second.app.ctx.cluster.status().ha?.problem.includes("NERDPOLL_SECRET_KEY here is not the master's secret key"));
    expect(names(second)).toEqual([]);
    expect((await second.admin.post("/api/cluster/takeover").send({})).body.error).toContain("no copy of the master's database yet");
  });

  it("the calls between the masters are closed to a slave", async () => {
    const first = await fixedMaster();
    await haMaster(first);
    const third = await slave(first, "branch-east");
    const { ChannelClient } = await import("../src/cluster/channel.js");
    const { loadIdentity } = await import("../src/cluster/identity.js");
    const client = new ChannelClient(loadIdentity(third.app.dataDir, third.app.ctx.box)!);
    const address = { host: "127.0.0.1", port: first.app.ctx.config.clusterPort };
    for (const call of ["key", "copy", "changes", "promote", "hello", "audit"]) {
      await expect(client.call(address, call, { version: "0.0.0-test" }, { timeoutMs: 2_000 }), call).rejects.toMatchObject({ code: "not_found" });
    }
    client.close();
  });
});

describe("a takeover", () => {
  it("happens by itself when the master is gone and a slave agrees; the slave follows, and the old master comes back as the HA master", async () => {
    const first = await fixedMaster();
    const second = await haMaster(first);
    const third = await slave(first, "branch-east", { snmpFactory: fakeSnmpFactory(agents(2)) });
    const id = await network(first, { pollNodes: [idOf(first, "branch-east")] });
    await inStep(first, second);
    await until("the slave answers the HA master", () => second.app.ctx.cluster.nodes().find((each) => each.name === "branch-east")?.state === "online");
    // As it is after an hour of quiet: the copy holds an old time.
    first.app.ctx.db.run("UPDATE cluster_nodes SET last_seen_at = '2020-01-01T00:00:00.000Z' WHERE name = 'poller1'");
    await inStep(first, second);
    await crash(first);
    await until("the HA master took over", () => role(second) === "master", 10_000);
    const entry = second.app.ctx.audit.page(0, 20).items.find((each) => each.action === "cluster.takeover")!;
    expect(entry.detail).toMatch(/^poller1 was silent for \d+ seconds; poller2 is the master now$/);
    // The old master shows when the HA master last heard it, not the time in the copy; nobody is told to open a port to it.
    const lost = second.app.ctx.cluster.nodes();
    expect(Date.now() - Date.parse(lost.find((each) => each.name === "poller1")!.lastSeenAt!)).toBeLessThan(5_000);
    expect(lost.flatMap((each) => each.misses)).toEqual([]);
    // The slave works for the new master.
    await until("the slave follows", async () => (await status(third)).master?.name === "poller2" && (await status(third)).master?.reachable);
    second.admin = sessionOn(second);
    const run = (await second.admin.post(`/api/networks/${id}/scan`)).body.run.id as number;
    await second.app.ctx.discovery.idle();
    expect(second.app.ctx.scans.byId(run)!.status).toBe("completed");
    expect(second.app.ctx.devices.page({ page: 1, pageSize: 10 }).items.map((each) => each.polledNode)).toEqual(["branch-east", "branch-east"]);

    // The old master wrote something nobody else has. It comes back, asks, and steps down.
    first.app.ctx.db.run("INSERT INTO networks (name, targets, created_at, updated_at) VALUES ('Alone', '', 'now', 'now')");
    await first.app.restart();
    await first.app.ctx.cluster.start();
    expect(role(first)).toBe("standby");
    await inStep(second, first);
    expect(names(first)).toEqual(["Branch"]);
    const kept = new DatabaseSync(join(first.app.dataDir, "before-stepping-down.db"), { readOnly: true });
    expect(kept.prepare("SELECT name FROM networks ORDER BY name").all()).toEqual([{ name: "Alone" }, { name: "Branch" }]);
    kept.close();
    expect((await status(second)).nodes.map(({ name, active, state }) => [name, active, state])).toEqual([["poller1", false, "online"], ["poller2", true, "online"], ["branch-east", false, "online"]]);
  });

  it("happens too when the master is lost right after the first copy, before it answered a call for changes", async () => {
    const first = await fixedMaster();
    // A call for changes waits until there are some: on a quiet master, for seconds. Here none is ever answered.
    const { ChannelCallError, ChannelClient } = await import("../src/cluster/channel.js");
    const call = ChannelClient.prototype.call;
    ChannelClient.prototype.call = function (this: InstanceType<typeof ChannelClient>, address, name, body, options) {
      if (name !== "changes") return call.call(this, address, name, body, options) as never;
      return new Promise((_, reject) => options.signal?.addEventListener("abort", () => reject(new ChannelCallError("unreachable", "stopped")), { once: true }));
    };
    try {
      const second = await node();
      second.app.ctx.config.clusterPort = await freePort();
      await second.admin.post("/api/cluster/join").send({ token: joinToken(first, "master"), nodeName: "poller2", address: `127.0.0.1:${second.app.ctx.config.clusterPort}` });
      await until("it has its copy", () => position(second.app.ctx.db));
      await until("it hears the master", () => second.app.ctx.cluster.status().master?.reachable);
      await crash(first);
      await until("the HA master took over", () => role(second) === "master", 10_000);
    } finally {
      ChannelClient.prototype.call = call;
    }
  });

  it("two masters that both think they are in charge settle it: the later one stays", async () => {
    const first = await fixedMaster();
    const second = await haMaster(first);
    // Cut off, not stopped: it goes on as the master, with its port closed.
    const later = second.app.ctx.cluster;
    await crash(first);
    await until("the HA master took over", () => later.role === "master", 10_000);
    first.app.ctx.db.run("INSERT INTO networks (name, targets, created_at, updated_at) VALUES ('Alone', '', 'now', 'now')");
    // The first is not asked at its start: its question goes unanswered, as when the line is still broken.
    const port = second.app.ctx.config.clusterPort;
    first.app.ctx.db.run("UPDATE cluster_nodes SET address = '127.0.0.1:1' WHERE name = 'poller2'");
    await restart(first);
    expect(role(first)).toBe("master");
    first.app.ctx.db.run("UPDATE cluster_nodes SET address = ? WHERE name = 'poller2'", [`127.0.0.1:${port}`]);
    await until("the first steps down", () => role(first) === "standby");
    await inStep(second, first);
    expect(names(first)).toEqual([]);
    expect(existsSync(join(first.app.dataDir, "before-stepping-down.db"))).toBe(true);
  });

  it("a wrong address for the master, once corrected, reaches the HA master by the master's call, and the slave by the HA master's answer", async () => {
    const first = await fixedMaster();
    const second = await haMaster(first);
    const third = await slave(first, "branch-east");
    const right = (await status(first)).listener!.address;
    const known = (each: Node) => loadIdentity(each.app.dataDir, each.app.ctx.box)!.masters.find((master) => master.name === "poller1")!.address;
    // Off, so that the HA master does not take over in the meantime.
    expect((await first.admin.put("/api/cluster/ha").send({ autoTakeover: false })).status).toBe(200);
    await inStep(first, second);
    expect((await first.admin.put("/api/cluster").send({ clusterName: "Example cluster", address: "127.0.0.1:1" })).status).toBe(200);
    await until("both learned the wrong one, and lost the master", async () => known(second) === "127.0.0.1:1" && known(third) === "127.0.0.1:1" && !(await status(third)).master!.reachable && !(await status(second)).master!.reachable);
    expect((await first.admin.put("/api/cluster").send({ clusterName: "Example cluster", address: right })).status).toBe(200);
    await until("the HA master is back", async () => (await status(second)).master!.reachable);
    await until("the slave is back", async () => (await status(third)).master!.reachable);
    expect([known(second), known(third)]).toEqual([right, right]);
    await inStep(first, second);
  });

  it("a master that was replaced while cut off learns it from the slave, gives it no work, and says so", async () => {
    const first = await fixedMaster();
    const second = await haMaster(first);
    const third = await slave(first, "branch-east", { snmpFactory: fakeSnmpFactory(agents(1)) });
    const id = await network(first, { pollNodes: [idOf(first, "branch-east")] });
    await inStep(first, second);
    await until("the slave answers the HA master", () => second.app.ctx.cluster.nodes().find((each) => each.name === "branch-east")?.state === "online");
    // Only the way between the masters is broken, and an administrator takes over.
    const { ChannelCallError, ChannelClient } = await import("../src/cluster/channel.js");
    const call = ChannelClient.prototype.call;
    const betweenMasters = new Set<unknown>();
    ChannelClient.prototype.call = function (this: InstanceType<typeof ChannelClient>, address, name, body, options) {
      if (["changes", "audit", "hello", "key", "copy", "promote"].includes(name)) betweenMasters.add(this);
      if (betweenMasters.has(this)) return Promise.reject(new ChannelCallError("unreachable", "no answer"));
      return call.call(this, address, name, body, options) as never;
    };
    try {
      await until("the HA master misses the master", async () => !(await status(second)).master!.reachable);
      expect((await second.admin.post("/api/cluster/takeover").send({})).status).toBe(200);
      second.admin = sessionOn(second);
      await until("the slave follows", async () => (await status(third)).master?.name === "poller2" && (await status(third)).master?.reachable);
      const old = await until("the old master knows", async () => {
        const now = await status(first);
        return now.nodes.find((each) => each.name === "branch-east")!.state === "away" ? now : null;
      });
      expect([role(first), role(second)]).toEqual(["master", "master"]);
      expect(old.ha!.problem).toBe("branch-east works for poller2 now, which took over from this node. When the two masters meet again, this one becomes the HA master, and what is changed here until then is lost.");
      expect(first.app.ctx.cluster.pollers(first.app.ctx.networks.byId(id)!).online).toEqual([]);
      expect((await status(second)).nodes.find((each) => each.name === "branch-east")!.state).toBe("online");
    } finally {
      ChannelClient.prototype.call = call;
    }
    await until("the first steps down", () => role(first) === "standby", 10_000);
  });

  it("waits for an administrator when automatic takeover is off, and by hand works only while the master is silent", async () => {
    const first = await fixedMaster();
    const second = await haMaster(first);
    expect((await first.admin.put("/api/cluster/ha").send({ autoTakeover: false })).body.ha.autoTakeover).toBe(false);
    await inStep(first, second);
    const early = await second.admin.post("/api/cluster/takeover").send({});
    expect(early.status).toBe(409);
    expect(early.body.error).toContain("poller1 answers. Use Switch over there");
    expect((await first.admin.post("/api/cluster/takeover").send({})).status).toBe(409);
    await crash(first);
    await until("it says what it waits for", async () => (await status(second)).ha?.takeover?.note === "Automatic takeover is off.");
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(role(second)).toBe("standby");
    const taken = await second.admin.post("/api/cluster/takeover").send({});
    expect(taken.status, JSON.stringify(taken.body)).toBe(200);
    expect(taken.body).toMatchObject({ role: "master", ha: { standby: "poller1", copy: "offline" } });
    expect(second.app.ctx.audit.page(0, 1).items[0]).toMatchObject({ action: "cluster.takeover", detail: "taken over by admin; poller2 is the master now" });
    // It is a master in every way.
    await network(second, { name: "New" });
  });

  it("does not happen while a slave still reaches the master", async () => {
    const first = await fixedMaster();
    const second = await haMaster(first);
    const third = await slave(first, "branch-east");
    await until("the slave answers the HA master", () => second.app.ctx.cluster.nodes().find((each) => each.name === "branch-east")?.state === "online");
    // Break only the way between the masters: the HA master no longer finds the master, which answers the slave as before.
    const { ChannelCallError, ChannelClient } = await import("../src/cluster/channel.js");
    const call = ChannelClient.prototype.call;
    const broken = `${second.app.ctx.config.clusterPort}`;
    const port = first.app.ctx.config.clusterPort;
    const fromStandby = new Set<unknown>();
    ChannelClient.prototype.call = function (this: InstanceType<typeof ChannelClient>, address, name, body, options) {
      if (name === "changes" || name === "audit") fromStandby.add(this);
      if (address.port === port && fromStandby.has(this)) return Promise.reject(new ChannelCallError("unreachable", "no answer"));
      if (String(address.port) === broken && name === "hello") return Promise.reject(new ChannelCallError("unreachable", "no answer"));
      return call.call(this, address, name, body, options) as never;
    };
    try {
      await until("the slave speaks for the master", async () => (await status(second)).ha?.takeover?.note.includes("branch-east still reaches poller1"));
      await new Promise((resolve) => setTimeout(resolve, 800));
      expect([role(first), role(second)]).toEqual(["master", "standby"]);
      expect((await status(first)).ha!.problem).toContain("This master does not reach poller2");
    } finally {
      ChannelClient.prototype.call = call;
    }
    await until("the masters meet again", async () => (await status(second)).master?.reachable);
    expect((await status(third)).master!.name).toBe("poller1");
  });
});

describe("a switch over", () => {
  it("hands over in the middle of a scan: the scan goes on there, and nothing is lost", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const inner = fakeSnmpFactory(agents(6));
    const asked: string[] = [];
    // The first two devices answer; the others wait, so the scan is under way when the role moves.
    const slow: SnmpClientFactory = (host, credential, options) => {
      asked.push(host);
      const client = inner(host, credential, options);
      const wait = Number(host.split(".")[3]) > 2 ? gate : Promise.resolve();
      return { get: async (oids) => (await wait, client.get(oids)), walk: async (oid, max) => (await wait, client.walk(oid, max)), close: () => client.close() };
    };
    const first = await fixedMaster({ snmpFactory: slow });
    const second = await haMaster(first, "poller2", { snmpFactory: inner });
    const id = await network(first, { concurrency: 2 });
    const run = (await first.admin.post(`/api/networks/${id}/scan`)).body.run.id as number;
    await until("the scan is at the third device", () => asked.includes("192.0.2.4"));
    await inStep(first, second);
    const switching = first.admin.post("/api/cluster/switchover").send({});
    setTimeout(release, 50);
    const switched = await switching;
    expect(switched.status, JSON.stringify(switched.body)).toBe(200);
    expect(switched.body.role).toBe("standby");
    expect(role(second)).toBe("master");
    await second.app.ctx.discovery.idle();
    const log = second.app.ctx.db.all<{ text: string }>("SELECT text FROM scan_log_lines WHERE run_id = ? ORDER BY n", [run]).map((row) => row.text).join("\n");
    expect(second.app.ctx.scans.byId(run)!.status, log).toBe("completed");
    expect(log).toContain("The master role moves to another node");
    expect(second.app.ctx.devices.page({ page: 1, pageSize: 10 }).total).toBe(6);
    // Nothing was lost, so nothing is kept aside.
    await inStep(second, first);
    expect(existsSync(join(first.app.dataDir, "before-stepping-down.db"))).toBe(false);
    expect(second.app.ctx.audit.page(0, 50).items.find((each) => each.action === "cluster.takeover")!.detail).toBe("switched over from poller1 by admin; poller2 is the master now");
    // And back.
    second.admin = sessionOn(second);
    expect((await second.admin.post("/api/cluster/switchover").send({})).body.role).toBe("standby");
    expect(role(first)).toBe("master");
    await inStep(first, second);
  });

  it("is refused without an HA master in step, and the master goes on", async () => {
    const first = await fixedMaster();
    expect((await first.admin.post("/api/cluster/switchover").send({})).body.error).toContain("no HA master");
    const second = await haMaster(first);
    await crash(second);
    await until("the HA master is offline", async () => (await status(first)).ha!.copy === "offline");
    const refused = await first.admin.post("/api/cluster/switchover").send({});
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain("poller2 is not in step");
    await network(first, { name: "Still" });
  });
});

describe("leaving", () => {
  it("an HA master that leaves keeps its copy with everything that acts by itself off, and the master goes on alone", async () => {
    const first = await fixedMaster();
    await network(first, { scheduleEnabled: true });
    await first.admin.post("/api/webhooks").send({ name: "Hook", url: "https://hooks.example.com/x", events: ["scan.failed"] });
    const second = await haMaster(first);
    const left = await second.admin.post("/api/cluster/leave").send({});
    expect(left.status, JSON.stringify(left.body)).toBe(200);
    expect(left.body.role).toBe("standalone");
    expect(left.body.note).toContain("Every schedule and output is turned off here");
    expect(second.app.ctx.networks.list().map((each) => [each.name, each.schedule_enabled])).toEqual([["Branch", 0]]);
    expect(second.app.ctx.db.all("SELECT enabled FROM webhooks")).toEqual([{ enabled: 0 }]);
    expect(left.body.restored).toBeNull();
    expect((await status(first)).nodes.map((each) => each.name)).toEqual(["poller1"]);
    expect((await status(first)).ha).toBeNull();
    // It can join again.
    second.admin = sessionOn(second);
    const again = await second.admin.post("/api/cluster/join").send({ token: joinToken(first, "master"), nodeName: "poller2", address: `127.0.0.1:${second.app.ctx.config.clusterPort}` });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    await inStep(first, second);
  });

  it("a master that was replaced and removed does nothing when it comes back, and can leave", async () => {
    const first = await fixedMaster();
    const second = await haMaster(first);
    await crash(first);
    await until("the HA master took over", () => role(second) === "master", 10_000);
    second.admin = sessionOn(second);
    expect((await second.admin.delete(`/api/cluster/nodes/${idOf(second, "poller1")}`)).status).toBe(200);
    await restart(first);
    await until("it learns that it is out", async () => (await status(first)).master?.removed);
    expect(first.app.ctx.cluster.active).toBe(false);
    expect((await first.admin.post("/api/cluster/takeover").send({})).body.error).toContain("removed this node");
    expect((await first.admin.post("/api/cluster/leave").send({})).body.role).toBe("standalone");
    // The place of the HA master is free again.
    expect(joinToken(second, "master")).toMatch(/^npj_/);
  });

  it("a wrong address of the HA master can be put right on the master", async () => {
    const first = await fixedMaster();
    const second = await haMaster(first);
    const id = idOf(first, "poller2");
    await first.admin.patch(`/api/cluster/nodes/${id}`).send({ name: "poller2", address: "127.0.0.1:1" });
    await until("the master says so", async () => (await status(first)).ha!.problem.includes("does not reach poller2"));
    const fixed = await first.admin.patch(`/api/cluster/nodes/${id}`).send({ name: "backup", address: `127.0.0.1:${second.app.ctx.config.clusterPort}` });
    expect(fixed.status).toBe(200);
    await until("it is reached again", async () => (await status(first)).ha!.problem === "");
    await until("the name arrived", async () => (await status(second)).node!.name === "backup");
    expect(actions(first)).toEqual(expect.arrayContaining(["cluster.node_rename", "cluster.node_address"]));
  });
});
