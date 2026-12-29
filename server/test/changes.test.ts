// Change history (#20 step 1, #36): what changed in a network between two
// scans, stored as change events and written to the scan log. Synthetic
// devices, a fake AWS account, and documentation addresses only.
import { afterEach, describe, expect, it } from "vitest";
import { ChangeStore } from "../src/changes/store.js";
import { Database } from "../src/db/database.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { CHANGE_KINDS, CHANGE_VALUE_MAX, describeChange, diffStates, summarizeChanges, type ChangeEvent, type NetworkState } from "../src/devices/changes.js";
import { OID } from "../src/discovery/collect.js";
import { fakeAwsFactory, LAB_AWS_ACCESS_KEY_ID, LAB_AWS_SECRET, labAwsAccount, labUsEast1 } from "./fakeAws.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type FakeAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

// --- diffStates -------------------------------------------------------------------

const EARLIER = "2026-01-01T00:00:00.000Z";
const SINCE = "2026-06-01T00:00:00.000Z";
const LATER = "2026-06-01T00:00:05.000Z";

function emptyState(): NetworkState {
  return { devices: new Map(), interfaces: new Map(), links: new Map(), peers: new Map() };
}

/** A state with one device (id 1, sw1) that has Ethernet1 up with 192.0.2.1/24. */
function baseState(): NetworkState {
  const state = emptyState();
  state.devices.set(1, { name: "sw1.example.com", status: "up", osVersion: "4.30.1F", serial: "LAB0001", firstSeenAt: EARLIER, stale: false });
  state.interfaces.set("1|Ethernet1", { deviceId: 1, name: "Ethernet1", oper: "up", addresses: "192.0.2.1/24" });
  return state;
}

const kinds = (events: ChangeEvent[]) => events.map((event) => event.kind);
const never = () => false;

