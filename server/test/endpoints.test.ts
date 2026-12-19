// Endpoints at the edge (#19 step 7, #34): the MAC addresses a switch learned
// on its access ports, with the IP addresses the ARP tables give them. Off by
// default per network. Synthetic devices and documentation addresses only.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { Database } from "../src/db/database.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { macSearch } from "../src/devices/store.js";
import type { DeviceSnapshot } from "../src/discovery/collect.js";
import { addressesByMac, edgeEndpoints, IPS_PER_MAC } from "../src/discovery/endpoints.js";
import { perVlanCredential } from "../src/discovery/service.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type FakeAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const COMMUNITY = "placeholder-community";
const SWITCH = "192.0.2.31";
const ROUTER = "192.0.2.30";
const SWITCH_MAC = "02:00:00:00:31:01";
const HOST_A = "02:00:00:aa:00:01";
const HOST_B = "02:00:00:aa:00:02";
const PHONE = "02:00:00:aa:00:03";
const BEHIND_UPLINK = "02:00:00:bb:00:01";
const BEHIND_TRUNK = "02:00:00:bb:00:02";
const STATIC = "02:00:00:cc:00:01";

/** A Q-BRIDGE-MIB switch: Gi1/0/1 an uplink with LLDP, Gi1/0/2 a trunk, Gi1/0/3 and Gi1/0/4 access ports. */
const qbridgeSwitch = (): FakeAgent =>
  syntheticDevice({
    sysName: "edge-sw31.example.com",
    sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48",
    sysDescr: "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8",
    community: COMMUNITY,
    interfaces: [
      { ifIndex: 1, name: "Ethernet1" },
      { ifIndex: 2, name: "Ethernet2" },
      { ifIndex: 3, name: "Ethernet3" },
      { ifIndex: 4, name: "Ethernet4" },
      { ifIndex: 100, name: "Vlan100", ip: SWITCH, mac: SWITCH_MAC },
    ],
    lldp: [{ localPort: 1, remoteName: "rtr30.example.com", remotePort: "Ethernet1", remoteIp: ROUTER }],
    vlans: {
      list: [
        { id: 10, name: "USERS" },
        { id: 20, name: "VOICE" },
        { id: 100, name: "MGMT" },
      ],
      ports: [{ ifIndex: 1, trunk: [10, 20, 100] }, { ifIndex: 2, trunk: [10, 20] }, { ifIndex: 3, access: 10 }, { ifIndex: 4, access: 20 }],
    },
    fdb: {
      mib: "qbridge",
      entries: [
        { ifIndex: 4, mac: PHONE, vlan: 20 },
        { ifIndex: 3, mac: HOST_B, vlan: 10 },
        { ifIndex: 3, mac: HOST_A, vlan: 10 },
        { ifIndex: 1, mac: BEHIND_UPLINK, vlan: 10 },
        { ifIndex: 2, mac: BEHIND_TRUNK, vlan: 20 },
        // Not learned: a static entry (status 5, mgmt) and the switch's own MAC (status 4, self).
        { ifIndex: 3, mac: STATIC, vlan: 10, status: 5 },
        { ifIndex: 3, mac: SWITCH_MAC, vlan: 10 },
      ],
    },
  });

/** The router whose ARP table names the hosts. HOST_B has two addresses. */
const router = (): FakeAgent =>
  syntheticDevice({
    sysName: "rtr30.example.com",
    sysObjectId: "1.3.6.1.4.1.9.1.1",
    sysDescr: "Cisco IOS Software, ISR4000 Software, Version 17.6.5",
    community: COMMUNITY,
    interfaces: [{ ifIndex: 1, name: "GigabitEthernet0/0/0", ip: ROUTER }],
    arp: [
      { ifIndex: 1, ip: "192.0.2.101", mac: HOST_A },
      { ifIndex: 1, ip: "192.0.2.103", mac: HOST_B },
      { ifIndex: 1, ip: "192.0.2.102", mac: HOST_B },
    ],
  });

async function setup(agents: Record<string, FakeAgent>) {
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents) });
  const admin = await adminAgent(test);
  const credential = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
  return { admin, credentialId: credential.body.credential.id as number };
}

