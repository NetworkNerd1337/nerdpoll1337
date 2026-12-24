// The Map's overlays (issue #137): ?overlay=changes and ?overlay=crypto on the topology
// routes. Synthetic devices only: documentation addresses and example.com names.
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { cryptoFindings, FINDING_RULES } from "../src/crypto/findings.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type TestApp } from "./helpers.js";

const SEV = ["critical", "high", "medium", "low"];

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const COMMUNITY = "placeholder-community";
const EOS = "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8";

type Neighbor = { localPort: number; remoteName: string; remotePort: string; remoteIp: string };

function router(n: number, lldp: Neighbor[], os = EOS) {
  return syntheticDevice({
    sysName: `r${n}.example.com`,
    sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48",
    sysDescr: os,
    community: COMMUNITY,
    interfaces: [
      { ifIndex: 1, name: "Ethernet1" },
      { ifIndex: 2, name: "Ethernet2" },
      { ifIndex: 3, name: "Ethernet3" },
      { ifIndex: 999001, name: "Management1", ip: `192.0.2.6${n}` },
    ],
    lldp,
  });
}

const to = (n: number, localPort: number, remotePort = "Ethernet1"): Neighbor => ({ localPort, remoteName: `r${n}.example.com`, remotePort, remoteIp: `192.0.2.6${n}` });

/** r1 and r2 linked on Ethernet1; then they move to Ethernet2, r2 gets a new OS, and r3 comes up on r1's Ethernet3. */
async function setup() {
  const agents: Record<string, ReturnType<typeof router>> = { "192.0.2.61": router(1, [to(2, 1)]), "192.0.2.62": router(2, [to(1, 1)]) };
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents) });
  const admin = await adminAgent(test);
  const snmp = (await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } })).body.credential.id as number;
  const created = await admin.post("/api/networks").send({ name: "Overlay lab", targets: "192.0.2.61-63", snmpCredentialIds: [snmp], snmpTimeoutMs: 250 });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const networkId = created.body.network.id as number;
  const scan = async () => {
    await admin.post(`/api/networks/${networkId}/scan`).send();
    await test!.ctx.discovery.idle();
  };
  await scan();
  agents["192.0.2.61"] = router(1, [to(2, 2, "Ethernet2"), to(3, 3)]);
  agents["192.0.2.62"] = router(2, [to(1, 2, "Ethernet2")], EOS.replace("4.30.1F", "4.31.0F"));
  agents["192.0.2.63"] = router(3, [to(1, 1, "Ethernet3")]);
  await scan();
  const ids = Object.fromEntries((test.ctx.db.all<{ id: number; sys_name: string }>("SELECT id, sys_name FROM devices ORDER BY id")).map((row) => [row.sys_name, row.id]));
  return { admin, networkId, ids: { r1: ids["r1.example.com"]!, r2: ids["r2.example.com"]!, r3: ids["r3.example.com"]! } };
}

