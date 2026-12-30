import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { diagramPath, normalizeBaseUrl } from "../src/consumers/nerdgram.js";
import { pemCertificates } from "../src/credentials/routes.js";
import { readMibHeader, splitInstance } from "../src/mibs/store.js";
import { SecretBox } from "../src/security/secretBox.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
let server: Server | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

const TOKEN = "ngp_placeholder_token_for_tests";

describe("credentials", () => {
  it("stores secrets encrypted and never returns them", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const v3 = await admin.post("/api/credentials").send({
      kind: "snmp_v3",
      name: "Core v3",
      username: "nerdpoll",
      snmpLevel: "authPriv",
      authProtocol: "sha256",
      privProtocol: "aes",
      secrets: { authKey: "placeholder-auth-key", privKey: "placeholder-priv-key" },
    });
    expect(v3.status).toBe(201);
    expect(v3.body.credential.has).toMatchObject({ authKey: true, privKey: true, secret: false });
    const text = JSON.stringify(v3.body);
    expect(text).not.toContain("placeholder-auth-key");
    expect(text).not.toContain("placeholder-priv-key");
    const row = test.ctx.db.get<Record<string, string>>("SELECT * FROM credentials WHERE id = ?", [v3.body.credential.id])!;
    expect(JSON.stringify(row)).not.toContain("placeholder-auth-key");
    expect(row.auth_key_enc).toMatch(/^v1:/);

    // Updating without secrets keeps them; null clears one.
    const id = v3.body.credential.id as number;
    const kept = await admin.put(`/api/credentials/${id}`).send({ kind: "snmp_v3", name: "Core v3", username: "nerdpoll", snmpLevel: "authPriv", authProtocol: "sha256", privProtocol: "aes" });
    expect(kept.status).toBe(200);
    expect(kept.body.credential.has).toMatchObject({ authKey: true, privKey: true });
    const resolved = test.ctx.credentials.resolve(id);
    expect(resolved).toMatchObject({ kind: "snmp_v3", authKey: "placeholder-auth-key", privKey: "placeholder-priv-key" });

    // An incomplete v3 credential is refused.
    const incomplete = await admin.post("/api/credentials").send({ kind: "snmp_v3", name: "Bad", username: "u", snmpLevel: "authPriv", authProtocol: "sha" });
    expect(incomplete.status).toBe(400);
    const short = await admin.post("/api/credentials").send({ kind: "snmp_v3", name: "Short", username: "u", snmpLevel: "authNoPriv", authProtocol: "sha", secrets: { authKey: "short" } });
    expect(short.status).toBe(400);
    const badKey = await admin.post("/api/credentials").send({ kind: "ssh", name: "Key", username: "u", secrets: { privateKey: "not a key" } });
    expect(badKey.status).toBe(400);

    // The audit log names the action, never the secret.
    expect(JSON.stringify(test.ctx.audit.page(0, 100, "").items)).not.toContain("placeholder-auth-key");
  });

  it("shows non-admins names only and refuses changes", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const created = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", description: "Lab switches", secrets: { secret: "placeholder-community" } });
    const { agent } = await userAgent(test, admin);
    const list = await agent.get("/api/credentials");
    expect(list.body.items).toEqual([{ id: created.body.credential.id, name: "Lab", kind: "snmp_v2c", description: "Lab switches" }]);
    expect((await agent.get(`/api/credentials/${created.body.credential.id}`)).status).toBe(403);
    expect((await agent.post("/api/credentials").send({ kind: "snmp_v2c", name: "X", secrets: { secret: "y" } })).status).toBe(403);
    expect((await agent.delete(`/api/credentials/${created.body.credential.id}`)).status).toBe(403);
  });

  it("refuses to delete a credential a network uses, and tests one against a host", async () => {
    const agentData = syntheticDevice({ sysName: "sw1", sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, Version 15.2", interfaces: [] });
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.10": agentData }) });
    const admin = await adminAgent(test);
    const cred = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: agentData.community } });
    const id = cred.body.credential.id as number;
    await admin.post("/api/networks").send({ name: "N", targets: "192.0.2.10", snmpCredentialIds: [id] });
    const del = await admin.delete(`/api/credentials/${id}`);
    expect(del.status).toBe(409);
    expect(del.body.error).toMatch(/Remove this credential from N/);
    const ok = await admin.post(`/api/credentials/${id}/test`).send({ host: "192.0.2.10" });
    expect(ok.body).toMatchObject({ ok: true });
    expect(JSON.stringify(ok.body)).toContain("sw1");
    const timeout = await admin.post(`/api/credentials/${id}/test`).send({ host: "192.0.2.11" });
    expect(timeout.body.ok).toBe(false);
  });

  it("explains a secret saved under a different key instead of failing blindly", async () => {
    const agentData = syntheticDevice({ sysName: "sw1", sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, Version 15.2", interfaces: [] });
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.10": agentData }) });
    const admin = await adminAgent(test);
    const cred = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: agentData.community } });
    const id = cred.body.credential.id as number;
    const net = await admin.post("/api/networks").send({ name: "N", targets: "192.0.2.10", snmpCredentialIds: [id] });
    // The same value, saved by an install with another key (a lost or replaced secret.key).
    const otherKey = new SecretBox(Buffer.alloc(32, 9));
    test.ctx.db.run("UPDATE credentials SET secret_enc = ? WHERE id = ?", [otherKey.encrypt(agentData.community, `credentials:${id}:secret`), id]);

    const list = await admin.get("/api/credentials");
    expect(list.status).toBe(200);
    expect(list.body.items[0]).toMatchObject({ name: "Lab", has: { secret: true } });
    const check = await admin.post(`/api/credentials/${id}/test`).send({ host: "192.0.2.10" });
    expect(check.status).toBe(409);
    expect(check.body.error).toMatch(/cannot be decrypted with the current secret key/);
    expect(JSON.stringify(check.body)).not.toContain(agentData.community);

    const scan = await admin.post(`/api/networks/${net.body.network.id}/scan`).send();
    const runId = scan.body.run.id as number;
    await test.ctx.discovery.idle();
    const run = await admin.get(`/api/scans/${runId}`);
    expect(run.body.run.status).toBe("failed");
    expect(run.body.log).toMatch(/cannot be decrypted with the current secret key/);
  });
});

