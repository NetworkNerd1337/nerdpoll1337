// The dashboard's Needs attention card (#258), and which devices answer to a credential (#264).
// Synthetic devices, and TLS servers on 127.0.0.1 behind documentation addresses (cryptoLab.ts).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startCryptoLab, type CryptoLab } from "./cryptoLab.js";
import { adminAgent, apiToken, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";
import { connect, data } from "./mcpClient.js";

type Body = Record<string, any>;
type Agent = Awaited<ReturnType<typeof adminAgent>>;

const COMMUNITY = "placeholder-community";
const HOSTS = ["192.0.2.141", "192.0.2.142", "192.0.2.143"];
const V3 = { kind: "snmp_v3", name: "Unused v3", username: "poller", snmpLevel: "authPriv", authProtocol: "sha", privProtocol: "aes", secrets: { authKey: "placeholder-auth-key", privKey: "placeholder-priv-key" } };

let lab: CryptoLab;
let test: TestApp;
let admin: Agent;
let viewer: Agent;
let networkId: number;
let snmp: number;
let unused: number;
let ssh: number;
let gnmi: number;
let aws: number;
let ids: number[];

const attention = async (agent: Agent) => (await agent.get("/api/dashboard")).body.attention as Body;
const lines = async (agent: Agent) => Object.fromEntries(((await attention(agent)).lines as { id: string; count: number }[]).map((line) => [line.id, line.count]));
const total = async (path: string, agent = admin) => {
  const answer = await agent.get(path);
  expect(answer.status, `${path}: ${JSON.stringify(answer.body)}`).toBe(200);
  return answer.body.total as number;
};
const created = async (body: object) => (await admin.post("/api/credentials").send(body)).body.credential.id as number;

beforeAll(async () => {
  lab = await startCryptoLab();
  const devices = HOSTS.map((host, at) =>
    syntheticDevice({ sysName: `edge${at + 1}.example.com`, sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, Version 17.6.5", community: COMMUNITY, interfaces: [{ ifIndex: 1, name: "GigabitEthernet1", ip: host }] }),
  );
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(Object.fromEntries(HOSTS.map((host, at) => [host, devices[at]!]))), cryptoProbe: lab.probe });
  admin = await adminAgent(test);
  viewer = (await userAgent(test, admin)).agent;
}, 60_000);

afterAll(async () => {
  await lab.close();
});

describe("what needs attention", () => {
  it("says on a new install that nothing was checked, not that all is well", async () => {
    expect(await attention(viewer)).toEqual({ lines: [], notChecked: ["discovery", "crypto", "plans"], expiringDays: 30, changes: { total: 0, summary: "" } });
  });

  it("counts each line as the list it opens does, for findings, certificates, host keys, stale devices, and failed scans", async () => {
    snmp = await created({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
    unused = await created(V3);
    ssh = await created({ kind: "ssh", name: "Sign-in", username: "poller", secrets: { secret: "placeholder-password" } });
    gnmi = await created({ kind: "gnmi", name: "Streams", username: "poller", plaintext: true, secrets: { secret: "placeholder-password" } });
    aws = await created({ kind: "aws", name: "Cloud", username: "AKIAEXAMPLEEXAMPLE01", secrets: { secret: "placeholder-secret-access-key" } });
    await admin.put("/api/settings").send({ mcpEnabled: true, cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 32, cryptoPerHost: 8, cryptoTimeoutMs: 2000 });
    const body = { name: "Edge", targets: "192.0.2.141-143", snmpCredentialIds: [snmp, unused], snmpTimeoutMs: 250 };
    networkId = (await admin.post("/api/networks").send(body)).body.network.id;
    await admin.post(`/api/networks/${networkId}/scan`).send();
    await test.ctx.discovery.idle();
    expect((await attention(viewer)).notChecked).toEqual(["crypto", "plans"]);
    expect((await admin.put(`/api/networks/${networkId}`).send({ ...body, targets: "192.0.2.21\n192.0.2.254", cryptoAllowed: true })).status).toBe(200);
    expect((await admin.post(`/api/networks/${networkId}/crypto-scan`).send({ scope: "all" })).status).toBe(202);
    await test.ctx.cryptoScans.idle();

    const { db } = test.ctx;
    ids = HOSTS.map((host) => db.get<{ id: number }>("SELECT id FROM devices WHERE management_ip = ?", [host])!.id);
    db.run("UPDATE devices SET host_key_changed_at = '2026-12-01T00:00:00.000Z' WHERE id = ?", [ids[0]!]);
    db.run("UPDATE devices SET stale_since = '2026-12-02T00:00:00.000Z' WHERE id IN (?, ?)", [ids[1]!, ids[2]!]);
    // One network failed last time. Another failed once and has completed since.
    const other = (await admin.post("/api/networks").send({ ...body, name: "Mended", targets: "192.0.2.150" })).body.network.id as number;
    for (const [id, status] of [[other, "failed"], [networkId, "failed"], [other, "completed"], [networkId, "running"]] as const) {
      db.run("INSERT INTO scan_runs (network_id, trigger, requested_by, status, created_at) VALUES (?, 'manual', 'lab', ?, '2026-12-03T00:00:00.000Z')", [id, status]);
    }

    const shown = await lines(viewer);
    const { expiringDays } = await attention(viewer);
    const due = new Date(Date.now() + expiringDays * 86_400_000).toISOString();
    expect(shown).toEqual({
      findings: await total("/api/crypto/findings?severity=critical,high"),
      certificates: await total(`/api/crypto/certificates?expiresBefore=${due}`),
      hostKeys: await total("/api/devices?hostKeyChanged=true"),
      stale: await total("/api/devices?stale=true"),
      scans: await total("/api/scans?status=failed&latest=true"),
    });
    expect(shown).toMatchObject({ hostKeys: 1, stale: 2, scans: 1 });
    expect(shown.findings).toBeGreaterThan(3);
    expect(shown.certificates).toBeGreaterThan(0);
    expect((await admin.get("/api/scans?status=failed&latest=true")).body.items[0].networkId).toBe(networkId);
    expect(await total("/api/scans?status=failed")).toBe(2);
    const csv = (await admin.get("/api/scans/export.csv?status=failed&latest=true")).text.trimEnd().split("\r\n");
    expect(csv).toHaveLength(2);
    expect(await total("/api/devices?hostKeyChanged=false")).toBe(2);
    const changes = (await viewer.get("/api/changes?latest=true")).body;
    expect((await attention(viewer)).changes).toEqual({ total: changes.total, summary: changes.summary });
    expect((await admin.get("/api/crypto/findings?severity=critical,nonsense")).status).toBe(400);
  });

  it("shows failed outputs and waiting names to an administrator only", async () => {
    const { db } = test.ctx;
    const feed = (await admin.post("/api/feeds").send({ name: "Lab feed", url: "http://127.0.0.1:9/feed", allowHttp: true })).body;
    expect(feed.feed?.id, JSON.stringify(feed)).toBeGreaterThan(0);
    db.run("UPDATE feeds SET last_delivery_status = 'failed'");
    db.run("INSERT INTO ai_identities (network_id, address, status, product, made_at) VALUES (?, '192.0.2.21', 'suggested', 'Lab server', '2026-12-03T00:00:00.000Z')", [networkId]);
    expect(await lines(viewer)).not.toHaveProperty("outputs");
    expect(await lines(admin)).toMatchObject({ outputs: 1 });
    // While AI identification is off, nothing speaks of a suggestion.
    expect(await lines(admin)).not.toHaveProperty("names");
    db.run("INSERT INTO ai_settings (id, enabled, provider) VALUES (1, 1, 'ollama')");
    expect((await lines(admin)).names).toBe(await total("/api/ai/hosts?status=suggested"));
    expect((await lines(admin)).names).toBe(1);
    expect(await lines(viewer)).not.toHaveProperty("names");
    // An output that is off did not fail: it was not tried.
    db.run("UPDATE feeds SET enabled = 0");
    expect(await lines(admin)).not.toHaveProperty("outputs");
    db.run("UPDATE ai_settings SET enabled = 0");
  });

  it("does not work the findings out again until something stored changes, or a certificate reaches the warning", async () => {
    const asked = vi.spyOn(test.ctx.crypto, "endpoints");
    // Past the rest after the writes above, so what is kept is of now.
    await new Promise((done) => setTimeout(done, 2000));
    const before = await lines(admin);
    asked.mockClear();
    for (let i = 0; i < 5; i++) expect((await lines(i % 2 ? viewer : admin)).findings).toBe(before.findings);
    expect(asked).not.toHaveBeenCalled();
    // SNMPv3 with authPriv in place of a community: one finding less, once the time the last count took has passed 20 times.
    test.ctx.db.run("UPDATE devices SET snmp_version = '' WHERE id = ?", [ids[0]!]);
    await vi.waitFor(async () => expect((await lines(admin)).findings).toBe(before.findings! - 1), { timeout: 10_000, interval: 100 });
    expect((await lines(admin)).findings).toBe(await total("/api/crypto/findings?severity=critical,high"));
    test.ctx.db.run("UPDATE devices SET snmp_version = 'v2c' WHERE id = ?", [ids[0]!]);
    // The next certificate to expire is a new finding, with nothing stored in between.
    const next = test.ctx.db.get<{ at: string }>("SELECT MIN(not_after) AS at FROM crypto_certificates WHERE not_after > ?", [new Date().toISOString()])!.at;
    test.ctx.attention.overview(true);
    asked.mockClear();
    test.ctx.attention.overview(true, Date.parse(next) + 1000);
    expect(asked).toHaveBeenCalled();
    asked.mockRestore();
  });

  it("answers the same counts to an MCP client", async () => {
    const client = await connect(test.app, (await apiToken(test, admin, "viewer")).secret);
    expect(data(await client.call("get_overview", {})).attention).toEqual(await attention(viewer));
    const failed = data(await client.call("list_scans", { status: "failed", latest: true }));
    expect(failed.total).toBe(1);
    expect(data(await client.call("search_devices", { hostKeyChanged: true })).total).toBe(1);
  });
});

describe("the devices of a credential", () => {
  const list = async () => new Map(((await admin.get("/api/credentials")).body.items as Body[]).map((item) => [item.id as number, item]));

  it("counts devices for SNMP, SSH, and gNMI, and cloud resources, as the list it opens does", async () => {
    const { db } = test.ctx;
    // The second device also takes an SSH sign-in; the third is read over gNMI now.
    db.run("UPDATE devices SET ssh_credential_id = ? WHERE id = ?", [ssh, ids[1]!]);
    db.run("UPDATE devices SET snmp_credential_id = NULL, snmp_version = '', polled_via = 'gnmi', gnmi_credential_id = ? WHERE id = ?", [gnmi, ids[2]!]);
    // A device that went back to SNMP no longer answers to gNMI.
    db.run("UPDATE devices SET gnmi_credential_id = ? WHERE id = ?", [gnmi, ids[0]!]);
    const cloud = db.run("INSERT INTO networks (name, kind, targets, cloud_credential_id, created_at, updated_at) VALUES ('Lab cloud', 'aws', '', ?, '2026-12-01', '2026-12-01')", [aws]).lastInsertRowid;
    db.run(
      `INSERT INTO devices (network_id, management_ip, sys_name, polled_via, cloud_resource_id, first_seen_at, last_seen_at, last_polled_at)
       VALUES (?, '', 'vpc-lab', 'aws', 'vpc-0a1b', '2026-12-01', '2026-12-01', '2026-12-01')`,
      [cloud],
    );
    const items = await list();
    for (const [id, count] of [[snmp, 2], [ssh, 1], [gnmi, 1], [aws, 1], [unused, 0]] as const) {
      expect(items.get(id)!.deviceCount, String(items.get(id)!.name)).toBe(count);
      expect(await total(`/api/devices?credentialId=${id}`)).toBe(count);
      const rows = (await admin.get(`/api/devices/export.csv?credentialId=${id}`)).text.trimEnd().split("\r\n").length - 1;
      expect(rows).toBe(count);
    }
    expect((await admin.get(`/api/devices/${ids[1]}`)).body.credentials).toEqual([
      { id: snmp, name: "Lab", kind: "snmp_v2c" },
      { id: ssh, name: "Sign-in", kind: "ssh" },
    ].sort((a, b) => a.kind.localeCompare(b.kind)));
  });

  it("rates an SNMP credential as Crypto inventory rates the devices that answer to it", async () => {
    const items = await list();
    const words: Record<string, string> = { ok: "current", warn: "weak", bad: "unprotected" };
    const { db } = test.ctx;
    for (const [level, auth, priv] of [["authPriv", "sha256", "aes"], ["authPriv", "sha", "aes"], ["authPriv", "sha256", "des"], ["authNoPriv", "sha256", null], ["noAuthNoPriv", null, null]] as const) {
      db.run("UPDATE credentials SET snmp_level = ?, auth_protocol = ?, priv_protocol = ? WHERE id = ?", [level, auth, priv, unused]);
      db.run("UPDATE devices SET snmp_credential_id = ?, snmp_version = 'v3' WHERE id = ?", [unused, ids[0]!]);
      const known = (await admin.get(`/api/crypto/known?deviceId=${ids[0]}&kind=snmp`)).body.items[0] as Body;
      expect((await list()).get(unused)!.protection).toEqual({ rating: words[known.tone as string], detail: known.detail, advice: known.advice });
      expect(known.credential).toEqual({ id: unused, name: "Unused v3" });
    }
    expect(items.get(snmp)!.protection).toMatchObject({ rating: "unprotected" });
    expect(items.get(ssh)!.protection).toBeNull();
    const finding = ((await admin.get(`/api/crypto/findings?deviceId=${ids[0]}`)).body.items as Body[]).find((item) => item.target.kind === "device")!;
    expect(finding.credential).toEqual({ id: unused, name: "Unused v3" });
  });

  it("exports the count and the rating, and no secret", async () => {
    const { text } = await admin.get("/api/credentials/export.csv");
    const [header, ...rows] = text.trimEnd().split("\r\n").map((line: string) => line.split(","));
    const at = (name: string) => header!.indexOf(name);
    const row = rows.find((cells: string[]) => cells[0] === "Lab")!;
    expect([row[at("deviceCount")], row[at("protection")]]).toEqual(["1", "unprotected"]);
    expect(rows.find((cells: string[]) => cells[0] === "Sign-in")![at("protection")]).toBe("");
    expect(text).not.toContain("placeholder-");
  });

  it("shows a viewer what they saw before: name, kind, and description, and no credential's devices", async () => {
    for (const item of (await viewer.get("/api/credentials")).body.items as Body[]) expect(Object.keys(item).sort()).toEqual(["description", "id", "kind", "name"]);
    for (const path of ["/api/devices", "/api/devices/export.csv", "/api/devices/export.json", "/api/devices/interfaces.csv", "/api/devices/endpoints.csv"]) {
      expect((await viewer.get(`${path}?credentialId=${snmp}`)).status, path).toBe(403);
    }
    expect((await viewer.get(`/api/devices/${ids[1]}`)).body.credentials).toEqual([]);
    for (const item of (await viewer.get("/api/crypto/known?kind=snmp")).body.items as Body[]) expect(item.credential).toBeNull();
    for (const item of (await viewer.get("/api/crypto/findings")).body.items as Body[]) expect(item.credential).toBeNull();
  });
});
