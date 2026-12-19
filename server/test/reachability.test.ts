// Reachability without SNMP (#19 step 6): an address that answers neither SNMP
// nor SSH is probed over TCP on 22, 443, and 830, to tell a device that is down
// from one that is up with its management access blocked.
// Synthetic devices and a TCP table only; the one real socket test listens on
// 127.0.0.1 and is run by the test itself.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { Database } from "../src/db/database.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { classifyTcpError, netTcpProbe, probeManagementPorts, tableTcpProbe, TCP_PROBE_PORTS, type TcpAnswer } from "../src/discovery/tcp.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type FakeAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const COMMUNITY = "placeholder-community";
const SWITCH = "192.0.2.41";

const lockSwitch = (): FakeAgent =>
  syntheticDevice({
    sysName: "lock-sw41.example.com",
    sysObjectId: "1.3.6.1.4.1.9.1.2588",
    sysDescr: "Cisco IOS Software, Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.9.4a",
    community: COMMUNITY,
    interfaces: [{ ifIndex: 1, name: "Vlan1", ip: SWITCH }],
  });

async function setup(agents: Record<string, FakeAgent>, tcp: Record<string, Partial<Record<number, TcpAnswer>>>) {
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents), tcpProbe: tableTcpProbe(tcp) });
  const admin = await adminAgent(test);
  const right = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Right", secrets: { secret: COMMUNITY } });
  const wrong = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Old", secrets: { secret: "placeholder-old-community" } });
  return { admin, right: right.body.credential.id as number, wrong: wrong.body.credential.id as number };
}

type Admin = Awaited<ReturnType<typeof setup>>["admin"];

async function scanNetwork(admin: Admin, networkId: number) {
  const started = await admin.post(`/api/networks/${networkId}/scan`).send();
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  await test!.ctx.discovery.idle();
  const run = await admin.get(`/api/scans/${started.body.run.id}`);
  return run.body.log as string;
}

async function createNetwork(admin: Admin, targets: string, credentialId: number) {
  const created = await admin.post("/api/networks").send({ name: "Locked", targets, snmpTimeoutMs: 250, snmpCredentialIds: [credentialId] });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.network.id as number;
}

async function useCredential(admin: Admin, networkId: number, targets: string, credentialId: number) {
  const put = await admin.put(`/api/networks/${networkId}`).send({ name: "Locked", targets, snmpTimeoutMs: 250, snmpCredentialIds: [credentialId] });
  expect(put.status, JSON.stringify(put.body)).toBe(200);
}

async function device(admin: Admin) {
  const list = await admin.get("/api/devices?search=lock-sw41");
  expect(list.body.items).toHaveLength(1);
  return (await admin.get(`/api/devices/${list.body.items[0].id}`)).body.device as { status: string; tcpAnswer: string; lastSeenAt: string };
}

// --- the probe ---------------------------------------------------------------------------

describe("the TCP probe", () => {
  const servers: Server[] = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.close();
  });
  const listen = () =>
    new Promise<number>((done) => {
      const server = createServer((socket) => socket.destroy());
      servers.push(server);
      server.listen(0, "127.0.0.1", () => done((server.address() as { port: number }).port));
    });

  it("says open for a port that accepts and refused for one that resets, on a listener this test runs", async () => {
    const open = await listen();
    // A port that was just listening and is now closed answers with a reset.
    const closed = await listen();
    await new Promise<void>((done) => servers.pop()!.close(() => done()));
    expect(await netTcpProbe("127.0.0.1", open, 1500)).toBe("open");
    expect(await netTcpProbe("127.0.0.1", closed, 1500)).toBe("refused");
  });

  it("counts a reset as an answer, and a timeout or an ICMP error as none", () => {
    expect(classifyTcpError(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }))).toBe("refused");
    for (const code of ["EHOSTUNREACH", "ENETUNREACH", "ETIMEDOUT", "EACCES"]) {
      expect(classifyTcpError(Object.assign(new Error(code), { code }))).toBe("silent");
    }
    expect(classifyTcpError(null)).toBe("silent");
  });

  it("probes 22, 443, and 830 and says what answered", async () => {
    expect(TCP_PROBE_PORTS).toEqual([22, 443, 830]);
    const asked: number[] = [];
    const probe = tableTcpProbe({ "192.0.2.9": { 22: "refused", 443: "open" } });
    const recording: typeof probe = (address, port, timeoutMs) => {
      asked.push(port);
      return probe(address, port, timeoutMs);
    };
    expect(await probeManagementPorts(recording, "192.0.2.9")).toBe("22 refused, 443 open");
    expect(asked.sort((a, b) => a - b)).toEqual([22, 443, 830]);
    expect(await probeManagementPorts(probe, "192.0.2.10")).toBe("");
    // A probe that throws counts as no answer.
    expect(await probeManagementPorts(() => Promise.reject(new Error("boom")), "192.0.2.9")).toBe("");
  });
});