const TINY_MIB = `TINY-TEST-MIB DEFINITIONS ::= BEGIN
IMPORTS
    MODULE-IDENTITY, OBJECT-IDENTITY, enterprises FROM SNMPv2-SMI;

tinyTestMib MODULE-IDENTITY
    LAST-UPDATED "202601010000Z"
    ORGANIZATION "Example"
    CONTACT-INFO "noc@example.com"
    DESCRIPTION "A test MIB."
    ::= { enterprises 99999 }

tinyProducts OBJECT IDENTIFIER ::= { tinyTestMib 1 }

tinySwitch48 OBJECT-IDENTITY
    STATUS current
    DESCRIPTION "The 48-port model."
    ::= { tinyProducts 48 }

END
`;

describe("MIBs", () => {
  it("translates standard OIDs out of the box", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const res = await admin.get("/api/mibs/translate?oid=1.3.6.1.2.1.31.1.1.1.1.3");
    expect(res.body.name).toBe("IF-MIB::ifName.3");
    const list = await admin.get("/api/mibs");
    expect(list.body.modules).toEqual(expect.arrayContaining(["SNMPv2-MIB", "IF-MIB"]));
    const vendors = await admin.get("/api/mibs/vendors");
    expect(vendors.body.items).toEqual(expect.arrayContaining([expect.objectContaining({ enterprise: 9, vendor: "Cisco" })]));
  });

  it("imports a custom MIB, names products, and refuses bad or dependent files", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const imported = await admin.post("/api/mibs").send({ fileName: "TINY-TEST-MIB.mib", source: TINY_MIB });
    expect(imported.status).toBe(201);
    expect(imported.body.mib).toMatchObject({ moduleName: "TINY-TEST-MIB" });
    expect((await admin.get("/api/mibs/translate?oid=1.3.6.1.4.1.99999.1.48")).body.name).toBe("TINY-TEST-MIB::tinySwitch48");
    expect(test.ctx.mibs.productName("1.3.6.1.4.1.99999.1.48")).toBe("TINY-TEST-MIB::tinySwitch48");

    expect((await admin.post("/api/mibs").send({ fileName: "TINY-TEST-MIB.mib", source: TINY_MIB })).status).toBe(409);
    const junk = await admin.post("/api/mibs").send({ fileName: "junk.txt", source: "hello world" });
    expect(junk.status).toBe(400);
    const noEnd = await admin.post("/api/mibs").send({ fileName: "x.mib", source: TINY_MIB.replace(/END\s*$/, "").replace("TINY-TEST-MIB", "OTHER-MIB") });
    expect(noEnd.body.error).toMatch(/END/);
    const child = TINY_MIB.replaceAll("TINY-TEST-MIB", "CHILD-TEST-MIB")
      .replace("enterprises FROM SNMPv2-SMI;", "enterprises FROM SNMPv2-SMI\n    tinyProducts FROM TINY-TEST-MIB;")
      .replace("::= { enterprises 99999 }", "::= { tinyProducts 2 }")
      .replaceAll("tinyTestMib", "childTestMib")
      .replace("tinyProducts OBJECT IDENTIFIER ::= { childTestMib 1 }", "childProducts OBJECT IDENTIFIER ::= { childTestMib 1 }")
      .replace("::= { tinyProducts 48 }", "::= { childProducts 48 }")
      .replace("tinySwitch48", "childSwitch48");
    const missing = await admin.post("/api/mibs").send({ fileName: "c.mib", source: child.replace("TINY-TEST-MIB;", "MISSING-MIB;") });
    expect(missing.body.error).toMatch(/imports MISSING-MIB/);
    const childRes = await admin.post("/api/mibs").send({ fileName: "c.mib", source: child });
    expect(childRes.status).toBe(201);
    expect((await admin.delete(`/api/mibs/${imported.body.mib.id}`)).status).toBe(409);
    expect((await admin.delete(`/api/mibs/${childRes.body.mib.id}`)).status).toBe(200);
    expect((await admin.delete(`/api/mibs/${imported.body.mib.id}`)).status).toBe(200);
    expect((await admin.get("/api/mibs/translate?oid=1.3.6.1.4.1.99999.1.48")).body.name).not.toBe("TINY-TEST-MIB::tinySwitch48");
  });

  it("lets an operator import and delete MIBs, and a viewer not", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const { agent: operator } = await userAgent(test, admin, "olga", "operator");
    const { agent: viewer } = await userAgent(test, admin);
    const body = { fileName: "TINY-TEST-MIB.mib", source: TINY_MIB };
    const refused = await viewer.post("/api/mibs").send(body);
    expect([refused.status, refused.body.error]).toEqual([403, "This needs an operator or an administrator."]);
    const imported = await operator.post("/api/mibs").send(body);
    expect(imported.status, JSON.stringify(imported.body)).toBe(201);
    expect(imported.body.mib).toMatchObject({ moduleName: "TINY-TEST-MIB", importedBy: "olga" });
    expect((await viewer.delete(`/api/mibs/${imported.body.mib.id}`)).status).toBe(403);
    expect((await operator.delete(`/api/mibs/${imported.body.mib.id}`)).status).toBe(200);
    const entries = (await admin.get("/api/audit?search=mib.")).body.items as { action: string; username: string }[];
    expect(entries.map((entry) => [entry.action, entry.username])).toEqual([["mib.delete", "olga"], ["mib.import", "olga"]]);
  });

  it("reads each file on its own, whatever its name and those before it", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const other = TINY_MIB.replaceAll("TINY-TEST-MIB", "OTHER-TEST-MIB").replaceAll("tiny", "other").replace("99999", "99998");
    const longer = `${TINY_MIB.replace(/END\s*$/, "")}\ntinyLast OBJECT IDENTIFIER ::= { tinyProducts 49 }\n\nEND\n`;
    for (const source of [longer, other]) expect((await admin.post("/api/mibs").send({ fileName: "__proto__.mib", source })).status).toBe(201);
    expect((await admin.get("/api/mibs/translate?oid=1.3.6.1.4.1.99998.1.48")).body.name).toBe("OTHER-TEST-MIB::otherSwitch48");
    expect((await admin.get("/api/mibs/translate?oid=1.3.6.1.4.1.99999.1.49")).body.name).toBe("TINY-TEST-MIB::tinyLast");
    const listed = (await admin.get("/api/mibs")).body.items as { fileName: string; moduleName: string; objectCount: number }[];
    expect(listed.map((item) => [item.fileName, item.moduleName, item.objectCount])).toEqual([
      ["__proto__.mib", "OTHER-TEST-MIB", 3],
      ["__proto__.mib", "TINY-TEST-MIB", 4],
    ]);
    expect(Object.keys(Object.prototype)).toEqual([]);
  });

  it("reads headers, names, and certificates in a time that grows with their length only", () => {
    expect(readMibHeader("-- A-MIB DEFINITIONS ::= BEGIN\r\n\r\n  B-MIB\r\nDEFINITIONS ::= BEGIN -- x\r\nIMPORTS a FROM C-MIB -- ; FROM D-MIB\r\n b FROM E-MIB; IMPORTS c FROM F-MIB; IMPORTS d FROM G-MIB")).toEqual({
      modules: ["B-MIB"],
      imports: ["C-MIB", "E-MIB", "F-MIB"],
    });
    expect(["sysName.0", "ifName", "IF-MIB::ifName.3.1", "1.3.6", ".1.3", "a.b.2", "a."].map((name) => Object.values(splitInstance(name)))).toEqual([
      ["sysName", ".0"],
      ["ifName", ""],
      ["IF-MIB::ifName", ".3.1"],
      ["1", ".3.6"],
      ["", ".1.3"],
      ["a.b", ".2"],
      ["a.", ""],
    ]);
    const [begin, end] = ["-----BEGIN CERTIFICATE-----", "-----END CERTIFICATE-----"];
    expect(pemCertificates(`x${begin}1${end}\n${begin}2${end}y${begin}`)).toEqual({ blocks: [`${begin}1${end}`, `${begin}2${end}`], rest: `x\ny${begin}` });

    const started = performance.now();
    for (const text of ["\n", "--", "IMPORTS "]) readMibHeader(text.repeat(250_000));
    splitInstance(`${".9".repeat(250_000)}x`);
    pemCertificates(begin!.repeat(100_000));
    diagramPath("", `x${" ".repeat(250_000)}x`);
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  it("keeps MIB import for admins", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const { agent } = await userAgent(test, admin);
    expect((await agent.post("/api/mibs").send({ fileName: "t.mib", source: TINY_MIB })).status).toBe(403);
    expect((await agent.get("/api/mibs")).status).toBe(200);
  });
});

