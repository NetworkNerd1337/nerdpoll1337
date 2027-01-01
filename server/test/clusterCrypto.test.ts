// Crypto scans and credential tests from the nodes of a cluster (#164). Every
// node is a real NerdPoll; each opens the crypto lab's servers through a probe
// that notes what it opened, and when.
import { afterEach, describe, expect, it } from "vitest";
import type { CryptoProbe } from "../src/crypto/probe.js";
import { CryptoReader, cryptoFound, type CryptoJob } from "../src/crypto/reader.js";
import { tableResolver } from "../src/discovery/resolve.js";
import { closeNodes, master, node, slave, status, until, type Node } from "./clusterNodes.js";
import { startCryptoLab, type CryptoLab } from "./cryptoLab.js";
import { fakeSnmpFactory, syntheticDevice } from "./helpers.js";

let lab: CryptoLab | undefined;
afterEach(async () => {
  await closeNodes();
  await lab?.close();
  lab = undefined;
});

const COMMUNITY = "placeholder-community";
const AGENTS = {
  "192.0.2.1": syntheticDevice({ community: COMMUNITY, sysName: "core1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, Version 15.1", interfaces: [{ ifIndex: 1, name: "Vlan10", ip: "192.0.2.1" }] }),
};

type Seen = { address: string; at: number };
/** The lab's probe, noting each new TCP connection the scan opens. `reach` false: every port is silent, as from a node with no route. */
function watched(reach = true): { probe: CryptoProbe; seen: Seen[] } {
  const seen: Seen[] = [];
  const { probe } = lab!;
  return {
    seen,
    probe: {
      ...probe,
      tcp: (address, port, timeoutMs) => {
        seen.push({ address, at: Date.now() });
        return reach ? probe.tcp(address, port, timeoutMs) : Promise.resolve("silent" as const);
      },
    },
  };
}

async function network(on: Node, pollNodes: string[], fields: Record<string, unknown> = {}, perSecond = 500): Promise<number> {
  expect((await on.admin.put("/api/settings").send({ cryptoConnectionsPerSecond: perSecond, cryptoMaxInFlight: 32, cryptoPerHost: 4, cryptoTimeoutMs: 2000 })).status).toBe(200);
  const credential = await on.admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
  const made = await on.admin.post("/api/networks").send({ name: "Branch", targets: "192.0.2.1", snmpCredentialIds: [credential.body.credential.id], pollNodes, cryptoAllowed: true, ...fields });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.network.id as number;
}
const idOf = async (on: Node, name: string) => (await status(on)).nodes.find((each) => each.name === name)!.id;
async function start(on: Node, id: number): Promise<number> {
  const res = await on.admin.post(`/api/networks/${id}/crypto-scan`).send({ scope: "all" });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  return res.body.scan.id as number;
}
const read = async (on: Node, scanId: number) => (await on.admin.get(`/api/crypto/scans/${scanId}`)).body as { scan: { status: string; error: string; connections: number; hostsDone: number }; log: string };
async function finished(on: Node, scanId: number) {
  await on.app.ctx.cryptoScans.idle();
  return read(on, scanId);
}
const endpoints = (on: Node) => on.app.ctx.db.all<{ address: string; port: number; tls: number }>("SELECT address, port, tls FROM crypto_endpoints ORDER BY address, port");

