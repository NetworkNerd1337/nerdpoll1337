// The topology export (issue #72): GET /api/networks/:id/topology and GET /api/topology.
// One document per network, or several as one, built from stored data with the same
// link rules as the device page. Synthetic devices only: documentation addresses and
// example.com names. Hybrid links are checked in hybrid.test.ts, with the fake clouds.
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { TOPOLOGY_FORMAT, TOPOLOGY_SCHEMA_VERSION } from "../src/consumers/topology.js";
import { adminAgent, apiToken, fakeSnmpFactory, makeTestApp, syntheticDevice, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const COMMUNITY = "placeholder-community";
const EOS = "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8";

/** Two leaves joined by a two-port port-channel, and a VLAN on each. */
function leaf(n: number, peer: number) {
  return syntheticDevice({
    sysName: `leaf${n}.example.com`,
    sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48",
    sysDescr: EOS,
    community: COMMUNITY,
    interfaces: [
      { ifIndex: 47, name: "Ethernet47" },
      { ifIndex: 48, name: "Ethernet48" },
      { ifIndex: 1002000, name: "Port-Channel2000", type: 161 },
      { ifIndex: 999001, name: "Management1", ip: `192.0.2.5${n}` },
    ],
    bundles: [{ ifIndex: 1002000, members: [47, 48], via: "lag" }],
    lldp: [
      { localPort: 47, remoteName: `leaf${peer}.example.com`, remotePort: "Ethernet47", remoteIp: `192.0.2.5${peer}` },
      { localPort: 48, remoteName: `leaf${peer}.example.com`, remotePort: "Ethernet48", remoteIp: `192.0.2.5${peer}` },
    ],
  });
}

async function setup() {
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.51": leaf(1, 2), "192.0.2.52": leaf(2, 1), "198.51.100.9": leafAlone() }) });
  const admin = await adminAgent(test);
  const snmp = (await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } })).body.credential.id as number;
  const network = async (name: string, targets: string) => {
    const created = await admin.post("/api/networks").send({ name, targets, snmpCredentialIds: [snmp], snmpTimeoutMs: 250 });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.network.id as number;
    await admin.post(`/api/networks/${id}/scan`).send();
    await test!.ctx.discovery.idle();
    return id;
  };
  const leaves = await network("Leaves", "192.0.2.51-52");
  const branch = await network("Branch", "198.51.100.9");
  return { admin, leaves, branch };
}

function leafAlone() {
  return syntheticDevice({
    sysName: "br-sw1.example.com",
    sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48",
    sysDescr: EOS,
    community: COMMUNITY,
    interfaces: [{ ifIndex: 1, name: "Management1", ip: "198.51.100.9" }],
  });
}

type Topo = {
  format: string;
  schemaVersion: number;
  generatedAt: string;
  networks: { id: number; name: string; kind: string }[];
  devices: { id: number; name: string; networkId: number; status: string; staleSince: string | null; vendor: string; managementIp: string }[];
  interfaces: { deviceId: number; name: string; memberOf: string; ipv4: { address: string; prefix: number }[] }[];
  links: { kind: string; inferred: boolean; label: string; a: { deviceId: number; interface: string }; b: { deviceId: number | null; interface: string; external: unknown }; members: { a: string; b: string }[] }[];
  routingPeers: unknown[];
  vlans: unknown[];
  endpoints?: { deviceId: number; interface: string; vlan: number; mac: string; ips: string[] }[];
  leftOutStale: number;
};

