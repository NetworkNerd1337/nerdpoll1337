// Accepted findings (#273): who may accept one, that it leaves every count and list alike and stays through a scan,
// that it covers one place only and ends after its last day, and that no cryptography reads as stronger for it.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startCryptoLab, type CryptoLab } from "./cryptoLab.js";
import { adminAgent, apiToken, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";
import { connect, data } from "./mcpClient.js";

type Agent = Awaited<ReturnType<typeof adminAgent>>;
type Item = { key: string; rule: string; severity: string; label: string; accepted: null | { id: number; reason: string; until: string | null; by: string; at: string } };
type Listed = { items: Item[]; total: number; counts: Record<string, number>; byRule: Record<string, number> };

const COMMUNITY = "placeholder-community";
const REASON = "Replaced in the spring, change 4711";
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

let lab: CryptoLab;
let test: TestApp;
let admin: Agent;
let viewer: Agent;
let networkId: number;

const findings = async (query = "", agent = admin) => {
  const answer = await agent.get(`/api/crypto/findings?pageSize=500${query}`);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body as Listed;
};
const pick = async (rule: string, label: string, query = "") => (await findings(query)).items.find((item) => item.rule === rule && item.label.includes(label));
const accept = (body: object, agent = admin) => agent.post("/api/acceptances").send(body);
const cryptoScan = async () => {
  expect((await admin.post(`/api/networks/${networkId}/crypto-scan`).send({ scope: "all" })).status).toBe(202);
  await test.ctx.cryptoScans.idle();
};

beforeAll(async () => {
  lab = await startCryptoLab();
  const device = (name: string, ip: string) => syntheticDevice({ sysName: name, sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, Version 17.6.5", community: COMMUNITY, interfaces: [{ ifIndex: 1, name: "GigabitEthernet1", ip }] });
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.250": device("old1.example.com", "192.0.2.250"), "192.0.2.21": device("old2.example.com", "192.0.2.21") }), cryptoProbe: lab.probe });
  admin = await adminAgent(test);
  viewer = (await userAgent(test, admin)).agent;
  const snmp = (await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } })).body.credential.id as number;
  await admin.put("/api/settings").send({ mcpEnabled: true, cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 32, cryptoPerHost: 8, cryptoTimeoutMs: 2000 });
  networkId = (await admin.post("/api/networks").send({ name: "Old", targets: "192.0.2.21, 192.0.2.250", snmpCredentialIds: [snmp], snmpTimeoutMs: 250, cryptoAllowed: true })).body.network.id;
  await admin.post(`/api/networks/${networkId}/scan`).send();
  await test.ctx.discovery.idle();
  await cryptoScan();
}, 60_000);

afterAll(async () => {
  await test.close();
  await lab.close();
});