describe("diffStates", () => {
  it("reports nothing when nothing changed", () => {
    expect(diffStates(baseState(), baseState(), SINCE, never)).toEqual([]);
  });

  it("gives a new device one device_found and takes its interfaces, links, and peers as its baseline", () => {
    const after = baseState();
    after.devices.get(1)!.firstSeenAt = LATER;
    after.peers.set("1|bgp||203.0.113.45", { deviceId: 1, text: "BGP 203.0.113.45 AS 64500", up: true });
    after.links.set("k", { a: 1, b: null, other: null, text: "Ethernet1 to ap1.example.com eth0 (LLDP)", hybrid: false });
    const events = diffStates(emptyState(), after, SINCE, never);
    expect(events).toEqual([{ kind: "device_found", deviceId: 1, otherDeviceId: null, deviceName: "sw1.example.com", subject: "", before: "", after: "up" }]);
  });

  it("calls a device first seen before the scan, new to this network, moved", () => {
    const events = diffStates(emptyState(), baseState(), SINCE, never);
    expect(kinds(events)).toEqual(["device_moved"]);
    expect(describeChange(events[0]!)).toBe("found here, moved from another network (up)");
  });

  it("reports a device gone from the network as removed only when NerdPoll no longer holds it", () => {
    const removed = diffStates(baseState(), emptyState(), SINCE, never);
    expect(removed).toEqual([{ kind: "device_removed", deviceId: null, otherDeviceId: null, deviceName: "sw1.example.com", subject: "", before: "up", after: "" }]);
    // Still held: it moved to another network, which records it there.
    expect(diffStates(baseState(), emptyState(), SINCE, () => true)).toEqual([]);
  });

  it("reports status, OS version, and serial number changes", () => {
    const after = baseState();
    Object.assign(after.devices.get(1)!, { status: "reachable", osVersion: "4.31.2F", serial: "LAB0002" });
    const events = diffStates(baseState(), after, SINCE, never);
    expect(events.map((event) => [event.kind, event.before, event.after])).toEqual([
      ["device_status", "up", "no management access"],
      ["os_changed", "4.30.1F", "4.31.2F"],
      ["serial_changed", "LAB0001", "LAB0002"],
    ]);
    expect(events.map(describeChange)).toEqual([
      "status up → no management access",
      "OS version 4.30.1F → 4.31.2F",
      "serial number LAB0001 → LAB0002: the hardware may have been replaced",
    ]);
  });

  it("does not report a value the scan could not read as a change", () => {
    const after = baseState();
    Object.assign(after.devices.get(1)!, { osVersion: "", serial: "" });
    after.interfaces.get("1|Ethernet1")!.oper = "";
    expect(diffStates(baseState(), after, SINCE, never)).toEqual([]);
    // A serial number read for the first time is not a replacement either.
    const before = baseState();
    before.devices.get(1)!.serial = "";
    expect(diffStates(before, baseState(), SINCE, never)).toEqual([]);
  });

  it("reports interfaces added, removed, up or down, and readdressed", () => {
    const after = baseState();
    after.interfaces.set("1|Ethernet2", { deviceId: 1, name: "Ethernet2", oper: "up", addresses: "" });
    after.interfaces.set("1|Ethernet1", { deviceId: 1, name: "Ethernet1", oper: "down", addresses: "" });
    const before = baseState();
    before.interfaces.set("1|Ethernet9", { deviceId: 1, name: "Ethernet9", oper: "up", addresses: "198.51.100.9/31" });
    const events = diffStates(before, after, SINCE, never);
    expect(events.map((event) => [event.kind, event.subject, event.before, event.after])).toEqual([
      ["interface_status", "Ethernet1", "up", "down"],
      ["interface_addresses", "Ethernet1", "192.0.2.1/24", "none"],
      ["interface_added", "Ethernet2", "", ""],
      ["interface_removed", "Ethernet9", "198.51.100.9/31", ""],
    ]);
    expect(events.map((event) => describeChange(event))).toEqual([
      "interface Ethernet1 up → down",
      "interface Ethernet1 addresses 192.0.2.1/24 → none",
      "interface Ethernet2 added",
      "interface Ethernet9 removed",
    ]);
  });

  it("reports links gained and lost, hybrid ones apart, with the far device", () => {
    const before = baseState();
    before.devices.set(2, { name: "sw2.example.com", status: "up", osVersion: "", serial: "", firstSeenAt: EARLIER, stale: false });
    before.links.set("lost", { a: 1, b: 2, other: 2, text: "Ethernet1 to sw2.example.com Ethernet1 (LLDP)", hybrid: false });
    before.links.set("cloud", { a: 1, b: null, other: 9, text: "Ethernet1 to prod-vpn tunnel 1 (BGP)", hybrid: true });
    const after = baseState();
    after.devices.set(2, { ...before.devices.get(2)! });
    after.links.set("gained", { a: 1, b: null, other: null, text: "Ethernet1 to ap1.example.com eth0 (LLDP)", hybrid: false });
    const events = diffStates(before, after, SINCE, never);
    expect(events.map((event) => [event.kind, event.deviceId, event.otherDeviceId, event.before, event.after])).toEqual([
      ["link_gained", 1, null, "", "up"],
      ["link_lost", 1, 2, "up", ""],
      ["hybrid_link_lost", 1, 9, "up", ""],
    ]);
    expect(describeChange(events[0]!)).toBe("link gained: Ethernet1 to ap1.example.com eth0 (LLDP)");
    expect(describeChange(events[2]!)).toBe("hybrid link lost: Ethernet1 to prod-vpn tunnel 1 (BGP)");
  });

  it("leaves out links whose polled far end is new or gone: that device's own event says it", () => {
    const before = baseState();
    const after = baseState();
    after.devices.set(2, { name: "sw2.example.com", status: "up", osVersion: "", serial: "", firstSeenAt: LATER, stale: false });
    after.links.set("new", { a: 1, b: 2, other: 2, text: "Ethernet1 to sw2.example.com Ethernet1 (LLDP)", hybrid: false });
    expect(kinds(diffStates(before, after, SINCE, never))).toEqual(["device_found"]);
    expect(kinds(diffStates(after, before, SINCE, never))).toEqual(["device_removed"]);
  });

  it("reports routing peers that come up, go down, or are no longer reported", () => {
    const before = baseState();
    before.peers.set("a", { deviceId: 1, text: "BGP 203.0.113.45 AS 64500", up: true });
    before.peers.set("b", { deviceId: 1, text: "OSPF 192.0.2.2", up: true });
    before.peers.set("c", { deviceId: 1, text: "BGP 203.0.113.46 AS 64501", up: false });
    const after = baseState();
    after.peers.set("a", { deviceId: 1, text: "BGP 203.0.113.45 AS 64500", up: false });
    after.peers.set("c", { deviceId: 1, text: "BGP 203.0.113.46 AS 64501", up: true });
    after.peers.set("d", { deviceId: 1, text: "BGP 2001:db8::1 AS 64502 in VRF CUST-A", up: true });
    after.peers.set("e", { deviceId: 1, text: "BGP 2001:db8::2 AS 64503", up: false });
    const events = diffStates(before, after, SINCE, never);
    expect(events.map((event) => [event.kind, event.subject, event.before, event.after])).toEqual([
      ["peer_down", "BGP 203.0.113.45 AS 64500", "up", "down"],
      ["peer_up", "BGP 203.0.113.46 AS 64501", "down", "up"],
      ["peer_up", "BGP 2001:db8::1 AS 64502 in VRF CUST-A", "", "up"],
      ["peer_down", "OSPF 192.0.2.2", "up", "gone"],
    ]);
    expect(events.map(describeChange)).toEqual([
      "routing peer BGP 203.0.113.45 AS 64500 down",
      "routing peer BGP 203.0.113.46 AS 64501 up",
      "routing peer BGP 2001:db8::1 AS 64502 in VRF CUST-A up",
      "routing peer OSPF 192.0.2.2 down: no longer reported",
    ]);
  });

  it("clips long values", () => {
    const after = baseState();
    after.devices.get(1)!.osVersion = "x".repeat(500);
    const [event] = diffStates(baseState(), after, SINCE, never);
    expect(event!.after).toHaveLength(CHANGE_VALUE_MAX);
    expect(event!.after.endsWith("…")).toBe(true);
  });
});

