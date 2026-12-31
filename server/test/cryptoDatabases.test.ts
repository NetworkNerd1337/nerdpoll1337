// A crypto scan of database servers (#327) and of a server that takes only
// legacy TLS (#328), through the API: what the log, the endpoints, the
// findings, the exports, and the CBOM say. The lab's services answer on
// 127.0.0.1; no connection leaves the machine.
import { afterAll, beforeAll, expect, it } from "vitest";
import { BRIEF_NOTE } from "../src/crypto/starttls.js";
import { DB_ADDRESS, DB_PLAIN_ADDRESS, startCryptoLab, type CryptoLab } from "./cryptoLab.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, type TestApp } from "./helpers.js";

const LEGACY = "198.51.100.185";
let lab: CryptoLab;
let test: TestApp;
let admin: Awaited<ReturnType<typeof adminAgent>>;
let log = "";
let networkId = 0;

beforeAll(async () => {
  lab = await startCryptoLab();
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory({}), cryptoProbe: lab.probe });
  admin = await adminAgent(test);
  const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: "placeholder-community" } });
  await admin.put("/api/settings").send({ cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 32, cryptoPerHost: 4, cryptoTimeoutMs: 2000 });
  const network = await admin.post("/api/networks").send({ name: "Databases", targets: `${DB_ADDRESS}\n${DB_PLAIN_ADDRESS}\n${LEGACY}`, snmpCredentialIds: [snmp.body.credential.id], cryptoAllowed: true });
  networkId = network.body.network.id;
  const started = await admin.post(`/api/networks/${networkId}/crypto-scan`).send({ scope: "all" });
  expect(started.status).toBe(202);
  await test.ctx.cryptoScans.idle();
  log = (await admin.get(`/api/crypto/scans/${started.body.scan.id}`)).body.log;
}, 60_000);

afterAll(async () => {
  await test.close();
  await lab.close();
});

const endpoints = async (query = "") => (await admin.get(`/api/crypto/endpoints?pageSize=100${query}`)).body.items as Record<string, unknown>[];
const at = async (address: string, port: number) => (await endpoints()).find((item) => item.address === address && item.port === port)!;

it("reads the TLS of MySQL and SQL Server, and says which take none", async () => {
  expect(log).toContain(`${DB_ADDRESS}:3306 MySQL (SSLRequest): TLS after STARTTLS. TLS 1.3, TLS 1.2; 2 suites;`);
  expect(log).toContain(`${BRIEF_NOTE}.`);
  expect(log).toContain(`${DB_ADDRESS}:1433 Microsoft SQL Server (PRELOGIN): TLS after STARTTLS. TLS 1.3, TLS 1.2;`);
  expect(log).toContain(`${DB_PLAIN_ADDRESS}:3306 MySQL (SSLRequest): MySQL in plain text only. Its greeting does not offer TLS.`);
  expect(log).toContain(`${DB_PLAIN_ADDRESS}:1433 Microsoft SQL Server (PRELOGIN): SQL Server in plain text only. It answered that encryption is not available.`);
  expect(await at(DB_ADDRESS, 3306)).toMatchObject({ tls: true, trusted: true, certificate: { commonName: "db1.example.com" }, starttls: { protocol: "mysql", label: "MySQL", status: "upgraded", detail: BRIEF_NOTE } });
  expect(await at(DB_ADDRESS, 1433)).toMatchObject({ tls: true, trusted: true, certificate: { commonName: "db1.example.com" }, starttls: { protocol: "mssql", label: "SQL Server", status: "upgraded" } });
  expect((await endpoints("&starttls=missing")).map((item) => `${item.address}:${item.port}`).sort()).toEqual([`${DB_PLAIN_ADDRESS}:1433`, `${DB_PLAIN_ADDRESS}:3306`]);
  const findings = (await admin.get("/api/crypto/findings?rule=plain-text-only&pageSize=100")).body.items as { target: { address: string } }[];
  expect(findings.map((item) => item.target.address)).toEqual([DB_PLAIN_ADDRESS, DB_PLAIN_ADDRESS]);
});

it("shows a legacy-only server's certificate everywhere a certificate shows", async () => {
  expect(log).toMatch(new RegExp(`${LEGACY}:443 HTTPS: TLS, legacy only\\. A modern client is refused: .*; 4 suites; certificate lo-gw\\.example\\.com, RSA 1024, expires \\d{4}-\\d\\d-\\d\\d, self-signed\\.`));
  const endpoint = await at(LEGACY, 443);
  expect(endpoint).toMatchObject({ negotiated: null, trusted: false, trustError: "Self-signed certificate", certificate: { commonName: "lo-gw.example.com", keyType: "RSA", keyBits: 1024 } });
  // It counts and filters as a chain that does not verify. The other self-signed one is the lab CA, which the database server sends with its own.
  expect((await endpoints("&trusted=false")).map((item) => item.address)).toEqual([LEGACY]);
  expect((await admin.get(`/api/crypto/summary?networkId=${networkId}`)).body.summary).toMatchObject({ untrusted: 1, selfSigned: 2 });
  const rules = ((await admin.get("/api/crypto/findings?pageSize=100")).body.items as { rule: string }[]).map((item) => item.rule);
  expect(rules).toEqual(expect.arrayContaining(["tls-ssl3", "tls-untrusted", "certificate-rsa-small"]));
  const csv = (await admin.get("/api/crypto/endpoints.csv")).text.split("\n").find((line) => line.includes(`${LEGACY},443`))!;
  expect(csv).toContain("lo-gw.example.com");
  expect(csv).toContain(",no,Self-signed certificate,");
  const bom = JSON.parse((await admin.get("/api/crypto/cbom")).text) as { components: { name: string; properties?: { name: string; value: string }[] }[] };
  const ssl3 = bom.components.find((item) => item.name === `SSL 3.0 at ${LEGACY}:443`)!;
  expect(ssl3.properties).toContainEqual({ name: "nerdpoll:trusted", value: "false" });
  expect(bom.components.map((item) => item.name)).toEqual(expect.arrayContaining(["lo-gw.example.com", "RSA-PKCS1-1.5-1024"]));
});