type Received = { method: string; url: string; auth: string; body: unknown };

async function fakeNerdGram(scope: "read" | "read-write"): Promise<{ url: string; received: Received[] }> {
  const received: Received[] = [];
  server = createServer((req: IncomingMessage, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      received.push({ method: req.method ?? "", url: req.url ?? "", auth: String(req.headers.authorization ?? ""), body: raw ? JSON.parse(raw) : undefined });
      res.setHeader("Content-Type", "application/json");
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: "Invalid token" }));
        return;
      }
      if (req.url === "/api/v1/whoami") res.end(JSON.stringify({ name: "nerdpoll", scope }));
      else if (req.url === "/api/v1/generate/upsert") res.end(JSON.stringify({ path: "x", created: true }));
      else {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "Not found" }));
      }
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, received };
}

describe("NerdGram connections", () => {
  it("normalizes addresses and builds safe diagram paths", () => {
    expect(normalizeBaseUrl("https://nerdgram.example.com/ ")).toBe("https://nerdgram.example.com");
    expect(() => normalizeBaseUrl("ftp://nerdgram.example.com")).toThrow();
    expect(() => normalizeBaseUrl("https://user:pw@nerdgram.example.com")).toThrow();
    expect(diagramPath("NerdPoll/Sites", "HQ: core/dist")).toBe("NerdPoll/Sites/HQ- core-dist.mmd");
    expect(diagramPath("../..", "x")).toBe("x.mmd");
    expect(diagramPath("- .Sites. ", "-.HQ - ")).toBe("Sites/HQ -.mmd");
    expect(diagramPath("", " .-. ")).toBe("network.mmd");
  });

  it("tests the token, syncs discovered networks, and never returns the token", async () => {
    const nerdgram = await fakeNerdGram("read-write");
    const device = syntheticDevice({
      sysName: "core1.example.com",
      sysObjectId: "1.3.6.1.4.1.9.1.1",
      sysDescr: "Cisco IOS Software, Version 15.2",
      interfaces: [{ ifIndex: 1, name: "GigabitEthernet0/1", ip: "192.0.2.1" }],
      cdp: [{ ifIndex: 1, remoteName: "edge.example.com", remotePort: "Gi0/0" }],
    });
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.1": device }) });
    const admin = await adminAgent(test);

    const created = await admin.post("/api/nerdgram").send({ name: "Main", baseUrl: `${nerdgram.url}/`, token: TOKEN, folder: "NerdPoll", view: "l2", autoSync: true, allowHttp: true });
    expect(created.status).toBe(201);
    expect(created.body.consumer).toMatchObject({ baseUrl: nerdgram.url, hasToken: true });
    expect(JSON.stringify(created.body)).not.toContain(TOKEN);
    expect((await admin.post("/api/nerdgram").send({ name: "Bad", baseUrl: "javascript:alert(1)", token: TOKEN })).status).toBe(400);
    expect((await admin.post("/api/nerdgram").send({ name: "Bad2", baseUrl: nerdgram.url, token: TOKEN, folder: "../escape", allowHttp: true })).status).toBe(400);
    const id = created.body.consumer.id as number;

    const check = await admin.post(`/api/nerdgram/${id}/test`).send();
    expect(check.body).toMatchObject({ ok: true, scope: "read-write" });

    const cred = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: device.community } });
    const network = await admin.post("/api/networks").send({ name: "HQ", targets: "192.0.2.1", snmpCredentialIds: [cred.body.credential.id] });
    await admin.post(`/api/networks/${network.body.network.id}/scan`).send();
    await test.ctx.discovery.idle();
    // Auto sync runs after the scan finishes.
    await new Promise((resolve) => setTimeout(resolve, 200));
    const upserts = nerdgram.received.filter((item) => item.url === "/api/v1/generate/upsert");
    expect(upserts.length).toBe(1);
    const body = upserts[0]!.body as { path: string; format: string; view: string; text: string };
    expect(body).toMatchObject({ path: "NerdPoll/HQ.mmd", format: "network", view: "l2" });
    const document = JSON.parse(body.text) as { schemaVersion: number; devices: { name: string }[]; links: unknown[] };
    expect(document.schemaVersion).toBe(1);
    expect(document.devices.map((item) => item.name).sort()).toEqual(["core1", "edge"]);
    expect(document.links).toHaveLength(1);
    expect(upserts[0]!.auth).toBe(`Bearer ${TOKEN}`);

    const sync = await admin.post(`/api/nerdgram/${id}/sync`).send({});
    expect(sync.body.results).toEqual([expect.objectContaining({ ok: true, networkName: "HQ" })]);
    expect(sync.body.consumer).toMatchObject({ lastSyncStatus: "ok" });

    // A wrong token reports a hint, not the token.
    await admin.put(`/api/nerdgram/${id}`).send({ name: "Main", baseUrl: nerdgram.url, token: "ngp_wrong_placeholder", allowHttp: true });
    const failed = await admin.post(`/api/nerdgram/${id}/test`).send();
    expect(failed.body.ok).toBe(false);
    expect(failed.body.message).toMatch(/401.*Check the API token/);
    expect(failed.body.message).not.toContain("ngp_wrong_placeholder");
  });

  it("reports a read-only token as not usable", async () => {
    const nerdgram = await fakeNerdGram("read");
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const created = await admin.post("/api/nerdgram").send({ name: "RO", baseUrl: nerdgram.url, token: TOKEN, allowHttp: true });
    const check = await admin.post(`/api/nerdgram/${created.body.consumer.id}/test`).send();
    expect(check.body).toMatchObject({ ok: false, scope: "read" });
  });
});