describe("summarizeChanges", () => {
  it("counts each kind, in a fixed order, singular or plural", () => {
    expect(summarizeChanges([{ kind: "link_lost" }, { kind: "device_found" }, { kind: "link_lost" }])).toBe("1 device found, 2 links lost");
    expect(summarizeChanges([])).toBe("");
  });

  it("has words for every kind", () => {
    for (const kind of CHANGE_KINDS) {
      expect(summarizeChanges([{ kind }])).toMatch(/^1 \w/);
      expect(describeChange({ kind, subject: "Ethernet1", before: "up", after: "down" })).not.toBe("");
    }
  });
});

// --- scans --------------------------------------------------------------------------

const COMMUNITY = "placeholder-community";
const SWITCH = "192.0.2.41";
const SWITCH2 = "192.0.2.42";

type SwitchSpec = { version?: string; serial?: string; extraPort?: boolean; ap?: boolean; peer?: boolean; e1Down?: boolean; e1Address?: string; bgp?: number | null };

/** A switch whose parts the tests change between scans. */
function sw(spec: SwitchSpec = {}): FakeAgent {
  const agent = syntheticDevice({
    sysName: "sw41.example.com",
    sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48",
    sysDescr: `Arista Networks EOS version ${spec.version ?? "4.30.1F"} running on an Arista Networks DCS-7050SX3-48YC8`,
    community: COMMUNITY,
    model: "DCS-7050SX3-48YC8",
    serial: spec.serial ?? "LAB0000Y041",
    interfaces: [
      { ifIndex: 1, name: "Ethernet1", ip: spec.e1Address ?? "198.51.100.1", mask: "255.255.255.254" },
      ...(spec.extraPort ? [{ ifIndex: 2, name: "Ethernet2" }] : []),
      { ifIndex: 100, name: "Management1", ip: SWITCH },
    ],
    lldp: [
      ...(spec.ap ? [{ localPort: 2, remoteName: "ap41.example.com", remotePort: "eth0" }] : []),
      ...(spec.peer ? [{ localPort: 1, remoteName: "sw42.example.com", remotePort: "Ethernet1", remoteIp: SWITCH2 }] : []),
    ],
    bgp: spec.bgp === null ? [] : [{ remote: "203.0.113.45", as: 64500, state: spec.bgp ?? 6 }],
  });
  if (spec.e1Down) agent.values.set(`${OID.ifOperStatus}.1`, 2);
  return agent;
}

async function setup(agents: Record<string, FakeAgent>) {
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents) });
  const admin = await adminAgent(test);
  const credential = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
  return { admin, credentialId: credential.body.credential.id as number };
}

type Admin = Awaited<ReturnType<typeof setup>>["admin"];

async function createNetwork(admin: Admin, credentialId: number, name = "Changes", targets = SWITCH): Promise<number> {
  const created = await admin.post("/api/networks").send({ name, targets, snmpTimeoutMs: 250, snmpCredentialIds: [credentialId] });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.network.id as number;
}

async function scan(admin: Admin, networkId: number): Promise<{ runId: number; log: string }> {
  const started = await admin.post(`/api/networks/${networkId}/scan`).send();
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  await test!.ctx.discovery.idle();
  const run = await admin.get(`/api/scans/${started.body.run.id}`);
  expect(run.body.run.status, run.body.log).toBe("completed");
  return { runId: run.body.run.id as number, log: run.body.log as string };
}

