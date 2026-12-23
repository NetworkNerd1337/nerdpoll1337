// GET /api/metrics (#50): the Prometheus text format, read by a signed-in user
// or an API token. The scans run against synthetic devices and a fake AWS
// account; NerdGram is a local HTTP server of the test's own.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { escapeLabel, Metrics, SCAN_DURATION_BUCKETS } from "../src/metrics/metrics.js";
import { fakeAwsFactory, LAB_AWS_ACCESS_KEY_ID, LAB_AWS_SECRET, labAwsAccount } from "./fakeAws.js";
import { adminAgent, apiToken, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";

const NERDGRAM_TOKEN = "ngp_placeholder_metrics_token";
const CORE = syntheticDevice({
  sysName: "core1.example.com",
  sysObjectId: "1.3.6.1.4.1.9.1.2494",
  sysDescr: "Cisco IOS Software, IOS-XE Software, Version 17.9.4",
  interfaces: [{ ifIndex: 1, name: "GigabitEthernet1/0/1", ip: "192.0.2.1" }],
});
const ACCESS = syntheticDevice({
  sysName: "access1.example.com",
  sysObjectId: "1.3.6.1.4.1.30065.1.3011",
  sysDescr: "Arista Networks EOS version 4.30.1F",
  interfaces: [{ ifIndex: 1, name: "Ethernet1", ip: "192.0.2.2" }],
});

let test: TestApp | undefined;
let server: Server | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  server = undefined;
});

type Admin = Awaited<ReturnType<typeof adminAgent>>;

/**
 * Parse an exposition strictly: every line is a HELP, a TYPE, or a sample of
 * the family declared just before it, each family is declared once, and every
 * value is a number. Returns each sample as `name{labels}` to its value.
 */
function parse(text: string): Map<string, number> {
  expect(text.endsWith("\n")).toBe(true);
  const samples = new Map<string, number>();
  const declared = new Set<string>();
  let family = "";
  let type = "";
  for (const line of text.slice(0, -1).split("\n")) {
    const help = /^# HELP ([a-zA-Z_:][a-zA-Z0-9_:]*) \S.*$/.exec(line);
    if (help) {
      expect(declared.has(help[1]!), `${help[1]} declared twice`).toBe(false);
      declared.add(help[1]!);
      family = help[1]!;
      continue;
    }
    const typed = /^# TYPE ([a-zA-Z_:][a-zA-Z0-9_:]*) (counter|gauge|histogram)$/.exec(line);
    if (typed) {
      expect(typed[1]).toBe(family);
      type = typed[2]!;
      continue;
    }
    const sample = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{(?:[a-zA-Z_][a-zA-Z0-9_]*="(?:[^"\\\n]|\\["\\n])*",?)*\})? (\S+)$/.exec(line);
    expect(sample, `not a sample line: ${line}`).not.toBeNull();
    const name = sample![1]!;
    const allowed = type === "histogram" ? [`${family}_bucket`, `${family}_sum`, `${family}_count`] : [family];
    expect(allowed, `${name} is not in the family ${family}`).toContain(name);
    const value = sample![3] === "+Inf" ? Infinity : Number(sample![3]);
    expect(Number.isNaN(value), line).toBe(false);
    const key = `${name}${sample![2] ?? ""}`;
    expect(samples.has(key), `${key} twice`).toBe(false);
    samples.set(key, value);
  }
  return samples;
}

async function metrics(agent: Admin): Promise<Map<string, number>> {
  const res = await agent.get("/api/metrics");
  expect(res.status).toBe(200);
  return parse(res.text);
}

async function scan(admin: Admin, networkId: number): Promise<string> {
  const started = await admin.post(`/api/networks/${networkId}/scan`).send();
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  await test!.ctx.discovery.idle();
  return (await admin.get(`/api/scans/${started.body.run.id}`)).body.run.status as string;
}

/** A NerdGram that takes diagrams at /good and answers 500 at /bad. */
async function fakeNerdGram(): Promise<string> {
  server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      if (req.url?.startsWith("/good/") && req.headers.authorization === `Bearer ${NERDGRAM_TOKEN}`) res.end(JSON.stringify({ path: "x", created: true }));
      else {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: "Broken" }));
      }
    });
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