describe("topology export", () => {
  it("gives one network's devices, interfaces, and links in one document, a port-channel as one link with its members", async () => {
    const { admin, leaves } = await setup();
    const res = await admin.get(`/api/networks/${leaves}/topology`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const topo = res.body as Topo;
    expect(topo.format).toBe(TOPOLOGY_FORMAT);
    expect(topo.schemaVersion).toBe(TOPOLOGY_SCHEMA_VERSION);
    expect(Number.isNaN(Date.parse(topo.generatedAt))).toBe(false);
    // No NerdGram connection: no diagram to link (#138).
    expect(topo.networks).toEqual([{ id: leaves, name: "Leaves", kind: "devices", nerdgram: [] }]);
    expect(topo.devices.map((device) => [device.name, device.managementIp, device.vendor, device.status, device.networkId])).toEqual([
      ["leaf1.example.com", "192.0.2.51", "Arista Networks", "up", leaves],
      ["leaf2.example.com", "192.0.2.52", "Arista Networks", "up", leaves],
    ]);
    const ids = Object.fromEntries(topo.devices.map((device) => [device.name, device.id]));
    // Every interface, not only those with an address or a link, with its bundle.
    expect(topo.interfaces.filter((item) => item.deviceId === ids["leaf1.example.com"]).map((item) => [item.name, item.memberOf])).toEqual([
      ["Ethernet47", "Port-Channel2000"],
      ["Ethernet48", "Port-Channel2000"],
      ["Management1", ""],
      ["Port-Channel2000", ""],
    ]);
    expect(topo.interfaces.find((item) => item.name === "Management1" && item.deviceId === ids["leaf2.example.com"])!.ipv4).toEqual([{ address: "192.0.2.52", prefix: 24 }]);
    // The bundle is one link, each end named once, with its member ports.
    expect(topo.links).toEqual([
      {
        kind: "lldp",
        inferred: false,
        label: "LAG, 2 members",
        a: { deviceId: ids["leaf1.example.com"], interface: "Port-Channel2000" },
        b: { deviceId: ids["leaf2.example.com"], interface: "Port-Channel2000", external: null },
        blocked: [],
        members: [
          { a: "Ethernet47", b: "Ethernet47" },
          { a: "Ethernet48", b: "Ethernet48" },
        ],
      },
    ]);
    expect(topo.leftOutStale).toBe(0);
    // Endpoints only when asked for.
    expect(topo.endpoints).toBeUndefined();
    // Nothing secret: no community, no credential.
    expect(JSON.stringify(topo)).not.toContain(COMMUNITY);
    expect(JSON.stringify(topo)).not.toContain("snmpCredential");

    // The same links as each device's own page.
    for (const device of topo.devices) {
      const page = (await admin.get(`/api/devices/${device.id}`)).body.links as { localInterface: string; remoteDeviceId: number | null; remoteInterface: string; label: string }[];
      const fromTopology = topo.links
        .filter((link) => link.a.deviceId === device.id || link.b.deviceId === device.id)
        .map((link) => (link.a.deviceId === device.id ? [link.a.interface, link.b.deviceId, link.b.interface, link.label] : [link.b.interface, link.a.deviceId, link.a.interface, link.label]));
      expect(fromTopology).toEqual(page.map((link) => [link.localInterface, link.remoteDeviceId, link.remoteInterface, link.label]));
    }
  });

  it("puts several networks in one document, each device once, and checks the ids it is given", async () => {
    const { admin, leaves, branch } = await setup();
    const res = await admin.get(`/api/topology?networkIds=${leaves},${branch},${leaves}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const topo = res.body as Topo;
    expect(topo.networks.map((network) => network.name)).toEqual(["Leaves", "Branch"]);
    expect(topo.devices.map((device) => device.name).sort()).toEqual(["br-sw1.example.com", "leaf1.example.com", "leaf2.example.com"]);
    expect(new Set(topo.devices.map((device) => device.id)).size).toBe(3);
    expect(topo.links).toHaveLength(1);

    expect((await admin.get(`/api/topology?networkIds=${leaves},999`)).status).toBe(404);
    for (const bad of ["", "networkIds=", "networkIds=1;2", `networkIds=${leaves}&omitStale=yes`, `networkIds=${leaves}&extra=1`]) {
      const answer = await admin.get(`/api/topology?${bad}`);
      expect(answer.status, bad).toBe(400);
      expect(answer.body.code).toBe("invalid");
    }
    expect((await admin.get("/api/networks/999/topology")).status).toBe(404);
    expect((await admin.get(`/api/networks/${leaves}/topology?format=csv`)).status).toBe(400);
  });

  it("leaves stale devices out when asked, and adds endpoints when asked", async () => {
    const { admin, leaves } = await setup();
    const db = test!.ctx.db;
    const leaf2 = db.get<{ id: number }>("SELECT id FROM devices WHERE sys_name = 'leaf2.example.com'")!.id;
    const leaf1 = db.get<{ id: number }>("SELECT id FROM devices WHERE sys_name = 'leaf1.example.com'")!.id;
    db.run("UPDATE devices SET stale_since = ? WHERE id = ?", ["2026-01-01T00:00:00.000Z", leaf2]);

    const kept = (await admin.get(`/api/networks/${leaves}/topology`)).body as Topo;
    expect(kept.devices.find((device) => device.id === leaf2)!.staleSince).toBe("2026-01-01T00:00:00.000Z");
    expect(kept.leftOutStale).toBe(0);

    const left = (await admin.get(`/api/networks/${leaves}/topology?omitStale=true`)).body as Topo;
    expect(left.devices.map((device) => device.id)).toEqual([leaf1]);
    expect(left.interfaces.every((item) => item.deviceId === leaf1)).toBe(true);
    expect(left.leftOutStale).toBe(1);
    // With its far end left out, leaf1's bundle reaches a neighbor at the edge, not a device in the document.
    expect(left.links.every((link) => link.b.deviceId !== leaf2)).toBe(true);

    db.run("INSERT INTO endpoints (device_id, interface, vlan, mac, ips, first_seen_at, last_seen_at) VALUES (?, 'Ethernet47', 10, '00:00:5e:00:53:01', '192.0.2.200', 'now', 'now')", [leaf1]);
    const withEndpoints = (await admin.get(`/api/networks/${leaves}/topology?endpoints=true`)).body as Topo;
    expect(withEndpoints.endpoints).toEqual([
      { deviceId: leaf1, interface: "Ethernet47", vlan: 10, mac: "00:00:5e:00:53:01", ips: ["192.0.2.200"], firstSeenAt: "now", lastSeenAt: "now" },
    ]);
  });

  it("answers a viewer's API token, the way a script reads it", async () => {
    const { admin, leaves } = await setup();
    const token = await apiToken(test!, admin, "viewer");
    const res = await request(test!.app).get(`/api/networks/${leaves}/topology`).set("Authorization", `Bearer ${token.secret}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((res.body as Topo).devices).toHaveLength(2);
    expect((await request(test!.app).get(`/api/networks/${leaves}/topology`)).status).toBe(401);
  });
});