/** The lines of a log from the change summary on. */
function changeLines(log: string): string[] {
  const lines = log.split("\n").map((line) => line.replace(/^\d\d:\d\d:\d\d /, ""));
  const start = lines.findIndex((line) => line.startsWith("Changes since the last scan") || line.startsWith("No changes since the last scan"));
  expect(start, log).toBeGreaterThanOrEqual(0);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => !line.startsWith("  "));
  return [lines[start]!, ...(end === -1 ? rest : rest.slice(0, end))];
}

describe("change history in scans", () => {
  it("records what changed between scans, logs it, and finds nothing when nothing changed", async () => {
    const agents: Record<string, FakeAgent> = { [SWITCH]: sw() };
    const { admin, credentialId } = await setup(agents);
    const networkId = await createNetwork(admin, credentialId);

    const first = await scan(admin, networkId);
    expect(changeLines(first.log)).toEqual(["Changes since the last scan: 1 device found.", "  sw41.example.com: found, new to NerdPoll (up)."]);

    agents[SWITCH] = sw({ version: "4.31.2F", extraPort: true, ap: true });
    const second = await scan(admin, networkId);
    expect(changeLines(second.log)).toEqual([
      "Changes since the last scan: 1 OS version changed, 1 interface added, 1 link gained.",
      "  sw41.example.com: OS version 4.30.1F → 4.31.2F.",
      "  sw41.example.com: interface Ethernet2 added.",
      "  sw41.example.com: link gained: Ethernet2 to ap41 eth0 (LLDP).",
    ]);
    const deviceId = test!.ctx.devices.byIp(SWITCH)!.id;
    const rows = test!.ctx.changes.forRun(second.runId);
    expect(rows.map(({ network_id, run_id, device_id, other_device_id, device_name, kind, subject, before, after }) => ({ network_id, run_id, device_id, other_device_id, device_name, kind, subject, before, after }))).toEqual([
      { network_id: networkId, run_id: second.runId, device_id: deviceId, other_device_id: null, device_name: "sw41.example.com", kind: "os_changed", subject: "", before: "4.30.1F", after: "4.31.2F" },
      { network_id: networkId, run_id: second.runId, device_id: deviceId, other_device_id: null, device_name: "sw41.example.com", kind: "interface_added", subject: "Ethernet2", before: "", after: "" },
      { network_id: networkId, run_id: second.runId, device_id: deviceId, other_device_id: null, device_name: "sw41.example.com", kind: "link_gained", subject: "Ethernet2 to ap41 eth0 (LLDP)", before: "", after: "up" },
    ]);
    expect(new Set(rows.map((row) => row.at)).size).toBe(1);

    const third = await scan(admin, networkId);
    expect(changeLines(third.log)).toEqual(["No changes since the last scan."]);
    expect(test!.ctx.changes.forRun(third.runId)).toEqual([]);

    // Taken away again.
    agents[SWITCH] = sw({ version: "4.31.2F" });
    expect(changeLines((await scan(admin, networkId)).log)).toEqual([
      "Changes since the last scan: 1 interface removed, 1 link lost.",
      "  sw41.example.com: interface Ethernet2 removed.",
      "  sw41.example.com: link lost: Ethernet2 to ap41 eth0 (LLDP).",
    ]);
  });

  it("records interface and routing peer changes, and a device that stops answering", async () => {
    const agents: Record<string, FakeAgent> = { [SWITCH]: sw() };
    const { admin, credentialId } = await setup(agents);
    const networkId = await createNetwork(admin, credentialId);
    await scan(admin, networkId);

    agents[SWITCH] = sw({ e1Down: true, e1Address: "198.51.100.3", bgp: 3, serial: "LAB0000Y042" });
    expect(changeLines((await scan(admin, networkId)).log)).toEqual([
      "Changes since the last scan: 1 serial number changed, 1 interface status change, 1 interface address change, 1 routing peer down.",
      "  sw41.example.com: serial number LAB0000Y041 → LAB0000Y042: the hardware may have been replaced.",
      "  sw41.example.com: interface Ethernet1 up → down.",
      "  sw41.example.com: interface Ethernet1 addresses 198.51.100.1/31 → 198.51.100.3/31.",
      "  sw41.example.com: routing peer BGP 203.0.113.45 AS 64500 down.",
    ]);

    agents[SWITCH] = sw({ serial: "LAB0000Y042" });
    expect(changeLines((await scan(admin, networkId)).log)).toEqual([
      "Changes since the last scan: 1 interface status change, 1 interface address change, 1 routing peer up.",
      "  sw41.example.com: interface Ethernet1 down → up.",
      "  sw41.example.com: interface Ethernet1 addresses 198.51.100.3/31 → 198.51.100.1/31.",
      "  sw41.example.com: routing peer BGP 203.0.113.45 AS 64500 up.",
    ]);

    agents[SWITCH] = sw({ serial: "LAB0000Y042", bgp: null });
    expect(changeLines((await scan(admin, networkId)).log)).toEqual([
      "Changes since the last scan: 1 routing peer down.",
      "  sw41.example.com: routing peer BGP 203.0.113.45 AS 64500 down: no longer reported.",
    ]);

    delete agents[SWITCH];
    expect(changeLines((await scan(admin, networkId)).log)).toEqual(["Changes since the last scan: 1 status change.", "  sw41.example.com: status up → unreachable."]);
  });

  it("records a device found by another network's scan as moved, not found", async () => {
    const agents: Record<string, FakeAgent> = { [SWITCH]: sw() };
    const { admin, credentialId } = await setup(agents);
    await scan(admin, await createNetwork(admin, credentialId, "First"));
    const second = await createNetwork(admin, credentialId, "Second");
    expect(changeLines((await scan(admin, second)).log)).toEqual([
      "Changes since the last scan: 1 device moved here from another network.",
      "  sw41.example.com: found here, moved from another network (up).",
    ]);
  });

  it("keeps a removed device's name in its history, and never stores the community", async () => {
    const agents: Record<string, FakeAgent> = { [SWITCH]: sw() };
    const { admin, credentialId } = await setup(agents);
    const networkId = await createNetwork(admin, credentialId);
    const { runId } = await scan(admin, networkId);
    const deviceId = test!.ctx.devices.byIp(SWITCH)!.id;
    expect((await admin.delete(`/api/devices/${deviceId}`)).status).toBe(200);
    expect(test!.ctx.changes.forRun(runId).map((row) => [row.device_id, row.device_name, row.kind])).toEqual([[null, "sw41.example.com", "device_found"]]);
    expect(JSON.stringify(test!.ctx.db.all("SELECT * FROM change_events"))).not.toContain(COMMUNITY);
  });

  it("deletes history past its retention, and logs how much", async () => {
    const agents: Record<string, FakeAgent> = { [SWITCH]: sw() };
    const { admin, credentialId } = await setup(agents);
    const networkId = await createNetwork(admin, credentialId);
    const old = new Date(Date.now() - 91 * 86400000).toISOString();
    const recent = new Date(Date.now() - 89 * 86400000).toISOString();
    for (const at of [old, old, recent]) {
      test!.ctx.db.run("INSERT INTO change_events (at, network_id, device_name, kind) VALUES (?, ?, 'old.example.com', 'device_found')", [at, networkId]);
    }
    const { log } = await scan(admin, networkId);
    expect(log).toContain("2 changes older than 90 days were deleted from the change history.");
    expect(test!.ctx.db.all("SELECT at FROM change_events WHERE device_name = 'old.example.com'")).toEqual([{ at: recent }]);

    expect((await admin.put("/api/settings").send({ changeRetentionDays: 30 })).status).toBe(200);
    expect(await scan(admin, networkId).then((result) => result.log)).toContain("1 change older than 30 days was deleted from the change history.");
  });

  it("records a cloud resource that is gone as removed", async () => {
    const account = labAwsAccount();
    account.regions = { "us-east-1": labUsEast1() };
    test = await makeTestApp({ awsApi: fakeAwsFactory([account]) });
    const admin = await adminAgent(test);
    const credential = await admin.post("/api/credentials").send({ kind: "aws", name: "Lab AWS", username: LAB_AWS_ACCESS_KEY_ID, secrets: { secret: LAB_AWS_SECRET } });
    const created = await admin.post("/api/networks").send({ name: "AWS prod", kind: "aws", cloudCredentialId: credential.body.credential.id, cloudScope: "us-east-1" });
    const networkId = created.body.network.id as number;
    const first = await scan(admin, networkId);
    expect(changeLines(first.log)[0]).toMatch(/^Changes since the last scan: \d+ devices found\.$/);

    const region = account.regions["us-east-1"] as ReturnType<typeof labUsEast1>;
    region.natGateways = [];
    const second = await scan(admin, networkId);
    const lines = changeLines(second.log);
    expect(lines[0]).toMatch(/^Changes since the last scan: 1 device removed(, .*)?\.$/);
    expect(lines).toContain("  prod-nat: removed: the scan no longer reports it.");
    expect(test!.ctx.changes.forRun(second.runId).find((row) => row.kind === "device_removed")).toMatchObject({ device_id: null, device_name: "prod-nat", before: "up" });
  });
});

