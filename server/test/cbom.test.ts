// The CBOM page's server side (#185 to #187): the assets and what depends on
// them, the policies, and the migration plan, from a crypto scan of the lab
// (cryptoLab.ts) and from small CBOMs made by hand.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Agent } from "supertest";
import { algorithmTraits, CbomIndex } from "../src/crypto/assets.js";
import { assessPlace, places, without, type Rules } from "../src/crypto/assess.js";
import type { Cbom, CbomComponent } from "../src/crypto/cbom.js";
import { cipherFacts, ikeKeFacts, macFacts, publicKeyFacts, signatureFacts, sshHostKeyFacts, sshKexFacts, type AlgorithmFacts } from "../src/crypto/algorithms.js";
import { bannedMatcher, DEFAULT_POLICY, evaluate, PolicyStore, verdicts, type OwnPolicy } from "../src/crypto/policies.js";
import { startCryptoLab, type CryptoLab } from "./cryptoLab.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";

const COMMUNITY = "placeholder-community";
const cisco = (address: string, name: string, version: string) =>
  syntheticDevice({ community: COMMUNITY, sysName: name, sysObjectId: "1.3.6.1.4.1.9.1.2494", sysDescr: `Cisco IOS Software [Cupertino], Catalyst L3 Switch Software (CAT9K_IOSXE), Version ${version}, RELEASE SOFTWARE (fc1)`, interfaces: [{ ifIndex: 1, name: "Vlan10", ip: address }] });
const AGENTS = { "192.0.2.1": cisco("192.0.2.1", "core1.example.com", "17.9.4"), "192.0.2.11": cisco("192.0.2.11", "dist1.example.com", "17.6.5") };

type Body = Record<string, any>;