describe("a crypto scan from a slave", () => {
  it("finds what the same scan from the master finds, and stores it on the master", async () => {
    lab = await startCryptoLab();
    const alone = await node({ cryptoProbe: lab.probe });
    const own = await finished(alone, await start(alone, await network(alone, ["master"])));
    expect(own.scan.status, own.log).toBe("completed");
    expect(endpoints(alone).length).toBeGreaterThan(1);

    const here = watched();
    const there = watched();
    const first = await master({ cryptoProbe: here.probe });
    const second = await slave(first, "branch-east", { cryptoProbe: there.probe });
    const id = await network(first, [await idOf(first, "branch-east")]);
    const plan = (await first.admin.get(`/api/networks/${id}/crypto-plan`)).body;
    expect(plan.nodes).toEqual(["branch-east"]);
    const done = await finished(first, await start(first, id));
    expect(done.scan.status, done.log).toBe("completed");
    expect(endpoints(first)).toEqual(endpoints(alone));
    expect(done.scan.connections).toBe(own.scan.connections);
    // The certificates came over whole.
    const prints = (on: Node) => on.app.ctx.db.all("SELECT fingerprint, subject_cn FROM crypto_certificates ORDER BY fingerprint");
    expect(prints(first)).toEqual(prints(alone));
    expect(prints(first).length).toBeGreaterThan(0);
    expect(here.seen).toEqual([]);
    expect(done.log).toContain("branch-east reads this network.");
    expect(done.log).toContain("Read by branch-east.");
    expect(own.log).not.toContain("Read by");
    // Nothing stays on the slave.
    expect(endpoints(second)).toEqual([]);
  });

  it("shares the addresses, and the rate stays the network's total", async () => {
    lab = await startCryptoLab();
    const here = watched(false);
    const there = watched(false);
    const first = await master({ cryptoProbe: here.probe });
    await slave(first, "branch-east", { cryptoProbe: there.probe });
    const id = await network(first, ["all"], { targets: "192.0.2.0/29", cryptoPortTier: "default" }, 200);
    const done = await finished(first, await start(first, id));
    expect(done.scan.status, done.log).toBe("completed");
    const hosts = (seen: Seen[]) => new Set(seen.map((each) => each.address));
    expect(hosts(here.seen).size).toBeGreaterThan(0);
    expect(hosts(there.seen).size).toBeGreaterThan(0);
    // Each address is read by one node.
    expect(hosts(here.seen).size + hosts(there.seen).size).toBe(6);
    // Any second of the scan has at most the total, not that much from each node.
    const times = [...here.seen, ...there.seen].map((each) => each.at).sort((a, b) => a - b);
    let most = 0;
    for (let from = 0, to = 0; to < times.length; to += 1) {
      while (times[to]! - times[from]! >= 1000) from += 1;
      most = Math.max(most, to - from + 1);
    }
    expect(times.length).toBeGreaterThan(300);
    // A few more for timers that fire late and catch up.
    expect(most).toBeLessThanOrEqual(230);
  });

  it("asks the node that last read a device, as it reaches it", async () => {
    lab = await startCryptoLab();
    const here = watched(false);
    const there = watched();
    const first = await master({ cryptoProbe: here.probe });
    await slave(first, "branch-east", { cryptoProbe: there.probe, snmpFactory: fakeSnmpFactory(AGENTS) });
    const id = await network(first, [await idOf(first, "branch-east")]);
    first.app.ctx.discovery.request(id, "manual", "admin");
    await first.app.ctx.discovery.idle();
    first.app.ctx.db.run("UPDATE networks SET poll_nodes = ? WHERE id = ?", ['["all"]', id]);
    const done = await finished(first, await start(first, id));
    expect(done.scan.status, done.log).toBe("completed");
    expect(here.seen).toEqual([]);
    expect(endpoints(first).length).toBeGreaterThan(1);
  });

  it("goes to another node when its node is lost, and waits when there is none", async () => {
    lab = await startCryptoLab();
    const here = watched();
    const there = watched();
    // The slave never gets an answer from the network, so its jobs are still out when it is lost.
    there.probe.tcp = () => new Promise(() => undefined);
    const first = await master({ cryptoProbe: here.probe, nodeWaitMs: 300 });
    const second = await slave(first, "branch-east", { cryptoProbe: there.probe });
    const east = await idOf(first, "branch-east");
    const id = await network(first, [east]);
    const scanId = await start(first, id);
    await until("the slave works", async () => (await status(first)).nodes.some((each) => each.name === "branch-east" && each.jobs > 0));
    // The master polls the network too from here on.
    first.app.ctx.db.run("UPDATE networks SET poll_nodes = ? WHERE id = ?", [JSON.stringify([east, "master"]), id]);
    await second.app.ctx.cluster.stop();
    const done = await finished(first, scanId);
    expect(done.scan.status, done.log).toBe("completed");
    expect(done.log).toContain("branch-east went offline. Its addresses go to the other nodes.");
    expect(done.log).toContain("Read by poller1.");
    const kept = endpoints(first);
    expect(kept.length).toBeGreaterThan(1);

    first.app.ctx.db.run("UPDATE networks SET poll_nodes = ? WHERE id = ?", [JSON.stringify([east]), id]);
    const failed = await finished(first, await start(first, id));
    expect(failed.scan).toMatchObject({ status: "failed", error: "None of the nodes that poll this network is online (branch-east). What was found before is kept." });
    expect(endpoints(first)).toEqual(kept);
  });

  it("a cancel reaches the slave, and a scan that waits for a node", async () => {
    lab = await startCryptoLab();
    const there = watched();
    there.probe.tcp = () => new Promise(() => undefined);
    const first = await master({ cryptoProbe: lab.probe });
    const second = await slave(first, "branch-east", { cryptoProbe: there.probe });
    const id = await network(first, [await idOf(first, "branch-east")]);
    const scanId = await start(first, id);
    await until("the slave works", async () => (await status(second)).jobs > 0);
    first.app.ctx.cryptoScans.cancel(scanId);
    await until("it stops", async () => (await read(first, scanId)).scan.status === "cancelled", 2_000);
    await until("the slave drops its jobs", async () => (await status(second)).jobs === 0);

    await second.app.ctx.cluster.stop();
    await until("it is offline", async () => (await status(first)).nodes.some((each) => each.state === "offline"));
    const waits = await start(first, id);
    await until("it waits", async () => (await read(first, waits)).log.includes("Waiting for branch-east"));
    first.app.ctx.cryptoScans.cancel(waits);
    await until("it stops", async () => (await read(first, waits)).scan.status === "cancelled", 2_000);
  });

  it("looks names up from the slave, and says when no node polls the network", async () => {
    lab = await startCryptoLab();
    const first = await master({ cryptoProbe: watched(false).probe });
    await slave(first, "branch-east", { cryptoProbe: lab.probe, resolver: tableResolver({ "core1.example.com": ["192.0.2.1"] }) });
    const east = await idOf(first, "branch-east");
    const id = await network(first, [east], { targets: "core1.example.com" });
    const done = await finished(first, await start(first, id));
    expect(done.scan.status, done.log).toBe("completed");
    expect(endpoints(first).some((each) => each.address === "192.0.2.1" && each.tls === 1)).toBe(true);

    expect((await first.admin.delete(`/api/cluster/nodes/${east}`)).status).toBeLessThan(300);
    expect((await first.admin.get(`/api/networks/${id}/crypto-plan`)).body.error).toContain("No node polls this network");
    const refused = await first.admin.post(`/api/networks/${id}/crypto-scan`).send({ scope: "all" });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain("No node polls this network");
  });
});