describe("change history settings", () => {
  it("keeps 90 days by default and takes 1 to 3650", async () => {
    test = await makeTestApp({});
    const admin = await adminAgent(test);
    expect((await admin.get("/api/settings")).body.settings.changeRetentionDays).toBe(90);
    expect((await admin.put("/api/settings").send({ changeRetentionDays: 0 })).status).toBe(400);
    expect((await admin.put("/api/settings").send({ changeRetentionDays: 3651 })).status).toBe(400);
    expect((await admin.put("/api/settings").send({ changeRetentionDays: 1.5 })).status).toBe(400);
    expect((await admin.put("/api/settings").send({ changeRetentionDays: 3650 })).body.settings.changeRetentionDays).toBe(3650);
    const viewer = await userAgent(test, admin);
    expect((await viewer.agent.put("/api/settings").send({ changeRetentionDays: 7 })).status).toBe(403);
  });
});

describe("migration 13", () => {
  it("adds the change history table, and a deleted network or device leaves its rows with a name", () => {
    const db = new Database(":memory:");
    expect(MIGRATIONS.find((migration) => migration.id === 13)?.name).toBe("Change history");
    const at = "2026-01-01T00:00:00.000Z";
    db.run("INSERT INTO networks (id, name, targets, created_at, updated_at) VALUES (1, 'HQ', '192.0.2.0/24', ?, ?)", [at, at]);
    db.run("INSERT INTO devices (id, network_id, management_ip, sys_name, first_seen_at, last_seen_at, last_polled_at) VALUES (7, 1, '192.0.2.1', 'core1', ?, ?, ?)", [at, at, at]);
    new ChangeStore(db).record(
      [{ kind: "os_changed", deviceId: 7, otherDeviceId: 7, deviceName: "core1", subject: "", before: "17.9", after: "17.12" }],
      { networkId: 1, runId: 3 },
      at,
    );
    db.run("DELETE FROM devices WHERE id = 7");
    db.run("DELETE FROM networks WHERE id = 1");
    expect(db.all("SELECT at, network_id, run_id, device_id, other_device_id, device_name, kind, subject, before, after FROM change_events")).toEqual([
      { at, network_id: null, run_id: 3, device_id: null, other_device_id: null, device_name: "core1", kind: "os_changed", subject: "", before: "17.9", after: "17.12" },
    ]);
    db.close();
  });
});