describe("NerdGram connections choose their networks and layout (#117)", () => {
  const twoNetworks = async () => {
    const hqDevice = syntheticDevice({ sysName: "core1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, Version 15.2", interfaces: [{ ifIndex: 1, name: "Gi0/1", ip: "192.0.2.1" }] });
    const labDevice = syntheticDevice({ sysName: "lab1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, Version 15.2", interfaces: [{ ifIndex: 1, name: "Gi0/1", ip: "192.0.2.2" }] });
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.1": hqDevice, "192.0.2.2": labDevice }) });
    const admin = await adminAgent(test);
    const cred = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: hqDevice.community } });
    const make = async (name: string, targets: string) =>
      (await admin.post("/api/networks").send({ name, targets, snmpCredentialIds: [cred.body.credential.id] })).body.network.id as number;
    const hq = await make("HQ", "192.0.2.1");
    const lab = await make("Lab", "192.0.2.2");
    const scan = async (id: number) => {
      await admin.post(`/api/networks/${id}/scan`).send();
      await test!.ctx.discovery.idle();
      await new Promise((resolve) => setTimeout(resolve, 200));
    };
    return { admin, hq, lab, scan };
  };
  const upserts = (received: Received[]) => received.filter((item) => item.url === "/api/v1/generate/upsert").map((item) => item.body as Record<string, unknown>);

  it("refuses an http:// address unless plain HTTP is allowed, and the migration allows it for connections that had one", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const refused = await admin.post("/api/nerdgram").send({ name: "Plain", baseUrl: "http://nerdgram.example.com:8787", token: TOKEN });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe("baseUrl: Use an https:// address, or turn on Allow plain HTTP for this connection.");
    const taken = await admin.post("/api/nerdgram").send({ name: "Plain", baseUrl: "http://nerdgram.example.com:8787", token: TOKEN, allowHttp: true });
    expect(taken.status).toBe(201);
    expect(taken.body.consumer).toMatchObject({ allowHttp: true, allNetworks: true, networkIds: [], groupBy: "", direction: "LR", includeDown: false });
    const secure = await admin.post("/api/nerdgram").send({ name: "Secure", baseUrl: "https://nerdgram.example.com", token: TOKEN });
    expect(secure.body.consumer.allowHttp).toBe(false);
    // Turning the opt-in off again is refused while the address is still http://.
    const id = taken.body.consumer.id as number;
    expect((await admin.put(`/api/nerdgram/${id}`).send({ name: "Plain", baseUrl: "http://nerdgram.example.com:8787" })).status).toBe(400);

    // Migration 30 sets allow_http on a connection saved with an http:// address before it.
    const migration = (await import("../src/db/migrations.js")).MIGRATIONS.find((item) => item.id === 30)!;
    test.ctx.db.run("UPDATE consumers SET allow_http = 0");
    const update = migration.sql.split("\n").find((line) => line.startsWith("UPDATE consumers"))!;
    test.ctx.db.run(update.replace(/;$/, ""));
    const rows = test.ctx.db.all<{ name: string; allow_http: number }>("SELECT name, allow_http FROM consumers ORDER BY name");
    expect(rows).toEqual([
      { name: "Plain", allow_http: 1 },
      { name: "Secure", allow_http: 0 },
    ]);
  });

  it("sends groupBy, direction, and includeDown, and refuses a grouping the view does not take", async () => {
    const nerdgram = await fakeNerdGram("read-write");
    const { admin, hq, scan } = await twoNetworks();
    const base = { name: "Main", baseUrl: nerdgram.url, allowHttp: true, token: TOKEN, folder: "NerdPoll" };
    const layered = await admin.post("/api/nerdgram").send({ ...base, view: "layered", groupBy: "site" });
    expect(layered.status).toBe(400);
    expect(layered.body.error).toBe("groupBy: The layered view tags site, VRF, and VLAN instead of grouping. Choose no grouping, or another view.");
    const vrfOnL2 = await admin.post("/api/nerdgram").send({ ...base, view: "l2", groupBy: "vrf" });
    expect(vrfOnL2.body.error).toBe("groupBy: The Layer 2 view groups by site, role, platform.");
    expect((await admin.post("/api/nerdgram").send({ ...base, view: "l3", groupBy: "platform" })).status).toBe(400);
    expect((await admin.post("/api/nerdgram").send({ ...base, direction: "RL" })).status).toBe(400);

    const created = await admin.post("/api/nerdgram").send({ ...base, view: "l3", groupBy: "vrf", direction: "TD", includeDown: true, autoSync: true });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.consumer).toMatchObject({ view: "l3", groupBy: "vrf", direction: "TD", includeDown: true });
    await scan(hq);
    expect(upserts(nerdgram.received)).toEqual([expect.objectContaining({ path: "NerdPoll/HQ.mmd", view: "l3", groupBy: "vrf", direction: "TD", includeDown: true })]);

    // No grouping sends no groupBy; NerdGram's own default applies.
    await admin.put(`/api/nerdgram/${created.body.consumer.id}`).send({ ...base, token: undefined, view: "layered" });
    await admin.post(`/api/nerdgram/${created.body.consumer.id}/sync`).send({ networkId: hq });
    const last = upserts(nerdgram.received).at(-1)!;
    expect(last).toMatchObject({ view: "layered", direction: "LR", includeDown: false });
    expect(last).not.toHaveProperty("groupBy");
  });

  it("sends only the networks it was given: by hand, one by one, and after a scan", async () => {
    const nerdgram = await fakeNerdGram("read-write");
    const { admin, hq, lab, scan } = await twoNetworks();
    const base = { name: "Prod", baseUrl: nerdgram.url, allowHttp: true, token: TOKEN, folder: "NerdPoll", autoSync: true };
    expect((await admin.post("/api/nerdgram").send({ ...base, allNetworks: false, networkIds: [] })).body.error).toBe(
      "networkIds: Choose at least one network, or send every network.",
    );
    expect((await admin.post("/api/nerdgram").send({ ...base, allNetworks: false, networkIds: [999] })).status).toBe(400);
    const created = await admin.post("/api/nerdgram").send({ ...base, allNetworks: false, networkIds: [hq] });
    expect(created.body.consumer).toMatchObject({ allNetworks: false, networkIds: [hq] });
    const id = created.body.consumer.id as number;

    // A scan of a network the connection does not send sends nothing, and leaves its last sync alone.
    await scan(lab);
    expect(upserts(nerdgram.received)).toEqual([]);
    expect((await admin.get("/api/nerdgram")).body.items[0].lastSyncAt).toBeNull();
    await scan(hq);
    expect(upserts(nerdgram.received).map((body) => body.path)).toEqual(["NerdPoll/HQ.mmd"]);

    const all = await admin.post(`/api/nerdgram/${id}/sync`).send({});
    expect(all.body.results.map((result: { networkName: string }) => result.networkName)).toEqual(["HQ"]);
    const refused = await admin.post(`/api/nerdgram/${id}/sync`).send({ networkId: lab });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe("networkId: This connection does not send Lab. Edit it to add the network.");

    // Once its only network is deleted, the connection has nothing to send.
    await admin.delete(`/api/networks/${hq}`);
    expect((await admin.get("/api/nerdgram")).body.items[0].networkIds).toEqual([]);
    expect((await admin.post(`/api/nerdgram/${id}/sync`).send({})).body.error).toBe("This connection has no network to send. Edit it and choose one.");
  });

  it("sends the first of two networks whose diagrams share a path, and fails the other", async () => {
    const nerdgram = await fakeNerdGram("read-write");
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const cred = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: "placeholder-community" } });
    const make = async (name: string) =>
      (await admin.post("/api/networks").send({ name, targets: "192.0.2.1", snmpCredentialIds: [cred.body.credential.id] })).body.network.id as number;
    await make("HQ/East");
    const dash = await make("HQ-East");
    const slash = (await admin.get("/api/networks")).body.items.find((network: { name: string }) => network.name === "HQ/East").id as number;
    const created = await admin.post("/api/nerdgram").send({ name: "Main", baseUrl: nerdgram.url, allowHttp: true, token: TOKEN, folder: "NerdPoll" });
    const id = created.body.consumer.id as number;
    const sync = await admin.post(`/api/nerdgram/${id}/sync`).send({});
    expect(sync.body.results).toEqual([
      expect.objectContaining({ networkId: dash, path: "NerdPoll/HQ-East.mmd", ok: true }),
      expect.objectContaining({ networkId: slash, path: "NerdPoll/HQ-East.mmd", ok: false, message: "The network HQ-East has the same diagram, NerdPoll/HQ-East.mmd. Rename one of them." }),
    ]);
    // Sending the second alone is refused the same way; the first alone is sent.
    expect((await admin.post(`/api/nerdgram/${id}/sync`).send({ networkId: slash })).body.results[0].ok).toBe(false);
    expect((await admin.post(`/api/nerdgram/${id}/sync`).send({ networkId: dash })).body.results[0].ok).toBe(true);
  });
});

describe("settings and audit", () => {
  it("validates settings and records changes", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    expect((await admin.get("/api/settings")).body.settings).toMatchObject({ allowUserScans: false, maxConcurrentScans: 2 });
    expect((await admin.put("/api/settings").send({ maxConcurrentScans: 0 })).status).toBe(400);
    expect((await admin.put("/api/settings").send({ unknown: true })).status).toBe(400);
    expect((await admin.put("/api/settings").send({ maxConcurrentScans: 4 })).body.settings.maxConcurrentScans).toBe(4);
    const audit = await admin.get("/api/audit?search=settings");
    expect(audit.body.items[0]).toMatchObject({ action: "settings.update", username: "admin" });
  });
});