describe("metrics", () => {
  it("is for signed-in users and API tokens, in the Prometheus text format", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const anonymous = (await import("supertest")).default(test.app);
    const refused = await anonymous.get("/api/metrics");
    expect(refused.status).toBe(401);

    const viewer = await userAgent(test, admin);
    const read = await viewer.agent.get("/api/metrics");
    expect(read.status).toBe(200);
    expect(read.headers["content-type"]).toBe("text/plain; version=0.0.4; charset=utf-8");
    expect(read.headers["cache-control"]).toBe("no-store");
    const samples = parse(read.text);
    expect(samples.get('nerdpoll_build_info{version="0.0.0-test",commit="",install="node"}')).toBe(1);
    expect(samples.get('nerdpoll_scans{status="queued"}')).toBe(0);
    expect(samples.get('nerdpoll_scans{status="running"}')).toBe(0);
    expect(samples.get("process_start_time_seconds")).toBeGreaterThan(1_700_000_000);
    expect(samples.get("process_resident_memory_bytes")).toBeGreaterThan(0);
    expect(samples.get("process_cpu_seconds_total")).toBeGreaterThan(0);

    // A viewer token, as Prometheus uses it. A read is not audited.
    const token = await apiToken(test, admin, "viewer", "Prometheus");
    const scraped = await anonymous.get("/api/metrics").set("Authorization", `Bearer ${token.secret}`);
    expect(scraped.status).toBe(200);
    expect(parse(scraped.text).get('nerdpoll_scans{status="running"}')).toBe(0);
    expect(test.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'token.use'")!.n).toBe(0);
    expect((await admin.get("/api/tokens")).body.items[0]).toMatchObject({ name: "Prometheus", useCount: 1 });

    // Queries are checked like every other route's.
    const query = await anonymous.get("/api/metrics?network=Lab").set("Authorization", `Bearer ${token.secret}`);
    expect(query.status).toBe(400);
  });

  it("counts scans, their duration, devices by status, and each network's last scan", async () => {
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.1": CORE, "192.0.2.2": ACCESS }) });
    const admin = await adminAgent(test);
    const credential = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: CORE.community } });
    const network = await admin.post("/api/networks").send({ name: "Lab", targets: "192.0.2.1\n192.0.2.2", snmpTimeoutMs: 250, snmpCredentialIds: [credential.body.credential.id] });
    const networkId = network.body.network.id as number;

    let samples = await metrics(admin);
    expect(samples.get('nerdpoll_network_info{network="Lab",kind="devices"}')).toBe(1);
    expect(samples.get('nerdpoll_scans_total{network="Lab",status="completed"}')).toBe(0);
    expect(samples.get('nerdpoll_scan_duration_seconds_count{network="Lab"}')).toBe(0);
    expect(samples.get('nerdpoll_devices{network="Lab",status="up"}')).toBe(0);
    expect(samples.has('nerdpoll_last_scan_success{network="Lab"}')).toBe(false);

    const before = Date.now() / 1000;
    expect(await scan(admin, networkId)).toBe("completed");
    samples = await metrics(admin);
    expect(samples.get('nerdpoll_scans_total{network="Lab",status="completed"}')).toBe(1);
    expect(samples.get('nerdpoll_scans_total{network="Lab",status="failed"}')).toBe(0);
    expect(samples.get('nerdpoll_scans_total{network="Lab",status="cancelled"}')).toBe(0);
    expect(samples.get('nerdpoll_scan_duration_seconds_count{network="Lab"}')).toBe(1);
    expect(samples.get('nerdpoll_scan_duration_seconds_bucket{network="Lab",le="+Inf"}')).toBe(1);
    expect(samples.get(`nerdpoll_scan_duration_seconds_bucket{network="Lab",le="${SCAN_DURATION_BUCKETS.at(-1)}"}`)).toBe(1);
    expect(samples.get('nerdpoll_scan_duration_seconds_sum{network="Lab"}')).toBeGreaterThanOrEqual(0);
    expect(samples.get('nerdpoll_devices{network="Lab",status="up"}')).toBe(2);
    expect(samples.get('nerdpoll_devices{network="Lab",status="reachable"}')).toBe(0);
    expect(samples.get('nerdpoll_devices{network="Lab",status="unreachable"}')).toBe(0);
    expect(samples.get('nerdpoll_devices_stale{network="Lab"}')).toBe(0);
    expect(samples.get('nerdpoll_last_scan_success{network="Lab"}')).toBe(1);
    expect(samples.get('nerdpoll_last_successful_scan_timestamp_seconds{network="Lab"}')).toBeGreaterThanOrEqual(Math.floor(before));
    expect(samples.get('nerdpoll_last_scan_duration_seconds{network="Lab"}')).toBeGreaterThanOrEqual(0);

    // A device that stops answering, and one marked stale, are counted as such.
    test.ctx.db.run("UPDATE devices SET status = 'unreachable', stale_since = ? WHERE management_ip = '192.0.2.2'", [new Date().toISOString()]);
    samples = await metrics(admin);
    expect(samples.get('nerdpoll_devices{network="Lab",status="up"}')).toBe(1);
    expect(samples.get('nerdpoll_devices{network="Lab",status="unreachable"}')).toBe(1);
    expect(samples.get('nerdpoll_devices_stale{network="Lab"}')).toBe(1);

    // A renamed network keeps its counts under the new name.
    const renamed = await admin.put(`/api/networks/${networkId}`).send({ name: 'Lab "core"', targets: "192.0.2.1\n192.0.2.2", snmpTimeoutMs: 250, snmpCredentialIds: [credential.body.credential.id] });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    samples = await metrics(admin);
    expect(samples.get('nerdpoll_scans_total{network="Lab \\"core\\"",status="completed"}')).toBe(1);
    expect([...samples.keys()].some((key) => key.includes('network="Lab"'))).toBe(false);

    // A deleted network drops out; the devices it kept are counted with no network. SQLite gives the next network the
    // deleted one's id; it starts from zero all the same.
    expect((await admin.delete(`/api/networks/${networkId}`)).status).toBe(200);
    const next = await admin.post("/api/networks").send({ name: "Next", targets: "192.0.2.9", snmpCredentialIds: [credential.body.credential.id] });
    expect(next.body.network.id).toBe(networkId);
    samples = await metrics(admin);
    expect(samples.get('nerdpoll_scans_total{network="Next",status="completed"}')).toBe(0);
    expect(samples.get('nerdpoll_scan_duration_seconds_count{network="Next"}')).toBe(0);
    expect([...samples.keys()].some((key) => key.includes("Lab"))).toBe(false);
    expect(samples.get('nerdpoll_devices{network="",status="up"}')).toBe(1);
    expect(samples.get('nerdpoll_devices{network="",status="unreachable"}')).toBe(1);
  });

  it("counts a failed scan, and a scan cancelled before it started without a duration", async () => {
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.1": CORE }) });
    const admin = await adminAgent(test);
    const credential = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: CORE.community } });
    const create = async (name: string) =>
      (await admin.post("/api/networks").send({ name, targets: "192.0.2.1", snmpTimeoutMs: 250, snmpCredentialIds: [credential.body.credential.id] })).body.network.id as number;
    const first = await create("First");
    const second = await create("Second");

    // One scan at a time: the second waits in the queue and is cancelled there.
    test.ctx.settings.update({ maxConcurrentScans: 1 });
    test.ctx.discovery.request(first, "manual", "admin");
    const queued = test.ctx.discovery.request(second, "manual", "admin").run.id;
    expect(test.ctx.discovery.cancel(queued)).toBe(true);
    await test.ctx.discovery.idle();
    let samples = await metrics(admin);
    expect(samples.get('nerdpoll_scans_total{network="Second",status="cancelled"}')).toBe(1);
    expect(samples.get('nerdpoll_scan_duration_seconds_count{network="Second"}')).toBe(0);
    expect(samples.has('nerdpoll_last_scan_success{network="Second"}')).toBe(false);
    expect(samples.get('nerdpoll_scans_total{network="First",status="completed"}')).toBe(1);

    // Its only completed scan is now failed: the last scan failed, and none completed.
    test.ctx.db.run("UPDATE scan_runs SET status = 'failed', finished_at = ? WHERE network_id = ?", [new Date().toISOString(), first]);
    samples = await metrics(admin);
    expect(samples.get('nerdpoll_last_scan_success{network="First"}')).toBe(0);
    expect(samples.has('nerdpoll_last_successful_scan_timestamp_seconds{network="First"}')).toBe(false);
  });

  it("counts cloud collection errors and the scopes the last cloud scan could not read", async () => {
    test = await makeTestApp({ awsApi: fakeAwsFactory([labAwsAccount()]) });
    const admin = await adminAgent(test);
    const credential = await admin.post("/api/credentials").send({ kind: "aws", name: "Lab AWS", username: LAB_AWS_ACCESS_KEY_ID, secrets: { secret: LAB_AWS_SECRET } });
    const create = async (name: string, cloudScope: string) =>
      (await admin.post("/api/networks").send({ name, kind: "aws", cloudCredentialId: credential.body.credential.id, cloudScope })).body.network.id as number;
    const good = await create("Readable", "us-east-1");
    const partial = await create("Partly", "us-east-1\neu-west-1");
    const refused = await create("Refused", "eu-west-1");

    let samples = await metrics(admin);
    expect(samples.get('nerdpoll_network_info{network="Partly",kind="aws"}')).toBe(1);
    expect(samples.get('nerdpoll_cloud_collection_errors_total{network="Partly",provider="aws"}')).toBe(0);
    expect(samples.has('nerdpoll_cloud_scopes_unread{network="Partly",provider="aws"}')).toBe(false);

    expect(await scan(admin, good)).toBe("completed");
    expect(await scan(admin, partial)).toBe("completed");
    expect(await scan(admin, refused)).toBe("failed");
    samples = await metrics(admin);
    expect(samples.get('nerdpoll_cloud_collection_errors_total{network="Readable",provider="aws"}')).toBe(0);
    expect(samples.get('nerdpoll_cloud_scopes_unread{network="Readable",provider="aws"}')).toBe(0);
    expect(samples.get('nerdpoll_cloud_collection_errors_total{network="Partly",provider="aws"}')).toBe(1);
    expect(samples.get('nerdpoll_cloud_scopes_unread{network="Partly",provider="aws"}')).toBe(1);
    expect(samples.get('nerdpoll_last_scan_success{network="Partly"}')).toBe(1);
    expect(samples.get('nerdpoll_cloud_collection_errors_total{network="Refused",provider="aws"}')).toBe(1);
    expect(samples.get('nerdpoll_scans_total{network="Refused",status="failed"}')).toBe(1);
    expect(samples.get('nerdpoll_last_scan_success{network="Refused"}')).toBe(0);
    // A cloud resource belongs to the network that read it last.
    expect(samples.get('nerdpoll_devices{network="Partly",status="up"}')).toBeGreaterThan(0);

    expect(await scan(admin, partial)).toBe("completed");
    samples = await metrics(admin);
    expect(samples.get('nerdpoll_cloud_collection_errors_total{network="Partly",provider="aws"}')).toBe(2);
    // No label holds a credential.
    const text = (await admin.get("/api/metrics")).text;
    expect(text).not.toContain(LAB_AWS_SECRET);
    expect(text).not.toContain(LAB_AWS_ACCESS_KEY_ID);
  });

  it("counts NerdGram syncs by result, and shows each connection's last sync", async () => {
    const nerdgram = await fakeNerdGram();
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.1": CORE }) });
    const admin = await adminAgent(test);
    const credential = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: CORE.community } });
    const network = await admin.post("/api/networks").send({ name: "Lab", targets: "192.0.2.1", snmpTimeoutMs: 250, snmpCredentialIds: [credential.body.credential.id] });
    expect(await scan(admin, network.body.network.id)).toBe("completed");
    const connect = async (name: string, path: string) =>
      (await admin.post("/api/nerdgram").send({ name, baseUrl: `${nerdgram}/${path}`, allowHttp: true, token: NERDGRAM_TOKEN, folder: "NerdPoll", view: "l2" })).body.consumer.id as number;
    const main = await connect("Main", "good");
    const broken = await connect("Broken", "bad");

    let samples = await metrics(admin);
    expect(samples.get('nerdpoll_consumer_syncs_total{consumer="Main",result="ok"}')).toBe(0);
    expect(samples.has('nerdpoll_consumer_last_sync_success{consumer="Main"}')).toBe(false);

    const before = Date.now() / 1000;
    expect((await admin.post(`/api/nerdgram/${main}/sync`).send({})).body.results[0].ok).toBe(true);
    expect((await admin.post(`/api/nerdgram/${main}/sync`).send({})).body.results[0].ok).toBe(true);
    expect((await admin.post(`/api/nerdgram/${broken}/sync`).send({})).body.results[0].ok).toBe(false);
    samples = await metrics(admin);
    expect(samples.get('nerdpoll_consumer_syncs_total{consumer="Main",result="ok"}')).toBe(2);
    expect(samples.get('nerdpoll_consumer_syncs_total{consumer="Main",result="failed"}')).toBe(0);
    expect(samples.get('nerdpoll_consumer_syncs_total{consumer="Broken",result="failed"}')).toBe(1);
    expect(samples.get('nerdpoll_consumer_syncs_total{consumer="Broken",result="partial"}')).toBe(0);
    expect(samples.get('nerdpoll_consumer_last_sync_success{consumer="Main"}')).toBe(1);
    expect(samples.get('nerdpoll_consumer_last_sync_success{consumer="Broken"}')).toBe(0);
    expect(samples.get('nerdpoll_consumer_last_sync_timestamp_seconds{consumer="Main"}')).toBeGreaterThanOrEqual(Math.floor(before));
    // A network with no devices is skipped, which counts as sent: the next sync to Broken fails only in part.
    expect((await admin.post("/api/networks").send({ name: "Empty", targets: "192.0.2.50", snmpCredentialIds: [credential.body.credential.id] })).status).toBe(201);
    expect((await admin.post(`/api/nerdgram/${broken}/sync`).send({})).body.results).toHaveLength(2);
    samples = await metrics(admin);
    expect(samples.get('nerdpoll_consumer_syncs_total{consumer="Broken",result="partial"}')).toBe(1);
    expect(samples.get('nerdpoll_consumer_syncs_total{consumer="Broken",result="failed"}')).toBe(1);
    expect(samples.get('nerdpoll_consumer_last_sync_success{consumer="Broken"}')).toBe(0);
    const text = (await admin.get("/api/metrics")).text;
    expect(text).not.toContain(NERDGRAM_TOKEN);
    expect(text).not.toContain("127.0.0.1");

    // A deleted connection drops out. SQLite gives the next connection the deleted one's id; it starts from zero all the same.
    expect((await admin.delete(`/api/nerdgram/${broken}`)).status).toBe(200);
    expect(await connect("Again", "bad")).toBe(broken);
    samples = await metrics(admin);
    expect([...samples.keys()].some((key) => key.includes("Broken"))).toBe(false);
    for (const result of ["ok", "partial", "failed"]) expect(samples.get(`nerdpoll_consumer_syncs_total{consumer="Again",result="${result}"}`), result).toBe(0);
  });

  it("escapes label values and puts each sample in a bucket at or above its duration", () => {
    expect(escapeLabel('a\\b"c\nd')).toBe('a\\\\b\\"c\\nd');
    const counts = new Metrics();
    const createdAt = "2026-01-01T00:00:00.000Z";
    counts.scanFinished({ networkId: 1, networkCreatedAt: createdAt, status: "completed", seconds: 4 });
    counts.scanFinished({ networkId: 1, networkCreatedAt: createdAt, status: "completed", seconds: 5000 });
    counts.scanFinished({ networkId: 1, networkCreatedAt: createdAt, status: "failed", seconds: 0.2 });
    const db = {
      all: (sql: string) => (sql.startsWith("SELECT id, name, kind, created_at FROM networks") ? [{ id: 1, name: "a\\b", kind: "devices", created_at: createdAt }] : []),
    } as unknown as Parameters<Metrics["render"]>[0];
    const samples = parse(counts.render(db, { version: "1.2.3", commit: "abc", install: "docker" }));
    const bucket = (le: string) => samples.get(`nerdpoll_scan_duration_seconds_bucket{network="a\\\\b",le="${le}"}`);
    expect(bucket("1")).toBe(1);
    expect(bucket("5")).toBe(2);
    expect(bucket("3600")).toBe(2);
    expect(bucket("+Inf")).toBe(3);
    expect(samples.get('nerdpoll_scan_duration_seconds_sum{network="a\\\\b"}')).toBeCloseTo(5004.2);
    expect(samples.get('nerdpoll_scans_total{network="a\\\\b",status="failed"}')).toBe(1);
  });
});