describe("map overlays", () => {
  it("leaves the plain topology document as it was, and refuses a since it cannot read", async () => {
    const { admin, networkId } = await setup();
    const plain = await admin.get(`/api/networks/${networkId}/topology`);
    expect(plain.status).toBe(200);
    expect(plain.body.overlay).toBeUndefined();
    const none = await admin.get(`/api/networks/${networkId}/topology?overlay=none`);
    expect(none.body.overlay).toBeUndefined();
    for (const since of ["yesterday", "2026-13-45", "1h"]) {
      const bad = await admin.get(`/api/networks/${networkId}/topology?overlay=changes&since=${since}`);
      expect(bad.status, since).toBe(400);
    }
    expect((await admin.get(`/api/networks/${networkId}/topology?overlay=heat`)).status).toBe(400);
    expect((await request(test!.app).get(`/api/networks/${networkId}/topology?overlay=changes`)).status).toBe(401);
  });

  it("changes since the last scan: the new device, the changed ones, and the links gained and lost", async () => {
    const { admin, networkId, ids } = await setup();
    const res = await admin.get(`/api/networks/${networkId}/topology?overlay=changes`);
    expect(res.status).toBe(200);
    const overlay = res.body.overlay;
    expect(overlay).toMatchObject({ kind: "changes", since: "last", from: null, truncated: false });
    const byId = new Map<number, { state: string; kinds: Record<string, number>; count: number }>(overlay.devices.map((d: { deviceId: number }) => [d.deviceId, d]));
    expect(byId.get(ids.r3)?.state).toBe("new");
    expect(byId.get(ids.r3)?.kinds.device_found).toBe(1);
    expect(byId.get(ids.r1)?.state).toBe("changed");
    expect(byId.get(ids.r2)?.state).toBe("changed");
    expect(byId.get(ids.r2)?.kinds.os_changed).toBe(1);

    const lost = overlay.links.filter((link: { state: string }) => link.state === "lost");
    const gained = overlay.links.filter((link: { state: string }) => link.state === "gained");
    expect(lost).toHaveLength(1);
    expect([lost[0].deviceId, lost[0].otherDeviceId].sort()).toEqual([ids.r1, ids.r2].sort());
    // A new device's links are new with it (device_found): a gained link is one between two devices known before.
    expect(gained).toHaveLength(1);
    expect([gained[0].deviceId, gained[0].otherDeviceId].sort()).toEqual([ids.r1, ids.r2].sort());
    // The gained link is one the document draws: its first end's interface starts its subject.
    type Link = { a: { deviceId: number; interface: string }; b: { deviceId: number; interface: string } };
    const drawn = (res.body.links as Link[]).filter((link) => [link.a.deviceId, link.b.deviceId].sort().join() === [ids.r1, ids.r2].sort().join());
    expect(drawn).toHaveLength(1);
    const end = drawn[0]!.a.deviceId === gained[0].deviceId ? drawn[0]!.a.interface : drawn[0]!.b.interface;
    expect(end).toBe("Ethernet2");
    expect(gained[0].subject.startsWith(`${end} to `)).toBe(true);
    expect(lost[0].subject.startsWith("Ethernet1 to ")).toBe(true);
    expect(overlay.total).toBeGreaterThanOrEqual(overlay.devices.length);
    expect(overlay.removed).toEqual([]);
  });

  it("a window in time, a device removed since then drawn as a ghost, and several networks at once", async () => {
    const { admin, networkId, ids } = await setup();
    const db = test!.ctx.db;
    const old = new Date(Date.now() - 10 * 86_400_000).toISOString();
    const recent = new Date(Date.now() - 2 * 86_400_000).toISOString();
    db.run("INSERT INTO change_events (at, network_id, device_id, device_name, kind, before) VALUES (?, ?, NULL, 'gone1.example.com', 'device_removed', 'up')", [recent, networkId]);
    db.run("INSERT INTO change_events (at, network_id, device_id, device_name, kind, subject, before, after) VALUES (?, ?, ?, 'r2.example.com', 'interface_removed', 'Ethernet9', '', '')", [old, networkId, ids.r2]);
    // A removed device whose name is back on the map is not a ghost.
    db.run("INSERT INTO change_events (at, network_id, device_id, device_name, kind, before) VALUES (?, ?, NULL, 'r3.example.com', 'device_removed', 'up')", [recent, networkId]);

    const week = (await admin.get(`/api/networks/${networkId}/topology?overlay=changes&since=7d`)).body.overlay;
    expect(Date.parse(week.from)).toBeLessThan(Date.now() - 6.9 * 86_400_000);
    expect(week.removed).toEqual([{ name: "gone1.example.com", networkId, at: recent, was: "up" }]);
    expect(week.devices.find((d: { deviceId: number }) => d.deviceId === ids.r2).kinds.interface_removed).toBeUndefined();

    const day = (await admin.get(`/api/networks/${networkId}/topology?overlay=changes&since=24h`)).body.overlay;
    expect(day.removed).toEqual([]);

    const date = old.slice(0, 10);
    const since = (await admin.get(`/api/topology?networkIds=${networkId}&overlay=changes&since=${date}`)).body.overlay;
    expect(since.from).toBe(new Date(date).toISOString());
    expect(since.devices.find((d: { deviceId: number }) => d.deviceId === ids.r2).kinds.interface_removed).toBe(1);
    expect(since.removed.map((r: { name: string }) => r.name)).toEqual(["gone1.example.com"]);
  });

  it("crypto: each device's worst finding, whether a crypto scan read it, and its post-quantum readiness", async () => {
    const { admin, networkId, ids } = await setup();
    const db = test!.ctx.db;
    const now = new Date().toISOString();
    db.run(
      `INSERT INTO crypto_endpoints (network_id, address, port, service, tls, tls_versions, suites, negotiated, first_seen_at, last_seen_at)
       VALUES (?, '192.0.2.61', 443, 'https', 1, '["TLSv1","TLSv1.2"]', '[]', '{"version":"TLSv1.2"}', ?, ?)`,
      [networkId, now, now],
    );
    db.run(
      `INSERT INTO crypto_endpoints (network_id, address, port, service, ssh, ssh_algorithms, ssh_post_quantum, first_seen_at, last_seen_at)
       VALUES (?, '192.0.2.63', 22, 'ssh', 1, '{"kex":["mlkem768x25519-sha256"],"hostKey":["ssh-ed25519"],"ciphers":["aes256-gcm@openssh.com"],"macs":["hmac-sha2-256"],"compression":["none"]}', 1, ?, ?)`,
      [networkId, now, now],
    );
    const res = await admin.get(`/api/topology?networkIds=${networkId}&overlay=crypto`);
    expect(res.status).toBe(200);
    const devices = new Map<number, { endpoints: number; worst: string | null; counts: Record<string, number>; keyExchange: { endpoints: number; postQuantum: number }; postQuantumReady: boolean }>(
      res.body.overlay.devices.map((d: { deviceId: number }) => [d.deviceId, d]),
    );
    expect(res.body.overlay.kind).toBe("crypto");
    // r2 had no crypto scan: what discovery knows (SNMP v2c) still counts, and endpoints says it was not scanned.
    const known = cryptoFindings(db, test!.ctx.crypto, { deviceId: ids.r2 }, { expiringDays: 30 }).items;
    expect(known.length).toBeGreaterThan(0);
    expect(devices.get(ids.r2)).toMatchObject({ endpoints: 0, postQuantumReady: false, keyExchange: { endpoints: 0, postQuantum: 0 } });
    expect(devices.get(ids.r2)!.worst).toBe(known.map((f) => f.severity).sort((a, b) => SEV.indexOf(a) - SEV.indexOf(b))[0]);

    // The same findings the crypto inventory lists for r1, counted by severity.
    const expected = cryptoFindings(db, test!.ctx.crypto, { deviceId: ids.r1 }, { expiringDays: 30 }).items;
    expect(expected.some((finding) => finding.rule === "tls-legacy-version")).toBe(true);
    const r1 = devices.get(ids.r1)!;
    expect(r1.endpoints).toBe(1);
    for (const severity of ["critical", "high", "medium", "low"]) expect(r1.counts[severity], severity).toBe(expected.filter((f) => f.severity === severity).length);
    const worst = ["critical", "high", "medium", "low"].find((severity) => r1.counts[severity]! > 0);
    expect(r1.worst).toBe(worst);
    expect(r1.worst).not.toBe(null);
    expect(FINDING_RULES.find((rule) => rule.id === "tls-legacy-version")).toBeDefined();
    expect(r1.postQuantumReady).toBe(false);
    expect(r1.keyExchange).toEqual({ endpoints: 1, postQuantum: 0 });

    const r3 = devices.get(ids.r3)!;
    expect(r3.keyExchange).toEqual({ endpoints: 1, postQuantum: 1 });
    expect(r3.postQuantumReady).toBe(true);
  });
});