// --- device status ---------------------------------------------------------------------

describe("a known device that answers neither SNMP nor SSH", () => {
  it("is marked no management access when it answers TCP, and up again when SNMP answers", async () => {
    const { admin, right, wrong } = await setup({ [SWITCH]: lockSwitch() }, { [SWITCH]: { 22: "open", 830: "open" } });
    const networkId = await createNetwork(admin, SWITCH, right);
    await scanNetwork(admin, networkId);
    expect(await device(admin)).toMatchObject({ status: "up", tcpAnswer: "" });

    // The community changed on the device: SNMP is silent, TCP still answers.
    await useCredential(admin, networkId, SWITCH, wrong);
    const log = await scanNetwork(admin, networkId);
    expect(log).toContain(`${SWITCH}: lock-sw41.example.com answered neither SNMP nor SSH, but answers TCP (22 open, 830 open); marked no management access.`);
    expect(log).not.toContain("marked unreachable");
    expect(log).not.toContain("answer TCP but neither");
    const locked = await device(admin);
    expect(locked).toMatchObject({ status: "reachable", tcpAnswer: "22 open, 830 open" });

    const filtered = await admin.get("/api/devices?status=reachable");
    expect(filtered.status).toBe(200);
    expect(filtered.body.items.map((item: { name: string; status: string }) => [item.name, item.status])).toEqual([["lock-sw41.example.com", "reachable"]]);
    expect((await admin.get("/api/devices?status=up")).body.items).toEqual([]);
    expect((await admin.get("/api/dashboard")).body.devices).toMatchObject({ total: 1, up: 0, reachable: 1, unreachable: 0 });

    await useCredential(admin, networkId, SWITCH, right);
    await scanNetwork(admin, networkId);
    expect(await device(admin)).toMatchObject({ status: "up", tcpAnswer: "" });
    expect((await admin.get("/api/dashboard")).body.devices).toMatchObject({ up: 1, reachable: 0 });
  });

  it("is unreachable when TCP is silent too, and goes from no management access to unreachable", async () => {
    const tcp: Record<string, Partial<Record<number, TcpAnswer>>> = { [SWITCH]: { 443: "open" } };
    const probe = tableTcpProbe(tcp);
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ [SWITCH]: lockSwitch() }), tcpProbe: (...args) => probe(...args) });
    const admin = await adminAgent(test);
    const right = (await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Right", secrets: { secret: COMMUNITY } })).body.credential.id as number;
    const wrong = (await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Old", secrets: { secret: "placeholder-old-community" } })).body.credential.id as number;
    const networkId = await createNetwork(admin, SWITCH, right);
    await scanNetwork(admin, networkId);
    await useCredential(admin, networkId, SWITCH, wrong);
    await scanNetwork(admin, networkId);
    expect(await device(admin)).toMatchObject({ status: "reachable", tcpAnswer: "443 open" });

    // Now the device is off: nothing answers.
    delete tcp[SWITCH];
    const log = await scanNetwork(admin, networkId);
    expect(log).toContain("1 known device did not answer and is marked unreachable.");
    expect(await device(admin)).toMatchObject({ status: "unreachable", tcpAnswer: "" });
  });
});

// --- addresses that are not devices ------------------------------------------------------

