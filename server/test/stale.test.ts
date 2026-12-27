// Stale devices (#20 step 3, #40): a network's devices that have not answered
// for its Stale after days are marked stale, those past Remove after are
// removed, both only after a completed scan, and a network can leave its stale
// devices out of NerdGram diagrams.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { Database } from "../src/db/database.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { describeChange, diffStates, summarizeChanges, type NetworkState } from "../src/devices/changes.js";
import { withoutStale } from "../src/devices/store.js";
import type { SnmpClientFactory } from "../src/discovery/snmp.js";
import { fakeAwsFactory, LAB_AWS_ACCESS_KEY_ID, LAB_AWS_SECRET, labAwsAccount } from "./fakeAws.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type FakeAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
let server: Server | undefined;

afterEach(async () => {
  await test?.close();
  test = undefined;
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

const COMMUNITY = "placeholder-community";
const TOKEN = "ngp_placeholder_stale_token";
const SW1 = "192.0.2.51";
const SW2 = "192.0.2.52";
const DAY = 86_400_000;

/** sw51 reports sw52 over LLDP unless peer is false; sw52 reports nothing. */
const sw = (n: 1 | 2, peer = true): FakeAgent =>
  syntheticDevice({
    sysName: `sw5${n}.example.com`,
    sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48",
    sysDescr: "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8",
    community: COMMUNITY,
    interfaces: [{ ifIndex: 1, name: "Management1", ip: n === 1 ? SW1 : SW2 }],
    lldp: n === 1 && peer ? [{ localPort: 1, remoteName: "sw52.example.com", remotePort: "Management1", remoteIp: SW2 }] : [],
  });

async function setup(agents: Record<string, FakeAgent>, snmpFactory: SnmpClientFactory = fakeSnmpFactory(agents)) {
  test = await makeTestApp({ snmpFactory });
  const admin = await adminAgent(test);
  const credential = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
  return { admin, credentialId: credential.body.credential.id as number };
}

type Admin = Awaited<ReturnType<typeof setup>>["admin"];

const networkBody = (credentialId: number, fields: Record<string, unknown> = {}) => ({
  name: "Ageing",
  targets: `${SW1}\n${SW2}`,
  snmpTimeoutMs: 250,
  snmpCredentialIds: [credentialId],
  staleAfterDays: 30,
  removeAfterDays: 60,
  ...fields,
});

async function scan(admin: Admin, networkId: number, status = "completed"): Promise<{ runId: number; log: string }> {
  const started = await admin.post(`/api/networks/${networkId}/scan`).send();
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  await test!.ctx.discovery.idle();
  const run = await admin.get(`/api/scans/${started.body.run.id}`);
  expect(run.body.run.status, run.body.log).toBe(status);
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

/** Pretend a device was last seen `days` ago. */
function lastSeen(ip: string, days: number): void {
  test!.ctx.db.run("UPDATE devices SET last_seen_at = ? WHERE management_ip = ?", [new Date(Date.now() - days * DAY).toISOString(), ip]);
}

describe("stale and seen-again events", () => {
  const state = (stale: boolean): NetworkState => ({
    devices: new Map([[1, { name: "sw1.example.com", status: "unreachable", osVersion: "", serial: "", firstSeenAt: "2026-01-01T00:00:00.000Z", stale }]]),
    interfaces: new Map(),
    links: new Map(),
    peers: new Map(),
  });
  const since = "2026-06-01T00:00:00.000Z";
  const never = () => false;

  it("names the timer that made a device stale, and says when it is seen again", () => {
    const stale = diffStates(state(false), state(true), since, never, { staleDays: 30, removeDays: 0, removed: new Set() });
    expect(stale.map((event) => [event.kind, event.deviceId, event.after])).toEqual([["device_stale", 1, "not seen in the last 30 days"]]);
    expect(describeChange(stale[0]!)).toBe("stale: not seen in the last 30 days");
    const again = diffStates(state(true), { ...state(false), devices: new Map([[1, { ...state(false).devices.get(1)!, status: "up" }]]) }, since, never);
    expect(again.map((event) => event.kind)).toEqual(["device_status", "device_seen_again"]);
    expect(describeChange(again[1]!)).toBe("seen again after being stale (up)");
    expect(summarizeChanges([...stale, ...again])).toBe("1 status change, 1 device went stale, 1 stale device seen again");
  });

  it("says why ageing removed a device, and keeps the old wording otherwise", () => {
    const empty: NetworkState = { devices: new Map(), interfaces: new Map(), links: new Map(), peers: new Map() };
    const [aged] = diffStates(state(true), empty, since, never, { staleDays: 30, removeDays: 60, removed: new Set([1]) });
    expect(aged).toMatchObject({ kind: "device_removed", deviceId: null, deviceName: "sw1.example.com", before: "unreachable", after: "not seen in the last 60 days" });
    expect(describeChange(aged!)).toBe("removed: not seen in the last 60 days");
    const [plain] = diffStates(state(true), empty, since, never);
    expect(describeChange(plain!)).toBe("removed: the scan no longer reports it");
  });
});

describe("ageing in scans", () => {
  it("marks a silent device stale, sees it again, then removes it, with events, log lines, and the device list", async () => {
    const agents: Record<string, FakeAgent> = { [SW1]: sw(1), [SW2]: sw(2) };
    const { admin, credentialId } = await setup(agents);
    const created = await admin.post("/api/networks").send(networkBody(credentialId));
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.network).toMatchObject({ staleAfterDays: 30, removeAfterDays: 60, omitStale: false });
    const networkId = created.body.network.id as number;
    await scan(admin, networkId);
    const sw2 = test!.ctx.devices.byIp(SW2)!.id;

    // sw52 stops answering, and was last seen 31 days ago. Its neighbor no longer sees it.
    delete agents[SW2];
    agents[SW1] = sw(1, false);
    lastSeen(SW2, 31);
    const second = await scan(admin, networkId);
    expect(changeLines(second.log)).toEqual([
      "Changes since the last scan: 1 status change, 1 device went stale, 1 link lost.",
      "  sw52.example.com: status up → unreachable.",
      "  sw52.example.com: stale: not seen in the last 30 days.",
      "  sw51.example.com: link lost: Management1 to sw52.example.com Management1 (LLDP).",
    ]);
    const staleList = await admin.get("/api/devices?stale=true");
    expect(staleList.body.items.map((item: { id: number }) => item.id)).toEqual([sw2]);
    expect(staleList.body.items[0].staleSince).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect((await admin.get("/api/devices?stale=false")).body.items.map((item: { name: string }) => item.name)).toEqual(["sw51.example.com"]);
    expect((await admin.get("/api/devices?stale=maybe")).status).toBe(400);
    expect((await admin.get(`/api/devices/${sw2}`)).body.device.staleSince).not.toBeNull();
    const csv = (await admin.get("/api/devices/export.csv?stale=true")).text;
    expect(csv.split("\r\n")[0]).toMatch(/,lastSeenAt,staleSince$/);
    expect(csv).toContain("sw52.example.com");

    // A scan after that does not mark it again.
    expect(changeLines((await scan(admin, networkId)).log)).toEqual(["No changes since the last scan."]);

    // It answers again.
    agents[SW2] = sw(2);
    agents[SW1] = sw(1);
    const third = await scan(admin, networkId);
    expect(changeLines(third.log)).toEqual([
      "Changes since the last scan: 1 status change, 1 stale device seen again, 1 link gained.",
      "  sw52.example.com: status unreachable → up.",
      "  sw52.example.com: seen again after being stale (up).",
      "  sw51.example.com: link gained: Management1 to sw52.example.com Management1 (LLDP).",
    ]);
    expect(test!.ctx.devices.byId(sw2)!.stale_since).toBeNull();

    // Silent again, and now past Remove after: removed in one step, stale or not.
    delete agents[SW2];
    agents[SW1] = sw(1, false);
    lastSeen(SW2, 61);
    const fourth = await scan(admin, networkId);
    expect(changeLines(fourth.log)).toEqual([
      "Changes since the last scan: 1 device removed.",
      "  sw52.example.com: removed: not seen in the last 60 days.",
    ]);
    expect(test!.ctx.devices.byId(sw2)).toBeUndefined();
    const changes = await admin.get(`/api/changes?networkId=${networkId}&kind=device_stale,device_seen_again,device_removed&pageSize=10`);
    expect(changes.body.items.map((item: { kind: string; deviceName: string; description: string }) => [item.kind, item.deviceName, item.description])).toEqual([
      ["device_removed", "sw52.example.com", "removed: not seen in the last 60 days"],
      ["device_seen_again", "sw52.example.com", "seen again after being stale (up)"],
      ["device_stale", "sw52.example.com", "stale: not seen in the last 30 days"],
    ]);
  });

  it("does not age devices after a failed or cancelled scan, or when the timers are off", async () => {
    const agents: Record<string, FakeAgent> = { [SW1]: sw(1), [SW2]: sw(2) };
    // While gate is set, every SNMP request waits for it: a scan is still running when it is cancelled.
    let gate: Promise<void> | undefined;
    const inner = fakeSnmpFactory(agents);
    const gated: SnmpClientFactory = (host, credential, options) => {
      const client = inner(host, credential, options);
      return {
        get: async (oids) => (await gate, client.get(oids)),
        walk: async (oid, maxRows) => (await gate, client.walk(oid, maxRows)),
        close: () => client.close(),
      };
    };
    const { admin, credentialId } = await setup(agents, gated);
    const networkId = (await admin.post("/api/networks").send(networkBody(credentialId))).body.network.id as number;
    await scan(admin, networkId);
    lastSeen(SW2, 90);

    // A failed scan: the stored targets no longer parse.
    test!.ctx.db.run("UPDATE networks SET targets = 'not a target!' WHERE id = ?", [networkId]);
    await scan(admin, networkId, "failed");
    expect(test!.ctx.devices.byIp(SW2)?.stale_since).toBeNull();

    // A cancelled one.
    test!.ctx.db.run("UPDATE networks SET targets = ? WHERE id = ?", [`${SW1}\n${SW2}`, networkId]);
    let release!: () => void;
    gate = new Promise<void>((resolve) => (release = resolve));
    const started = await admin.post(`/api/networks/${networkId}/scan`).send();
    expect((await admin.post(`/api/scans/${started.body.run.id}/cancel`).send()).status).toBe(200);
    release();
    gate = undefined;
    await test!.ctx.discovery.idle();
    expect((await admin.get(`/api/scans/${started.body.run.id}`)).body.run.status).toBe("cancelled");
    expect(test!.ctx.devices.byIp(SW2)).toBeDefined();

    // Timers off: nothing ages, however old.
    const off = await admin.put(`/api/networks/${networkId}`).send(networkBody(credentialId, { staleAfterDays: 0, removeAfterDays: 0 }));
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    delete agents[SW2];
    lastSeen(SW2, 900);
    await scan(admin, networkId);
    expect(test!.ctx.devices.byIp(SW2)).toMatchObject({ status: "unreachable", stale_since: null });
  });

  it("keeps a device that still answers TCP: it is there, without management access", async () => {
    const { admin, credentialId } = await setup({ [SW1]: sw(1), [SW2]: sw(2) });
    const networkId = (await admin.post("/api/networks").send(networkBody(credentialId))).body.network.id as number;
    await scan(admin, networkId);
    const id = test!.ctx.devices.byIp(SW2)!.id;
    lastSeen(SW2, 90);
    test!.ctx.devices.markSilent(networkId, new Set([SW2]), new Set(), new Map([[SW2, "22 open"]]));
    expect(test!.ctx.devices.age(networkId, 30, 60)).toEqual({ removed: [], stale: [] });
    // Once it answers nothing at all, it ages.
    test!.ctx.devices.markSilent(networkId, new Set([SW2]), new Set(), new Map());
    expect(test!.ctx.devices.age(networkId, 30, 0)).toEqual({ removed: [], stale: [id] });
    // Answering TCP again takes the mark off.
    test!.ctx.devices.markSilent(networkId, new Set([SW2]), new Set(), new Map([[SW2, "443 refused"]]));
    expect(test!.ctx.devices.byId(id)!.stale_since).toBeNull();
  });

  it("ages a cloud network's resources the same way", async () => {
    // An account with a second region that reads, and holds nothing.
    const account = labAwsAccount();
    account.regions["us-west-2"] = {};
    test = await makeTestApp({ awsApi: fakeAwsFactory([account]) });
    const admin = await adminAgent(test);
    const credential = await admin.post("/api/credentials").send({ kind: "aws", name: "Lab AWS", username: LAB_AWS_ACCESS_KEY_ID, secrets: { secret: LAB_AWS_SECRET } });
    expect(credential.status, JSON.stringify(credential.body)).toBe(201);
    const created = await admin
      .post("/api/networks")
      .send({ name: "Cloud", kind: "aws", cloudCredentialId: credential.body.credential.id, cloudScope: "us-east-1", staleAfterDays: 7, omitStale: true });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.network).toMatchObject({ staleAfterDays: 7, removeAfterDays: 0, omitStale: true });
    const networkId = created.body.network.id as number;
    await scan(admin, networkId);
    // A region taken out of the scope is no longer read: its resources age.
    await admin.put(`/api/networks/${networkId}`).send({ name: "Cloud", kind: "aws", cloudCredentialId: credential.body.credential.id, cloudScope: "us-west-2", staleAfterDays: 7, omitStale: true });
    test.ctx.db.run("UPDATE devices SET last_seen_at = ? WHERE network_id = ?", [new Date(Date.now() - 8 * DAY).toISOString(), networkId]);
    const { log } = await scan(admin, networkId);
    expect(changeLines(log)[0]).toMatch(/^Changes since the last scan: \d+ devices went stale\.$/);
    expect((await admin.get(`/api/devices?networkId=${networkId}&stale=false`)).body.total).toBe(0);
  });
});

describe("network ageing settings", () => {
  it("validates the timers, and a longer or no Stale after takes the mark off", async () => {
    const agents: Record<string, FakeAgent> = { [SW1]: sw(1), [SW2]: sw(2) };
    const { admin, credentialId } = await setup(agents);
    const bad = async (fields: Record<string, unknown>) => (await admin.post("/api/networks").send(networkBody(credentialId, fields))).body.error as string;
    expect(await bad({ removeAfterDays: 30 })).toBe("removeAfterDays: Remove after more days than Stale after, so a device is stale before it is removed.");
    expect(await bad({ staleAfterDays: 0, removeAfterDays: 0, omitStale: true })).toBe("omitStale: Turn on Stale after first.");
    expect((await admin.post("/api/networks").send(networkBody(credentialId, { staleAfterDays: 3651 }))).status).toBe(400);
    expect((await admin.post("/api/networks").send(networkBody(credentialId, { staleAfterDays: 1.5 }))).status).toBe(400);
    // Remove alone, without Stale after, is allowed.
    const removeOnly = await admin.post("/api/networks").send(networkBody(credentialId, { name: "Remove only", staleAfterDays: 0, removeAfterDays: 10 }));
    expect(removeOnly.status, JSON.stringify(removeOnly.body)).toBe(201);
    // Defaults: off.
    const plain = await admin.post("/api/networks").send({ name: "Plain", targets: SW1, snmpCredentialIds: [credentialId] });
    expect(plain.body.network).toMatchObject({ staleAfterDays: 0, removeAfterDays: 0, omitStale: false });

    const networkId = (await admin.post("/api/networks").send(networkBody(credentialId))).body.network.id as number;
    await scan(admin, networkId);
    delete agents[SW2];
    lastSeen(SW2, 40);
    await scan(admin, networkId);
    const id = test!.ctx.devices.byIp(SW2)!.id;
    expect(test!.ctx.devices.byId(id)!.stale_since).not.toBeNull();

    // 45 days: seen 40 days ago, so not stale under it. The edit removes nothing.
    const longer = await admin.put(`/api/networks/${networkId}`).send(networkBody(credentialId, { staleAfterDays: 45, removeAfterDays: 50 }));
    expect(longer.status, JSON.stringify(longer.body)).toBe(200);
    expect(test!.ctx.devices.byId(id)!.stale_since).toBeNull();
    const audit = await admin.get("/api/audit?search=network.update");
    expect(audit.body.items[0]).toMatchObject({ action: "network.update", detail: "1 device(s) no longer stale" });

    await admin.put(`/api/networks/${networkId}`).send(networkBody(credentialId, { staleAfterDays: 30, removeAfterDays: 0 }));
    await scan(admin, networkId);
    expect(test!.ctx.devices.byId(id)!.stale_since).not.toBeNull();
    await admin.put(`/api/networks/${networkId}`).send(networkBody(credentialId, { staleAfterDays: 0, removeAfterDays: 0 }));
    expect(test!.ctx.devices.byId(id)!.stale_since).toBeNull();
  });
});

// --- NerdGram ---------------------------------------------------------------------------

async function fakeNerdGram(): Promise<{ url: string; documents: { path: string; devices: string[]; links: number }[] }> {
  const documents: { path: string; devices: string[]; links: number }[] = [];
  server = createServer((req: IncomingMessage, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/api/v1/generate/upsert") {
        const body = JSON.parse(raw) as { path: string; text: string };
        const document = JSON.parse(body.text) as { devices: { name: string }[]; links: unknown[] };
        documents.push({ path: body.path, devices: document.devices.map((item) => item.name).sort(), links: document.links.length });
        res.end(JSON.stringify({ path: body.path, created: true }));
      } else if ((req.url ?? "").startsWith("/api/v1/lint?")) {
        // NerdGram's checks after each sync (#128): every diagram here is clean.
        res.end(JSON.stringify({ diagnostics: [] }));
      } else {
        res.end(JSON.stringify({ name: "nerdpoll", scope: "read-write" }));
      }
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, documents };
}

describe("leaving stale devices out of NerdGram", () => {
  it("sends a network without its stale devices when it says so, and says how many it left out", async () => {
    const nerdgram = await fakeNerdGram();
    const agents: Record<string, FakeAgent> = { [SW1]: sw(1), [SW2]: sw(2) };
    const { admin, credentialId } = await setup(agents);
    const networkId = (await admin.post("/api/networks").send(networkBody(credentialId, { omitStale: true }))).body.network.id as number;
    const consumer = await admin.post("/api/nerdgram").send({ name: "Main", baseUrl: nerdgram.url, allowHttp: true, token: TOKEN, folder: "NerdPoll", view: "l2", baselineKeep: 0, tagFacts: [] });
    const consumerId = consumer.body.consumer.id as number;
    await scan(admin, networkId);
    const sync = async () => (await admin.post(`/api/nerdgram/${consumerId}/sync`).send({ networkId })).body.results[0].message as string;

    expect(await sync()).toBe("Sent 2 devices.");
    expect(nerdgram.documents.at(-1)).toEqual({ path: "NerdPoll/Ageing.mmd", devices: ["sw51", "sw52"], links: 1 });

    delete agents[SW2];
    agents[SW1] = sw(1, false);
    lastSeen(SW2, 31);
    await scan(admin, networkId);
    expect(await sync()).toBe("Sent 1 device. Left out 1 stale.");
    expect(nerdgram.documents.at(-1)).toEqual({ path: "NerdPoll/Ageing.mmd", devices: ["sw51"], links: 0 });

    // Without omitStale the stale device is sent.
    await admin.put(`/api/networks/${networkId}`).send(networkBody(credentialId));
    expect(await sync()).toBe("Sent 2 devices.");
    expect(nerdgram.documents.at(-1)?.devices).toEqual(["sw51", "sw52"]);

    // Every device stale: nothing to draw.
    await admin.put(`/api/networks/${networkId}`).send(networkBody(credentialId, { omitStale: true }));
    test!.ctx.db.run("UPDATE devices SET stale_since = ? WHERE network_id = ?", [new Date().toISOString(), networkId]);
    expect(await sync()).toBe("Skipped: every device is stale.");
  });

  it("drops a stale device's rows and the hybrid joins that end on it", () => {
    const row = (id: number, stale: boolean) => ({ id, stale_since: stale ? "2026-06-01T00:00:00.000Z" : null }) as never;
    const of = (deviceId: number) => ({ device_id: deviceId }) as never;
    const join = (cloud: number, terrestrial: number) => ({ cloud: { deviceId: cloud }, terrestrial: { deviceId: terrestrial } }) as never;
    const data = {
      devices: [row(1, false), row(2, true)],
      interfaces: [of(1), of(2)],
      neighbors: [of(1), of(2)],
      routingPeers: [of(2)],
      declaredLinks: [of(2)],
      vlans: [of(1), of(2)],
      hybrid: { joins: [join(9, 1), join(8, 2), join(7, 1)], devices: [row(9, false), row(8, false), row(7, true)] },
    };
    const { data: out, left } = withoutStale(data);
    expect(left).toBe(1);
    expect(out.devices.map((item) => item.id)).toEqual([1]);
    expect([out.interfaces.length, out.neighbors.length, out.routingPeers.length, out.declaredLinks.length, out.vlans?.length]).toEqual([1, 1, 0, 0, 1]);
    expect(out.hybrid?.joins).toEqual([join(9, 1)]);
    expect(out.hybrid?.devices.map((item) => item.id)).toEqual([9, 8]);
    expect(withoutStale({ ...data, devices: [row(1, false)], hybrid: undefined }).left).toBe(0);
  });
});

describe("migration 15", () => {
  it("adds the ageing timers, off, to every network, and no device is stale", () => {
    const db = new Database(":memory:");
    expect(MIGRATIONS.find((migration) => migration.id === 15)?.name).toBe("Stale devices");
    const at = "2026-01-01T00:00:00.000Z";
    db.run("INSERT INTO networks (id, name, targets, created_at, updated_at) VALUES (1, 'HQ', '192.0.2.0/24', ?, ?)", [at, at]);
    db.run("INSERT INTO devices (id, network_id, management_ip, first_seen_at, last_seen_at, last_polled_at) VALUES (7, 1, '192.0.2.1', ?, ?, ?)", [at, at, at]);
    expect(db.get("SELECT stale_after_days, remove_after_days, omit_stale FROM networks")).toEqual({ stale_after_days: 0, remove_after_days: 0, omit_stale: 0 });
    expect(db.get("SELECT stale_since FROM devices")).toEqual({ stale_since: null });
    db.close();
  });
});

describe("newWithinHours (#231)", () => {
  it("lists and exports only the devices first found within the hours, as the dashboard counts them", async () => {
    const { admin, credentialId } = await setup({ [SW1]: sw(1), [SW2]: sw(2) });
    const network = await admin.post("/api/networks").send(networkBody(credentialId));
    await scan(admin, network.body.network.id);
    const names = async (hours: string) => ((await admin.get(`/api/devices?newWithinHours=${hours}`)).body.items as { sysName: string }[]).map((item) => item.sysName).sort();
    expect(await names("24")).toEqual(["sw51.example.com", "sw52.example.com"]);
    test!.ctx.db.run("UPDATE devices SET first_seen_at = ? WHERE management_ip = ?", [new Date(Date.now() - 3 * DAY).toISOString(), SW1]);
    expect(await names("24")).toEqual(["sw52.example.com"]);
    expect(await names("72")).toEqual(["sw52.example.com"]);
    expect(await names("73")).toHaveLength(2);
    expect((await admin.get("/api/dashboard")).body.devices.newLast24h).toBe(1);

    const csv = (await admin.get("/api/devices/export.csv?newWithinHours=24")).text;
    expect(csv).toContain("sw52.example.com");
    expect(csv).not.toContain("sw51.example.com");
    for (const bad of ["0", "8761", "1.5", "day"]) expect((await admin.get(`/api/devices?newWithinHours=${bad}`)).status, bad).toBe(400);
  });
});