type Admin = Awaited<ReturnType<typeof setup>>["admin"];

async function scan(admin: Admin, networkId: number): Promise<string> {
  const started = await admin.post(`/api/networks/${networkId}/scan`).send();
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  await test!.ctx.discovery.idle();
  const run = await admin.get(`/api/scans/${started.body.run.id}`);
  expect(run.body.run.status, run.body.log).toBe("completed");
  return run.body.log as string;
}

const network = (targets: string, credentialId: number, collectEndpoints = true) => ({
  name: "Edge",
  targets,
  snmpTimeoutMs: 250,
  snmpCredentialIds: [credentialId],
  collectEndpoints,
});

async function createNetwork(admin: Admin, body: ReturnType<typeof network>): Promise<number> {
  const created = await admin.post("/api/networks").send(body);
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  expect(created.body.network.collectEndpoints).toBe(body.collectEndpoints);
  return created.body.network.id as number;
}

function deviceId(ip: string): number {
  return test!.ctx.devices.byIp(ip)!.id;
}

describe("endpoint collection", () => {
  it("is off by default: no forwarding table is stored", async () => {
    const { admin, credentialId } = await setup({ [SWITCH]: qbridgeSwitch(), [ROUTER]: router() });
    const created = await admin.post("/api/networks").send({ name: "Edge", targets: `${ROUTER}-${SWITCH}`, snmpTimeoutMs: 250, snmpCredentialIds: [credentialId] });
    expect(created.body.network.collectEndpoints).toBe(false);
    const log = await scan(admin, created.body.network.id);
    expect(log).not.toMatch(/endpoint/i);
    expect(test!.ctx.db.all("SELECT * FROM endpoints")).toEqual([]);
    const list = await admin.get("/api/devices");
    expect(list.body.items.map((item: { endpointCount: number }) => item.endpointCount)).toEqual([0, 0]);
  });

  it("keeps the hosts on access ports, leaves out uplinks, trunks, entries not learned, and its own MAC, and names them from ARP", async () => {
    const { admin, credentialId } = await setup({ [SWITCH]: qbridgeSwitch(), [ROUTER]: router() });
    const id = await createNetwork(admin, network(`${ROUTER}-${SWITCH}`, credentialId));
    const log = await scan(admin, id);
    expect(log).toContain(`${SWITCH}: 3 endpoints on its access ports.`);
    expect(log).toContain("Endpoints: 3 endpoints on 1 device, 2 with an IP address from the ARP tables.");

    const endpoints = await admin.get(`/api/devices/${deviceId(SWITCH)}/endpoints`);
    expect(endpoints.status).toBe(200);
    expect(endpoints.body.items.map(({ interface: port, vlan, mac, ips }: { interface: string; vlan: number; mac: string; ips: string[] }) => ({ port, vlan, mac, ips }))).toEqual([
      { port: "Ethernet3", vlan: 10, mac: HOST_A, ips: ["192.0.2.101"] },
      { port: "Ethernet3", vlan: 10, mac: HOST_B, ips: ["192.0.2.102", "192.0.2.103"] },
      { port: "Ethernet4", vlan: 20, mac: PHONE, ips: [] },
    ]);
    const first = endpoints.body.items[0];
    expect(first.firstSeenAt).toBe(first.lastSeenAt);

    // A router has no forwarding table: it gets no endpoints, but its ARP table names the switch's hosts.
    expect((await admin.get(`/api/devices/${deviceId(ROUTER)}/endpoints`)).body.items).toEqual([]);
    const list = await admin.get("/api/devices?sort=ip");
    expect(list.body.items.map((item: { managementIp: string; endpointCount: number }) => [item.managementIp, item.endpointCount])).toEqual([
      [ROUTER, 0],
      [SWITCH, 3],
    ]);

    // A second scan keeps first-seen and moves last-seen.
    test!.ctx.db.run("UPDATE endpoints SET first_seen_at = '2026-01-01T00:00:00.000Z', last_seen_at = '2026-01-01T00:00:00.000Z'");
    await scan(admin, id);
    const again = await admin.get(`/api/devices/${deviceId(SWITCH)}/endpoints`);
    expect(again.body.items[0].firstSeenAt).toBe("2026-01-01T00:00:00.000Z");
    expect(again.body.items[0].lastSeenAt > "2026-01-01T00:00:00.000Z").toBe(true);
    expect(again.body.items).toHaveLength(3);
  });

  it("finds the switch from a device search by an endpoint's MAC, in any form, or IP address", async () => {
    const { admin, credentialId } = await setup({ [SWITCH]: qbridgeSwitch(), [ROUTER]: router() });
    await scan(admin, await createNetwork(admin, network(`${ROUTER}-${SWITCH}`, credentialId)));
    const names = async (search: string) =>
      (await admin.get(`/api/devices?search=${encodeURIComponent(search)}`)).body.items.map((item: { name: string }) => item.name);
    expect(await names(HOST_A)).toEqual(["edge-sw31.example.com"]);
    expect(await names("0200.00aa.0002")).toEqual(["edge-sw31.example.com"]);
    expect(await names("02-00-00-AA-00-03")).toEqual(["edge-sw31.example.com"]);
    expect(await names("020000aa0001")).toEqual(["edge-sw31.example.com"]);
    expect(await names("192.0.2.102")).toEqual(["edge-sw31.example.com"]);
    // A MAC seen only behind an uplink is not an endpoint here.
    expect(await names(BEHIND_UPLINK)).toEqual([]);
    // The device's own fields still match.
    expect(await names("rtr30")).toEqual(["rtr30.example.com"]);
  });

  it("reads BRIDGE-MIB with no VLAN when the switch has no Q-BRIDGE-MIB table", async () => {
    const plain = syntheticDevice({
      sysName: "plain-sw32.example.com",
      sysObjectId: "1.3.6.1.4.1.2636.1.1.1.2.29",
      sysDescr: "Juniper Networks, Inc. ex4300-48p Ethernet Switch, kernel JUNOS 21.4R3-S5",
      community: COMMUNITY,
      interfaces: [
        { ifIndex: 501, name: "ge-0/0/1" },
        { ifIndex: 600, name: "irb.0", ip: "192.0.2.32" },
      ],
      fdb: { mib: "bridge", entries: [{ ifIndex: 501, mac: HOST_A }] },
    });
    const { admin, credentialId } = await setup({ "192.0.2.32": plain });
    await scan(admin, await createNetwork(admin, network("192.0.2.32", credentialId)));
    const endpoints = await admin.get(`/api/devices/${deviceId("192.0.2.32")}/endpoints`);
    expect(endpoints.body.items).toMatchObject([{ interface: "ge-0/0/1", vlan: 0, mac: HOST_A, ips: [] }]);
  });

  it("reads a Cisco switch per VLAN: community@vlan over SNMPv2c and the context vlan-N over SNMPv3", async () => {
    const cisco = (): FakeAgent =>
      syntheticDevice({
        sysName: "cat-sw33.example.com",
        sysObjectId: "1.3.6.1.4.1.9.1.2588",
        sysDescr: "Cisco IOS Software, Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.9.4a",
        community: COMMUNITY,
        interfaces: [
          { ifIndex: 1, name: "GigabitEthernet1/1/1" },
          { ifIndex: 5, name: "GigabitEthernet1/0/5" },
          { ifIndex: 6, name: "GigabitEthernet1/0/6" },
          { ifIndex: 100, name: "Vlan100", ip: "192.0.2.33" },
        ],
        vlans: {
          mib: "cisco",
          list: [
            { id: 10, name: "USERS" },
            { id: 20, name: "VOICE" },
          ],
          ports: [{ ifIndex: 1, trunk: [10, 20] }, { ifIndex: 5, access: 10 }, { ifIndex: 6, access: 20 }],
        },
        fdb: {
          mib: "cisco",
          entries: [
            { ifIndex: 5, mac: HOST_A, vlan: 10 },
            { ifIndex: 1, mac: BEHIND_TRUNK, vlan: 10 },
            { ifIndex: 6, mac: PHONE, vlan: 20 },
          ],
        },
      });
    const expected = [
      { interface: "GigabitEthernet1/0/5", vlan: 10, mac: HOST_A },
      { interface: "GigabitEthernet1/0/6", vlan: 20, mac: PHONE },
    ];

    const { admin, credentialId } = await setup({ "192.0.2.33": cisco() });
    const id = await createNetwork(admin, network("192.0.2.33", credentialId));
    expect(await scan(admin, id)).toContain("192.0.2.33: 2 endpoints on its access ports.");
    expect((await admin.get(`/api/devices/${deviceId("192.0.2.33")}/endpoints`)).body.items).toMatchObject(expected);

    // The same over SNMPv3: the fake serves a VLAN's view only for the context vlan-N.
    const v3 = await admin.post("/api/credentials").send({
      kind: "snmp_v3",
      name: "Lab v3",
      username: "nerdpoll",
      snmpLevel: "authPriv",
      authProtocol: "sha256",
      privProtocol: "aes",
      secrets: { authKey: "placeholder-auth-key", privKey: "placeholder-priv-key" },
    });
    expect(v3.status, JSON.stringify(v3.body)).toBe(201);
    test!.ctx.db.run("DELETE FROM endpoints");
    const put = await admin.put(`/api/networks/${id}`).send({ ...network("192.0.2.33", v3.body.credential.id), collectEndpoints: true });
    expect(put.status).toBe(200);
    await scan(admin, id);
    expect((await admin.get(`/api/devices/${deviceId("192.0.2.33")}/endpoints`)).body.items).toMatchObject(expected);
  });

  it("keeps at most Endpoints kept per device, and says so in the log", async () => {
    const entries = Array.from({ length: 150 }, (_, i) => ({ ifIndex: 3, mac: `02:00:00:dd:${(i >> 8).toString(16).padStart(2, "0")}:${(i & 255).toString(16).padStart(2, "0")}`, vlan: 10 }));
    const busy = syntheticDevice({
      sysName: "busy-sw34.example.com",
      sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48",
      sysDescr: "Arista Networks EOS version 4.30.1F",
      community: COMMUNITY,
      interfaces: [
        { ifIndex: 3, name: "Ethernet3" },
        { ifIndex: 100, name: "Vlan100", ip: "192.0.2.34" },
      ],
      vlans: { list: [{ id: 10, name: "USERS" }], ports: [{ ifIndex: 3, access: 10 }] },
      fdb: { mib: "qbridge", entries },
    });
    const { admin, credentialId } = await setup({ "192.0.2.34": busy });
    expect((await admin.put("/api/settings").send({ endpointsPerDevice: 100 })).body.settings.endpointsPerDevice).toBe(100);
    const log = await scan(admin, await createNetwork(admin, network("192.0.2.34", credentialId)));
    expect(log).toContain("192.0.2.34: 150 endpoints on its access ports; kept 100, the limit in Settings (Endpoints kept per device).");
    expect((await admin.get(`/api/devices/${deviceId("192.0.2.34")}/endpoints`)).body.items).toHaveLength(100);
  });

  it("deletes endpoints not seen for Endpoint retention days", async () => {
    const { admin, credentialId } = await setup({ [SWITCH]: qbridgeSwitch(), [ROUTER]: router() });
    const id = await createNetwork(admin, network(`${ROUTER}-${SWITCH}`, credentialId));
    await scan(admin, id);
    const old = new Date(Date.now() - 8 * 86400000).toISOString();
    test!.ctx.db.run(
      "INSERT INTO endpoints (device_id, interface, vlan, mac, first_seen_at, last_seen_at) VALUES (?, 'Ethernet3', 10, '02:00:00:ee:00:01', ?, ?)",
      [deviceId(SWITCH), old, old],
    );
    // Within 30 days (the default) it stays; at 7 it goes.
    await scan(admin, id);
    expect(test!.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM endpoints")!.n).toBe(4);
    await admin.put("/api/settings").send({ endpointRetentionDays: 7 });
    const log = await scan(admin, id);
    expect(log).toContain("1 endpoint not seen for 7 days was deleted.");
    expect(test!.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM endpoints")!.n).toBe(3);
  });

  it("turning the switch off deletes the network's endpoints, and is audited", async () => {
    const { admin, credentialId } = await setup({ [SWITCH]: qbridgeSwitch(), [ROUTER]: router() });
    const id = await createNetwork(admin, network(`${ROUTER}-${SWITCH}`, credentialId));
    await scan(admin, id);
    expect(test!.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM endpoints")!.n).toBe(3);
    const put = await admin.put(`/api/networks/${id}`).send(network(`${ROUTER}-${SWITCH}`, credentialId, false));
    expect(put.status).toBe(200);
    expect(put.body.network.collectEndpoints).toBe(false);
    expect(test!.ctx.db.all("SELECT * FROM endpoints")).toEqual([]);
    const audit = await admin.get("/api/audit?search=network.update");
    expect(audit.body.items[0]).toMatchObject({ action: "network.update", detail: "3 endpoint(s) deleted" });
    // Scanning with it off stores none.
    await scan(admin, id);
    expect(test!.ctx.db.all("SELECT * FROM endpoints")).toEqual([]);
  });

  it("refuses endpoint collection without an SNMP credential, and settings out of range", async () => {
    const { admin } = await setup({});
    const ssh = await admin.post("/api/credentials").send({ kind: "ssh", name: "SSH", username: "nerdpoll", secrets: { secret: "placeholder-ssh-pass" } });
    const refused = await admin
      .post("/api/networks")
      .send({ name: "SSH only", targets: SWITCH, sshDiscovery: true, sshCredentialIds: [ssh.body.credential.id], collectEndpoints: true });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/^collectEndpoints: Endpoints are read over SNMP/);
    for (const body of [{ endpointsPerDevice: 99 }, { endpointsPerDevice: 50001 }, { endpointRetentionDays: 0 }, { endpointRetentionDays: 366 }, { endpointsPerDevice: 2.5 }]) {
      expect((await admin.put("/api/settings").send(body)).status, JSON.stringify(body)).toBe(400);
    }
    const defaults = await admin.get("/api/settings");
    expect(defaults.body.settings).toMatchObject({ endpointsPerDevice: 2000, endpointRetentionDays: 30 });
  });

  it("lets a viewer read a device's endpoints, and answers 404 for no such device", async () => {
    const { admin, credentialId } = await setup({ [SWITCH]: qbridgeSwitch(), [ROUTER]: router() });
    await scan(admin, await createNetwork(admin, network(`${ROUTER}-${SWITCH}`, credentialId)));
    const viewer = (await userAgent(test!, admin)).agent;
    const read = await viewer.get(`/api/devices/${deviceId(SWITCH)}/endpoints`);
    expect(read.status).toBe(200);
    expect(read.body.items).toHaveLength(3);
    expect((await viewer.get("/api/devices/9999/endpoints")).status).toBe(404);
  });
});

describe("edge rules and helpers", () => {
  const snapshot = (fdb: DeviceSnapshot["fdb"], extra: Partial<DeviceSnapshot> = {}): DeviceSnapshot =>
    ({
      ip: SWITCH,
      interfaces: [
        { ifIndex: 1, name: "Gi1/0/1", mac: SWITCH_MAC },
        { ifIndex: 2, name: "Gi1/0/2", mac: "" },
        { ifIndex: 3, name: "Gi1/0/10", mac: "" },
        { ifIndex: 48, name: "Gi1/0/48", mac: "", memberOf: "Po1" },
        { ifIndex: 49, name: "Po1", mac: "" },
      ],
      neighbors: [],
      fdb,
      ...extra,
    }) as unknown as DeviceSnapshot;

  it("leaves out port-channels and their members, and orders ports naturally", () => {
    const edge = edgeEndpoints(
      snapshot([
        { mac: HOST_B, interface: "Gi1/0/10", vlan: 10 },
        { mac: HOST_A, interface: "Gi1/0/2", vlan: 10 },
        { mac: HOST_A, interface: "Gi1/0/2", vlan: 10 },
        { mac: PHONE, interface: "Gi1/0/48", vlan: 20 },
        { mac: STATIC, interface: "Po1", vlan: 20 },
        { mac: SWITCH_MAC, interface: "Gi1/0/1", vlan: 1 },
      ]),
    );
    expect(edge).toEqual([
      { mac: HOST_A, interface: "Gi1/0/2", vlan: 10 },
      { mac: HOST_B, interface: "Gi1/0/10", vlan: 10 },
    ]);
  });

  it("keeps a MAC in two VLANs once in each", () => {
    expect(edgeEndpoints(snapshot([{ mac: HOST_A, interface: "Gi1/0/2", vlan: 20 }, { mac: HOST_A, interface: "Gi1/0/2", vlan: 10 }])).map((item) => item.vlan)).toEqual([10, 20]);
  });

  it("joins ARP tables by MAC, in numeric order, at most four addresses", () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ ip: `192.0.2.${10 - i}`, mac: HOST_A, interface: "Vlan10" }));
    const result = addressesByMac([many, [{ ip: "192.0.2.9", mac: HOST_A, interface: "Vlan10" }, { ip: "192.0.2.50", mac: HOST_B, interface: "Vlan10" }, { ip: "192.0.2.51", mac: "", interface: "" }]]);
    expect(result.get(HOST_A)).toEqual(["192.0.2.5", "192.0.2.6", "192.0.2.7", "192.0.2.8"]);
    expect(result.get(HOST_A)).toHaveLength(IPS_PER_MAC);
    expect(result.get(HOST_B)).toEqual(["192.0.2.50"]);
    expect(result.has("")).toBe(false);
  });

  it("reads a search as a MAC only when it looks like one", () => {
    expect(macSearch("0200.00AA.0001")).toBe("02:00:00:aa:00:01");
    expect(macSearch("02-00-00")).toBe("02:00:00");
    expect(macSearch("aa:bb")).toBe("aa:bb");
    expect(macSearch("020000aa0001")).toBe("02:00:00:aa:00:01");
    expect(macSearch("cafe")).toBe("");
    expect(macSearch("192.0.2.1")).toBe("");
    expect(macSearch("core1")).toBe("");
    expect(macSearch("a:b")).toBe("");
  });

  it("builds the per-VLAN credential without changing the original", () => {
    const v2c = { id: 1, name: "Lab", kind: "snmp_v2c", community: COMMUNITY } as Parameters<typeof perVlanCredential>[0];
    expect(perVlanCredential(v2c, 10)).toMatchObject({ community: `${COMMUNITY}@10` });
    expect(v2c).toMatchObject({ community: COMMUNITY });
    const v3 = { id: 2, name: "Lab v3", kind: "snmp_v3", username: "nerdpoll", context: "" } as unknown as Parameters<typeof perVlanCredential>[0];
    expect(perVlanCredential(v3, 20)).toMatchObject({ context: "vlan-20", username: "nerdpoll" });
  });
});