// --- viewing changes (#38) -------------------------------------------------------

/** A second switch that reports nothing of its own. */
const sw42 = (): FakeAgent =>
  syntheticDevice({
    sysName: "sw42.example.com",
    sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48",
    sysDescr: "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8",
    community: COMMUNITY,
    interfaces: [{ ifIndex: 1, name: "Ethernet1", ip: SWITCH2 }],
  });

type Listed = { items: { id: number; at: string; networkId: number; networkName: string; runId: number | null; deviceId: number | null; deviceName: string; otherDeviceId: number | null; kind: string; subject: string; before: string; after: string; description: string }[]; total: number; page: number; pageSize: number; counts: Record<string, number>; summary: string };

/** Two scans of two switches: the first finds both, the second finds sw41 upgraded with a link to sw42. */
async function history() {
  const agents: Record<string, FakeAgent> = { [SWITCH]: sw(), [SWITCH2]: sw42() };
  const { admin, credentialId } = await setup(agents);
  const networkId = await createNetwork(admin, credentialId, "Changes", `${SWITCH}\n${SWITCH2}`);
  const first = await scan(admin, networkId);
  agents[SWITCH] = sw({ version: "4.31.2F", extraPort: true, ap: true, peer: true });
  const second = await scan(admin, networkId);
  return { admin, credentialId, networkId, agents, first: first.runId, second: second.runId, sw41: test!.ctx.devices.byIp(SWITCH)!.id, sw42: test!.ctx.devices.byIp(SWITCH2)!.id };
}

const list = async (admin: Admin, search = "") => {
  const answer = await admin.get(`/api/changes${search}`);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body as Listed;
};
const describeItems = (body: Listed) => body.items.map((item) => `${item.deviceName}: ${item.description}`);