describe("accepting a crypto finding", () => {
  it("takes it out of the list, the counts, the overview, the Map, and the metrics, and shows who and why on asking", async () => {
    const before = await findings();
    const metrics = async () => Number((await viewer.get("/api/metrics")).text.match(/^nerdpoll_crypto_findings\{[^}]*severity="high"[^}]*\} (\d+)$/m)![1]);
    const mapped = async () => (await viewer.get(`/api/networks/${networkId}/topology?overlay=crypto`)).body.overlay.devices.reduce((sum: number, item: { counts: { high: number } }) => sum + item.counts.high, 0) as number;
    const [highBefore, mapBefore] = [await metrics(), await mapped()];
    const cbom = async () => (await viewer.get(`/api/crypto/policies?networkId=${networkId}`)).body;
    const policies = await cbom();
    const finding = (await pick("tls-legacy-version", "192.0.2.250:443"))!;
    expect(finding.accepted).toBeNull();

    const answer = await accept({ source: "crypto", key: finding.key, reason: ` ${REASON} `, until: day(30) });
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    expect(answer.body.accepted).toMatchObject({ reason: REASON, until: day(30), by: "admin" });

    const after = await findings();
    expect(after.total).toBe(before.total - 1);
    expect(after.counts.high).toBe(before.counts.high! - 1);
    expect(after.byRule["tls-legacy-version"]).toBe(before.byRule["tls-legacy-version"]! - 1);
    expect(after.items.map((item) => item.key)).not.toContain(finding.key);
    expect((await viewer.get("/api/crypto/summary")).body.summary.findings.high).toBe(after.counts.high);
    expect(await metrics()).toBe(highBefore - 1);
    expect(await mapped()).toBe(mapBefore - 1);
    // A viewer sees what is accepted, and why.
    expect(await findings("&accepted=true", viewer)).toMatchObject({ total: 1, counts: { high: 1, critical: 0 }, items: [{ key: finding.key, accepted: answer.body.accepted }] });
    expect((await findings("&accepted=any")).total).toBe(before.total);
    expect((await admin.get("/api/crypto/findings?accepted=yes")).status).toBe(400);
    // The same rule on another address, and other rules on this one, still count.
    expect(await pick("tls-legacy-version", "192.0.2.21:8443")).toBeDefined();
    expect(await pick("tls-cbc-only", "192.0.2.250:443")).toBeDefined();
    // No cryptography is stronger for it.
    expect(await cbom()).toEqual(policies);

    const entry = (await admin.get("/api/audit?search=finding.accept")).body.items[0];
    expect(entry).toMatchObject({ action: "finding.accept", username: "admin", detail: `${REASON}, until ${day(30)}` });
    expect(entry.target).toContain("192.0.2.250:443");
  });

  it("stays through a new scan, and says so in the CSV and to an MCP client", async () => {
    await cryptoScan();
    expect((await findings("&accepted=true")).total).toBe(1);
    const csv = (await viewer.get("/api/crypto/findings.csv?accepted=any")).text.trimEnd().split("\r\n");
    expect(csv[0]).toMatch(/,accepted_by,accepted_at,accepted_reason,accepted_until$/);
    expect(csv.filter((line) => line.includes(REASON))).toHaveLength(1);
    expect(csv).toHaveLength((await findings("&accepted=any")).total + 1);
    const client = await connect(test.app, (await apiToken(test, admin, "admin")).secret);
    expect(data(await client.call("crypto_findings", { accepted: "true" })).items[0].accepted.reason).toBe(REASON);
    expect(data(await client.call("crypto_findings", {})).total).toBe((await findings()).total);
  }, 30_000);

  it("ends after its last day with nothing stored, and in what the dashboard keeps too", async () => {
    const day30 = Date.parse(day(30));
    expect(test.ctx.acceptances.current("crypto", day30 + 86_399_000).size).toBe(1);
    expect(test.ctx.acceptances.current("crypto", day30 + 86_400_000).size).toBe(0);
    expect(test.ctx.acceptances.nextEnd()).toBe(day30 + 86_400_000);
    // Certificates expire meanwhile, so compare with a count that is not kept.
    const count = (now: number) => test.ctx.attention.overview(true, now).lines.find((line) => line.id === "findings")!.count;
    const kept = count(day30 + 86_399_000);
    expect(count(day30 + 86_400_000)).toBe(kept + 1);
  });

  it("is accepted anew with another reason, and stopped at once", async () => {
    const finding = (await pick("tls-legacy-version", "192.0.2.250:443", "&accepted=true"))!;
    const again = await accept({ source: "crypto", key: finding.key, reason: "Isolated" });
    expect(again.body.accepted).toMatchObject({ id: finding.accepted!.id, reason: "Isolated", until: null });
    expect((await admin.delete(`/api/acceptances/${finding.accepted!.id}`)).status).toBe(200);
    expect(await findings("&accepted=true")).toMatchObject({ total: 0, items: [] });
    expect((await admin.delete(`/api/acceptances/${finding.accepted!.id}`)).status).toBe(404);
    expect((await admin.get("/api/audit?search=finding.accept_stop")).body.items[0].target).toContain("192.0.2.250:443");
  });

  it("takes only a finding there is, with a reason and a day to come, from an administrator", async () => {
    const { key } = (await findings()).items[0]!;
    expect((await accept({ source: "crypto", key, reason: "Mine" }, viewer)).status).toBe(403);
    expect((await viewer.delete("/api/acceptances/1")).status).toBe(403);
    expect((await accept({ source: "crypto", key: "tls-ssl3:endpoint:1:tcp:443:198.51.100.1", reason: "None" })).status).toBe(404);
    expect((await accept({ source: "check", key, reason: "Wrong list" })).status).toBe(404);
    for (const bad of [{ source: "crypto", key, reason: "  " }, { source: "crypto", key, reason: "x", until: day(-1) }, { source: "crypto", key, reason: "x", until: "soon" }, { source: "other", key, reason: "x" }, { source: "crypto", key, reason: "x", by: "someone" }]) {
      expect((await accept(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await findings("&accepted=true")).total).toBe(0);
  });

  it("covers a certificate wherever it is sent, and goes with the device it was about", async () => {
    const certificate = (await pick("certificate-rsa-small", ""))!;
    expect((await accept({ source: "crypto", key: certificate.key, reason: "Lab" })).status).toBe(201);
    expect((await findings(`&networkId=${networkId}&accepted=true`)).items.map((item) => item.key)).toEqual([certificate.key]);
    const snmp = (await pick("snmp-unprotected", "old2"))!;
    expect((await accept({ source: "crypto", key: snmp.key, reason: "Lab" })).status).toBe(201);
    const id = test.ctx.db.get<{ id: number }>("SELECT id FROM devices WHERE management_ip = '192.0.2.21'")!.id;
    expect((await admin.delete(`/api/devices/${id}`)).status).toBe(200);
    expect(test.ctx.acceptances.current("crypto").has(snmp.key)).toBe(false);
    expect(test.ctx.acceptances.current("crypto").has(certificate.key)).toBe(true);
  });
});
