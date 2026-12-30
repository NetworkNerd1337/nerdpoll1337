// The crypto inventory's outputs (#91): the CycloneDX CBOM, the CSV
// exports, the crypto.certificate_expiring webhook event, and the crypto
// metrics, from a crypto scan of the lab (cryptoLab.ts), and the algorithm
// facts the CBOM is built from.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { cipherFacts, groupFacts, hostKeyFacts, ikeKeFacts, macFacts, publicKeyFacts, signatureFacts, sshKexFacts, suiteIdentifiers, suiteKeyExchange, suiteParts } from "../src/crypto/algorithms.js";
import { csvField, toCsv } from "../src/crypto/csv.js";
import { startCryptoLab, type CryptoLab } from "./cryptoLab.js";
import { cycloneDxProblems } from "./cyclonedx.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";

const COMMUNITY = "placeholder-community";
const DAY = 86_400_000;

let lab: CryptoLab | undefined;
let test: TestApp | undefined;
const servers: Server[] = [];
afterEach(async () => {
  await test?.close();
  test = undefined;
  await lab?.close();
  lab = undefined;
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

const AGENTS = {
  "192.0.2.1": syntheticDevice({ community: COMMUNITY, sysName: "core1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.2494", sysDescr: "Cisco IOS Software, IOS-XE Software, Version 17.9.4", interfaces: [{ ifIndex: 1, name: "Vlan10", ip: "192.0.2.1" }] }),
};

type Delivery = { network: { name: string } | null; summary: string; events: { event: string; text: string; subject?: string; after?: string }[] };

/** A local webhook endpoint that keeps what it is sent. */
async function receiver(): Promise<{ url: string; received: Delivery[] }> {
  const received: Delivery[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      received.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Delivery);
      res.writeHead(204).end();
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook/ok`, received };
}

/** The lab, discovered and crypto-scanned, with a webhook that takes only certificate expiry. */
async function scannedLab() {
  lab = await startCryptoLab();
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(AGENTS), cryptoProbe: lab.probe });
  const admin = await adminAgent(test);
  const hook = await receiver();
  const created = await admin.post("/api/webhooks").send({ name: "Certificates", url: hook.url, format: "json", events: ["crypto.certificate_expiring"], allowHttp: true });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
  expect((await admin.put("/api/settings").send({ cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 32, cryptoPerHost: 4, cryptoTimeoutMs: 2000 })).status).toBe(200);
  const body = { name: "HQ", targets: "192.0.2.0/27\n192.0.2.250", snmpCredentialIds: [snmp.body.credential.id], snmpTimeoutMs: 250 };
  const networkId = (await admin.post("/api/networks").send(body)).body.network.id as number;
  await admin.post(`/api/networks/${networkId}/scan`).send();
  await test.ctx.discovery.idle();
  await admin.put(`/api/networks/${networkId}`).send({ ...body, cryptoAllowed: true });
  await admin.post(`/api/networks/${networkId}/crypto-scan`).send({});
  await test.ctx.cryptoScans.idle();
  await test.ctx.webhooks.idle();
  const { agent: viewer } = await userAgent(test, admin);
  return { admin, viewer, networkId, hook, ctx: test.ctx };
}

type Vulnerability = { id: string; description: string; affects: { ref: string }[]; references?: unknown; properties: { name: string; value: string }[] };
type Component = { type: string; name: string; version?: string; "bom-ref": string; cryptoProperties: Record<string, Record<string, unknown> & { [key: string]: unknown }>; evidence?: { occurrences: { location: string; additionalContext?: string }[] }; properties?: { name: string; value: string }[] };

/** Parse CSV the way a spreadsheet does: quoted fields, doubled quotes, CRLF rows. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\r" && text[i + 1] === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
    } else field += char;
  }
  return rows;
}

const records = (text: string) => {
  const [header, ...rows] = parseCsv(text);
  return rows.map((row) => Object.fromEntries(header!.map((name, i) => [name, row[i]!])));
};

describe("the CBOM", () => {
  it("is a valid CycloneDX 1.7 CBOM of every protocol, certificate, key, and algorithm a crypto scan found, for any signed-in user", async () => {
    const { viewer, networkId } = await scannedLab();
    const response = await viewer.get("/api/crypto/cbom");
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("application/vnd.cyclonedx+json; version=1.7; charset=utf-8");
    expect(response.headers["content-disposition"]).toBe('attachment; filename="nerdpoll-cbom-HQ.cdx.json"');
    const bom = JSON.parse(response.text) as { serialNumber: string; compositions: unknown; vulnerabilities: Vulnerability[]; metadata: { timestamp: string; lifecycles: unknown; component: unknown; tools: { components: { name: string; version: string }[] }; properties: { name: string; value: string }[] }; components: Component[]; dependencies: { ref: string; dependsOn: string[] }[] };
    expect(cycloneDxProblems(bom)).toEqual([]);
    expect(bom).toEqual(expect.objectContaining({ $schema: "http://cyclonedx.org/schema/bom-1.7.schema.json", bomFormat: "CycloneDX", specVersion: "1.7", version: 1 }));
    expect(bom.metadata.tools.components).toEqual([{ type: "application", name: "NerdPoll1337", version: expect.stringMatching(/^\d+\.\d+\.\d+/) }]);
    expect(bom.metadata.properties).toEqual([
      { name: "nerdpoll:networks", value: "HQ" },
      { name: "nerdpoll:endpoints", value: "14" },
      { name: "nerdpoll:lastCryptoScan", value: expect.stringMatching(/^HQ: \d{4}-\d{2}-\d{2}T[\d:.]+Z$/) },
    ]);
    // Seen from outside, not written by a build; and never all the cryptography there is.
    expect(bom.metadata.lifecycles).toEqual([{ phase: "discovery" }]);
    expect(bom.metadata.component).toEqual({ type: "platform", "bom-ref": "networks", name: "HQ", description: "The cryptography NerdPoll1337 saw on the network" });
    expect(bom.compositions).toEqual([{ aggregate: "incomplete", assemblies: ["networks"] }]);
    // A new serial number each time: each download is its own BOM.
    expect(JSON.parse((await viewer.get("/api/crypto/cbom")).text).serialNumber).not.toBe(bom.serialNumber);

    const byRef = new Map(bom.components.map((component) => [component["bom-ref"], component]));
    const named = (name: string) => bom.components.find((component) => component.name === name)!;
    const assets = bom.components.filter((component) => component.type === "cryptographic-asset");
    // Protocols first, then certificates, keys, and algorithms, then the devices.
    const order = ["protocol", "certificate", "related-crypto-material", "algorithm", "device"];
    const kinds = bom.components.map((component) => (component.cryptoProperties?.assetType as unknown as string) ?? component.type);
    expect(kinds).toEqual([...kinds].sort((a, b) => order.indexOf(a) - order.indexOf(b)));
    expect(assets.filter((component) => (component.cryptoProperties.assetType as unknown) === "protocol").map((component) => component.name)).toEqual([
      "SSH 2.0 at 192.0.2.1:22",
      "SSH 2.0 at 192.0.2.11:22",
      "SSL 3.0 at 192.0.2.250:992",
      "TLS 1.0 at 192.0.2.21:8443",
      "TLS 1.0 at 192.0.2.22:389",
      "TLS 1.0 at 192.0.2.250:443",
      "TLS 1.0 at 192.0.2.250:992",
      "TLS 1.1 at 192.0.2.21:8443",
      "TLS 1.1 at 192.0.2.22:389",
      "TLS 1.1 at 192.0.2.250:443",
      "TLS 1.2 at 192.0.2.1:443",
      "TLS 1.2 at 192.0.2.11:443",
      "TLS 1.2 at 192.0.2.21:8443",
      "TLS 1.2 at 192.0.2.22:21",
      "TLS 1.2 at 192.0.2.22:25",
      "TLS 1.2 at 192.0.2.22:389",
      "TLS 1.2 at 192.0.2.22:3389",
      "TLS 1.2 at 192.0.2.22:5222",
      "TLS 1.3 at 192.0.2.1:443",
      "TLS 1.3 at 192.0.2.22:25",
      "TLS 1.3 at 192.0.2.22:143",
      "TLS 1.3 at 192.0.2.22:3389",
      "TLS 1.3 at 192.0.2.22:5222",
      "TLS 1.3 at 192.0.2.22:5432",
    ]);

    // A TLS 1.3 protocol: its suites with their algorithms and IANA code points, its groups, its certificates.
    const tls13 = named("TLS 1.3 at 192.0.2.1:443");
    const protocol = tls13.cryptoProperties.protocolProperties as { type: string; version: string; cipherSuites: { name: string; algorithms: string[]; identifiers: string[]; tlsGroups?: string[] }[]; relatedCryptographicAssets: { type: string; ref: string }[] };
    expect(protocol.type).toBe("tls");
    expect(protocol.version).toBe("1.3");
    expect(protocol.cipherSuites).toContainEqual({ name: "TLS_AES_256_GCM_SHA384", algorithms: ["crypto/algorithm/aes-256-gcm", "crypto/algorithm/sha-384"], identifiers: ["0x13", "0x02"], tlsGroups: expect.arrayContaining(["X25519MLKEM768", "X25519", "P-256"]) });
    expect(protocol.cipherSuites).toContainEqual({ name: "TLS_CHACHA20_POLY1305_SHA256", algorithms: ["crypto/algorithm/chacha20-poly1305", "crypto/algorithm/sha-256"], identifiers: ["0x13", "0x03"], tlsGroups: expect.any(Array) });
    expect(protocol.relatedCryptographicAssets).toEqual(expect.arrayContaining([{ type: "algorithm", ref: "crypto/algorithm/x25519mlkem768" }, { type: "algorithm", ref: "crypto/algorithm/x25519" }]));
    const chain = protocol.relatedCryptographicAssets.filter((item) => item.type === "certificate").map((item) => byRef.get(item.ref)!.name);
    expect(chain).toEqual(["core1.example.com", "NerdPoll Lab CA"]);
    expect(tls13.evidence!.occurrences).toEqual([{ location: "192.0.2.1:443", additionalContext: "HTTPS, HQ, core1.example.com" }]);
    expect(tls13.properties).toEqual(expect.arrayContaining([
      { name: "nerdpoll:network", value: "HQ" },
      { name: "nerdpoll:address", value: "192.0.2.1" },
      { name: "nerdpoll:port", value: "443" },
      { name: "nerdpoll:device", value: "core1.example.com" },
      { name: "nerdpoll:service", value: "HTTPS" },
      { name: "nerdpoll:negotiated", value: "true" },
      { name: "nerdpoll:trusted", value: "true" },
    ]));
    // What only the hand-built ClientHello saw: SSL 3.0 with RC4 and 3DES.
    const ssl3 = named("SSL 3.0 at 192.0.2.250:992").cryptoProperties.protocolProperties as typeof protocol;
    expect(ssl3.version).toBe("3.0");
    expect(ssl3.cipherSuites.map((suite) => `${suite.name} ${suite.identifiers.join("")}`)).toEqual(["TLS_RSA_WITH_3DES_EDE_CBC_SHA 0x000x0A", "TLS_RSA_WITH_RC4_128_SHA 0x000x05"]);
    // STARTTLS is said so.
    expect(named("TLS 1.3 at 192.0.2.22:143").properties).toContainEqual({ name: "nerdpoll:starttls", value: "imap" });
    // SSH: every algorithm the server offers and its host keys; the legacy ones named.
    const ssh = named("SSH 2.0 at 192.0.2.11:22");
    const sshProtocol = ssh.cryptoProperties.protocolProperties as typeof protocol;
    expect(sshProtocol).toEqual(expect.objectContaining({ type: "ssh", version: "2.0" }));
    expect(sshProtocol.relatedCryptographicAssets.map((item) => byRef.get(item.ref)!.name)).toEqual(expect.arrayContaining(["diffie-hellman-group1-sha1", "ssh-rsa", "3DES-EDE-CBC", "HMAC-MD5", expect.stringMatching(/^ssh-rsa host key SHA256:[A-Za-z0-9+/]{43}$/)]));
    expect(sshProtocol.relatedCryptographicAssets.some((item) => item.ref.includes("kex-strict"))).toBe(false);
    expect(ssh.properties).toContainEqual({ name: "nerdpoll:software", value: "Cisco-1.25" });
    expect(ssh.properties).toContainEqual({ name: "nerdpoll:legacyAlgorithms", value: "diffie-hellman-group14-sha1, diffie-hellman-group1-sha1, ssh-rsa, aes128-cbc, 3des-cbc, hmac-sha1, hmac-md5" });

    // Algorithms, with what a post-quantum plan needs: primitive, classical and quantum security level, OID.
    const algorithm = (name: string) => named(name).cryptoProperties.algorithmProperties;
    expect(algorithm("X25519MLKEM768")).toEqual({ primitive: "kem", algorithmFamily: "ML-KEM", parameterSetIdentifier: "768", cryptoFunctions: ["keygen", "encapsulate", "decapsulate"], classicalSecurityLevel: 192, nistQuantumSecurityLevel: 3 });
    expect(algorithm("X25519")).toEqual({ primitive: "key-agree", algorithmFamily: "ECDH", ellipticCurve: "other/Curve25519", cryptoFunctions: ["keygen"], classicalSecurityLevel: 128, nistQuantumSecurityLevel: 0 });
    expect(algorithm("AES-256-GCM")).toEqual({ primitive: "ae", algorithmFamily: "AES", parameterSetIdentifier: "256", mode: "gcm", cryptoFunctions: ["encrypt", "decrypt", "tag"], classicalSecurityLevel: 256, nistQuantumSecurityLevel: 5 });
    expect(algorithm("RC4-128")).toEqual(expect.objectContaining({ primitive: "stream-cipher", nistQuantumSecurityLevel: 0 }));
    expect(algorithm("RSA-1024")).toEqual(expect.objectContaining({ primitive: "pke", parameterSetIdentifier: "1024", classicalSecurityLevel: 80, nistQuantumSecurityLevel: 0 }));
    expect(named("sha1WithRSAEncryption").cryptoProperties.oid).toBe("1.2.840.113549.1.1.5");
    expect(named("sha256WithRSAEncryption").cryptoProperties.oid).toBe("1.2.840.113549.1.1.11");
    // Each algorithm once, however many endpoints use it.
    const names = bom.components.map((component) => component.name);
    expect(new Set(names.filter((name) => named(name).cryptoProperties.assetType as unknown === "algorithm")).size).toBe(names.filter((name) => named(name).cryptoProperties.assetType as unknown === "algorithm").length);
    expect(named("AES-128-GCM").evidence!.occurrences.length).toBeGreaterThan(3);

    // Certificates point to their signature algorithm and their key; the key to its algorithm.
    const expired = named("access1.example.com");
    const certificate = expired.cryptoProperties.certificateProperties as { relatedCryptographicAssets: { type: string; ref: string }[] };
    expect(certificate).toEqual(expect.objectContaining({ subjectName: "CN=access1.example.com", issuerName: "CN=access1.example.com", certificateFormat: "X.509", certificateState: [{ state: "deactivated", reason: "Expired" }], serialNumber: expect.stringMatching(/^[0-9A-F]+$/), fingerprint: { alg: "SHA-256", content: expect.stringMatching(/^[0-9a-f]{64}$/) } }));
    const asset = (type: string) => byRef.get(certificate.relatedCryptographicAssets.find((item) => item.type === type)!.ref)!;
    expect(asset("algorithm").name).toBe("sha1WithRSAEncryption");
    const key = asset("publicKey");
    expect(key.name).toBe("RSA-1024 public key of access1.example.com");
    expect(key.cryptoProperties.relatedCryptoMaterialProperties).toEqual({ type: "public-key", size: 1024, fingerprint: { alg: "SHA-256", content: key["bom-ref"].replace("crypto/key/", "") }, relatedCryptographicAssets: [{ type: "algorithm", ref: "crypto/algorithm/rsa-1024" }] });
    expect(expired.properties).toContainEqual({ name: "nerdpoll:selfSigned", value: "true" });
    expect(expired.evidence!.occurrences.map((item) => item.location)).toEqual(["192.0.2.21:8443"]);
    const leaf = named("core1.example.com");
    expect((leaf.cryptoProperties.certificateProperties as { certificateExtensions: unknown }).certificateExtensions).toEqual([
      { commonExtensionName: "basicConstraints", commonExtensionValue: "CA:FALSE" },
      { commonExtensionName: "subjectAlternativeName", commonExtensionValue: "DNS:core1.example.com, IP:192.0.2.1" },
    ]);

    // Dependencies: a protocol on what it uses, a certificate on its issuer.
    const dependsOn = (ref: string) => bom.dependencies.find((item) => item.ref === ref)?.dependsOn ?? [];
    expect(dependsOn(tls13["bom-ref"])).toEqual(expect.arrayContaining(["crypto/algorithm/aes-256-gcm", leaf["bom-ref"]]));
    expect(dependsOn(leaf["bom-ref"])).toEqual(expect.arrayContaining([named("NerdPoll Lab CA")["bom-ref"], "crypto/algorithm/sha256withrsaencryption"]));
    expect(dependsOn(key["bom-ref"])).toEqual(["crypto/algorithm/rsa-1024"]);

    // What was not reached over TLS or SSH is not in it.
    expect(names.some((name) => name.includes(":110") || name.includes(":587"))).toBe(false);

    // One network, by id; a network that is not one of devices, or a bad list, is refused.
    const one = await viewer.get(`/api/crypto/cbom?networkIds=${networkId}`);
    expect(one.status).toBe(200);
    expect(cycloneDxProblems(JSON.parse(one.text))).toEqual([]);
    expect((await viewer.get("/api/crypto/cbom?networkIds=999")).body).toEqual({ code: "not_found", error: "Network 999 not found, or it is not a network of devices." });
    expect((await viewer.get("/api/crypto/cbom?networkIds=999")).status).toBe(404);
    expect((await viewer.get("/api/crypto/cbom?networkIds=1;2")).status).toBe(400);
    expect((await viewer.get("/api/crypto/cbom?networkId=1")).status).toBe(400);
  }, 60_000);

  it("is an empty but valid CBOM before any crypto scan, and says no network was scanned", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
    for (const [name, targets] of [["Branch, east", "198.51.100.0/30"], ["Lab", "203.0.113.0/30"]]) {
      const created = await admin.post("/api/networks").send({ name, targets, snmpCredentialIds: [snmp.body.credential.id] });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
    }
    const response = await admin.get("/api/crypto/cbom");
    expect(response.headers["content-disposition"]).toBe('attachment; filename="nerdpoll-cbom-networks.cdx.json"');
    const bom = JSON.parse(response.text);
    expect(cycloneDxProblems(bom)).toEqual([]);
    expect(bom.components).toEqual([]);
    expect(bom.dependencies).toEqual([]);
    expect(bom.vulnerabilities).toBeUndefined();
    // Neither was ever scanned, so neither is said to be covered.
    expect(bom.metadata.properties).toEqual([
      { name: "nerdpoll:networksNotScanned", value: "Branch, east; Lab" },
      { name: "nerdpoll:endpoints", value: "0" },
    ]);
    // The file name keeps only safe characters of a network's name.
    const id = (await admin.get("/api/networks")).body.items.find((item: { name: string }) => item.name === "Branch, east").id;
    expect((await admin.get(`/api/crypto/cbom?networkIds=${id}`)).headers["content-disposition"]).toBe('attachment; filename="nerdpoll-cbom-Branch_east.cdx.json"');
  });

  /** The lab's CBOM as an object, with what these tests look up in it. */
  async function labCbom() {
    const { viewer, ctx, networkId } = await scannedLab();
    const read = async () => JSON.parse((await viewer.get("/api/crypto/cbom")).text) as { components: Component[]; dependencies: { ref: string; dependsOn: string[] }[]; vulnerabilities: Vulnerability[]; metadata: { properties: { name: string; value: string }[] } };
    const bom = await read();
    const byRef = new Map(bom.components.map((component) => [component["bom-ref"], component]));
    const named = (name: string) => bom.components.find((component) => component.name === name)!;
    const uses = (name: string) => (bom.dependencies.find((item) => item.ref === named(name)["bom-ref"])?.dependsOn ?? []).map((ref) => byRef.get(ref)!.name);
    return { bom, read, byRef, named, uses, viewer, ctx, networkId };
  }

  it("says how each TLS version really agrees its keys: no ML-KEM before TLS 1.3, and RSA key transport where a suite uses it (#181)", async () => {
    const { bom, named, uses } = await labCbom();
    expect(uses("TLS 1.3 at 192.0.2.1:443")).toEqual(expect.arrayContaining(["X25519MLKEM768", "X25519", "ECDH-secp256r1"]));
    // The same server in TLS 1.2: its curves, and never its post-quantum group.
    expect(uses("TLS 1.2 at 192.0.2.1:443")).toEqual(expect.arrayContaining(["X25519", "ECDH-secp256r1"]));
    const older = bom.components.filter((component) => /^(SSL|TLS 1\.[012]) /.test(component.name));
    expect(older.length).toBeGreaterThan(10);
    for (const component of older) {
      const names = uses(component.name);
      expect(names.filter((name) => /mlkem/i.test(name)), component.name).toEqual([]);
      // Every one says how it agrees its keys: by a curve, a finite-field group, or RSA key transport.
      expect(names.some((name) => /^(X25519|X448|ECDH|DHE|ffdhe|RSA-PKCS1-1\.5)/.test(name)), `${component.name}: ${names.join(", ")}`).toBe(true);
    }
    // SSL 3.0, read without its certificate: RSA key transport to a key of unknown size.
    expect(uses("SSL 3.0 at 192.0.2.250:992")).toContain("RSA-PKCS1-1.5");
    const suites = (named("TLS 1.1 at 192.0.2.21:8443").cryptoProperties.protocolProperties as { cipherSuites: { name: string; algorithms: string[]; tlsGroups?: string[] }[] }).cipherSuites;
    // By the RSA-1024 key of access1's certificate: key transport, and the signature of an ECDHE suite.
    expect(suites.find((suite) => suite.name === "TLS_RSA_WITH_AES_256_CBC_SHA")).toEqual({ name: "TLS_RSA_WITH_AES_256_CBC_SHA", algorithms: ["crypto/algorithm/aes-256-cbc", "crypto/algorithm/hmac-sha-1", "crypto/algorithm/rsa-pkcs1-1.5-1024"], identifiers: ["0x00", "0x35"] });
    expect(suites.find((suite) => suite.name === "TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA")).toEqual(expect.objectContaining({ algorithms: ["crypto/algorithm/aes-128-cbc", "crypto/algorithm/hmac-sha-1", "crypto/algorithm/rsa-1024"], tlsGroups: expect.arrayContaining(["X25519", "P-256"]) }));
    expect(named("RSA-PKCS1-1.5-1024").cryptoProperties.algorithmProperties).toEqual({ primitive: "pke", algorithmFamily: "RSAES-PKCS1", parameterSetIdentifier: "1024", cryptoFunctions: ["encrypt", "decrypt"], classicalSecurityLevel: 80, nistQuantumSecurityLevel: 0 });
  }, 60_000);

  it("says where every asset is used, and keeps an endpoint's reference when it is found again (#181)", async () => {
    const { bom, named, read, ctx, networkId } = await labCbom();
    for (const component of bom.components) if (component.type === "cryptographic-asset") expect(component.evidence?.occurrences.length, component.name).toBeGreaterThan(0);
    expect(named("RSA-1024").evidence!.occurrences.map((item) => item.location)).toEqual(["192.0.2.11:22", "192.0.2.21:8443"]);
    expect(named("sha1WithRSAEncryption").evidence!.occurrences.map((item) => item.location)).toContain("192.0.2.21:8443");
    // The endpoint goes away for one scan and comes back: NerdPoll numbers it anew, and the CBOM does not.
    const before = named("SSH 2.0 at 192.0.2.1:22")["bom-ref"];
    expect(before).toBe(`crypto/protocol/${networkId}/192.0.2.1:22/ssh`);
    const id = ctx.db.get<{ id: number }>("SELECT id FROM crypto_endpoints WHERE address = '192.0.2.1' AND port = 22")!.id;
    ctx.db.run("PRAGMA foreign_keys = OFF");
    ctx.db.run("UPDATE crypto_endpoints SET id = ? WHERE id = ?", [id + 1000, id]);
    ctx.db.run("UPDATE crypto_endpoint_host_keys SET endpoint_id = ? WHERE endpoint_id = ?", [id + 1000, id]);
    expect((await read()).components.map((component) => component["bom-ref"])).toContain(before);
  }, 60_000);

  it("lists the devices that run the cryptography, and each finding with what it affects (#183)", async () => {
    const { bom, byRef, named } = await labCbom();
    const device = bom.components.find((component) => component.type === "device")!;
    expect(bom.components.filter((component) => component.type === "device").map((component) => component.name)).toEqual(["core1.example.com"]);
    expect(device).toEqual(expect.objectContaining({ manufacturer: { name: "Cisco" }, version: "17.9.4" }));
    expect(device.properties).toEqual(expect.arrayContaining([{ name: "nerdpoll:address", value: "192.0.2.1" }, { name: "nerdpoll:network", value: "HQ" }]));
    const dependsOn = (ref: string) => (bom.dependencies.find((item) => item.ref === ref)?.dependsOn ?? []).map((item) => byRef.get(item)!.name);
    expect(dependsOn(device["bom-ref"])).toEqual(["SSH 2.0 at 192.0.2.1:22", "TLS 1.2 at 192.0.2.1:443", "TLS 1.3 at 192.0.2.1:443"]);
    // From the networks down: the device, and the protocols of addresses with no polled device.
    expect(dependsOn("networks")).toEqual(expect.arrayContaining(["core1.example.com", "SSL 3.0 at 192.0.2.250:992"]));
    expect(dependsOn("networks")).not.toContain("TLS 1.3 at 192.0.2.1:443");

    const finding = (id: string) => bom.vulnerabilities.find((item) => item.id === id)!;
    const affects = (id: string) => finding(id).affects.map((item) => byRef.get(item.ref)!.name);
    expect(affects("tls-ssl3")).toEqual(["SSL 3.0 at 192.0.2.250:992"]);
    expect(finding("tls-ssl3")).toEqual(expect.objectContaining({ description: "SSL 3.0 offered", ratings: [{ source: { name: "NerdPoll1337" }, severity: "critical", method: "other" }], recommendation: expect.stringMatching(/./) }));
    // Only the versions it is about: not the same endpoint's TLS 1.2.
    expect(affects("tls-legacy-version")).toEqual(expect.arrayContaining(["TLS 1.0 at 192.0.2.21:8443", "TLS 1.1 at 192.0.2.21:8443"]));
    expect(affects("tls-legacy-version").every((name) => /^TLS 1\.[01] /.test(name))).toBe(true);
    expect(affects("certificate-expired")).toEqual(["access1.example.com"]);
    expect(affects("ssh-kex-sha1")).toEqual(["SSH 2.0 at 192.0.2.11:22"]);
    // SNMP is no protocol here: the device is affected. CVEs are references other tools can match.
    expect(affects("snmp-unprotected")).toEqual(["core1.example.com"]);
    expect(finding("tls-3des").references).toEqual([{ id: "CVE-2016-2183", source: { name: "NVD", url: "https://nvd.nist.gov/vuln/detail/CVE-2016-2183" } }]);
    expect(finding("tls-ssl3").properties).toContainEqual({ name: "nerdpoll:seen", value: "192.0.2.250:992 Telnet over TLS: SSL 3.0" });
    expect(named("TLS 1.3 at 192.0.2.1:443").properties).toContainEqual({ name: "nerdpoll:lastSeen", value: expect.stringMatching(/^\d{4}-/) });
  }, 60_000);

  it("is one key component when two certificates hold the same key (#183)", async () => {
    const { bom, read, ctx } = await labCbom();
    const keys = (from: typeof bom) => from.components.filter((component) => (component.cryptoProperties?.assetType as unknown) === "related-crypto-material" && component.name.includes("public key of"));
    const total = keys(bom).length;
    // As if dist1's certificate were a renewal of access1's with the same key: the same key bytes, another certificate.
    const der = ctx.db.get<{ der: string }>("SELECT der FROM crypto_certificates WHERE subject_cn = 'access1.example.com'")!.der;
    ctx.db.run("UPDATE crypto_certificates SET der = ?, fingerprint = ?, key_type = 'RSA', key_bits = 1024 WHERE subject_cn = 'dist1.example.com'", [der, Array(32).fill("AB").join(":")]);
    const shared = keys(await read());
    expect(shared).toHaveLength(total - 1);
    const key = shared.find((component) => component.name === "RSA-1024 public key of access1.example.com and 1 more")!;
    expect(key.properties).toContainEqual({ name: "nerdpoll:certificates", value: "2" });
    expect(key.evidence!.occurrences.map((item) => item.location)).toEqual(["192.0.2.11:443", "192.0.2.21:8443"]);
  }, 60_000);

  it("writes the same CBOM as CycloneDX 1.6 when asked, for tools that do not read 1.7 (#182)", async () => {
    const { bom, viewer, byRef } = await labCbom();
    const response = await viewer.get("/api/crypto/cbom?specVersion=1.6");
    expect(response.headers["content-type"]).toBe("application/vnd.cyclonedx+json; version=1.6; charset=utf-8");
    const old = JSON.parse(response.text) as typeof bom & { specVersion: string };
    expect(old.specVersion).toBe("1.6");
    expect(cycloneDxProblems(old)).toEqual([]);
    expect(old.components.map((component) => component["bom-ref"])).toEqual(bom.components.map((component) => component["bom-ref"]));
    const named = (name: string) => old.components.find((component) => component.name === name)!;
    expect(named("X25519").cryptoProperties.algorithmProperties).toEqual({ primitive: "key-agree", curve: "curve25519", cryptoFunctions: ["keygen"], classicalSecurityLevel: 128, nistQuantumSecurityLevel: 0 });
    expect(named("X25519").properties).toContainEqual({ name: "nerdpoll:algorithmFamily", value: "ECDH" });
    const certificate = named("access1.example.com");
    const properties = certificate.cryptoProperties.certificateProperties as Record<string, string>;
    expect(byRef.get(properties.signatureAlgorithmRef!)!.name).toBe("sha1WithRSAEncryption");
    expect(byRef.get(properties.subjectPublicKeyRef!)!.name).toBe("RSA-1024 public key of access1.example.com");
    expect(certificate.properties).toEqual(expect.arrayContaining([{ name: "nerdpoll:state", value: "deactivated" }, { name: "nerdpoll:serialNumber", value: expect.any(String) }, { name: "nerdpoll:fingerprintSha256", value: expect.stringMatching(/^[0-9a-f]{64}$/) }]));
    expect((named("TLS 1.3 at 192.0.2.1:443").cryptoProperties.protocolProperties as { cryptoRefArray: string[] }).cryptoRefArray).toContain("crypto/algorithm/x25519mlkem768");
    expect((await viewer.get("/api/crypto/cbom?specVersion=1.5")).status).toBe(400);
  }, 60_000);

  it("finds what the checker is there to find", () => {
    expect(cycloneDxProblems({ bomFormat: "CycloneDX", specVersion: "1.5" })).toEqual(["bom.specVersion: 1.5 is not 1.6 or 1.7"]);
    expect(cycloneDxProblems({ bomFormat: "CycloneDX", specVersion: "1.7", serialNumber: "urn:uuid:X", version: 0, extra: 1 })).toEqual([
      "bom.serialNumber: does not match the schema's pattern",
      "bom.version: 0 is below 1",
      "bom: has extra, which the schema does not allow",
    ]);
    const base = { bomFormat: "CycloneDX", serialNumber: "urn:uuid:00000000-0000-4000-8000-000000000000", version: 1, metadata: { timestamp: "2026-01-01T00:00:00.000Z" } };
    const algorithm = (properties: Record<string, unknown>) => ({ type: "cryptographic-asset", name: "A", "bom-ref": "a", cryptoProperties: { assetType: "algorithm", algorithmProperties: properties } });
    expect(cycloneDxProblems({ ...base, specVersion: "1.7", components: [algorithm({ primitive: "quantum", nistQuantumSecurityLevel: 7, algorithmFamily: "MLKEM" })] })).toEqual([
      "bom.components[0].cryptoProperties.algorithmProperties.primitive: quantum is not one of the schema's values",
      "bom.components[0].cryptoProperties.algorithmProperties.nistQuantumSecurityLevel: 7 is above 6",
      "bom.components[0].cryptoProperties.algorithmProperties.algorithmFamily: MLKEM is not one of the schema's values",
    ]);
    // What 1.7 has and 1.6 lacks is refused in 1.6.
    expect(cycloneDxProblems({ ...base, specVersion: "1.6", components: [algorithm({ algorithmFamily: "AES" })] })).toEqual(["bom.components[0].cryptoProperties.algorithmProperties: has algorithmFamily, which the schema does not allow"]);
    expect(cycloneDxProblems({
      ...base,
      specVersion: "1.7",
      components: [algorithm({ primitive: "ae" }), { type: "cryptographic-asset", name: "B", "bom-ref": "a", cryptoProperties: { assetType: "protocol", protocolProperties: { type: "tls", relatedCryptographicAssets: [{ type: "algorithm", ref: "missing" }] } } }],
      dependencies: [{ ref: "a", dependsOn: ["nowhere"] }],
    })).toEqual([
      "bom.components[1].bom-ref: a is not unique",
      "bom.components[1].cryptoProperties.protocolProperties.relatedCryptographicAssets[0].ref: points to missing, which no component has as its bom-ref",
      "bom.dependencies[0].dependsOn[0]: points to nowhere, which no component has as its bom-ref",
    ]);
  });
});

describe("algorithm facts", () => {
  it("names ciphers, MACs, and groups with their primitive, mode, and security levels", () => {
    expect(cipherFacts("aes256-gcm@openssh.com")).toEqual(expect.objectContaining({ name: "AES-256-GCM", primitive: "ae", mode: "gcm", classicalSecurityLevel: 256, nistQuantumSecurityLevel: 5 }));
    expect(cipherFacts("aes128-ctr")).toEqual(expect.objectContaining({ name: "AES-128-CTR", primitive: "block-cipher", mode: "ctr", nistQuantumSecurityLevel: 1 }));
    expect(cipherFacts("3des-cbc")).toEqual(expect.objectContaining({ name: "3DES-EDE-CBC", classicalSecurityLevel: 112, nistQuantumSecurityLevel: 0 }));
    expect(cipherFacts("chacha20-poly1305@openssh.com")).toEqual(expect.objectContaining({ name: "ChaCha20-Poly1305", primitive: "ae" }));
    expect(macFacts("hmac-sha2-256-etm@openssh.com", true)).toEqual(expect.objectContaining({ name: "HMAC-SHA-256", primitive: "mac" }));
    expect(macFacts("hmac-md5", true).name).toBe("HMAC-MD5");
    expect(groupFacts("X25519MLKEM768")).toEqual(expect.objectContaining({ primitive: "kem", nistQuantumSecurityLevel: 3, postQuantum: true }));
    expect(groupFacts("SecP384r1MLKEM1024")).toEqual(expect.objectContaining({ primitive: "kem", nistQuantumSecurityLevel: 5, postQuantum: true }));
    expect(groupFacts("P-256")).toEqual(expect.objectContaining({ name: "ECDH-secp256r1", curve: "secp256r1", classicalSecurityLevel: 128, nistQuantumSecurityLevel: 0, postQuantum: false }));
    expect(groupFacts("ffdhe3072")).toEqual(expect.objectContaining({ parameterSetIdentifier: "3072", classicalSecurityLevel: 128 }));
    expect(sshKexFacts("mlkem768x25519-sha256")).toEqual(expect.objectContaining({ primitive: "kem", nistQuantumSecurityLevel: 3, postQuantum: true }));
    expect(sshKexFacts("sntrup761x25519-sha512@openssh.com")).toEqual(expect.objectContaining({ primitive: "kem", postQuantum: true }));
    expect(sshKexFacts("diffie-hellman-group1-sha1")).toEqual(expect.objectContaining({ parameterSetIdentifier: "1024", classicalSecurityLevel: 80 }));
  });

  it("ties one algorithm's names in TLS, SSH, and IKE together by family and curve (#182), with NIST's levels for hashes and ML-KEM (#181)", () => {
    const p256 = { family: "ECDH", registryCurve: "nist/P-256" };
    expect(groupFacts("P-256")).toEqual(expect.objectContaining(p256));
    expect(sshKexFacts("ecdh-sha2-nistp256")).toEqual(expect.objectContaining(p256));
    expect(ikeKeFacts("ECP-256 (19)")).toEqual(expect.objectContaining(p256));
    expect(ikeKeFacts("ECP-192 (25)")).toEqual(expect.objectContaining({ registryCurve: "nist/P-192", classicalSecurityLevel: 80 }));
    for (const facts of [groupFacts("ffdhe2048"), sshKexFacts("diffie-hellman-group14-sha256"), ikeKeFacts("MODP-2048 (14)")]) expect(facts.family).toBe("FFDH");
    for (const facts of [groupFacts("X25519MLKEM768"), sshKexFacts("mlkem768x25519-sha256"), ikeKeFacts("ML-KEM-768 (36)")]) expect(facts).toEqual(expect.objectContaining({ family: "ML-KEM", classicalSecurityLevel: 192, nistQuantumSecurityLevel: 3 }));
    expect(macFacts("SHA256", false)).toEqual(expect.objectContaining({ family: "SHA-2", classicalSecurityLevel: 128, nistQuantumSecurityLevel: 2 }));
    expect(macFacts("SHA", false)).toEqual(expect.objectContaining({ family: "SHA-1", nistQuantumSecurityLevel: 0 }));
    expect(macFacts("hmac-sha2-512", true)).toEqual(expect.objectContaining({ family: "HMAC", classicalSecurityLevel: 256 }));
    expect(suiteKeyExchange("TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256")).toEqual({ kex: "ECDHE", auth: "ECDSA" });
    expect(suiteKeyExchange("TLS_RSA_EXPORT_WITH_RC4_40_MD5")).toEqual({ kex: "RSA", auth: "RSA" });
    expect(suiteKeyExchange("TLS_AES_128_GCM_SHA256")).toBeNull();
  });

  it("names signatures and keys by OID and size, with NIST's security strengths", () => {
    expect(signatureFacts("ecdsa-with-SHA384")).toEqual(expect.objectContaining({ primitive: "signature", oid: "1.2.840.10045.4.3.3" }));
    expect(signatureFacts("ML-DSA-65")).toEqual(expect.objectContaining({ oid: "2.16.840.1.101.3.4.3.18", classicalSecurityLevel: 192, nistQuantumSecurityLevel: 3, postQuantum: true, family: "ML-DSA" }));
    // SLH-DSA is post-quantum as a signature and as a key (#181), with the OID of its parameter set.
    expect(signatureFacts("SLH-DSA-SHA2-128s")).toEqual(expect.objectContaining({ name: "SLH-DSA-SHA2-128s", oid: "2.16.840.1.101.3.4.3.20", nistQuantumSecurityLevel: 1, postQuantum: true }));
    expect(publicKeyFacts("SLH-DSA-SHAKE-256f", null, "")).toEqual(expect.objectContaining({ oid: "2.16.840.1.101.3.4.3.31", nistQuantumSecurityLevel: 5, postQuantum: true }));
    expect(publicKeyFacts("RSA", 3072, "")).toEqual(expect.objectContaining({ name: "RSA-3072", classicalSecurityLevel: 128, nistQuantumSecurityLevel: 0 }));
    expect(publicKeyFacts("RSA", 4096, "")).toEqual(expect.objectContaining({ classicalSecurityLevel: 128 }));
    expect(publicKeyFacts("EC", 384, "P-384")).toEqual(expect.objectContaining({ name: "ECDSA-secp384r1", curve: "secp384r1", classicalSecurityLevel: 192 }));
    expect(hostKeyFacts("ssh-ed25519", 256)).toEqual(expect.objectContaining({ curve: "edwards25519", classicalSecurityLevel: 128 }));
    expect(hostKeyFacts("ssh-rsa", 1024)).toEqual(expect.objectContaining({ name: "RSA-1024", classicalSecurityLevel: 80 }));
  });

  it("splits a suite into its cipher and MAC, with its IANA code point", () => {
    expect(suiteParts("TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256")).toEqual({ cipher: expect.objectContaining({ name: "AES-128-GCM" }), mac: expect.objectContaining({ name: "SHA-256", primitive: "hash" }) });
    expect(suiteParts("TLS_RSA_WITH_AES_256_CBC_SHA")).toEqual({ cipher: expect.objectContaining({ name: "AES-256-CBC" }), mac: expect.objectContaining({ name: "HMAC-SHA-1", primitive: "mac" }) });
    expect(suiteParts("TLS_AES_128_CCM_SHA256")?.cipher).toEqual(expect.objectContaining({ name: "AES-128-CCM", mode: "ccm" }));
    expect(suiteIdentifiers("TLS_AES_128_GCM_SHA256")).toEqual(["0x13", "0x01"]);
    expect(suiteIdentifiers("TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256")).toEqual(["0xCC", "0xA9"]);
    expect(suiteIdentifiers("TLS_RSA_WITH_RC4_128_SHA", 0x0005)).toEqual(["0x00", "0x05"]);
    expect(suiteIdentifiers("TLS_UNKNOWN_SUITE")).toEqual([]);
  });
});

describe("CSV exports", () => {
  it("quotes fields as RFC 4180 says and never lets a field be read as a formula", () => {
    expect(csvField("plain")).toBe("plain");
    expect(csvField('say "hi", twice')).toBe('"say ""hi"", twice"');
    expect(csvField("two\r\nlines")).toBe('"two\r\nlines"');
    expect(csvField("=HYPERLINK(\"https://example.com\")")).toBe("\"'=HYPERLINK(\"\"https://example.com\"\")\"");
    expect(csvField("+1")).toBe("'+1");
    expect(csvField("-cmd")).toBe("'-cmd");
    expect(csvField("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvField("\tx")).toBe("'\tx");
    expect(csvField(-31)).toBe("-31");
    expect(csvField(true)).toBe("yes");
    expect(csvField(null)).toBe("");
    expect(toCsv(["a", "b"], [[1, "x,y"]])).toBe('a,b\r\n1,"x,y"\r\n');
  });

  it("exports endpoints, certificates, and findings with the list's filters, for any signed-in user", async () => {
    const { viewer, networkId } = await scannedLab();
    const endpoints = await viewer.get("/api/crypto/endpoints.csv");
    expect(endpoints.status).toBe(200);
    expect(endpoints.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(endpoints.headers["content-disposition"]).toBe('attachment; filename="nerdpoll-crypto-endpoints.csv"');
    const rows = records(endpoints.text);
    expect(rows).toHaveLength(17);
    expect(Object.keys(rows[0]!)).toEqual(["network", "device", "address", "port", "transport", "service", "protocol", "starttls", "tls_versions", "negotiated_version", "negotiated_suite", "negotiated_group", "post_quantum", "groups", "suites", "trusted", "trust_error", "name_matches", "certificate_subject", "certificate_fingerprint_sha256", "certificate_not_after", "certificate_key", "ssh_software", "ssh_kex", "ssh_host_key_algorithms", "ssh_ciphers", "ssh_macs", "ssh_legacy", "ssh_host_keys", "ike_versions", "ike_chosen", "ike_encryption", "ike_prf", "ike_integrity", "ike_key_exchange", "ike_v1_chosen", "ike_v1_weakest", "note", "last_seen", "device_interface", "held_by"]);
    expect(rows[0]).toEqual(expect.objectContaining({ network: "HQ", device: "core1.example.com", address: "192.0.2.1", port: "443", transport: "tcp", protocol: "TLS", tls_versions: "TLS 1.3 TLS 1.2", negotiated_group: "X25519MLKEM768", post_quantum: "yes", trusted: "yes", certificate_subject: "CN=core1.example.com", certificate_key: "EC 256 P-256" }));
    const row = (address: string, port: string) => rows.find((item) => item.address === address && item.port === port)!;
    expect(row("192.0.2.22", "3389")).toEqual(expect.objectContaining({ service: "Remote Desktop (X.224, then TLS)", protocol: "STARTTLS", starttls: "RDP: upgraded" }));
    expect(row("192.0.2.22", "587")).toEqual(expect.objectContaining({ protocol: "plain text", starttls: "SMTP: notOffered", note: "No STARTTLS: Its EHLO reply lists no STARTTLS" }));
    expect(row("192.0.2.250", "992")).toEqual(expect.objectContaining({ tls_versions: "TLS 1.0 SSL 3.0", suites: expect.stringContaining("SSL 3.0 TLS_RSA_WITH_RC4_128_SHA") }));
    expect(row("192.0.2.11", "22")).toEqual(expect.objectContaining({ protocol: "SSH", ssh_software: "Cisco-1.25", ssh_host_key_algorithms: "ssh-rsa", ssh_legacy: expect.stringContaining("diffie-hellman-group1-sha1"), ssh_host_keys: expect.stringMatching(/^ssh-rsa SHA256:/) }));
    // The list's filters, without paging.
    const ssh = records((await viewer.get("/api/crypto/endpoints.csv?ssh=true")).text);
    expect(ssh.map((item) => `${item.address}:${item.port}`)).toEqual(["192.0.2.1:22", "192.0.2.11:22", "192.0.2.250:22"]);
    expect(records((await viewer.get(`/api/crypto/endpoints.csv?networkId=${networkId}&q=ldap`)).text).map((item) => item.port)).toEqual(["389"]);
    expect((await viewer.get("/api/crypto/endpoints.csv?page=2")).status).toBe(400);

    const certificates = await viewer.get("/api/crypto/certificates.csv");
    expect(certificates.headers["content-disposition"]).toBe('attachment; filename="nerdpoll-crypto-certificates.csv"');
    const certs = records(certificates.text);
    // The same certificates, in the same order, as the list.
    const listedCerts = (await viewer.get("/api/crypto/certificates?pageSize=200")).body.items as { fingerprint: string }[];
    expect(certs.map((item) => item.fingerprint_sha256)).toEqual(listedCerts.map((item) => item.fingerprint));
    expect(certs.map((item) => item.common_name).sort()).toEqual(["NerdPoll Lab CA", "access1.example.com", "access2.example.com", "access2.example.com", "core1.example.com", "dist1.example.com", "ups1.example.com"]);
    const byName = (name: string) => certs.find((item) => item.common_name === name)!;
    expect(byName("access1.example.com")).toEqual(expect.objectContaining({ key_type: "RSA", key_bits: "1024", signature_algorithm: "sha1WithRSAEncryption", self_signed: "yes", certificate_authority: "no", endpoints: "1" }));
    expect(Number(byName("access1.example.com").days_left)).toBeLessThan(0);
    expect(byName("NerdPoll Lab CA")).toEqual(expect.objectContaining({ subject: "O=Example Lab, CN=NerdPoll Lab CA", certificate_authority: "yes", endpoints: "7" }));
    expect(byName("core1.example.com").subject_alternative_names).toBe("DNS:core1.example.com IP:192.0.2.1");
    expect(records((await viewer.get(`/api/crypto/certificates.csv?expiresBefore=${encodeURIComponent(new Date().toISOString())}`)).text).map((item) => item.common_name)).toEqual(["access1.example.com"]);

    const findings = await viewer.get("/api/crypto/findings.csv");
    expect(findings.headers["content-disposition"]).toBe('attachment; filename="nerdpoll-crypto-findings.csv"');
    const found = records(findings.text);
    const listed = (await viewer.get("/api/crypto/findings?pageSize=500")).body.items as { rule: string; label: string }[];
    expect(found.map((item) => `${item.rule} ${item.about}`)).toEqual(listed.map((item) => `${item.rule} ${item.label}`));
    expect(found[0]).toEqual({ severity: "critical", rule: "tls-ssl3", title: "SSL 3.0 offered", about: "192.0.2.250:992 Telnet over TLS", detail: "SSL 3.0", network: "HQ", device: "", certificate_fingerprint_sha256: "", fix: "Turn SSL 3.0 off.", source: "RFC 7568", device_interface: "", held_by: "", accepted_by: "", accepted_at: "", accepted_reason: "", accepted_until: "" });
    expect(found.find((item) => item.rule === "snmp-unprotected")).toEqual(expect.objectContaining({ device: "core1.example.com", network: "HQ" }));
    expect(found.find((item) => item.rule === "certificate-expired")!.certificate_fingerprint_sha256).toMatch(/^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/);
    expect(records((await viewer.get("/api/crypto/findings.csv?severity=low")).text).map((item) => item.rule)).toEqual(["ssh-weak-mac", "tls-cbc-only"]);
    expect(records((await viewer.get("/api/crypto/findings.csv?rule=tls-rc4")).text)).toHaveLength(1);
  }, 60_000);
});

describe("certificate expiry alerts", () => {
  it("tells each network once when a certificate comes within the warning and once when it expires, after a scan, a settings change, and a tick", async () => {
    const { admin, hook, ctx } = await scannedLab();
    // The crypto scan told of the certificate that had already expired.
    expect(hook.received).toHaveLength(1);
    expect(hook.received[0]!.network!.name).toBe("HQ");
    expect(hook.received[0]!.summary).toBe("1 certificate expiring");
    const expiredOn = hook.received[0]!.events[0]!.after!;
    expect(hook.received[0]!.events).toEqual([{ event: "crypto.certificate_expiring", text: `Certificate access1.example.com: expired ${expiredOn}. Sent by 192.0.2.21:8443.`, subject: "access1.example.com", after: expiredOn }]);
    // Nothing more on a second check or a second scan: it was told.
    expect(ctx.certificateExpiry.check()).toBe(0);
    expect(ctx.db.all("SELECT stage FROM crypto_certificate_warnings")).toEqual([{ stage: "expired" }]);

    // A longer warning brings the year-long certificates in at once.
    expect((await admin.put("/api/settings").send({ cryptoExpiryWarningDays: 365 })).status).toBe(200);
    await ctx.webhooks.idle();
    expect(hook.received).toHaveLength(2);
    const texts = hook.received[1]!.events.map((event) => event.text.replace(/\d{4}-\d{2}-\d{2}, in \d+ days/, "DATE"));
    expect(hook.received[1]!.summary).toBe("6 certificates expiring");
    expect(texts).toEqual(expect.arrayContaining([
      "Certificate NerdPoll Lab CA: expires DATE. Sent by 192.0.2.1:443 (core1.example.com), 192.0.2.22:21, 192.0.2.22:25 and 4 more.",
      "Certificate core1.example.com: expires DATE. Sent by 192.0.2.1:443 (core1.example.com).",
      "Certificate access2.example.com: expires DATE. Sent by 192.0.2.22:21, 192.0.2.22:25, 192.0.2.22:143 and 3 more.",
    ]));
    expect(ctx.certificateExpiry.check()).toBe(0);
    // A shorter warning again tells nothing: those are already told as expiring.
    await admin.put("/api/settings").send({ cryptoExpiryWarningDays: 30 });
    await ctx.webhooks.idle();
    expect(hook.received).toHaveLength(2);

    // A year on, each is told once more, as expired; the scheduler's tick does the same check.
    expect(ctx.certificateExpiry.check(Date.now() + 400 * DAY)).toBe(6);
    await ctx.webhooks.idle();
    expect(hook.received[2]!.events.every((event) => / expired \d{4}-\d{2}-\d{2}\./.test(event.text))).toBe(true);
    expect(ctx.certificateExpiry.check(Date.now() + 401 * DAY)).toBe(0);
    expect(ctx.db.all<{ stage: string }>("SELECT DISTINCT stage FROM crypto_certificate_warnings")).toEqual([{ stage: "expired" }]);

    // Deleting the network deletes what was told about it.
    const networkId = ctx.db.get<{ id: number }>("SELECT id FROM networks")!.id;
    expect((await admin.delete(`/api/networks/${networkId}`)).status).toBe(200);
    expect(ctx.db.all("SELECT * FROM crypto_certificate_warnings")).toEqual([]);
  }, 60_000);
});

describe("crypto metrics", () => {
  it("shows when each certificate an endpoint sends expires and the findings by network and severity, the same as the Findings tab", async () => {
    const { viewer, ctx } = await scannedLab();
    const text = (await viewer.get("/api/metrics")).text;
    const expiry = text.split("\n").filter((line) => line.startsWith("nerdpoll_crypto_certificate_expiry_timestamp_seconds{"));
    const links = ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM crypto_endpoint_certificates")!.n;
    expect(expiry).toHaveLength(links);
    const core = expiry.find((line) => line.includes('endpoint="192.0.2.1:443",chain_position="0"'))!;
    expect(core).toMatch(/^nerdpoll_crypto_certificate_expiry_timestamp_seconds\{network="HQ",endpoint="192\.0\.2\.1:443",chain_position="0",fingerprint="([0-9A-F]{2}:){31}[0-9A-F]{2}",subject="core1\.example\.com"\} \d{10}$/);
    const notAfter = ctx.db.get<{ not_after: string }>("SELECT not_after FROM crypto_certificates WHERE subject_cn = 'core1.example.com'")!.not_after;
    expect(Number(core.split(" ").pop())).toBe(Math.floor(Date.parse(notAfter) / 1000));
    expect(expiry.some((line) => line.includes('chain_position="1"') && line.includes('subject="NerdPoll Lab CA"'))).toBe(true);
    expect(text).toContain("# TYPE nerdpoll_crypto_certificate_expiry_timestamp_seconds gauge");

    const counts = (await viewer.get("/api/crypto/findings")).body.counts as Record<string, number>;
    expect(text).toContain("# TYPE nerdpoll_crypto_findings gauge");
    for (const severity of ["critical", "high", "medium", "low"]) expect(text).toContain(`nerdpoll_crypto_findings{network="HQ",severity="${severity}"} ${counts[severity] ?? 0}`);
  }, 60_000);
});
