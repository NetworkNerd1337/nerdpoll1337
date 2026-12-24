// Scans shared among the nodes of a cluster (#163): the master hands out
// addresses, a slave reads them, and the master stores what they find. Every
// node is a real NerdPoll; each sees its own synthetic devices.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NodeLostError, WorkBoard } from "../src/cluster/work.js";
import type { Job } from "../src/discovery/poller.js";
import { tableResolver } from "../src/discovery/resolve.js";
import type { SnmpClientFactory } from "../src/discovery/snmp.js";
import type { SshRunner } from "../src/discovery/ssh.js";
import { closeNodes, FAST, master, node, restart, slave, status, until, type Node } from "./clusterNodes.js";
import { fakeSnmpFactory, syntheticDevice, type FakeAgent } from "./helpers.js";

afterEach(closeNodes);

const COMMUNITY = "placeholder-community";
const router = (name: string, ip: string): FakeAgent =>
  syntheticDevice({ sysName: name, sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, Version 15.1", community: COMMUNITY, interfaces: [{ ifIndex: 1, name: "Gi0/1", ip, mask: "255.255.255.0" }] });

/** Devices r<n>.example.com at 192.0.2.<n>. */
const agents = (...hosts: number[]) => Object.fromEntries(hosts.map((n) => [`192.0.2.${n}`, router(`r${n}.example.com`, `192.0.2.${n}`)]));

async function network(on: Node, pollNodes: string[], fields: Record<string, unknown> = {}): Promise<number> {
  const credential = await on.admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
  const made = await on.admin.post("/api/networks").send({ name: "Branch", targets: "192.0.2.0/29", snmpCredentialIds: [credential.body.credential.id], pollNodes, ...fields });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  expect(made.body.network.pollNodes).toEqual(pollNodes);
  return made.body.network.id as number;
}

const start = async (on: Node, id: number): Promise<number> => (await on.admin.post(`/api/networks/${id}/scan`)).body.run.id as number;
const log = (on: Node, run: number) => on.app.ctx.db.all<{ text: string }>("SELECT text FROM scan_log_lines WHERE run_id = ? ORDER BY n", [run]).map((row) => row.text).join("\n");
const devices = (on: Node) => on.app.ctx.devices.page({ page: 1, pageSize: 100 }).items.map(({ sysName, polledNode, status: state }) => ({ sysName, polledNode, state })).sort((a, b) => a.sysName.localeCompare(b.sysName));
const idOf = async (on: Node, name: string) => (await status(on)).nodes.find((each) => each.name === name)!.id;

async function scan(on: Node, id: number): Promise<{ run: number; status: string; log: string }> {
  const run = await start(on, id);
  await on.app.ctx.discovery.idle();
  return { run, status: on.app.ctx.scans.byId(run)!.status, log: log(on, run) };
}

/** An SNMP factory that holds every call until it is let go, and says which hosts were asked. */
function held(inner: SnmpClientFactory): { factory: SnmpClientFactory; asked: string[]; release: () => void } {
  const asked: string[] = [];
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  return {
    asked,
    release: () => release(),
    factory: (host, credential, options) => {
      asked.push(host);
      const client = inner(host, credential, options);
      return { ...client, get: async (oids) => (await gate, client.get(oids)), walk: async (oid, max) => (await gate, client.walk(oid, max)), close: () => client.close() };
    },
  };
}

/** A link to a port here that can go silent, as a cut line does: what is open stays open and carries nothing, ever again. */
async function link(port: number): Promise<{ port: number; cut: () => void; close: () => void }> {
  const pairs: Socket[] = [];
  const server = createServer((near) => {
    const far = connect(port, "127.0.0.1");
    for (const [from, to] of [[near, far], [far, near]] as const) {
      from.on("error", () => {});
      from.on("data", (chunk) => void to.write(chunk));
      from.on("close", () => to.destroy());
    }
    pairs.push(near, far);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    cut: () => pairs.splice(0).forEach((socket) => socket.removeAllListeners("data").removeAllListeners("close").resume()),
    close: () => void server.close(),
  };
}

describe("a network a slave polls", () => {
  it("hints at the other nodes when a scan finds nothing, and only then", async () => {
    const on = await master({ snmpFactory: fakeSnmpFactory(agents(1)) });
    const id = await network(on, ["master"], { targets: "192.0.2.4/30" });
    expect((await scan(on, id)).log).not.toContain("Polled by");
    const branch = await slave(on, "branch-poller", { snmpFactory: fakeSnmpFactory(agents(5)) });
    await until("the slave is online", async () => (await status(on)).nodes.every((each) => each.state === "online"));
    expect((await scan(on, id)).log).toContain("Nothing answered poller1. If branch-poller reaches these addresses, choose it under Polled by on the network's form.\nDone: 0 devices answered");
    const edited = await on.admin.put(`/api/networks/${id}`).send({ name: "Branch", targets: "192.0.2.4/30", snmpCredentialIds: [1], pollNodes: [await idOf(on, "branch-poller")] });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect((await scan(on, id)).log).not.toContain("Polled by");
    expect(branch.app.ctx.cluster.role).toBe("slave");
  });

  it("is read as soon as the slave reaches the master again after a link died in silence, not when the old calls run out", async () => {
    const clusterTimings = { ...FAST, callMs: 300 };
    const on = await master({ clusterTimings });
    const line = await link(on.app.ctx.cluster.status().listener!.port);
    try {
      const cluster = await on.admin.put("/api/cluster").send({ clusterName: "Example cluster", address: `127.0.0.1:${line.port}` });
      expect(cluster.status, JSON.stringify(cluster.body)).toBe(200);
      const branch = await slave(on, "branch-poller", { clusterTimings, snmpFactory: fakeSnmpFactory(agents(1)) });
      const id = await network(on, [await idOf(on, "branch-poller")]);
      await until("the slave asks for work", () => branch.app.ctx.cluster.status().master?.reachable);
      expect((await scan(on, id)).status).toBe("completed");
      line.cut();
      await until("the slave noticed", () => !branch.app.ctx.cluster.status().master!.reachable);
      await until("and reaches the master again", () => branch.app.ctx.cluster.status().master!.reachable);
      const started = Date.now();
      const again = await scan(on, id);
      expect(again.log).toContain("r1.example.com");
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      line.close();
    }
  });

  it("is read by the slave and stored by the master, with nothing left on the slave", async () => {
    const asked: string[] = [];
    const first = await master({ snmpFactory: fakeSnmpFactory({}, asked) });
    const second = await slave(first, "branch-east", { snmpFactory: fakeSnmpFactory(agents(1, 3)) });
    const id = await network(first, [await idOf(first, "branch-east")]);
    const done = await scan(first, id);
    expect(done.status, done.log).toBe("completed");
    expect(done.log).toContain("branch-east polls this network.");
    expect(done.log).toMatch(/192\.0\.2\.1: r1\.example\.com.*, by branch-east,/);
    // The master asked no device itself.
    expect(asked).toEqual([]);
    expect(devices(first)).toEqual([
      { sysName: "r1.example.com", polledNode: "branch-east", state: "up" },
      { sysName: "r3.example.com", polledNode: "branch-east", state: "up" },
    ]);
    expect(devices(second)).toEqual([]);
    expect(second.app.ctx.credentials.list()).toEqual([]);
    for (const name of readdirSync(second.app.dataDir)) {
      const path = join(second.app.dataDir, name);
      if (statSync(path).isFile()) expect(readFileSync(path).includes(COMMUNITY), name).toBe(false);
    }
    const shown = (await status(first)).nodes;
    expect(shown.find((each) => each.name === "branch-east")!.networks).toEqual([{ id, name: "Branch", only: true }]);
    expect(shown.find((each) => each.name === "poller1")!.networks).toEqual([]);
  });

  it("looks names up in the slave's DNS, and backs configurations up from there", async () => {
    const first = await master();
    const ssh: SshRunner = {
      run: async (_host, _port, _credential, commands) => ({
        hostKey: "SHA256:placeholder",
        outputs: Object.fromEntries(commands.map((command) => [command, command.includes("running-config") ? "version 15.1\nhostname r1\ninterface Gi0/1\n no shutdown\nend\n" : ""])),
      }),
    };
    await slave(first, "branch-east", { snmpFactory: fakeSnmpFactory(agents(1)), resolver: tableResolver({ "r1.branch.example.com": ["192.0.2.1"] }), sshRunner: ssh });
    const login = await first.admin.post("/api/credentials").send({ kind: "ssh", name: "Login", username: "reader", secrets: { secret: "placeholder-password" } });
    const id = await network(first, [await idOf(first, "branch-east")], { targets: "r1.branch.example.com", sshCredentialIds: [login.body.credential.id], configBackups: true });
    const done = await scan(first, id);
    expect(done.status, done.log).toBe("completed");
    expect(devices(first).map((each) => each.sysName)).toEqual(["r1.example.com"]);
    expect(done.log).toContain("configuration backed up as backup");
  });

  it("says so when an address answers the slave with an error, and goes on", async () => {
    const first = await master();
    const working = fakeSnmpFactory(agents(3));
    await slave(first, "branch-east", {
      snmpFactory: (host, credential, options) => {
        if (host === "192.0.2.1") throw new Error("placeholder failure");
        return working(host, credential, options);
      },
    });
    const done = await scan(first, await network(first, [await idOf(first, "branch-east")]));
    expect(done.status, done.log).toBe("completed");
    expect(done.log).toContain("192.0.2.1: Error: placeholder failure");
    expect(devices(first).map((each) => each.sysName)).toEqual(["r3.example.com"]);
  });
});

describe("a network several nodes poll", () => {
  it("shares the addresses, each read once", async () => {
    const all = agents(1, 2, 3, 4, 5, 6);
    const here = held(fakeSnmpFactory(all));
    const there = held(fakeSnmpFactory(all));
    const first = await master({ snmpFactory: here.factory });
    await slave(first, "branch-east", { snmpFactory: there.factory });
    const id = await network(first, ["all"], { concurrency: 3 });
    const run = await start(first, id);
    await until("both nodes are at work", () => here.asked.length === 3 && there.asked.length === 3);
    const busy = (await status(first)).nodes;
    expect(busy.map((each) => each.jobs)).toEqual([3, 3]);
    here.release();
    there.release();
    await first.app.ctx.discovery.idle();
    expect(first.app.ctx.scans.byId(run)!.status, log(first, run)).toBe("completed");
    expect(new Set([...here.asked, ...there.asked]).size).toBe(6);
    const nodes = devices(first).map((each) => each.polledNode);
    expect(nodes).toHaveLength(6);
    expect(new Set(nodes)).toEqual(new Set(["poller1", "branch-east"]));
  });

  it("gives a lost node's addresses to the others", async () => {
    const all = agents(1, 2, 3, 4);
    const there = held(fakeSnmpFactory(all));
    const first = await master({ snmpFactory: fakeSnmpFactory(all) });
    const second = await slave(first, "branch-east", { snmpFactory: there.factory });
    const run = await start(first, await network(first, ["all"], { concurrency: 2 }));
    await until("the slave has work", () => there.asked.length > 0);
    // Gone without a word, as when its power goes.
    await second.app.ctx.cluster.stop();
    await first.app.ctx.discovery.idle();
    const text = log(first, run);
    expect(first.app.ctx.scans.byId(run)!.status, text).toBe("completed");
    expect(text).toContain("branch-east went offline. Its addresses go to the other nodes.");
    expect(devices(first).map((each) => [each.sysName, each.polledNode])).toEqual([1, 2, 3, 4].map((n) => [`r${n}.example.com`, "poller1"]));
    there.release();
  });

  it("asks the other nodes before it calls a device it knows unreachable", async () => {
    const seen = agents(1);
    const first = await master({ snmpFactory: (host, credential, options) => fakeSnmpFactory(seen)(host, credential, options) });
    await slave(first, "branch-east", { snmpFactory: fakeSnmpFactory(agents(1)) });
    const id = await network(first, ["all"], { targets: "192.0.2.1", concurrency: 1 });
    await scan(first, id);
    // The master cannot reach it any more; the slave can.
    delete seen["192.0.2.1"];
    const again = await scan(first, id);
    expect(devices(first), again.log).toEqual([{ sysName: "r1.example.com", polledNode: "branch-east", state: "up" }]);
  });
});

describe("when no node can poll", () => {
  it("the scan waits, then fails, and marks nothing unreachable", async () => {
    const first = await master({ nodeWaitMs: 200 });
    const second = await slave(first, "branch-east", { snmpFactory: fakeSnmpFactory(agents(1)) });
    const id = await network(first, [await idOf(first, "branch-east")]);
    expect((await scan(first, id)).status).toBe("completed");
    await second.app.ctx.cluster.stop();
    await until("it is offline", async () => (await status(first)).nodes.some((each) => each.state === "offline"));
    const failed = await scan(first, id);
    expect(failed.status).toBe("failed");
    expect(failed.log).toContain("Waiting for branch-east to come online.");
    expect(failed.log).toContain("None of the nodes that poll this network is online (branch-east).");
    expect(devices(first)).toEqual([{ sysName: "r1.example.com", polledNode: "branch-east", state: "up" }]);
  });

  it("the scan goes on when the node comes back in time", async () => {
    const first = await master({ nodeWaitMs: 10_000 });
    const second = await slave(first, "branch-east", { snmpFactory: fakeSnmpFactory(agents(1)) });
    const id = await network(first, [await idOf(first, "branch-east")]);
    await second.app.ctx.cluster.stop();
    await until("it is offline", async () => (await status(first)).nodes.some((each) => each.state === "offline"));
    const run = await start(first, id);
    await until("it waits", () => log(first, run).includes("Waiting for"));
    await restart(second);
    await first.app.ctx.discovery.idle();
    expect(first.app.ctx.scans.byId(run)!.status, log(first, run)).toBe("completed");
    expect(devices(first).map((each) => each.sysName)).toEqual(["r1.example.com"]);
  });

  it("a scan that waits for a node is cancelled at once", async () => {
    const first = await master({ nodeWaitMs: 60_000 });
    const second = await slave(first, "branch-east");
    const id = await network(first, [await idOf(first, "branch-east")]);
    await second.app.ctx.cluster.stop();
    await until("it is offline", async () => (await status(first)).nodes.some((each) => each.state === "offline"));
    const run = await start(first, id);
    await until("it waits", () => log(first, run).includes("Waiting for"));
    expect(first.app.ctx.discovery.cancel(run)).toBe(true);
    await until("it stops", () => first.app.ctx.scans.byId(run)!.status === "cancelled", 2_000);
  });

  it("a slave of another version gets no work", async () => {
    const first = await master({ nodeWaitMs: 100 });
    const second = await slave(first, "branch-east", { snmpFactory: fakeSnmpFactory(agents(1)) });
    const id = await network(first, [await idOf(first, "branch-east")]);
    second.app.ctx.config.version = "0.0.1-other";
    await until("the master sees it", async () => (await status(first)).nodes.some((each) => each.state === "version"));
    expect((await scan(first, id)).status).toBe("failed");
    expect(devices(first)).toEqual([]);
  });

  it("a removed node leaves the networks it alone polled without one, and they say so", async () => {
    const first = await master();
    await slave(first, "branch-east");
    const east = await idOf(first, "branch-east");
    const alone = await network(first, [east]);
    const shared = await first.admin.post("/api/networks").send({ name: "Shared", targets: "192.0.2.8/29", snmpCredentialIds: [1], pollNodes: ["master", east] });
    expect((await first.admin.delete(`/api/cluster/nodes/${east}`)).status).toBe(200);
    expect((await first.admin.get(`/api/networks/${alone}`)).body.network.pollNodes).toEqual([]);
    expect((await first.admin.get(`/api/networks/${shared.body.network.id}`)).body.network.pollNodes).toEqual(["master"]);
    const failed = await scan(first, alone);
    expect(failed.status).toBe("failed");
    expect(failed.log).toContain("No node polls this network: the one that did was removed.");
    // Saved again without a choice of nodes, it stays as it is: a script does not hide the warning.
    const { network: before } = (await first.admin.get(`/api/networks/${alone}`)).body;
    const saved = await first.admin.put(`/api/networks/${alone}`).send({ name: before.name, targets: before.targets, snmpCredentialIds: before.snmpCredentialIds });
    expect(saved.body.network.pollNodes).toEqual([]);
  });
});

describe("stopping", () => {
  it("a network deleted while its scan runs ends the scan, and nothing else", async () => {
    const unhandled: unknown[] = [];
    const note = (error: unknown) => unhandled.push(error);
    process.on("unhandledRejection", note);
    try {
      const slow = held(fakeSnmpFactory(agents(1, 2)));
      const first = await master({ snmpFactory: slow.factory });
      const id = await network(first, ["master"], { targets: "192.0.2.1\n192.0.2.2" });
      await start(first, id);
      await until("both are asked", () => slow.asked.length >= 2);
      expect((await first.admin.delete(`/api/networks/${id}`)).status).toBeLessThan(300);
      // Past the time between two writes of the log, so the answers write to a scan that is gone.
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      slow.release();
      await first.app.ctx.discovery.idle();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(unhandled).toEqual([]);
      expect(devices(first)).toEqual([]);
    } finally {
      process.off("unhandledRejection", note);
    }
  });

  it("a cancelled scan takes its jobs back from the slave", async () => {
    const there = held(fakeSnmpFactory(agents(1, 2)));
    const first = await master();
    const second = await slave(first, "branch-east", { snmpFactory: there.factory });
    const run = await start(first, await network(first, [await idOf(first, "branch-east")]));
    await until("the slave has work", async () => (await status(second)).jobs > 0);
    first.app.ctx.discovery.cancel(run);
    await first.app.ctx.discovery.idle();
    expect(first.app.ctx.scans.byId(run)!.status).toBe("cancelled");
    await until("the slave dropped it", async () => (await status(second)).jobs === 0);
    expect(devices(first)).toEqual([]);
    there.release();
  });

  it("a scan goes on with its slave after the master restarts", async () => {
    const there = held(fakeSnmpFactory(agents(1, 2)));
    const first = await master();
    const second = await slave(first, "branch-east", { snmpFactory: there.factory });
    const run = await start(first, await network(first, [await idOf(first, "branch-east")]));
    await until("the slave has work", async () => (await status(second)).jobs > 0);
    // The same port, so the slave finds it again.
    first.app.ctx.config.clusterPort = (await status(first)).listener!.port;
    await restart(first);
    there.release();
    await first.app.ctx.discovery.idle();
    expect(first.app.ctx.scans.byId(run)!.status, log(first, run)).toBe("completed");
    expect(devices(first).map((each) => each.sysName)).toEqual(["r1.example.com", "r2.example.com"]);
  });
});

describe("the choice of nodes", () => {
  it("takes nodes of the cluster, and the master when nothing is said", async () => {
    const first = await master();
    await slave(first, "branch-east");
    const id = await network(first, ["master"]);
    const { network: made } = (await first.admin.get(`/api/networks/${id}`)).body;
    const put = (pollNodes: unknown) => first.admin.put(`/api/networks/${id}`).send({ name: made.name, targets: made.targets, snmpCredentialIds: made.snmpCredentialIds, pollNodes });
    for (const bad of [[], ["no-such-node"], ["all", "master"], "master"]) expect((await put(bad)).status, JSON.stringify(bad)).toBe(400);
    const east = await idOf(first, "branch-east");
    expect((await put([east, "master", east])).body.network.pollNodes).toEqual([east, "master"]);
    const quiet = await first.admin.post("/api/networks").send({ name: "Quiet", targets: "192.0.2.8/29", snmpCredentialIds: made.snmpCredentialIds });
    expect(quiet.body.network.pollNodes).toEqual(["master"]);
  });

  it("a renamed node keeps its networks, and its devices show the new name", async () => {
    const first = await master();
    await slave(first, "branch-east", { snmpFactory: fakeSnmpFactory(agents(1)) });
    const east = await idOf(first, "branch-east");
    await scan(first, await network(first, [east]));
    await first.admin.patch(`/api/cluster/nodes/${east}`).send({ name: "east" });
    expect(devices(first)[0]!.polledNode).toBe("east");
    expect((await status(first)).nodes.find((each) => each.id === east)!.networks).toHaveLength(1);
  });

  it("is ignored by a NerdPoll on its own, which names no node", async () => {
    const alone = await node({ snmpFactory: fakeSnmpFactory(agents(1)) });
    const done = await scan(alone, await network(alone, ["master"]));
    expect(done.log).not.toContain("polls this network");
    expect(devices(alone)).toEqual([{ sysName: "r1.example.com", polledNode: "", state: "up" }]);
  });
});

describe("the work board", () => {
  const job: Job = { kind: "resolve", name: "r1.example.com" };
  const on = { id: "a", name: "branch-east" };
  const never = new AbortController().signal;

  it("hands a job out again when the slave never got it, and drops one nobody waits for", async () => {
    const board = new WorkBoard();
    const stop = { stopped: false };
    const answer = board.give(on, job, stop);
    const [given] = (await board.ask("a", [], never)).jobs;
    expect((await board.ask("a", [given!.id], never, 20)).jobs).toEqual([]);
    expect((await board.ask("a", [], never)).jobs).toEqual([given]);
    expect((await board.ask("a", [given!.id, "old"], never)).drop).toEqual(["old"]);
    board.answers("a", [{ id: given!.id, answer: { addresses: ["192.0.2.1"] } }]);
    // The same answer twice, and one from another node, change nothing.
    board.answers("a", [{ id: given!.id, error: "late" }]);
    board.answers("b", [{ id: given!.id, error: "not yours" }]);
    expect(await answer).toEqual({ addresses: ["192.0.2.1"] });
    expect(board.load("a")).toBe(0);
  });

  it("wakes a waiting slave for a job, and gives lost and stopped jobs back", async () => {
    const board = new WorkBoard();
    const waiting = board.ask("a", [], never);
    const lost = board.give(on, job, { stopped: false });
    expect((await waiting).jobs).toHaveLength(1);
    board.lose("a");
    await expect(lost).rejects.toBeInstanceOf(NodeLostError);
    const stop = { stopped: false };
    const stopped = board.give(on, job, stop);
    stop.stopped = true;
    board.sweep();
    await expect(stopped).rejects.toBeInstanceOf(NodeLostError);
    expect(board.busy()).toEqual([]);
  });

  it("gives the work to the newest call when a slave asks twice", async () => {
    const board = new WorkBoard();
    const older = board.ask("a", [], never);
    const newer = board.ask("a", [], never);
    board.give(on, job, { stopped: false }).catch(() => undefined);
    expect((await older).jobs).toEqual([]);
    expect((await newer).jobs).toHaveLength(1);
  });
});