describe("the CBOM of a crypto scan", () => {
  let lab: CryptoLab;
  let test: TestApp;
  let admin: Agent;
  let viewer: Agent;
  let networkId: number;
  let emptyId: number;
  beforeAll(async () => {
    lab = await startCryptoLab();
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory(AGENTS), cryptoProbe: lab.probe });
    admin = await adminAgent(test);
    ({ agent: viewer } = await userAgent(test, admin));
    const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
    await admin.put("/api/settings").send({ cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 32, cryptoPerHost: 4, cryptoTimeoutMs: 2000 });
    const body = { name: "HQ", targets: "192.0.2.0/27\n192.0.2.250", snmpCredentialIds: [snmp.body.credential.id], snmpTimeoutMs: 250 };
    networkId = (await admin.post("/api/networks").send(body)).body.network.id;
    emptyId = (await admin.post("/api/networks").send({ ...body, name: "Empty", targets: "198.51.100.1" })).body.network.id;
    await admin.post(`/api/networks/${networkId}/scan`).send();
    await test.ctx.discovery.idle();
    await admin.put(`/api/networks/${networkId}`).send({ ...body, cryptoAllowed: true });
    await admin.post(`/api/networks/${networkId}/crypto-scan`).send({});
    await test.ctx.cryptoScans.idle();
  }, 60_000);
  afterAll(async () => {
    await test.close();
    await lab.close();
  });

  /** A viewer's answer to a GET. */
  const read = {
    async get(path: string, status = 200): Promise<Body> {
      const response = await viewer.get(path);
      expect(response.status, `${path}: ${response.text.slice(0, 300)}`).toBe(status);
      return response.body;
    },
  };
  const refOf = async (name: string) => (await read.get(`/api/crypto/cbom/assets?pageSize=200&q=${encodeURIComponent(name)}`)).items.find((item: Body) => item.name === name).ref as string;
  const detail = async (name: string) => read.get(`/api/crypto/cbom/asset?ref=${encodeURIComponent(await refOf(name))}`);

  it("lists every asset of the downloaded CBOM, the broken ones first, with counts, filters, and pages", async () => {
    const bom = JSON.parse((await viewer.get("/api/crypto/cbom")).text) as Cbom;
    const all = await read.get("/api/crypto/cbom/assets?pageSize=200");
    expect(all.items.map((item: Body) => item.ref).sort()).toEqual(bom.components.filter((item) => item.cryptoProperties).map((item) => item["bom-ref"]).sort());
    expect(all.counts.kinds).toEqual({ protocol: 24, certificate: 7, key: 10, algorithm: 49 });
    expect(all.counts.quantum).toEqual({ vulnerable: 50, partly: 6, safe: 15, weak: 19, unknown: 0 });
    const order = ["weak", "vulnerable", "unknown", "partly", "safe"];
    const statuses = all.items.map((item: Body) => order.indexOf(item.quantum));
    expect(statuses).toEqual([...statuses].sort((a, b) => a - b));
    const named = (name: string) => all.items.find((item: Body) => item.name === name);
    expect(named("RSA-1024")).toMatchObject({ kind: "algorithm", type: "Signature", family: "RSA", quantum: "weak", strength: 80, places: 2 });
    expect(named("X25519MLKEM768")).toMatchObject({ type: "Key exchange", family: "ML-KEM", quantum: "safe" });
    expect(named("TLS 1.0 at 192.0.2.250:443")).toMatchObject({ kind: "protocol", type: "TLS 1.0", quantum: "weak" });
    // Post-quantum key exchange, and a certificate a quantum computer can forge.
    expect(named("TLS 1.3 at 192.0.2.1:443")).toMatchObject({ quantum: "partly" });

    const weak = await read.get("/api/crypto/cbom/assets?quantum=weak&kind=algorithm&pageSize=5&page=2");
    expect(weak).toMatchObject({ total: 8, page: 2, pageSize: 5 });
    expect(weak.items).toHaveLength(3);
    // The counts of one filter are of what the other leaves.
    expect(weak.counts.kinds).toEqual({ protocol: 8, certificate: 1, key: 2, algorithm: 8 });
    expect(weak.counts.quantum).toMatchObject({ weak: 8, safe: 15 });
    expect((await read.get("/api/crypto/cbom/assets?family=RC4")).items.map((item: Body) => item.name)).toEqual(["RC4-128"]);
    // An address or a device finds what was seen there.
    const seen = (await read.get("/api/crypto/cbom/assets?q=192.0.2.250:992&pageSize=200")).items.map((item: Body) => item.name);
    expect(seen).toEqual(expect.arrayContaining(["SSL 3.0 at 192.0.2.250:992", "RC4-128", "RSA-PKCS1-1.5"]));
    expect(await read.get(`/api/crypto/cbom/assets?networkIds=${emptyId}`)).toMatchObject({ total: 0, items: [], families: [] });
    await read.get("/api/crypto/cbom/assets?quantum=broken", 400);
    await read.get("/api/crypto/cbom/assets?extra=1", 400);
    await read.get("/api/crypto/cbom/assets?networkIds=9999", 404);
  });

  it("exports the assets a filter matches as CSV, and records it", async () => {
    const response = await viewer.get("/api/crypto/cbom/assets.csv?quantum=weak&kind=key");
    expect(response.headers["content-disposition"]).toBe('attachment; filename="nerdpoll-cbom-assets.csv"');
    const rows = response.text.trim().split("\r\n");
    expect(rows[0]).toBe("Asset,Kind,Type,Family,Quantum status,Strength (bits),Places,Used by,Reused,On the network,Imported CBOMs,Seen at,Reference");
    expect(rows).toHaveLength(3);
    expect(rows[1]).toMatch(/^RSA-1024 public key of access1\.example\.com,key,Public key,RSA,weak,80,1,1,no,yes,,192\.0\.2\.21:8443,crypto\/key\/[0-9a-f]{64}$/);
    expect((await admin.get("/api/audit?search=crypto.export")).body.items[0]).toMatchObject({ action: "crypto.export", detail: "CBOM assets, 2 rows" });
  });

  it("says what depends on an asset, and what stops when an algorithm is turned off", async () => {
    // TLS 1.2's CBC suites and SSH use it; what stops has only it.
    const sha1 = await detail("HMAC-SHA-1");
    expect(sha1.asset).toMatchObject({ name: "HMAC-SHA-1", places: 10 });
    expect(sha1.devices.map((item: Body) => item.name)).toEqual(["core1.example.com", "dist1.example.com"]);
    expect(sha1.devices[0].id).toBeGreaterThan(0);
    expect(sha1.without.works + sha1.without.breaks).toBe(10);
    expect(sha1.without.broken.map((item: Body) => item.location)).toEqual(["192.0.2.250:443", "192.0.2.250:992"]);
    expect(sha1.without.broken[0]).toMatchObject({ network: "HQ", missing: ["encryption"] });
    expect(sha1.policies).toEqual([
      expect.objectContaining({ policy: "nist", status: "acceptable", next: { status: "disallowed", from: "2031-01-01" } }),
      expect.objectContaining({ policy: "cnsa", status: "disallowed" }),
    ]);
    // Every one of these endpoints has X25519MLKEM768 and P-256 beside it, or only P-256.
    expect((await detail("X448")).without).toEqual({ works: 7, breaks: 0, broken: [] });

    const certificate = await detail("access1.example.com");
    expect(certificate.without).toBeNull();
    expect(certificate.facts).toEqual(expect.arrayContaining([{ name: "Subject", value: "CN=access1.example.com" }]));
    expect(certificate.findings.map((item: Body) => item.rule)).toEqual(expect.arrayContaining(["certificate-expired"]));
    expect(certificate.usedBy.map((item: Body) => item.name)).toEqual(expect.arrayContaining(["TLS 1.2 at 192.0.2.21:8443"]));
    expect(certificate.places).toEqual([{ location: "192.0.2.21:8443", context: expect.any(String) }]);
    await read.get("/api/crypto/cbom/asset?ref=nothing", 404);
    await read.get("/api/crypto/cbom/asset", 400);
  });

  it("checks each policy today, in 2031, and in 2036", async () => {
    const { policies } = await read.get("/api/crypto/cbom/policies");
    expect(policies.map((item: Body) => [item.id, item.configured])).toEqual([["nist", true], ["cnsa", true], ["own", false]]);
    const [nist, cnsa, own] = policies;
    expect(nist.days.map((day: Body) => [day.label, day.counts])).toEqual([
      ["Today", { total: 14, meets: 0, partly: 10, fails: 4, deprecated: 0 }],
      ["Start of 2031", { total: 14, meets: 0, partly: 10, fails: 4, deprecated: 10 }],
      ["Start of 2036", { total: 14, meets: 0, partly: 0, fails: 14, deprecated: 0 }],
    ]);
    expect(cnsa.days[0].counts).toMatchObject({ partly: 1, fails: 13 });
    // No rules set: nothing to meet, so it never passes.
    expect(own.days).toEqual([expect.objectContaining({ pass: false })]);
  });

  it("answers one policy endpoint by endpoint: what has no allowed way, and what to turn off", async () => {
    const nist = await read.get("/api/crypto/cbom/policies/nist?pageSize=200");
    expect(nist).toMatchObject({ pass: false, total: 14, policy: { id: "nist", name: "NIST transition" } });
    const at = (location: string) => nist.items.find((item: Body) => item.location === location);
    expect(at("192.0.2.250:443")).toMatchObject({ state: "fails", missing: ["protocol version", "key exchange"] });
    expect(at("192.0.2.21:8443")).toMatchObject({ state: "fails", missing: ["certificate"] });
    expect(at("192.0.2.22:389")).toMatchObject({ state: "partly", missing: [], turnOff: ["X25519", "TLS 1.1", "TLS 1.0"] });
    expect(at("192.0.2.1:443")).toMatchObject({ state: "partly", device: "core1.example.com", network: "HQ", protocol: "tls" });
    // The hybrid is approved, X25519 alone is not.
    expect(at("192.0.2.1:443").turnOff).toContain("X25519");
    expect(at("192.0.2.1:443").turnOff).not.toContain("X25519MLKEM768");
    expect(nist.issues.find((item: Body) => item.name === "RSA-1024")).toMatchObject({ status: "disallowed", reason: "80 bits of strength, less than the 112 NIST requires (SP 800-131A)" });
    expect(nist.issues.find((item: Body) => item.name === "TLS 1.0")).toMatchObject({ kind: "protocol", ref: null, places: 4 });

    expect((await read.get("/api/crypto/cbom/policies/nist?state=fails")).items.map((item: Body) => item.location).sort()).toEqual(["192.0.2.11:22", "192.0.2.21:8443", "192.0.2.250:443", "192.0.2.250:992"]);
    expect((await read.get("/api/crypto/cbom/policies/nist?q=dist1")).total).toBe(2);
    const later = await read.get("/api/crypto/cbom/policies/nist?at=2031-01-01&state=deprecated&pageSize=200");
    expect(later).toMatchObject({ at: "2031-01-01", total: 10 });
    // It has ML-KEM; its certificate is what will be deprecated.
    expect(later.items.find((item: Body) => item.location === "192.0.2.1:443").deprecated).toEqual(["certificate"]);
    // Nothing scanned proves nothing.
    expect(await read.get(`/api/crypto/cbom/policies/nist?networkIds=${emptyId}`)).toMatchObject({ pass: false, total: 0 });
    for (const id of ["fips", "NIST", "0"]) await read.get(`/api/crypto/cbom/policies/${id}`, 400);
    await read.get("/api/crypto/cbom/policies/nist?at=2031", 400);
  });

  it("lets an administrator set rules of their own, which everyone reads and CI can ask", async () => {
    expect(await read.get("/api/crypto/policy")).toEqual({ policy: DEFAULT_POLICY, configured: false });
    expect((await viewer.put("/api/crypto/policy").send({ minTls: "1.2" })).status).toBe(403);
    expect((await admin.put("/api/crypto/policy").send({ minTls: "1.1" })).status).toBe(400);
    expect((await admin.put("/api/crypto/policy").send({ other: true })).status).toBe(400);
    const set = await admin.put("/api/crypto/policy").send({ minTls: "1.2", minRsaBits: 2048, banned: ["3DES*", "rc4", "HMAC-MD5"] });
    expect(set.body).toMatchObject({ configured: true, policy: { minTls: "1.2", minRsaBits: 2048, banned: ["3DES*", "rc4", "HMAC-MD5"], quantumYear: 2035 } });
    const own = await read.get("/api/crypto/cbom/policies/own?pageSize=200");
    const states = Object.fromEntries(own.items.map((item: Body) => [item.location, [item.state, ...item.missing, ...item.turnOff]]));
    expect(states["192.0.2.250:443"]).toEqual(["fails", "protocol version"]);
    expect(states["192.0.2.21:8443"]).toEqual(["fails", "certificate", "TLS_RSA_WITH_AES_256_CBC_SHA"]);
    expect(states["192.0.2.22:389"]).toEqual(["partly", "TLS 1.1", "TLS 1.0"]);
    expect(states["192.0.2.1:443"]).toEqual(["meets"]);
    expect(own.issues.find((item: Body) => item.name === "RC4-128").reason).toBe("Your policy does not allow rc4");
    expect((await admin.get("/api/audit?search=crypto.policy")).body.items[0].detail).toContain('"minTls":"1.2"');

    // Rules everything meets: a pass, once there is one.
    await admin.put("/api/crypto/policy").send({ minTls: "", minRsaBits: 0, banned: ["Skipjack"] });
    expect(await read.get("/api/crypto/cbom/policies/own")).toMatchObject({ pass: true, counts: { total: 14, meets: 14 } });
    expect((await read.get("/api/crypto/cbom/policies")).policies[2].days[0].pass).toBe(true);
    await admin.put("/api/crypto/policy").send({ banned: [], maxCertificateDays: 30 });
    expect((await read.get("/api/crypto/cbom/policies/own?q=core1")).items.map((item: Body) => [item.location, item.state])).toEqual([["192.0.2.1:443", "fails"], ["192.0.2.1:22", "meets"]]);
    await admin.put("/api/crypto/policy").send({ maxCertificateDays: 0 });
    expect((await read.get("/api/crypto/cbom/policies/own")).pass).toBe(false);
  });

  it("plans what each endpoint has to do, in order, with the milestones and the platforms that move together", async () => {
    const plan = await read.get("/api/crypto/plan?pageSize=200");
    expect(plan).toMatchObject({ quantumYear: 2035, total: 14, summary: { endpoints: 14, done: 0, now: 5, priority: 0, exposed: 0 } });
    const steps = (location: string) => plan.items.find((item: Body) => item.location === location).steps.map((step: Body) => [step.id, step.by]);
    expect(steps("192.0.2.21:8443")).toEqual([["legacy-off", null], ["key-size", null], ["tls13", "2030-01-02"], ["pq-key-exchange", "2035-12-31"], ["pq-signature", "2035-12-31"]]);
    expect(steps("192.0.2.1:443")).toEqual([["pq-signature", "2035-12-31"], ["classical-off", "2035-12-31"]]);
    expect(steps("192.0.2.11:22")).toEqual([["key-size", null], ["pq-key-exchange", "2035-12-31"], ["pq-signature", "2035-12-31"]]);
    const milestone = (id: string) => plan.milestones.find((item: Body) => item.id === id);
    expect(milestone("legacy-off")).toMatchObject({ total: 12, done: 8 });
    expect(milestone("pq-key-exchange")).toMatchObject({ total: 14, done: 6, by: "2035-12-31", priorityBy: "2030-12-31" });
    // 192.0.2.250:992 showed no certificate: its key's size is not known, and it is not counted as ready.
    expect(milestone("key-size")).toMatchObject({ total: 13, done: 11 });
    expect(milestone("pq-signature")).toMatchObject({ total: 14, done: 0 });
    expect(plan.items.find((item: Body) => item.location === "192.0.2.250:992").steps.find((step: Body) => step.id === "pq-signature").detail).toBe("The scan did not see its certificate: check what key it has");
    // dist1's web server has no ML-KEM on 17.6.5; core1's, on 17.9.4, does.
    const dist = plan.platforms.find((item: Body) => item.osVersion === "17.6.5");
    expect(dist).toMatchObject({ vendor: "Cisco", platform: "Cisco IOS-XE", devices: 1, endpoints: 2, done: 0, provenOn: ["17.9.4"] });
    expect(plan.platforms.find((item: Body) => item.osVersion === "17.9.4").provenOn).toEqual([]);

    const locations = async (query: string) => (await read.get(`/api/crypto/plan?pageSize=200&${query}`)).items.map((item: Body) => item.location).sort();
    expect(await locations("only=now")).toEqual(["192.0.2.11:22", "192.0.2.21:8443", "192.0.2.22:389", "192.0.2.250:443", "192.0.2.250:992"]);
    expect(await locations("step=key-size")).toEqual(["192.0.2.11:22", "192.0.2.21:8443"]);
    expect(await locations(`platform=${encodeURIComponent(dist.key)}`)).toEqual(["192.0.2.11:22", "192.0.2.11:443"]);
    expect(await locations("platform=unknown")).toHaveLength(10);
    expect(await locations("q=17.9.4")).toEqual(["192.0.2.1:22", "192.0.2.1:443"]);
    expect(await locations("only=done")).toEqual([]);
    expect((await read.get(`/api/crypto/plan?networkIds=${emptyId}`)).summary.endpoints).toBe(0);
    await read.get("/api/crypto/plan?step=nothing", 400);
  });

  it("moves the dates and shows what is exposed by the priority and secrecy of a network, and of a device apart from it", async () => {
    expect((await viewer.put(`/api/crypto/plan/networks/${networkId}`).send({ priority: true, secretYears: 0 })).status).toBe(403);
    expect((await admin.put(`/api/crypto/plan/networks/${networkId}`).send({ priority: true })).status).toBe(400);
    expect((await admin.put("/api/crypto/plan/networks/9999").send({ priority: true, secretYears: 0 })).status).toBe(404);
    const year = new Date().getUTCFullYear();
    const reach = 2035 - year;
    expect((await admin.put(`/api/crypto/plan/networks/${networkId}`).send({ priority: false, secretYears: reach })).status).toBe(200);
    const core = test.ctx.db.get<{ id: number }>("SELECT id FROM devices WHERE sys_name = 'core1.example.com'")!.id;
    const settings = await admin.put(`/api/crypto/plan/devices/${core}`).send({ priority: true, secretYears: 0 });
    expect(settings.body).toEqual({
      networks: [{ id: emptyId, name: "Empty", priority: false, secretYears: 0 }, { id: networkId, name: "HQ", priority: false, secretYears: reach }],
      devices: [{ id: core, name: "core1.example.com", networkId, networkName: "HQ", priority: true, secretYears: 0 }],
    });
    expect(await read.get("/api/crypto/plan/settings")).toEqual(settings.body);
    const plan = await read.get("/api/crypto/plan?pageSize=200");
    const item = (location: string) => plan.items.find((each: Body) => each.location === location);
    // Its data is still secret in 2035, and its key exchange is not post-quantum.
    expect(item("192.0.2.11:443")).toMatchObject({ exposed: true, priority: true, priorityReason: "data", secretYears: reach });
    expect(item("192.0.2.11:443").steps.find((step: Body) => step.id === "pq-key-exchange").by).toBe("2030-12-31");
    // ML-KEM already: what is recorded today stays secret.
    expect(item("192.0.2.22:25")).toMatchObject({ exposed: false, priority: true });
    expect(item("192.0.2.1:22")).toMatchObject({ exposed: false, priority: true, priorityReason: "set" });
    expect(plan.summary).toMatchObject({ priority: 14, exposed: 7 });
    expect(plan.items[0].exposed).toBe(true);
    // A later quantum computer reaches less.
    await admin.put("/api/crypto/policy").send({ quantumYear: 2036 });
    expect((await read.get("/api/crypto/plan")).summary.exposed).toBe(0);
    await admin.put("/api/crypto/policy").send({ quantumYear: 2035 });

    // Back to its network's.
    await admin.put(`/api/crypto/plan/devices/${core}`).send({ priority: null, secretYears: null });
    expect((await read.get("/api/crypto/plan/settings")).devices).toEqual([]);
    expect((await admin.put("/api/crypto/plan/devices/9999").send({ priority: null, secretYears: null })).status).toBe(404);
    expect((await admin.get("/api/audit?search=crypto.plan")).body.items.map((each: Body) => [each.target, each.detail])).toEqual([
      ["core1.example.com", "as its network"],
      ["core1.example.com", "priority system, data secret for 0 years"],
      ["HQ", `not a priority system, data secret for ${reach} years`],
    ]);
  });

  it("exports the plan with the fields of OMB M-23-02's inventory, by the list's filters", async () => {
    const all = await viewer.get("/api/crypto/plan.csv");
    expect(all.headers["content-disposition"]).toBe('attachment; filename="nerdpoll-migration-plan.csv"');
    expect(all.text.trim().split("\r\n")).toHaveLength(15);
    const [header, row] = (await viewer.get("/api/crypto/plan.csv?q=192.0.2.11:443")).text.trim().split("\r\n");
    expect(header).toBe("Network,Address,Service,Protocol,Device,Vendor,Model,Operating system,Operating system version,Key exchange,Authentication,Key length,Priority system,Data secret for (years),Exposed to later decryption,Next step,Due,All steps,Services provided,Identified as (not polled),Device interface,Held by");
    expect(row).toMatch(/^HQ,192\.0\.2\.11:443,HTTPS,TLS,dist1\.example\.com,Cisco,,Cisco IOS-XE,17\.6\.5,.*RSA key transport,RSA,2048,yes,\d+,yes,Turn on TLS 1\.3,2030-01-02,/);
  });

  it("answers an assistant over MCP as the page's routes do", async () => {
    const { callTool } = await import("../src/mcp/tools.js");
    const caller = { admin: false, operator: false, scan: false, changes: false, rest: () => Promise.reject(new Error("These tools read the store.")) };
    const ask = async (name: string, args: Body = {}): Promise<Body> => {
      const outcome = await callTool(test.ctx, name, args, caller);
      expect(outcome.kind, name).toBe("result");
      const { result } = outcome as unknown as { result: { isError: boolean; structuredContent: Body } };
      expect(result.isError, name).toBe(false);
      return result.structuredContent;
    };
    expect(await ask("search_crypto_assets", { quantum: "weak", limit: 5 })).toMatchObject({ total: 19, returned: 5, items: (await read.get("/api/crypto/cbom/assets?quantum=weak&pageSize=5")).items });
    const ref = await refOf("RSA-1024");
    expect(await ask("get_crypto_asset", { ref })).toEqual(await read.get(`/api/crypto/cbom/asset?ref=${encodeURIComponent(ref)}`));
    expect((await ask("check_crypto_policy")).policies).toEqual((await read.get("/api/crypto/cbom/policies")).policies);
    expect((await ask("check_crypto_policy", { policy: "nist", state: "fails" })).items).toEqual((await read.get("/api/crypto/cbom/policies/nist?state=fails")).items);
    expect(await ask("migration_plan", { step: "key-size" })).toMatchObject({ total: 2, items: (await read.get("/api/crypto/plan?step=key-size")).items });
  });

  it("builds the CBOM again only once something in the database changed", async () => {
    const { cbomIndex } = await import("../src/crypto/cbomRoutes.js");
    const networks = String(networkId);
    const first = cbomIndex(test.ctx, { networkIds: networks });
    expect(cbomIndex(test.ctx, { networkIds: networks })).toBe(first);
    expect(cbomIndex(test.ctx)).not.toBe(first);
    const again = cbomIndex(test.ctx, { networkIds: networks });
    test.ctx.db.run("UPDATE crypto_endpoints SET service = service WHERE address = '192.0.2.1'");
    expect(cbomIndex(test.ctx, { networkIds: networks })).not.toBe(again);
  });
});