describe("GET /api/changes", () => {
  it("lists every change, newest scan first and in the order each scan found them, with counts by kind", async () => {
    const { admin, networkId, first, second, sw41, sw42 } = await history();
    const body = await list(admin);
    expect(describeItems(body)).toEqual([
      "sw41.example.com: OS version 4.30.1F → 4.31.2F",
      "sw41.example.com: interface Ethernet2 added",
      "sw41.example.com: link gained: Ethernet1 to sw42.example.com Ethernet1 (LLDP)",
      "sw41.example.com: link gained: Ethernet2 to ap41 eth0 (LLDP)",
      "sw41.example.com: found, new to NerdPoll (up)",
      "sw42.example.com: found, new to NerdPoll (up)",
    ]);
    expect(body.total).toBe(6);
    expect(body.counts).toEqual({ device_found: 2, os_changed: 1, interface_added: 1, link_gained: 2 });
    expect(body.summary).toBe("2 devices found, 1 OS version changed, 1 interface added, 2 links gained");
    expect(body.items[2]).toMatchObject({ networkId, networkName: "Changes", runId: second, deviceId: sw41, otherDeviceId: sw42, kind: "link_gained", before: "", after: "up" });
    expect(body.items[4]).toMatchObject({ runId: first, deviceId: sw41, otherDeviceId: null, kind: "device_found", subject: "", after: "up" });
    expect(body.items[0]!.at >= body.items[4]!.at).toBe(true);
  });

  it("filters by network, device (either end of a link), scan run, kind, and time, and pages", async () => {
    const { admin, credentialId, networkId, first, second, sw42 } = await history();
    const other = await createNetwork(admin, credentialId, "Elsewhere", "192.0.2.99");
    expect((await list(admin, `?networkId=${networkId}`)).total).toBe(6);
    expect((await list(admin, `?networkId=${other}`)).total).toBe(0);

    expect(describeItems(await list(admin, `?deviceId=${sw42}`))).toEqual([
      "sw41.example.com: link gained: Ethernet1 to sw42.example.com Ethernet1 (LLDP)",
      "sw42.example.com: found, new to NerdPoll (up)",
    ]);
    expect((await list(admin, `?runId=${first}`)).summary).toBe("2 devices found");
    expect((await list(admin, `?runId=${second}`)).total).toBe(4);
    expect((await list(admin, "?kind=link_gained,os_changed")).counts).toEqual({ os_changed: 1, link_gained: 2 });

    // Times: since is inclusive, until exclusive, and any offset is understood.
    const all = await list(admin);
    const newest = all.items[0]!.at;
    expect((await list(admin, `?since=${encodeURIComponent(newest)}`)).total).toBe(4);
    expect((await list(admin, `?until=${encodeURIComponent(newest)}`)).total).toBe(2);
    // The same instant written at +01:00.
    const plusOne = new Date(Date.parse(newest) + 3600_000).toISOString().replace(/Z$/, "+01:00");
    expect((await list(admin, `?since=${encodeURIComponent(plusOne)}`)).total).toBe(4);
    expect((await list(admin, "?since=2999-01-01T00:00:00Z")).total).toBe(0);

    const page2 = await list(admin, "?pageSize=5&page=2");
    expect(page2).toMatchObject({ page: 2, pageSize: 5, total: 6 });
    expect(describeItems(page2)).toEqual(["sw42.example.com: found, new to NerdPoll (up)"]);
  });

  it("latest=true lists only each network's most recent finished scan", async () => {
    const { admin, agents, credentialId, networkId, second } = await history();
    // Another network, scanned once: its one scan is its latest.
    agents["192.0.2.43"] = syntheticDevice({ sysName: "sw43.example.com", sysObjectId: "1.3.6.1.4.1.30065.1", sysDescr: "Arista Networks EOS version 4.30.1F", community: COMMUNITY, interfaces: [{ ifIndex: 1, name: "Ethernet1", ip: "192.0.2.43" }] });
    const other = await createNetwork(admin, credentialId, "Other", "192.0.2.43");
    const otherRun = (await scan(admin, other)).runId;
    const latest = await list(admin, "?latest=true");
    expect(new Set(latest.items.map((item) => item.runId))).toEqual(new Set([second, otherRun]));
    expect(latest.total).toBe(5);
    // A scan that finds nothing makes "since the last scan" empty for its network.
    await scan(admin, networkId);
    expect((await list(admin, `?latest=true&networkId=${networkId}`)).total).toBe(0);
    expect((await list(admin, "?latest=false")).total).toBe(7);
  });

  it("keeps a change after its scan run is pruned from scan history, without the run", async () => {
    const { admin, first } = await history();
    test!.ctx.db.run("DELETE FROM scan_runs WHERE id = ?", [first]);
    const body = await list(admin);
    expect(body.total).toBe(6);
    expect(body.items.filter((item) => item.runId === null).map((item) => item.deviceName)).toEqual(["sw41.example.com", "sw42.example.com"]);
  });

  it("refuses unknown kinds, bad times, and unknown parameters", async () => {
    test = await makeTestApp({});
    const admin = await adminAgent(test);
    for (const search of ["?kind=device_found,nonsense", "?since=yesterday", "?until=2026-13-01T00:00:00Z", "?latest=yes", "?pageSize=500", "?color=red"]) {
      expect((await admin.get(`/api/changes${search}`)).status, search).toBe(400);
    }
    expect(await list(admin)).toMatchObject({ items: [], total: 0, counts: {}, summary: "" });
  });

  it("is open to viewers, who see the same changes", async () => {
    const { admin } = await history();
    const viewer = await userAgent(test!, admin);
    const answer = await viewer.agent.get("/api/changes");
    expect(answer.status).toBe(200);
    expect(answer.body.total).toBe(6);
  });
});