describe("a node's crypto reader", () => {
  it("answers in plain JSON, and holds every job of a scan to its share of the rate", async () => {
    lab = await startCryptoLab();
    const { probe, seen } = watched();
    const reader = new CryptoReader(probe);
    const job = (port: number, perSecond: number): CryptoJob => ({ kind: "crypto", scanId: 7, address: "192.0.2.1", entry: { transport: "tcp", port, service: "HTTPS" }, timeoutMs: 2000, perSecond });
    const stop = { stopped: false };
    const answer = await reader.run(job(443, 500), stop);
    expect(JSON.parse(JSON.stringify(answer))).toEqual(answer);
    const found = cryptoFound(JSON.parse(JSON.stringify(answer)));
    expect(found).toMatchObject({ kind: "tcp", tls: { tls: true } });
    expect(found?.kind === "tcp" && found.tls!.chain.every((der) => Buffer.isBuffer(der) && der.length > 100)).toBe(true);
    seen.length = 0;
    // Three closed ports at once, 20 a second: 50 ms apart, so the third opens 100 ms after the start or later.
    // Measured from before the start: a busy machine can record the first connection late.
    const started = Date.now();
    await Promise.all([9, 10, 11].map((port) => reader.run(job(port, 20), stop)));
    expect(seen[2]!.at - started).toBeGreaterThanOrEqual(100);
    // A scan that stopped opens nothing.
    seen.length = 0;
    expect(await reader.run(job(443, 500), { stopped: true })).toEqual({ connections: 0, datagrams: 0, found: null });
    expect(seen).toEqual([]);
  });
});

describe("Test on a credential", () => {
  it("runs from the node that is chosen", async () => {
    const first = await master();
    const second = await slave(first, "branch-east", { snmpFactory: fakeSnmpFactory(AGENTS) });
    const made = await first.admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
    const test = (body: object) => first.admin.post(`/api/credentials/${made.body.credential.id}/test`).send({ host: "192.0.2.1", ...body });
    const east = await idOf(first, "branch-east");
    // The master has no route to the device; the slave has.
    expect((await test({})).body.ok).toBe(false);
    expect((await test({ node: "master" })).body.ok).toBe(false);
    expect((await test({ node: east })).body).toMatchObject({ ok: true, message: "SNMP answered: core1.example.com." });
    const audit = first.app.ctx.db.get<{ detail: string }>("SELECT detail FROM audit_log WHERE action = 'credential.test' ORDER BY id DESC");
    expect(audit!.detail).toBe("host 192.0.2.1, from branch-east");

    expect((await test({ node: "nobody" })).status).toBe(400);
    await second.app.ctx.cluster.stop();
    await until("it is offline", async () => (await status(first)).nodes.some((each) => each.state === "offline"));
    const offline = await test({ node: east });
    expect(offline.status).toBe(400);
    expect(offline.body.error).toContain("not online");
  });
});