// --- small CBOMs, by hand ---------------------------------------------------------

/** One place that uses these algorithms, as an SSH or IKE protocol lists them. */
function bomOf(type: string, version: string, algorithms: AlgorithmFacts[], extra: CbomComponent[] = []): CbomIndex {
  const component = (facts: AlgorithmFacts): CbomComponent => ({
    type: "cryptographic-asset",
    "bom-ref": `algorithm/${facts.name}`,
    name: facts.name,
    cryptoProperties: { assetType: "algorithm", algorithmProperties: { primitive: facts.primitive, ...(facts.family ? { algorithmFamily: facts.family } : {}), ...(facts.classicalSecurityLevel === undefined ? {} : { classicalSecurityLevel: facts.classicalSecurityLevel }) } },
    evidence: { occurrences: [{ location: "192.0.2.9:500" }] },
  });
  const protocol: CbomComponent = { type: "cryptographic-asset", "bom-ref": "protocol", name: `${type} at 192.0.2.9:500`, cryptoProperties: { assetType: "protocol", protocolProperties: { type, version } }, evidence: { occurrences: [{ location: "192.0.2.9:500" }] } };
  const components = [protocol, ...algorithms.map(component), ...extra];
  return new CbomIndex({ components, dependencies: [{ ref: "protocol", dependsOn: components.slice(1).map((item) => item["bom-ref"]) }] } as unknown as Cbom);
}
const only = (index: CbomIndex, policy: "nist" | "cnsa" | "own", at: string, own: OwnPolicy = DEFAULT_POLICY) => evaluate(index, policy, own, at).places[0]!;