describe("GET /api/changes/export.csv", () => {
  it("exports the filtered changes, neutralizes formulas, and is audited", async () => {
    const { admin, networkId, sw42 } = await history();
    test!.ctx.db.run("INSERT INTO change_events (at, network_id, device_name, kind, subject) VALUES (?, ?, '=cmd|calc', 'device_removed', '')", [new Date().toISOString(), networkId]);
    const answer = await admin.get(`/api/changes/export.csv?deviceId=${sw42}`);
    expect(answer.status).toBe(200);
    expect(answer.headers["content-type"]).toMatch(/^text\/csv/);
    expect(answer.headers["content-disposition"]).toBe('attachment; filename="nerdpoll-changes.csv"');
    const lines = answer.text.trimEnd().split("\r\n");
    expect(lines[0]).toBe("at,networkName,deviceName,kind,description,subject,before,after,runId,source,cryptoScanId");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toMatch(/,Changes,sw41.example.com,link_gained,link gained: Ethernet1 to sw42.example.com Ethernet1 \(LLDP\),Ethernet1 to sw42.example.com Ethernet1 \(LLDP\),,up,\d+,scan,$/);

    const everything = (await admin.get("/api/changes/export.csv?kind=device_removed")).text.trimEnd().split("\r\n");
    expect(everything[1]).toContain(",'=cmd|calc,device_removed,removed: the scan no longer reports it,");
    expect((await admin.get("/api/changes/export.csv?page=2")).status).toBe(400);

    const audit = await admin.get("/api/audit?search=change.export");
    expect(audit.body.items.map((item: { action: string; detail: string }) => [item.action, item.detail])).toEqual([
      ["change.export", "1 rows"],
      ["change.export", "2 rows"],
    ]);
  });
});

describe("scan run change summary", () => {
  it("each finished run has how many changes it found and their summary; a run with none has 0", async () => {
    const { admin, first, second, networkId } = await history();
    const run = async (id: number) => (await admin.get(`/api/scans/${id}`)).body.run;
    expect(await run(first)).toMatchObject({ changeCount: 2, changeSummary: "2 devices found" });
    expect(await run(second)).toMatchObject({ changeCount: 4, changeSummary: "1 OS version changed, 1 interface added, 2 links gained" });
    const third = await scan(admin, networkId);
    expect(await run(third.runId)).toMatchObject({ changeCount: 0, changeSummary: "" });
    const listed = await admin.get(`/api/scans?networkId=${networkId}`);
    expect(listed.body.items.map((item: { changeCount: number; changeSummary: string }) => [item.changeCount, item.changeSummary])).toEqual([
      [0, ""],
      [4, "1 OS version changed, 1 interface added, 2 links gained"],
      [2, "2 devices found"],
    ]);
  });

  it("migration 14 leaves runs from before change history with no count", () => {
    const db = new Database(":memory:");
    expect(MIGRATIONS.find((migration) => migration.id === 14)?.name).toBe("Change summary on scan runs");
    const at = "2026-01-01T00:00:00.000Z";
    db.run("INSERT INTO networks (id, name, targets, created_at, updated_at) VALUES (1, 'HQ', '192.0.2.0/24', ?, ?)", [at, at]);
    db.run("INSERT INTO scan_runs (id, network_id, trigger, status, created_at) VALUES (1, 1, 'manual', 'completed', ?)", [at]);
    expect(db.get("SELECT change_count, change_summary FROM scan_runs WHERE id = 1")).toEqual({ change_count: null, change_summary: "" });
    db.close();
  });
});
