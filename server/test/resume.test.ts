import { afterEach, describe, expect, it } from "vitest";
import type { SnmpClientFactory } from "../src/discovery/snmp.js";
import { redirectCryptoProbe, type CryptoProbe } from "../src/crypto/probe.js";
import { LowWater, stateFromJson, stateToJson } from "../src/scans/resume.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type FakeAgent, type TestApp } from "./helpers.js";

/** Scans resume after NerdPoll restarts (#110). */

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const device = (name: string, ip: string) =>
  syntheticDevice({ sysName: name, sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, Version 17.6.5", interfaces: [{ ifIndex: 1, name: "Vlan1", ip }] });

/** SNMP that takes 100 ms an address, so a scan of 40 runs long enough to stop partway. `asked` lists each address asked. */
function slowSnmp(agents: Record<string, FakeAgent>, asked: string[]): SnmpClientFactory {
  const inner = fakeSnmpFactory(agents);
  return (host, credential, options) => {
    asked.push(host);
    const client = inner(host, credential, options);
    return {
      get: async (oids) => (await sleep(100), client.get(oids)),
      walk: (oid, maxRows) => client.walk(oid, maxRows),
      close: () => client.close(),
    };
  };
}

async function until(check: () => boolean, what: string) {
  for (let tries = 0; tries < 500; tries++) {
    if (check()) return;
    await sleep(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const host = (n: number) => `192.0.2.${n}`;

describe("the low-water mark", () => {
  it("counts only what is done without a gap, whatever order items finish in", () => {
    const water = new LowWater(3);
    water.finish(4);
    water.finish(6);
    expect(water.done).toBe(3);
    water.finish(3);
    expect(water.done).toBe(5);
    water.finish(5);
    expect(water.done).toBe(7);
    water.finish(1);
    expect(water.done).toBe(7);
  });
});

describe("the network's state as a scan began", () => {
  it("comes back after a restart with its hardware and configuration backups, so their changes are still seen", () => {
    const state = {
      devices: new Map(),
      interfaces: new Map(),
      links: new Map(),
      peers: new Map(),
      components: new Map([["1|power-supply|1", { deviceId: 1, serial: "SYNTH0001" }]]),
      spanningTree: new Map([[1, { rootMac: "02:00:5e:00:76:01", root: "core1", blocked: [{ interface: "Gi1/0/2", state: "blocking" }] }]]),
      redundancy: new Map([["1|hsrp|Vlan10|10", { deviceId: 1, text: "HSRP group 10 on Vlan10", role: "active", state: "active", unit: "" }]]),
      configs: new Map([[1, 7]]),
    } as unknown as Parameters<typeof stateToJson>[0];
    expect(stateFromJson(JSON.parse(JSON.stringify(stateToJson(state))))).toEqual(state);
  });
});

describe("resuming a discovery scan", () => {
  async function setup(agents: Record<string, FakeAgent>, asked: string[], targets = "192.0.2.1-40") {
    test = await makeTestApp({ snmpFactory: slowSnmp(agents, asked) });
    const admin = await adminAgent(test);
    const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: "placeholder-community" } });
    const created = await admin.post("/api/networks").send({ name: "Resume", targets, snmpCredentialIds: [snmp.body.credential.id], snmpTimeoutMs: 250, concurrency: 1 });
    expect(created.status).toBe(201);
    return { admin, networkId: created.body.network.id as number };
  }

  it("halts at a checkpoint when NerdPoll stops, then carries on from it without probing the finished addresses again", async () => {
    const asked: string[] = [];
    const agents: Record<string, FakeAgent> = { [host(3)]: device("old.example.com", host(3)) };
    const { admin, networkId } = await setup(agents, asked);
    // A first scan finds old.example.com; then it goes silent, and two switches come up.
    await admin.post(`/api/networks/${networkId}/scan`).send();
    await test!.ctx.discovery.idle();
    delete agents[host(3)];
    agents[host(5)] = device("sw5.example.com", host(5));
    agents[host(35)] = device("sw35.example.com", host(35));

    const started = await admin.post(`/api/networks/${networkId}/scan`).send();
    const runId = started.body.run.id as number;
    await until(() => (test!.ctx.scans.byId(runId)?.hosts_done ?? 0) >= 12, "12 addresses");
    // Stopped as on SIGTERM, then started again at once.
    await test!.restart();
    await test!.ctx.discovery.idle();

    const run = test!.ctx.scans.byId(runId)!;
    expect(run).toMatchObject({ status: "completed", resumes: 1, hosts_total: 40, hosts_done: 40, devices_found: 2, devices_new: 2, resume_state: "", checkpoint: "" });
    const lines = test!.ctx.scans.log.page(runId, {}, 0, 500).items.map((line) => line.text);
    expect(lines).toContain("NerdPoll is stopping: this scan stops here, and resumes where it left off when NerdPoll starts again.");
    expect(lines).toContain("NerdPoll stopped while this scan ran, and started again: the scan resumes.");
    const carried = lines.find((line) => line.includes("done before the restart"))!;
    const done = Number(/^(\d+) addresses of 40 were done before the restart, with 1 device found; carrying on from 192\.0\.2\.(\d+)\.$/.exec(carried)?.[1]);
    expect(done).toBeGreaterThanOrEqual(11);
    expect(carried).toContain(`carrying on from ${host(done + 1)}.`);
    // After the stop, no address before the mark was asked again; every one after it was.
    const stopAt = lines.indexOf("NerdPoll is stopping: this scan stops here, and resumes where it left off when NerdPoll starts again.");
    expect(stopAt).toBeGreaterThan(0);
    const afterResume = asked.slice(asked.lastIndexOf(host(done + 1)));
    expect(afterResume.filter((address) => Number(address.split(".")[3]) <= done)).toEqual([]);
    expect(new Set(afterResume).size).toBe(40 - done);
    expect(lines.filter((line) => line.startsWith("Scanning 40 addresses"))).toHaveLength(1);
    // old.example.com was probed before the restart: the finished scan still marks it unreachable.
    const devices = (await admin.get("/api/devices")).body.items as { sysName: string; status: string }[];
    expect(Object.fromEntries(devices.map((item) => [item.sysName, item.status]))).toEqual({ "old.example.com": "unreachable", "sw5.example.com": "up", "sw35.example.com": "up" });
    // Change history compares with the network as it was when the scan began: both switches are found.
    expect(run.change_summary).toContain("2 devices found");
    const listed = (await admin.get(`/api/scans/${runId}`)).body.run;
    expect(listed).toMatchObject({ status: "completed", resumes: 1 });
  });

  it("starts again from the first address when the targets changed while NerdPoll was stopped", async () => {
    const asked: string[] = [];
    const { admin, networkId } = await setup({ [host(3)]: device("sw3.example.com", host(3)) }, asked);
    const started = await admin.post(`/api/networks/${networkId}/scan`).send();
    const runId = started.body.run.id as number;
    await until(() => (test!.ctx.scans.byId(runId)?.hosts_done ?? 0) >= 8, "8 addresses");
    await test!.ctx.discovery.stop();
    const halted = test!.ctx.scans.byId(runId)!;
    expect(halted.status).toBe("running");
    expect(JSON.parse(halted.checkpoint)).toMatchObject({ v: 1, initial: 40 });
    test!.ctx.db.run("UPDATE networks SET targets = '192.0.2.1-20' WHERE id = ?", [networkId]);
    asked.length = 0;
    await test!.restart();
    await test!.ctx.discovery.idle();
    const run = test!.ctx.scans.byId(runId)!;
    expect(run).toMatchObject({ status: "completed", resumes: 1, hosts_total: 20, hosts_done: 20, devices_found: 1 });
    expect(asked[0]).toBe(host(1));
    expect(new Set(asked).size).toBe(20);
    const lines = test!.ctx.scans.log.page(runId, {}, 0, 500).items.map((line) => line.text);
    expect(lines).toContain("The network's targets, exclusions, or crawl settings changed while NerdPoll was stopped, so the scan starts again from the first address.");
    expect(lines).toContain("Scanning 20 addresses with 1 SNMP credential.");
  });

  it("runs a scan left queued, and starts one with no checkpoint from the first address", async () => {
    const asked: string[] = [];
    const { networkId } = await setup({ [host(3)]: device("sw3.example.com", host(3)) }, asked, "192.0.2.1-6");
    const halted = test!.ctx.scans.create(networkId, "manual", "admin");
    test!.ctx.scans.start(halted.id, 6);
    const queued = test!.ctx.scans.create(networkId, "schedule", "scheduler");
    await test!.restart();
    await test!.ctx.discovery.idle();
    expect(test!.ctx.scans.byId(halted.id)).toMatchObject({ status: "completed", resumes: 1, devices_found: 1 });
    expect(test!.ctx.scans.byId(queued.id)).toMatchObject({ status: "completed", resumes: 0, devices_found: 1 });
    const lines = test!.ctx.scans.log.page(halted.id, {}, 0, 500).items.map((line) => line.text);
    expect(lines).toContain("The scan had saved no checkpoint yet, so it starts again from the first address.");
  });

  it("finishes a scan a user cancelled during shutdown as cancelled, not resumable", async () => {
    const asked: string[] = [];
    const { admin, networkId } = await setup({ [host(3)]: device("sw3.example.com", host(3)) }, asked);
    const started = await admin.post(`/api/networks/${networkId}/scan`).send();
    const runId = started.body.run.id as number;
    await until(() => (test!.ctx.scans.byId(runId)?.hosts_done ?? 0) >= 3, "3 addresses");
    expect((await admin.post(`/api/scans/${runId}/cancel`).send()).status).toBe(200);
    await test!.restart();
    await test!.ctx.discovery.idle();
    expect(test!.ctx.scans.byId(runId)).toMatchObject({ status: "cancelled", resumes: 0, checkpoint: "", resume_state: "" });
  });
});

describe("resuming a crypto scan", () => {
  it("carries on from the first address not done, with what it had counted", async () => {
    const tried: string[] = [];
    const base = redirectCryptoProbe({});
    const probe: CryptoProbe = { ...base, tcp: (address, port, timeoutMs) => (tried.push(address), base.tcp(address, port, timeoutMs)) };
    test = await makeTestApp({ cryptoProbe: probe });
    const admin = await adminAgent(test);
    expect((await admin.put("/api/settings").send({ cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 8, cryptoPerHost: 4, cryptoTimeoutMs: 2000 })).status).toBe(200);
    const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: "placeholder-community" } });
    const body = { name: "Edge", targets: "192.0.2.0/27", snmpCredentialIds: [snmp.body.credential.id] };
    const created = await admin.post("/api/networks").send(body);
    const networkId = created.body.network.id as number;
    expect((await admin.put(`/api/networks/${networkId}`).send({ ...body, cryptoAllowed: true })).status).toBe(200);
    const started = await admin.post(`/api/networks/${networkId}/crypto-scan`).send({ scope: "all" });
    expect(started.status).toBe(202);
    const scanId = started.body.scan.id as number;
    await until(() => (test!.ctx.crypto.scan(scanId)?.hosts_done ?? 0) >= 6, "6 addresses");
    await test!.ctx.cryptoScans.stop();
    const halted = test!.ctx.crypto.scan(scanId)!;
    expect(halted.status).toBe("running");
    const saved = JSON.parse(halted.checkpoint) as { done: number; connections: number };
    expect(saved.done).toBeGreaterThanOrEqual(5);
    expect(saved.connections).toBeGreaterThan(0);
    tried.length = 0;
    await test!.restart();
    await test!.ctx.cryptoScans.idle();
    const total = halted.hosts_total;
    const scan = (await admin.get(`/api/crypto/scans/${scanId}`)).body;
    expect(scan.scan).toMatchObject({ status: "completed", resumes: 1, hostsTotal: total, hostsDone: total });
    expect(scan.scan.connections).toBeGreaterThanOrEqual(total * halted.ports_per_host);
    // The address at the mark is the first tried again; none before it is.
    const from = new RegExp(`${saved.done} addresses of ${total} were done before the restart; carrying on from 192\\.0\\.2\\.(\\d+)\\.`).exec(scan.log);
    expect(from).not.toBeNull();
    const first = Number(from![1]);
    const addresses = [...new Set(tried)];
    expect(addresses[0]).toBe(`192.0.2.${first}`);
    expect(addresses).toHaveLength(total - saved.done);
    expect(addresses.some((address) => Number(address.split(".")[3]) < first)).toBe(false);
    expect(scan.log).toContain("NerdPoll is stopping: this crypto scan stops here, and resumes where it left off when NerdPoll starts again.");
    expect(test!.ctx.crypto.scan(scanId)!.checkpoint).toBe("");
  });
});
