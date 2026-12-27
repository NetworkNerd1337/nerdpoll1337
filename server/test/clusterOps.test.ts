// Running a cluster (#166): what the webhooks, the metrics, and the health check
// say about nodes, and backups and key rotation beside an HA master. Every node
// is a real NerdPoll, talking TLS on 127.0.0.1.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { makeBackup } from "../src/cli/backup.js";
import { rotateKey } from "../src/cli/rotateKey.js";
import { NODE_FILE, nodeRole, rotateIdentity } from "../src/cluster/identity.js";
import { rotateSecrets } from "../src/security/keys.js";
import { SecretBox } from "../src/security/secretBox.js";
import { WEBHOOK_EVENTS } from "../src/webhooks/events.js";
import { closeNodes, FAST, fixedMaster, haMaster, inStep, labNetwork, node, restart, sessionOn, slave, until, type Node } from "./clusterNodes.js";
import { fakeSnmpFactory, syntheticDevice } from "./helpers.js";

const servers: Server[] = [];
afterEach(async () => {
  await closeNodes();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

type Told = { event: string; text: string; subject?: string; before?: string; after?: string };

/** A webhook endpoint of the test's own, and what it was told. */
async function endpoint(on: Node): Promise<Told[]> {
  const told: Told[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      told.push(...(JSON.parse(Buffer.concat(chunks).toString("utf8")) as { events: Told[] }).events);
      res.writeHead(204).end();
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const made = await on.admin.post("/api/webhooks").send({ name: "Alerts", url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, format: "json", events: [...WEBHOOK_EVENTS], allowHttp: true });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return told;
}
const crash = (each: Node) => each.app.ctx.cluster.stop();
const role = (each: Node) => each.app.ctx.cluster.role;
const idOf = (on: Node, name: string) => on.app.ctx.cluster.nodes().find((each) => each.name === name)!.id;
const quiet = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Nothing in this process runs for so long: no timer, no answer. */
const standStill = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

describe("what the webhooks are told about a cluster", () => {
  it("a node that goes offline, with the networks only it polls, and once when it is back; a restart of the master repeats nothing", async () => {
    const first = await fixedMaster();
    const second = await slave(first, "branch-poller");
    const network = await labNetwork(first);
    const listed = (await first.admin.get(`/api/networks/${network}`)).body.network;
    const { status } = await first.admin.put(`/api/networks/${network}`).send({ name: "Lab", targets: listed.targets, snmpCredentialIds: listed.snmpCredentialIds, pollNodes: [idOf(first, "branch-poller")] });
    expect(status).toBe(200);
    const told = await endpoint(first);
    await quiet(800);
    expect(told).toEqual([]);
    await crash(second);
    await until("the offline node is told", () => told.length > 0);
    expect(told).toEqual([{ event: "node.offline", text: "branch-poller (slave) is offline. No other node polls Lab.", subject: "branch-poller", before: "online", after: "offline" }]);
    await restart(first);
    await quiet(1_000);
    expect(told).toHaveLength(1);
    await restart(second);
    await until("the node that is back is told", () => told.length > 1);
    expect(told[1]).toEqual({ event: "node.back", text: "branch-poller (slave) is back.", subject: "branch-poller", before: "offline", after: "online" });
  });

  it("nothing when the master itself stood still, as on a computer that slept, and still a node that is gone after it", async () => {
    const first = await fixedMaster();
    const third = await slave(first, "branch-poller");
    await haMaster(first);
    const told = await endpoint(first);
    await quiet(800);
    expect(told).toEqual([]);
    for (let i = 0; i < 3; i += 1) {
      standStill(2 * FAST.offlineMs);
      await quiet(FAST.offlineMs);
    }
    expect(told).toEqual([]);
    await crash(third);
    standStill(2 * FAST.offlineMs);
    await until("the offline node is told", () => told.length > 0);
    // Nor does standing still bring back a node that is gone, or make it look seen lately.
    const seenAt = () => first.app.ctx.cluster.nodes().find((each) => each.name === "branch-poller")!.lastSeenAt;
    const before = seenAt();
    standStill(2 * FAST.offlineMs);
    await quiet(FAST.offlineMs);
    expect(told).toMatchObject([{ event: "node.offline", subject: "branch-poller" }]);
    expect(seenAt()).toBe(before);
  });

  it("a takeover, which names the old master, and a switch by an administrator", async () => {
    const first = await fixedMaster();
    await slave(first, "branch-poller");
    const told = await endpoint(first);
    const second = await haMaster(first);
    await inStep(first, second);
    await crash(first);
    await until("the HA master took over", () => role(second) === "master");
    await until("the takeover is told", () => told.length > 0);
    expect(told[0]).toMatchObject({ event: "cluster.master_changed", subject: "poller2", before: "poller1", after: "poller2" });
    expect(told[0]!.text).toMatch(/^poller2 is the master now: poller1 was silent for \d+ seconds?\.$/);
    // The takeover said that the old master is gone: nothing says it twice. That it is back is news.
    await quiet(800);
    expect(told).toHaveLength(1);
    await restart(first);
    await until("the old master is back", () => told.length > 1);
    expect(told[1]).toMatchObject({ event: "node.back", text: "poller1 (HA master) is back." });
    await inStep(second, first);
    second.admin = sessionOn(second);
    const switched = await second.admin.post("/api/cluster/switchover").send({});
    expect(switched.status, JSON.stringify(switched.body)).toBe(200);
    await until("the switch is told", () => told.length > 2);
    expect(told[2]).toMatchObject({ event: "cluster.master_changed", text: "poller1 is the master now: switched over from poller2 by admin.", before: "poller2" });
    await quiet(800);
    expect(told).toHaveLength(3);
  });
});

/** The samples of the cluster's families, by name and labels. */
async function samples(on: Node): Promise<Record<string, number>> {
  const res = await on.admin.get("/api/metrics");
  expect(res.status).toBe(200);
  return Object.fromEntries(
    res.text
      .split("\n")
      .filter((line) => /^nerdpoll_(active|cluster_)/.test(line))
      .map((line) => [line.slice(0, line.lastIndexOf(" ")), Number(line.slice(line.lastIndexOf(" ") + 1))]),
  );
}

describe("the numbers of a cluster", () => {
  it("say on every node which one is in charge, and on the master how each node and the copy stand", async () => {
    const agents = { "192.0.2.1": syntheticDevice({ sysName: "r1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, Version 15.1", community: "placeholder-community", interfaces: [{ ifIndex: 1, name: "Gi0/1", ip: "192.0.2.1" }] }) };
    const alone = await node();
    expect(await samples(alone)).toEqual({ nerdpoll_active: 1 });

    const first = await fixedMaster({ snmpFactory: fakeSnmpFactory(agents) });
    const third = await slave(first, "branch-poller");
    const second = await haMaster(first);
    const network = await labNetwork(first);
    expect((await first.admin.post(`/api/networks/${network}/scan`).send()).status).toBe(202);
    await first.app.ctx.discovery.idle();
    await inStep(first, second);
    const master = await samples(first);
    expect(master).toMatchObject({
      nerdpoll_active: 1,
      'nerdpoll_cluster_info{cluster="Example cluster",node="poller1",role="master"}': 1,
      'nerdpoll_cluster_node_online{node="poller1",role="master"}': 1,
      'nerdpoll_cluster_node_online{node="poller2",role="ha_master"}': 1,
      'nerdpoll_cluster_node_online{node="branch-poller",role="slave"}': 1,
      'nerdpoll_cluster_node_reads{node="poller1"}': 0,
      'nerdpoll_cluster_node_reads_total{node="branch-poller"}': 0,
      nerdpoll_cluster_copy_in_step: 1,
    });
    expect(master['nerdpoll_cluster_node_reads_total{node="poller1"}']).toBeGreaterThan(0);
    expect(master.nerdpoll_cluster_copy_behind_seconds).toBeLessThan(5);
    expect(await samples(second)).toEqual({
      nerdpoll_active: 0,
      'nerdpoll_cluster_info{cluster="Example cluster",node="poller2",role="ha_master"}': 1,
      nerdpoll_cluster_master_reachable: 1,
      nerdpoll_cluster_copy_in_step: 1,
      nerdpoll_cluster_copy_behind_seconds: 0,
    });
    expect(await samples(third)).toEqual({ nerdpoll_active: 0, 'nerdpoll_cluster_info{cluster="Example cluster",node="branch-poller",role="slave"}': 1, nerdpoll_cluster_master_reachable: 1 });

    await crash(third);
    await until("the slave is offline", async () => (await samples(first))['nerdpoll_cluster_node_online{node="branch-poller",role="slave"}'] === 0);
  });

  it("GET /api/health/active answers 200 on the node in charge only, so a load balancer finds it", async () => {
    const first = await fixedMaster();
    const second = await haMaster(first);
    const third = await slave(first, "branch-poller");
    const ask = async (each: Node) => {
      const active = await request(each.app.app).get("/api/health/active");
      const health = await request(each.app.app).get("/api/health");
      expect(health.status).toBe(200);
      expect(health.body.active).toBe(active.body.active);
      expect(active.body.ok).toBe(active.status === 200);
      return active.status;
    };
    expect([await ask(first), await ask(second), await ask(third)]).toEqual([200, 503, 503]);
    await crash(first);
    await until("the HA master took over", () => role(second) === "master");
    expect(await ask(second)).toBe(200);
  });
});

describe("a backup in a cluster", () => {
  const backup = async (each: Node) => {
    const lines: string[] = [];
    const code = await makeBackup({ dataDir: each.app.dataDir, secretKey: each.app.ctx.box.exportKey().toString("hex"), say: (line) => lines.push(line) });
    expect(code, lines.join("\n")).toBe(0);
    return lines;
  };
  const backups = (on: Node) => on.app.ctx.audit.page(0, 200).items.filter((entry) => entry.action === "backup.create").length;

  it("made beside the running master, by a process of its own, reaches the HA master's copy too", async () => {
    const first = await fixedMaster();
    const second = await haMaster(first);
    expect((await backup(first)).some((line) => line.includes("HA master"))).toBe(false);
    expect(backups(first)).toBe(1);
    await until("the entry is in the copy", () => backups(second) === 1);
    await inStep(first, second);
    // What came before and after it is there too.
    expect(second.app.ctx.audit.page(0, 200).items).toEqual(first.app.ctx.audit.page(0, 200).items);
  });

  it("made on the HA master says what it is, and writes nothing to the copy", async () => {
    const first = await fixedMaster();
    const second = await haMaster(first);
    expect((await backup(second)).at(-2)).toBe("This node is the HA master of a cluster, so the backup is of its copy of the master's database. The audit log, which is the master's, does not name it.");
    expect([backups(first), backups(second)]).toEqual([0, 0]);
  });
});

describe("a restored backup", () => {
  it("from before the masters changed places does not confuse who is in charge: the restored master is, and the others follow it", async () => {
    const first = await fixedMaster();
    const second = await haMaster(first);
    const third = await slave(first, "branch-poller");
    const other = idOf(first, "poller2");
    expect((await first.admin.post("/api/cluster/switchover").send({})).status).toBe(200);
    await until("the second leads", () => role(second) === "master");
    await inStep(second, first);
    second.admin = sessionOn(second);
    expect((await second.admin.post("/api/cluster/switchover").send({})).status).toBe(200);
    await until("the first leads again", () => role(first) === "master");
    await inStep(first, second);
    await crash(second);
    // The database as it was while the second was in charge, under the first's node.json.
    await crash(first);
    first.app.ctx.db.run("UPDATE cluster SET epoch = 1, active_node_id = ?", [other]);
    await restart(first);
    await restart(second);
    await inStep(first, second);
    expect([role(first), role(second)]).toEqual(["master", "standby"]);
    expect(first.app.ctx.cluster.nodes().filter((each) => each.active).map((each) => each.name)).toEqual(["poller1"]);
    await until("the slave follows", () => third.app.ctx.cluster.status().master?.name === "poller1" && first.app.ctx.cluster.nodes().find((each) => each.name === "branch-poller")!.state === "online");
  });
});

describe("rotate-key in a cluster", () => {
  it("on the master reaches the HA master, where people stay signed in, and signs out only who was given a new authenticator", async () => {
    const first = await fixedMaster();
    const { id } = first.app.ctx.users.byUsername("admin")!;
    const authenticator = (secret: string) => first.app.ctx.db.run("UPDATE users SET mfa_secret_enc = ? WHERE id = ?", [first.app.ctx.box.encrypt(secret, `users:${id}:mfa:active`), id]);
    authenticator("PLACEHOLDERONE");
    const second = await haMaster(first);
    second.admin = sessionOn(second);
    const rotate = async () => {
      // As rotate-key does: every stored secret again, under a new key.
      await crash(first);
      const next = new SecretBox(randomBytes(32));
      const { db, box } = first.app.ctx;
      rotateSecrets(db, box, next);
      rotateIdentity(first.app.dataDir, box, next)!.finish();
      box.adopt(next.exportKey());
    };
    await rotate();
    await restart(first);
    await until("the new key is there", () => second.app.ctx.box.sameKey(first.app.ctx.box));
    await inStep(first, second);
    expect((await second.admin.get("/api/auth/me")).status).toBe(200);
    expect((await second.admin.get("/api/networks")).status).toBe(200);
    // Signed out on the master, so here too, though both changes come in one copy.
    await rotate();
    authenticator("PLACEHOLDERTWO");
    await restart(first);
    await until("the next key is there", () => second.app.ctx.box.sameKey(first.app.ctx.box));
    await inStep(first, second);
    expect((await second.admin.get("/api/networks")).status).toBe(401);
  });

  const OLD = Buffer.alloc(32, 7).toString("hex");
  const run = (dataDir: string, keys: { secretKey?: string; newSecretKey?: string }) => {
    const lines: string[] = [];
    return { code: rotateKey({ dataDir, ...keys, say: (line) => lines.push(line) }), text: lines.join("\n") };
  };

  it("is refused on the HA master, which takes the master's key; on the master it says what the HA master needs", async () => {
    const first = await fixedMaster();
    const second = await haMaster(first);
    await slave(first, "branch-poller");
    expect([nodeRole(first.app.dataDir), nodeRole(second.app.dataDir), nodeRole(join(first.app.dataDir, "nowhere"))]).toEqual(["master", "standby", null]);
    writeFileSync(join(second.app.dataDir, "secret.key"), `${OLD}\n`, { mode: 0o600 });
    const identity = readFileSync(join(second.app.dataDir, NODE_FILE), "utf8");
    const refused = run(second.app.dataDir, {});
    expect(refused.code).toBe(1);
    expect(refused.text).toBe("This node is the HA master of a cluster, and its database is a copy under the master's key, so nothing was changed. Run rotate-key on the master: this node takes the new key over by itself.");
    expect(readFileSync(join(second.app.dataDir, NODE_FILE), "utf8")).toBe(identity);
    expect(existsSync(join(second.app.dataDir, "secret.key.new"))).toBe(false);

    await crash(first);
    writeFileSync(join(first.app.dataDir, "secret.key"), `${OLD}\n`, { mode: 0o600 });
    const byFile = run(first.app.dataDir, {});
    expect(byFile.code, byFile.text).toBe(0);
    expect(byFile.text).toContain("This cluster has an HA master. It takes the new key over by itself once both run.");
    const now = readFileSync(join(first.app.dataDir, "secret.key"), "utf8").trim();
    const next = Buffer.alloc(32, 3).toString("hex");
    const byVariable = run(first.app.dataDir, { secretKey: now, newSecretKey: next });
    expect(byVariable.code, byVariable.text).toBe(0);
    expect(byVariable.text).toContain("This cluster has an HA master. Run rotate-key there too, with the same new key, and put it in its NERDPOLL_SECRET_KEY.");
    // With the variable, the HA master cannot be handed a key: there it is rotated by hand.
    await crash(second);
    expect(run(second.app.dataDir, { secretKey: OLD, newSecretKey: next })).toMatchObject({ code: 0 });
  });
});