describe("the policies", () => {
  it("dates NIST's transition: RSA and elliptic curves deprecated after 2030 and disallowed after 2035, SHA-1 disallowed after 2030", () => {
    const ssh = bomOf("ssh", "2.0", [sshKexFacts("ecdh-sha2-nistp384"), sshHostKeyFacts("ecdsa-sha2-nistp384"), cipherFacts("aes256-ctr"), macFacts("hmac-sha1", true)]);
    expect(only(ssh, "nist", "2030-12-31")).toMatchObject({ state: "meets", deprecated: [] });
    expect(only(ssh, "nist", "2031-01-01")).toMatchObject({ state: "fails", missing: ["integrity"] });
    const modern = bomOf("ssh", "2.0", [sshKexFacts("ecdh-sha2-nistp384"), sshHostKeyFacts("ecdsa-sha2-nistp384"), cipherFacts("aes256-ctr"), macFacts("hmac-sha2-256", true)]);
    expect(only(modern, "nist", "2031-01-01")).toMatchObject({ state: "meets", deprecated: ["key exchange", "host key"] });
    expect(only(modern, "nist", "2036-01-01")).toMatchObject({ state: "fails", missing: ["key exchange", "host key"] });
  });

  it("needs no MAC beside an authenticated cipher, and says which MACs to turn off", () => {
    const ssh = bomOf("ssh", "2.0", [sshKexFacts("ecdh-sha2-nistp256"), sshHostKeyFacts("ecdsa-sha2-nistp256"), cipherFacts("aes256-gcm@openssh.com"), macFacts("hmac-md5", true)]);
    expect(only(ssh, "nist", "2026-12-24")).toMatchObject({ state: "partly", missing: [], turnOff: ["HMAC-MD5"] });
  });

  it("takes CNSA 2.0 alone after its dates: ML-KEM-1024, ML-DSA-87, AES-256, SHA-384", () => {
    const ready = bomOf("ike", "2", [ikeKeFacts("ECP-384 (20)"), ikeKeFacts("ML-KEM-1024 (37)"), cipherFacts("AES-256-GCM"), macFacts("hmac-sha2-384", true)]);
    expect(only(ready, "cnsa", "2026-12-24").state).not.toBe("fails");
    // The first exchange stays classical beside ML-KEM (RFC 9370): require it, and do not turn the group off.
    expect(only(ready, "cnsa", "2031-01-01")).toMatchObject({ state: "partly", missing: [], turnOff: [], notes: [expect.stringMatching(/^Require ML-KEM-1024/)] });
    const small = bomOf("ike", "2", [ikeKeFacts("ECP-384 (20)"), ikeKeFacts("ML-KEM-768 (36)"), cipherFacts("AES-128-GCM"), macFacts("hmac-sha2-256", true)]);
    expect(only(small, "cnsa", "2031-01-01")).toMatchObject({ state: "fails", missing: ["key exchange", "encryption", "integrity"] });
    const status = (facts: AlgorithmFacts, at: string) => {
      const index = bomOf("ssh", "2.0", [facts]);
      return verdicts(index, `algorithm/${facts.name}`, DEFAULT_POLICY, at).find((item) => item.policy === "cnsa")!;
    };
    expect(status(signatureFacts("ML-DSA-87"), "2036-01-01").status).toBe("acceptable");
    expect(status(signatureFacts("ML-DSA-65"), "2026-12-24").status).toBe("disallowed");
    expect(status(publicKeyFacts("RSA", 3072, ""), "2026-12-24")).toMatchObject({ status: "deprecated", next: { status: "disallowed", from: "2031-01-01" } });
    expect(status(publicKeyFacts("RSA", 2048, ""), "2026-12-24").status).toBe("disallowed");
  });

  it("matches a banned name or family whole, in any case, with * for any letters, quickly whatever the pattern", () => {
    expect(bannedMatcher("*-cbc")("AES-128-CBC")).toBe(true);
    expect(bannedMatcher("*-cbc")("AES-128-CBC-CTS")).toBe(false);
    expect(bannedMatcher("RSA")("RSA-2048")).toBe(false);
    expect(bannedMatcher("RSA*")("RSA-2048")).toBe(true);
    expect(bannedMatcher("a*b*c")("axxbyyc")).toBe(true);
    expect(bannedMatcher("a*bc*c")("abc")).toBe(false);
    expect(bannedMatcher("*")("")).toBe(true);
    // Punctuation is what it is, never a pattern.
    expect(bannedMatcher("a.c")("abc")).toBe(false);
    const started = performance.now();
    expect(bannedMatcher(`${"*a".repeat(40)}b`)("a".repeat(5000))).toBe(false);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("bans a family and requires post-quantum key exchange when an administrator says so", () => {
    const ssh = bomOf("ssh", "2.0", [sshKexFacts("mlkem768x25519-sha256"), sshKexFacts("curve25519-sha256"), sshHostKeyFacts("ssh-ed25519"), cipherFacts("aes256-ctr"), cipherFacts("3des-cbc"), macFacts("hmac-sha2-256", true)]);
    const own = { ...DEFAULT_POLICY, banned: ["3DES"], postQuantumKeyExchange: true };
    expect(only(ssh, "own", "2026-12-24", own)).toMatchObject({ state: "partly", missing: [], turnOff: ["curve25519-sha256", "3DES-EDE-CBC"] });
    const old = bomOf("ssh", "2.0", [sshKexFacts("curve25519-sha256"), sshHostKeyFacts("ssh-ed25519"), cipherFacts("aes256-ctr"), macFacts("hmac-sha2-256", true)]);
    expect(only(old, "own", "2026-12-24", own)).toMatchObject({ state: "fails", missing: ["key exchange"] });
  });
});

describe("reading an algorithm", () => {
  it("knows it by its fields, or by its name alone, as another tool's CBOM may give it", () => {
    const named = (name: string) => algorithmTraits({ type: "cryptographic-asset", "bom-ref": name, name, cryptoProperties: { assetType: "algorithm" } });
    expect(named("RSA-4096")).toMatchObject({ family: "RSA", role: "signature", bits: 4096, quantum: "vulnerable" });
    expect(named("RSA-1024")).toMatchObject({ strength: 80, quantum: "weak" });
    expect(named("ECDH-secp384r1")).toMatchObject({ role: "kex", curve: "P-384", strength: 192, quantum: "vulnerable" });
    expect(named("ML-KEM-1024")).toMatchObject({ family: "ML-KEM", role: "kex", bits: 1024, postQuantum: true, quantum: "safe" });
    expect(named("AES-128-CBC")).toMatchObject({ family: "AES", role: "cipher", bits: 128, quantum: "safe" });
    expect(named("SHA256withRSA")).toMatchObject({ role: "signature", hash: "SHA-256", quantum: "vulnerable" });
    expect(named("SHA1withRSA")).toMatchObject({ hash: "SHA-1", quantum: "weak" });
    expect(named("MD5")).toMatchObject({ role: "hash", quantum: "weak" });
    expect(named("DESede")).toMatchObject({ family: "3DES", quantum: "weak" });
    expect(named("Quux-9000")).toMatchObject({ family: "", role: "other", quantum: "unknown" });
  });
});

describe("turning an algorithm off", () => {
  it("counts a place that has another as working, one with nothing else as stopped, and leaves out places without it", () => {
    const index = bomOf("ssh", "2.0", [sshKexFacts("curve25519-sha256"), sshHostKeyFacts("ssh-ed25519"), cipherFacts("aes256-ctr"), cipherFacts("aes128-ctr"), macFacts("hmac-sha2-256", true)]);
    expect(without(index, "algorithm/AES-128-CTR")).toMatchObject([{ works: true, missing: [] }]);
    expect(without(index, "algorithm/curve25519-sha256")).toMatchObject([{ works: false, missing: ["key exchange"] }]);
    expect(without(index, "protocol")).toEqual([]);
    const all: Rules = { algorithm: () => true };
    expect(assessPlace(index, places(index)[0]!, all)).toMatchObject({ state: "meets" });
  });
});

describe("the stored policy", () => {
  let test: TestApp;
  beforeEach(async () => {
    test = await makeTestApp();
    return () => test.close();
  });

  it("falls back to no rules when what is stored cannot be read", () => {
    const store = new PolicyStore(test.ctx.db);
    store.update({ minTls: "1.3" });
    expect(store.get().minTls).toBe("1.3");
    test.ctx.db.run("UPDATE settings SET value = '{\"minTls\":7}' WHERE key = 'cryptoPolicy'");
    expect(store.get()).toEqual(DEFAULT_POLICY);
    test.ctx.db.run("UPDATE settings SET value = 'nonsense' WHERE key = 'cryptoPolicy'");
    expect(store.get()).toEqual(DEFAULT_POLICY);
  });
});