describe("migration 12", () => {
  it("adds collect_endpoints, off for every network, and an endpoints table that goes with its device", () => {
    const dir = mkdtempSync(joinPath(tmpdir(), "nerdpoll-migrate-"));
    try {
      const file = joinPath(dir, "nerdpoll.db");
      const old = new DatabaseSync(file);
      old.exec("CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
      for (const migration of MIGRATIONS.filter((item) => item.id <= 11)) {
        old.exec(migration.sql);
        old.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?)").run(migration.id, migration.name, "2026-01-01T00:00:00.000Z");
      }
      old.prepare("INSERT INTO networks (name, targets, created_at, updated_at) VALUES ('HQ', '192.0.2.0/24', 'now', 'now')").run();
      old.prepare("INSERT INTO devices (network_id, management_ip, sys_name, first_seen_at, last_seen_at, last_polled_at) VALUES (1, '192.0.2.1', 'sw1.example.com', 'now', 'now', 'now')").run();
      old.close();

      const db = new Database(file);
      expect(db.get("SELECT name, collect_endpoints FROM networks")).toEqual({ name: "HQ", collect_endpoints: 0 });
      db.run("INSERT INTO endpoints (device_id, interface, vlan, mac, first_seen_at, last_seen_at) VALUES (1, 'Gi1/0/5', 10, ?, 'now', 'now')", [HOST_A]);
      expect(() => db.run("INSERT INTO endpoints (device_id, interface, vlan, mac, first_seen_at, last_seen_at) VALUES (1, 'Gi1/0/6', 10, ?, 'now', 'now')", [HOST_A])).toThrow(/UNIQUE/);
      db.run("DELETE FROM devices WHERE id = 1");
      expect(db.all("SELECT * FROM endpoints")).toEqual([]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