describe("an address that answers only TCP", () => {
  it("is named in the scan log, not stored, and a silent address is not named", async () => {
    const { admin, right } = await setup({}, { "192.0.2.42": { 22: "refused" } });
    const networkId = await createNetwork(admin, "192.0.2.42-43", right);
    const log = await scanNetwork(admin, networkId);
    expect(log).toContain(
      "1 address answers TCP but neither SNMP nor SSH, so NerdPoll cannot read it: 192.0.2.42 (22 refused). If one is a network device, check its credentials and access lists.",
    );
    expect(log).not.toContain("192.0.2.43");
    expect((await admin.get("/api/devices")).body.total).toBe(0);
  });

  it("names the first 20 and counts the rest", async () => {
    const tcp: Record<string, Partial<Record<number, TcpAnswer>>> = {};
    for (let host = 1; host <= 25; host += 1) tcp[`198.51.100.${host}`] = { 443: "open" };
    const { admin, right } = await setup({}, tcp);
    const networkId = await createNetwork(admin, "198.51.100.1-25", right);
    const log = await scanNetwork(admin, networkId);
    const line = log.split("\n").find((entry) => entry.includes("answer TCP but neither")) ?? "";
    expect(line).toContain("25 addresses answer TCP but neither SNMP nor SSH, so NerdPoll cannot read them: 198.51.100.1 (443 open), ");
    expect(line).toContain("198.51.100.20 (443 open), and 5 more.");
    expect(line).not.toContain("198.51.100.21 ");
  });
});

// --- migration 11 ----------------------------------------------------------------------

describe("migration 11", () => {
  it("allows status reachable, adds tcp_answer, and keeps every device and its interfaces", () => {
    const dir = mkdtempSync(joinPath(tmpdir(), "nerdpoll-migrate-"));
    try {
      const file = joinPath(dir, "nerdpoll.db");
      const old = new DatabaseSync(file);
      old.exec("CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
      for (const migration of MIGRATIONS.filter((item) => item.id <= 10)) {
        old.exec(migration.sql);
        old.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?)").run(migration.id, migration.name, "2026-01-01T00:00:00.000Z");
      }
      old.prepare("INSERT INTO devices (management_ip, sys_name, status, first_seen_at, last_seen_at, last_polled_at) VALUES ('192.0.2.1', 'sw1.example.com', 'unreachable', 'now', 'now', 'now')").run();
      old.prepare("INSERT INTO devices (management_ip, sys_name, polled_via, cloud_resource_id, cloud_details, first_seen_at, last_seen_at, last_polled_at) VALUES ('', 'vpc-1', 'aws', 'vpc-0abc', '{\"cidr\":\"10.0.0.0/16\"}', 'now', 'now', 'now')").run();
      old.prepare("INSERT INTO interfaces (device_id, if_index, name) VALUES (1, 1, 'Vlan1')").run();
      expect(() => old.prepare("UPDATE devices SET status = 'reachable' WHERE id = 1").run()).toThrow(/CHECK/);
      old.close();

      const db = new Database(file);
      expect(db.all("SELECT id, management_ip, sys_name, status, polled_via, cloud_resource_id, cloud_details, tcp_answer FROM devices ORDER BY id")).toEqual([
        { id: 1, management_ip: "192.0.2.1", sys_name: "sw1.example.com", status: "unreachable", polled_via: "snmp", cloud_resource_id: "", cloud_details: "{}", tcp_answer: "" },
        { id: 2, management_ip: "", sys_name: "vpc-1", status: "up", polled_via: "aws", cloud_resource_id: "vpc-0abc", cloud_details: '{"cidr":"10.0.0.0/16"}', tcp_answer: "" },
      ]);
      expect(db.all("SELECT device_id, name FROM interfaces")).toEqual([{ device_id: 1, name: "Vlan1" }]);
      db.run("UPDATE devices SET status = 'reachable', tcp_answer = '22 open' WHERE id = 1");
      expect(db.get("SELECT status, tcp_answer FROM devices WHERE id = 1")).toEqual({ status: "reachable", tcp_answer: "22 open" });
      expect(() => db.run("UPDATE devices SET status = 'down' WHERE id = 1")).toThrow(/CHECK/);
      // The indexes are back: a second polled device cannot take the same address.
      expect(() => db.run("INSERT INTO devices (management_ip, first_seen_at, last_seen_at, last_polled_at) VALUES ('192.0.2.1', 'now', 'now', 'now')")).toThrow(/UNIQUE/);
      // Deleting a device still removes its interfaces: the foreign keys survived.
      db.run("DELETE FROM devices WHERE id = 1");
      expect(db.all("SELECT * FROM interfaces")).toEqual([]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
