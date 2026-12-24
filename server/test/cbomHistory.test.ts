// The CBOM over time (#188) and CBOMs from other tools (#189). The lab's
// network is scanned twice, the second time with its UPS (192.0.2.250), whose
// old TLS is what drifted; the files imported are made here, in the shapes
// other tools write.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request, { type Agent } from "supertest";
import { CbomIndex } from "../src/crypto/assets.js";
import type { Cbom, CbomComponent } from "../src/crypto/cbom.js";
import { ImportError, readBom } from "../src/crypto/importBom.js";
import { DEFAULT_POLICY } from "../src/crypto/policies.js";
import { compare, COUNTS_KEPT, drift, TAKEN_MAX, WHOLE_KEPT } from "../src/crypto/snapshots.js";
import { startCryptoLab, type CryptoLab } from "./cryptoLab.js";
import { adminAgent, apiToken, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";

const COMMUNITY = "placeholder-community";
const device = (address: string, name: string) => syntheticDevice({ community: COMMUNITY, sysName: name, sysObjectId: "1.3.6.1.4.1.9.1.2494", sysDescr: "Cisco IOS Software, Version 17.9.4a", interfaces: [{ ifIndex: 1, name: "Vlan10", ip: address }] });
const AGENTS = { "192.0.2.1": device("192.0.2.1", "core1.example.com"), "192.0.2.250": device("192.0.2.250", "ups1.example.com") };

type Body = Record<string, any>;

/** What a code scanner writes: a service that signs with SHA-1, encrypts with AES, and keeps a key in the file it should not. */
const PAYMENTS = {
  $schema: "http://cyclonedx.org/schema/bom-1.6.schema.json",
  bomFormat: "CycloneDX",
  specVersion: "1.6",
  metadata: { timestamp: "2026-11-30T08:00:00Z", component: { type: "application", name: "payments-api", version: "1.4.2" }, tools: { components: [{ type: "application", name: "cbomkit", version: "2.0.0" }] } },
  components: [
    { type: "library", "bom-ref": "lib", name: "bcprov", version: "1.78", components: [{ type: "cryptographic-asset", "bom-ref": "md5", name: "MD5", cryptoProperties: { assetType: "algorithm", algorithmProperties: { primitive: "hash" } } }] },
    {
      type: "cryptographic-asset",
      "bom-ref": "aes",
      name: "AES",
      cryptoProperties: { assetType: "algorithm", algorithmProperties: { primitive: "ae", parameterSetIdentifier: "256", mode: "gcm", cryptoFunctions: ["encrypt", "decrypt", "no-such-function"], executionEnvironment: "software-plain-ram" }, oid: "2.16.840.1.101.3.4.1.46" },
      evidence: { occurrences: [{ location: "src/Vault.java", line: 42, additionalContext: "javax.crypto.Cipher#getInstance" }, { location: "src/Vault.java", line: 42 }, { location: "src/Backup.java", line: 7 }] },
    },
    { type: "cryptographic-asset", "bom-ref": "rsa", name: "RSA-2048", cryptoProperties: { assetType: "algorithm", algorithmProperties: { primitive: "signature", parameterSetIdentifier: "2048" } }, evidence: { occurrences: [{ location: "src/Sign.java", line: 9 }] } },
    { type: "cryptographic-asset", "bom-ref": "key", name: "vault key", cryptoProperties: { assetType: "related-crypto-material", relatedCryptoMaterialProperties: { type: "secret-key", size: 256, value: "placeholder-key-material", algorithmRef: "aes" } } },
    { type: "cryptographic-asset", "bom-ref": "tls", name: "TLS", cryptoProperties: { assetType: "protocol", protocolProperties: { type: "tls", version: "1.2", cipherSuites: [{ name: "TLS_AES_256_GCM_SHA384", algorithms: ["aes", "nowhere"] }], cryptoRefArray: ["rsa"] } } },
  ],
  dependencies: [{ ref: "lib", provides: ["md5"] }, { ref: "tls", dependsOn: ["aes"] }],
};

describe("the CBOM over time and from other tools", () => {
  let lab: CryptoLab;
  let test: TestApp;
  let admin: Agent;
  let viewer: Agent;
  let networkId: number;
  let network: Body;
  let coreId: number;
  let hook: { url: string; received: Body[]; close: () => void };

  const scan = async () => {
    expect((await admin.post(`/api/networks/${networkId}/crypto-scan`).send({ scope: "all" })).status).toBe(202);
    await test.ctx.cryptoScans.idle();
  };

  beforeAll(async () => {
    const received: Body[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        received.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Body);
        res.end("ok");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    hook = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`, received, close: () => server.close() };
    lab = await startCryptoLab();
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory(AGENTS), cryptoProbe: lab.probe });
    admin = await adminAgent(test);
    ({ agent: viewer } = await userAgent(test, admin));
    const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
    await admin.put("/api/settings").send({ cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 32, cryptoPerHost: 4, cryptoTimeoutMs: 2000 });
    network = { name: "HQ", targets: "192.0.2.1", snmpCredentialIds: [snmp.body.credential.id], snmpTimeoutMs: 250 };
    networkId = (await admin.post("/api/networks").send(network)).body.network.id;
    await admin.post(`/api/networks/${networkId}/scan`).send();
    await test.ctx.discovery.idle();
    coreId = (await admin.get("/api/devices?search=core1")).body.items[0].id;
    expect((await admin.post("/api/webhooks").send({ name: "Drift", url: hook.url, format: "json", events: ["crypto.drift"], allowHttp: true })).status).toBe(201);
    network = { ...network, cryptoAllowed: true };
    await admin.put(`/api/networks/${networkId}`).send(network);
    await scan();
  }, 60_000);
  afterAll(async () => {
    hook.close();
    await test.close();
    await lab.close();
  });

  const read = {
    async get(path: string, status = 200): Promise<Body> {
      const response = await viewer.get(path);
      expect(response.status, `${path}: ${response.text.slice(0, 300)}`).toBe(status);
      return response.body;
    },
  };
  const send = (query: string, body: unknown, agent = admin) => agent.post(`/api/crypto/cbom/imports?${query}`).send(body as object);

  it("keeps a snapshot after each crypto scan, compares two, and tells webhooks what is worse", async () => {
    const [first] = (await read.get(`/api/crypto/cbom/snapshots?networkId=${networkId}`)).items;
    expect(first).toMatchObject({ networkId, networkName: "HQ", takenBy: "", label: "", whole: true, counts: { endpoints: 2, assets: { weak: 0 }, policies: { nist: { fails: 0 }, own: null } } });
    await test.ctx.webhooks.idle();
    expect(hook.received, "a first scan has nothing to be compared with").toEqual([]);

    // The UPS joins the network.
    network = { ...network, targets: "192.0.2.1\n192.0.2.250" };
    await admin.put(`/api/networks/${networkId}`).send(network);
    await admin.post(`/api/networks/${networkId}/scan`).send();
    await test.ctx.discovery.idle();
    await scan();
    const { items } = await read.get(`/api/crypto/cbom/snapshots?networkId=${networkId}`);
    expect(items).toHaveLength(2);
    expect(items[0].counts).toMatchObject({ endpoints: 4, policies: { nist: { fails: 2 } } });
    expect(items[0].counts.assets.weak).toBeGreaterThan(5);
    expect((await read.get("/api/crypto/cbom/snapshots")).items).toEqual([items[0]]);

    const between = await read.get(`/api/crypto/cbom/compare?from=${first.id}&to=${items[0].id}&pageSize=200`);
    expect(between).toMatchObject({ network: { id: networkId, name: "HQ" }, from: { id: first.id }, to: { id: items[0].id }, now: null, counts: { gone: 0 } });
    const change = (name: string) => between.items.find((item: Body) => item.name === name);
    expect(change("RC4-128")).toMatchObject({ change: "added", kind: "algorithm", quantum: "weak", placesAdded: ["192.0.2.250:992"] });
    expect(change("HMAC-SHA-1")).toMatchObject({ change: "changed", placesAdded: ["192.0.2.250:443", "192.0.2.250:992"], placesGone: [] });
    expect(change("TLS 1.0 at 192.0.2.250:443").change).toBe("added");
    expect(change("TLS 1.3 at 192.0.2.1:443"), "what stayed is not listed").toBeUndefined();
    expect(between.counts.added + between.counts.changed).toBe(between.total);
    expect((await read.get(`/api/crypto/cbom/compare?from=${first.id}&change=added&kind=algorithm&quantum=weak&q=rc4`)).items.map((item: Body) => item.name)).toEqual(["RC4-128"]);
    // Backwards, and with now.
    expect((await read.get(`/api/crypto/cbom/compare?from=${items[0].id}&to=${first.id}`)).counts).toEqual({ added: 0, changed: between.counts.changed, gone: between.counts.added });
    const now = await read.get(`/api/crypto/cbom/compare?from=${items[0].id}`);
    expect(now).toMatchObject({ to: null, total: 0, now: items[0].counts });
    const csv = (await viewer.get(`/api/crypto/cbom/compare.csv?from=${first.id}&change=added&q=RC4`)).text.trim().split("\r\n");
    expect(csv[0]).toBe("Change,Asset,Kind,Type,Quantum status,Places added,Places gone,Now uses,No longer uses,Reference");
    expect(csv[1]).toBe("added,RC4-128,algorithm,Encryption,weak,192.0.2.250:992,,,,crypto/algorithm/rc4-128");

    await test.ctx.webhooks.idle();
    expect(hook.received).toHaveLength(1);
    const { events, network: of } = hook.received[0]!;
    expect(of).toMatchObject({ id: networkId, name: "HQ" });
    const said = events.map((event: Body) => event.text);
    expect(said).toContain("RC4-128 is new on this network (broken or too weak today; NIST's transition does not allow it): at 192.0.2.250:992");
    expect(said).toContain("SSL 3.0 is new on this network (an old version): at 192.0.2.250:992");
    expect(events.find((event: Body) => event.subject === "192.0.2.250:992")).toMatchObject({
      event: "crypto.drift",
      text: "192.0.2.250:992 (ups1.example.com) is new and cannot meet NIST's transition: no allowed protocol version, key exchange, encryption",
      device: { name: "ups1.example.com", address: "192.0.2.250" },
      after: "cannot meet it",
    });

    // Nothing changed: nothing to tell.
    await scan();
    await test.ctx.webhooks.idle();
    expect(hook.received).toHaveLength(1);
  });

  it("lets an administrator keep the CBOM of a moment, download it later, and delete it", async () => {
    expect((await viewer.post("/api/crypto/cbom/snapshots").send({ networkId })).status).toBe(403);
    expect((await admin.post("/api/crypto/cbom/snapshots").send({ networkId: 9999 })).status).toBe(404);
    const made = await admin.post("/api/crypto/cbom/snapshots").send({ networkId, label: "Before the TLS change" });
    expect(made.status).toBe(201);
    const { snapshot } = made.body;
    expect(snapshot).toMatchObject({ takenBy: "admin", label: "Before the TLS change", whole: true });
    const file = await viewer.get(`/api/crypto/cbom/snapshots/${snapshot.id}/cbom?specVersion=1.6`).buffer(true).parse((res, done) => {
      let text = "";
      res.on("data", (chunk) => (text += String(chunk)));
      res.on("end", () => done(null, JSON.parse(text)));
    });
    expect(file.headers["content-disposition"]).toBe(`attachment; filename="nerdpoll-cbom-HQ-${snapshot.takenAt.slice(0, 10)}.cdx.json"`);
    expect(file.body).toMatchObject({ bomFormat: "CycloneDX", specVersion: "1.6", metadata: { timestamp: snapshot.takenAt } });
    expect((await viewer.delete(`/api/crypto/cbom/snapshots/${snapshot.id}`)).status).toBe(403);
    expect((await admin.delete(`/api/crypto/cbom/snapshots/${snapshot.id}`)).status).toBe(200);
    expect((await admin.delete(`/api/crypto/cbom/snapshots/${snapshot.id}`)).status).toBe(404);
    await read.get(`/api/crypto/cbom/snapshots/${snapshot.id}/cbom`, 404);
    const audit = (await admin.get("/api/audit?search=crypto.snapshot")).body.items.map((item: Body) => [item.action, item.target]);
    expect(audit.slice(0, 2)).toEqual([["crypto.snapshot_delete", "HQ"], ["crypto.snapshot", "HQ"]]);
  });

  it("keeps the newest CBOMs whole and the counts of older ones, and what people took until they delete it", async () => {
    const { cryptoSnapshots: store, networks } = test.ctx;
    const id = networks.byId(networkId)!.id;
    const other = (await admin.post("/api/networks").send({ ...network, name: "Kept", targets: "198.51.100.1" })).body.network.id as number;
    const index = new CbomIndex(store.lastScanBom(id)!);
    const taken = store.add(other, index, DEFAULT_POLICY, { user: "admin", label: "audit" });
    const first = store.add(other, index, DEFAULT_POLICY);
    for (let i = 0; i < WHOLE_KEPT; i++) store.add(other, index, DEFAULT_POLICY);
    expect(store.byId(first.id)).toMatchObject({ whole: false, counts: first.counts });
    expect(store.byId(taken.id)!.whole).toBe(true);
    expect(store.list(other).filter((item) => item.whole)).toHaveLength(WHOLE_KEPT + 1);
    expect((await read.get(`/api/crypto/cbom/compare?from=${first.id}`, 409)).error).toMatch(/^Only the counts of the snapshot of .* are kept: it is too old to compare\.$/);
    await read.get(`/api/crypto/cbom/compare?from=${taken.id}&to=${store.list(id)[0]!.id}`, 400);
    // Past the counts it keeps, the oldest go.
    test.ctx.db.run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${COUNTS_KEPT}) INSERT INTO crypto_snapshots (network_id, taken_at, counts) SELECT ?, '2026-01-01T00:00:00.000Z', ? FROM n`, [other, JSON.stringify(first.counts)]);
    store.add(other, index, DEFAULT_POLICY);
    expect(store.list(other)).toHaveLength(COUNTS_KEPT + 1);
    test.ctx.db.run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${TAKEN_MAX}) INSERT INTO crypto_snapshots (network_id, taken_at, taken_by, counts) SELECT ?, '2026-01-01T00:00:00.000Z', 'admin', ? FROM n`, [other, JSON.stringify(first.counts)]);
    expect((await admin.post("/api/crypto/cbom/snapshots").send({ networkId: other })).status).toBe(409);
    // The network's snapshots go with it.
    await admin.delete(`/api/networks/${other}`);
    expect(store.list(other)).toEqual([]);
  });

  it("gives Prometheus the counts of each network's last snapshot", async () => {
    const { body } = await admin.post("/api/crypto/cbom/snapshots").send({ networkId });
    const { secret: token } = await apiToken(test, admin, "viewer");
    const text = (await request(test.app).get("/api/metrics").set("Authorization", `Bearer ${token}`)).text;
    const { counts } = body.snapshot;
    expect(text).toContain(`nerdpoll_cbom_assets{network="HQ",quantum="weak"} ${counts.assets.weak}\n`);
    expect(text).toContain(`nerdpoll_cbom_endpoints{network="HQ"} 4\n`);
    expect(text).toContain(`nerdpoll_cbom_post_quantum_endpoints{network="HQ"} ${counts.postQuantum}\n`);
    expect(text).toContain(`nerdpoll_cbom_policy_endpoints{network="HQ",policy="nist",state="fails"} 2\n`);
    expect(text).not.toContain('policy="own"');
    expect(text).toMatch(/nerdpoll_cbom_snapshot_timestamp_seconds\{network="HQ"\} \d{10}/);
  });

  it("imports another tool's CBOM: its assets join the network's, marked, held to the same policies, and in the download when asked", async () => {
    const before = await read.get(`/api/crypto/cbom/policies/nist?networkIds=${networkId}`);
    expect((await send("name=payments-api", PAYMENTS, viewer)).status).toBe(403);
    const made = await send(`name=payments-api&deviceId=${coreId}`, PAYMENTS);
    expect(made.status, made.text).toBe(201);
    expect(made.body).toMatchObject({
      replaced: false,
      import: { name: "payments-api", device: { id: coreId, name: "core1.example.com", networkId, networkName: "HQ" }, specVersion: "1.6", tool: "cbomkit 2.0.0", subject: "payments-api 1.4.2", madeAt: "2026-11-30T08:00:00.000Z", assets: 5, weak: 1, vulnerable: 1, importedBy: "admin" },
    });
    expect((await read.get("/api/crypto/cbom/imports")).items).toEqual([made.body.import]);
    const id = made.body.import.id as number;

    // AES and 256 and gcm is the network's AES-256-GCM: one asset, seen both ways.
    const both = await read.get(`/api/crypto/cbom/assets?networkIds=${networkId}&source=both&pageSize=200`);
    expect(both.items.map((item: Body) => item.name).sort()).toEqual(["AES-256-GCM", "RSA-2048"]);
    expect(both.items[0]).toMatchObject({ network: true, imports: [{ id, name: "payments-api" }] });
    const only = await read.get(`/api/crypto/cbom/assets?networkIds=${networkId}&source=imported&pageSize=200`);
    expect(only.sources).toEqual({ imported: 5, both: 2 });
    expect(only.items.find((item: Body) => item.name === "MD5")).toMatchObject({ network: false, quantum: "weak", places: 1 });
    expect(only.items.find((item: Body) => item.name === "vault key")).toMatchObject({ kind: "key", type: "Secret key", family: "AES", quantum: "safe", reused: false });

    const aes = await read.get(`/api/crypto/cbom/asset?ref=${encodeURIComponent("crypto/algorithm/aes-256-gcm")}`);
    expect(aes.places.slice(-2)).toEqual([
      { location: "src/Vault.java:42", context: "Imported CBOM payments-api: javax.crypto.Cipher#getInstance" },
      { location: "src/Backup.java:7", context: "Imported CBOM payments-api" },
    ]);
    const md5 = await read.get(`/api/crypto/cbom/asset?ref=${encodeURIComponent("crypto/algorithm/md5")}`);
    expect(md5.places).toEqual([{ location: "bcprov 1.78", context: "Imported CBOM payments-api" }]);
    expect(md5.devices.map((item: Body) => item.name)).toEqual(["core1.example.com"]);
    expect(md5.without).toEqual({ works: 0, breaks: 0, broken: [] });

    // The endpoints are what they were; the file is judged as a whole.
    const after = await read.get(`/api/crypto/cbom/policies/nist?networkIds=${networkId}`);
    expect(after.counts).toEqual(before.counts);
    expect(after.imports).toEqual([{ id, name: "payments-api", device: "core1.example.com", meets: false, notAllowed: ["MD5"], deprecated: [] }]);
    expect(after.issues.find((item: Body) => item.name === "MD5")).toMatchObject({ status: "disallowed", places: 1 });

    const plain = await viewer.get(`/api/crypto/cbom?networkIds=${networkId}`).buffer(true);
    expect(plain.text).not.toContain("payments-api");
    for (const specVersion of ["1.7", "1.6"]) {
      const file = await viewer.get(`/api/crypto/cbom?networkIds=${networkId}&imports=true&specVersion=${specVersion}`).buffer(true).parse((res, done) => {
        let text = "";
        res.on("data", (chunk) => (text += String(chunk)));
        res.on("end", () => done(null, text));
      });
      const bom = JSON.parse(file.body as string) as Cbom;
      expect(file.body).not.toContain("placeholder-key-material");
      const refs = bom.components.map((item) => item["bom-ref"]);
      expect(new Set(refs).size).toBe(refs.length);
      for (const item of bom.dependencies) for (const ref of [item.ref, ...item.dependsOn]) if (ref !== "networks") expect(refs).toContain(ref);
      expect(bom.dependencies.find((item) => item.ref === `device/${coreId}`)!.dependsOn).toContain(`import/${id}`);
    }
    // Nor is it anywhere in the database.
    const stored = test.ctx.db.get<{ bom: Uint8Array }>("SELECT bom FROM crypto_imports WHERE id = ?", [id])!;
    expect(gunzipSync(stored.bom).toString("utf8")).not.toContain("placeholder-key-material");
    // History is of the network alone.
    const [last] = (await read.get(`/api/crypto/cbom/snapshots?networkId=${networkId}`)).items;
    expect((await read.get(`/api/crypto/cbom/compare?from=${last.id}`)).total).toBe(0);
  });

  it("replaces an import sent again under its name, as a pipeline does, and renames, moves, and deletes it", async () => {
    const { secret: token } = await apiToken(test, admin, "admin", "Pipeline");
    const again = await request(test.app).post("/api/crypto/cbom/imports?name=payments-api").set("Authorization", `Bearer ${token}`).send({ ...PAYMENTS, components: PAYMENTS.components.slice(1) });
    expect(again.status, again.text).toBe(200);
    expect(again.body).toMatchObject({ replaced: true, import: { assets: 4, weak: 0, device: { id: coreId } } });
    const id = again.body.import.id as number;
    expect((await read.get(`/api/crypto/cbom/policies/nist?networkIds=${networkId}`)).imports[0]).toMatchObject({ meets: true });

    expect((await viewer.put(`/api/crypto/cbom/imports/${id}`).send({ name: "Payments", deviceId: null })).status).toBe(403);
    expect((await admin.put(`/api/crypto/cbom/imports/${id}`).send({ name: "Payments", deviceId: 9999 })).status).toBe(404);
    expect((await admin.put(`/api/crypto/cbom/imports/${id}`).send({ name: "Payments", deviceId: null })).body.import).toMatchObject({ name: "Payments", device: null });
    // Of no device, it is in every network's view and in no single one's.
    expect((await read.get(`/api/crypto/cbom/assets?networkIds=${networkId}&source=imported`)).total).toBe(0);
    expect((await read.get("/api/crypto/cbom/assets?source=imported")).total).toBe(4);
    expect((await send("name=Other", PAYMENTS)).status).toBe(201);
    expect((await admin.put(`/api/crypto/cbom/imports/${id}`).send({ name: "other", deviceId: null })).status).toBe(409);
    for (const item of (await read.get("/api/crypto/cbom/imports")).items) {
      expect((await viewer.delete(`/api/crypto/cbom/imports/${item.id}`)).status).toBe(403);
      expect((await admin.delete(`/api/crypto/cbom/imports/${item.id}`)).status).toBe(200);
    }
    expect((await admin.delete(`/api/crypto/cbom/imports/${id}`)).status).toBe(404);
    expect((await read.get("/api/crypto/cbom/assets")).sources).toEqual({ imported: 0, both: 0 });
    const actions = (await admin.get("/api/audit?search=crypto.import")).body.items.map((item: Body) => item.action);
    expect(new Set(actions)).toEqual(new Set(["crypto.import", "crypto.import_update", "crypto.import_delete"]));
  });

  it("refuses what is no CBOM, says why, and reads a large file only from an administrator", async () => {
    const refusal = async (body: unknown) => {
      const response = await send("name=bad", body);
      expect(response.status, response.text).toBe(400);
      return response.body.error as string;
    };
    expect(await refusal({ hello: "world" })).toBe("This is not a CycloneDX file: bomFormat is not CycloneDX.");
    expect(await refusal([])).toBe("This is not a CycloneDX JSON file.");
    expect(await refusal({ ...PAYMENTS, specVersion: "1.3" })).toBe("NerdPoll reads CycloneDX 1.4 to 1.7.");
    expect(await refusal({ ...PAYMENTS, components: PAYMENTS.components.slice(0, 1).map(({ components: _components, ...rest }) => rest) })).toMatch(/^It holds no cryptographic asset/);
    expect((await send("name=", PAYMENTS)).status).toBe(400);
    expect((await send("name=x&deviceId=9999", PAYMENTS)).status).toBe(404);
    // Over the 3 MB of every other route, under this one's 20 MB.
    const large = { ...PAYMENTS, comment: "x".repeat(4 * 1024 * 1024) };
    expect((await send("name=large", large)).status).toBe(201);
    expect((await send("name=large", large, viewer)).status).toBe(403);
    expect((await request(test.app).post("/api/crypto/cbom/imports?name=large").send(large)).status).toBe(401);
    expect((await send("name=huge", { ...PAYMENTS, comment: "x".repeat(21 * 1024 * 1024) })).status).toBe(413);
    expect((await admin.post("/api/mibs").send({ fileName: "a.mib", source: "x".repeat(4 * 1024 * 1024) })).status, "every other route keeps its limit").toBe(413);
  });
});

describe("reading another tool's CBOM", () => {
  const bom = (components: unknown[], extra: object = {}) => ({ bomFormat: "CycloneDX", specVersion: "1.6", components, ...extra });
  const algorithm = (name: string, props: object = {}, more: object = {}) => ({ type: "cryptographic-asset", "bom-ref": name, name, cryptoProperties: { assetType: "algorithm", algorithmProperties: props }, ...more });

  it("reads IBM's 1.4 files, whose names are written together", () => {
    const read = readBom({
      bomFormat: "CycloneDX",
      specVersion: "1.4-cbom-1.0",
      metadata: { tools: [{ vendor: "Example", name: "scanner", version: "0.1" }] },
      components: [
        { type: "crypto-asset", "bom-ref": "a", name: "AES", cryptoProperties: { assetType: "algorithm", algorithmProperties: { variant: "AES-128-CBC", primitive: "blockcipher", mode: "cbc" } } },
        { type: "crypto-asset", "bom-ref": "k", name: "k", cryptoProperties: { assetType: "relatedCryptoMaterial", relatedCryptoMaterialProperties: { relatedCryptoMaterialType: "privateKey", size: 2048 } } },
      ],
    });
    expect(read.tool).toBe("Example scanner 0.1");
    expect(read.components.map((item) => [item.name, item.type])).toEqual([["AES-128-CBC", "cryptographic-asset"], ["k", "cryptographic-asset"]]);
    expect(read.components[0]!.cryptoProperties).toMatchObject({ algorithmProperties: { primitive: "block-cipher", mode: "cbc" } });
    expect(read.components[1]!.cryptoProperties).toMatchObject({ relatedCryptoMaterialProperties: { type: "private-key", size: 2048 } });
  });

  it("keeps only the fields it knows, checked and shortened, and no value, link, or control character", () => {
    const read = readBom(
      bom([
        algorithm(`SHA-1\u202e\u0000${"x".repeat(500)}`, { primitive: "made-up", classicalSecurityLevel: -1, nistQuantumSecurityLevel: 9, certificationLevel: ["none"], mode: { $ref: "x" } }, { externalReferences: [{ url: "https://example.com/x", type: "website" }], evil: true }),
        { type: "cryptographic-asset", name: "password", cryptoProperties: { assetType: "related-crypto-material", relatedCryptoMaterialProperties: { type: "password", value: "placeholder-password", id: "7", size: 1.5, state: "lost" } } },
      ]),
    );
    const text = JSON.stringify(read);
    expect(text).not.toMatch(/placeholder-password|example\.com|evil|certification|\\u202e|\\u0000/);
    expect(read.components[0]!.name).toHaveLength(300);
    expect(read.components[0]!.cryptoProperties).toEqual({ assetType: "algorithm", algorithmProperties: { primitive: "unknown" } });
    expect(read.components[1]!.cryptoProperties).toEqual({ assetType: "related-crypto-material", relatedCryptoMaterialProperties: { type: "password" } });
  });

  it("finds a certificate's signature and key whether the file names a key or only the key's algorithm", () => {
    const cert = (name: string, key: string) => ({ type: "cryptographic-asset", "bom-ref": name, name, hashes: [{ alg: "SHA-256", content: "AB".repeat(32) }], cryptoProperties: { assetType: "certificate", certificateProperties: { subjectName: `CN=${name}`, issuerName: "CN=ca.example.com", notValidBefore: "2026-01-01T00:00:00Z", notValidAfter: "soon", signatureAlgorithmRef: "SHA256withRSA", subjectPublicKeyRef: key } } });
    const read = readBom(
      bom([
        algorithm("SHA256withRSA", { primitive: "signature" }),
        algorithm("RSA-1024", { primitive: "pke", parameterSetIdentifier: "1024" }),
        { type: "cryptographic-asset", "bom-ref": "k", name: "k", cryptoProperties: { assetType: "related-crypto-material", relatedCryptoMaterialProperties: { type: "public-key", algorithmRef: "RSA-1024" } } },
        cert("bare.example.com", "RSA-1024"),
        cert("keyed.example.com", "k"),
      ]),
    );
    const index = new CbomIndex(read as unknown as Cbom);
    for (const name of ["bare.example.com", "keyed.example.com"]) {
      const asset = index.assets().find((item) => item.name === name)!;
      expect(asset, name).toMatchObject({ kind: "certificate", quantum: "weak", family: "RSA" });
      const parts = index.certificateParts(asset.ref);
      expect(index.component(parts.signature!)!.name).toBe("SHA256withRSA");
      expect(index.component(parts.keyAlgorithm!)!.name).toBe("RSA-1024");
    }
    expect(JSON.stringify(read)).not.toContain("soon");
  });

  it("stops at its limits", () => {
    let nested: object = algorithm("MD5");
    for (let i = 0; i < 25; i++) nested = { type: "library", name: `l${i}`, components: [nested] };
    expect(() => readBom(bom([nested]))).toThrow(/nested deeper than 20/);
    expect(() => readBom(bom(Array.from({ length: 10_001 }, (_, i) => algorithm(`A${i}`))))).toThrow(/NerdPoll takes 10000 in one file/);
    expect(() => readBom(bom([{ type: "library", name: "l", components: Array.from({ length: 50_001 }, () => ({})) }]))).toThrow(ImportError);
  });
});

describe("what differs between two CBOMs", () => {
  const make = (places: Record<string, string[]>): CbomIndex => {
    const names = [...new Set(Object.values(places).flat())];
    const components: CbomComponent[] = [
      ...Object.keys(places).map((location): CbomComponent => ({ type: "cryptographic-asset", "bom-ref": `p/${location}`, name: `SSH 2.0 at ${location}`, cryptoProperties: { assetType: "protocol", protocolProperties: { type: "ssh", version: "2.0" } }, evidence: { occurrences: [{ location }] } })),
      ...names.map((name): CbomComponent => ({ type: "cryptographic-asset", "bom-ref": `a/${name}`, name, cryptoProperties: { assetType: "algorithm", algorithmProperties: {} }, evidence: { occurrences: Object.entries(places).filter(([, list]) => list.includes(name)).map(([location]) => ({ location })) } })),
    ];
    return new CbomIndex({ components, dependencies: Object.entries(places).map(([location, list]) => ({ ref: `p/${location}`, dependsOn: list.map((name) => `a/${name}`) })) } as unknown as Cbom);
  };
  const GOOD = ["ML-KEM-768", "ECDSA-P-256-SHA-256", "AES-256-GCM", "HMAC-SHA-256"];

  it("says what a protocol uses now and did not before", () => {
    const changes = compare(make({ "192.0.2.9:22": GOOD }), make({ "192.0.2.9:22": [...GOOD.slice(1), "ECDH-P-256"] }));
    expect(changes.map((item) => [item.change, item.name])).toEqual([["added", "ECDH-P-256"], ["changed", "SSH 2.0 at 192.0.2.9:22"], ["gone", "ML-KEM-768"]]);
    expect(changes[1]).toMatchObject({ usesAdded: ["ECDH-P-256"], usesGone: ["ML-KEM-768"], placesAdded: [] });
  });

  it("goes by your policy where you set one, tells an endpoint that got worse, and not one that got better", () => {
    const own = { ...DEFAULT_POLICY, banned: ["ECDH"] };
    const [good, bad] = [make({ "192.0.2.9:22": GOOD }), make({ "192.0.2.9:22": [...GOOD.slice(1), "ECDH-P-256"] })];
    expect(drift(good, bad, own, "2026-12-01").map((item) => item.text)).toEqual([
      "ECDH-P-256 is new on this network (a quantum computer breaks it; your policy does not allow it): at 192.0.2.9:22",
      "192.0.2.9:22 can no longer meet your policy: no allowed key exchange",
    ]);
    expect(drift(bad, good, own, "2026-12-01")).toEqual([]);
    expect(drift(good, good, own, "2026-12-01")).toEqual([]);
  });
});
