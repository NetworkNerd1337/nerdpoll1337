// The crypto inventory (#88): TLS read with ordinary handshakes from TLS
// servers this test runs on 127.0.0.1 (cryptoLab.ts), standing in for
// synthetic devices at documentation addresses. Certificates and keys are made
// at run time (certs.ts). No connection goes anywhere else.
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConnectionPacer, eachLimited, WAKE_MS } from "../src/crypto/limiter.js";
import { CRYPTO_PORTS, portService } from "../src/crypto/ports.js";
import { classifyTlsError, redirectCryptoProbe } from "../src/crypto/probe.js";
import { versionLabel } from "../src/crypto/service.js";
import { certificateNames, describeCertificate, inventoryTls, isPostQuantumGroup, parseSans } from "../src/crypto/tls.js";
import { makeCertificate } from "./certs.js";
import { startCryptoLab, type CryptoLab } from "./cryptoLab.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";

const COMMUNITY = "placeholder-community";
const DAY = 86_400_000;

let lab: CryptoLab | undefined;
let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
  await lab?.close();
  lab = undefined;
});

const take = async () => true;

describe("certificates", () => {
  it("reads subject, names, issuer, key, signature, validity, and fingerprint from a certificate", () => {
    const ca = makeCertificate({ commonName: "Example Test CA", organization: "Example", isCa: true, key: { type: "rsa", bits: 2048 } });
    const leaf = makeCertificate({ commonName: "core1.example.com", dnsNames: ["core1.example.com"], ipAddresses: ["192.0.2.1", "2001:db8::1"], issuer: ca });
    const facts = describeCertificate(leaf.der)!;
    expect(facts).toMatchObject({
      subject: "CN=core1.example.com",
      subjectCn: "core1.example.com",
      issuer: "O=Example, CN=Example Test CA",
      issuerCn: "Example Test CA",
      keyType: "EC",
      keyCurve: "P-256",
      keyBits: 256,
      signatureAlgorithm: "sha256WithRSAEncryption",
      selfSigned: false,
      isCa: false,
      fingerprint: leaf.fingerprint256,
    });
    expect(facts.sans).toEqual(["DNS:core1.example.com", "IP:192.0.2.1", "IP:2001:DB8:0:0:0:0:0:1"]);
    expect(new Date(facts.notAfter).getTime()).toBeGreaterThan(Date.now());

    const root = describeCertificate(ca.der)!;
    expect(root).toMatchObject({ keyType: "RSA", keyBits: 2048, keyCurve: "", selfSigned: true, isCa: true });

    const weak = describeCertificate(makeCertificate({ commonName: "old.example.com", key: { type: "rsa", bits: 1024 }, hash: "sha1" }).der)!;
    expect(weak).toMatchObject({ keyType: "RSA", keyBits: 1024, signatureAlgorithm: "sha1WithRSAEncryption", selfSigned: true });
    expect(describeCertificate(makeCertificate({ commonName: "ed.example.com", key: { type: "ed25519" } }).der)).toMatchObject({ keyType: "Ed25519", keyBits: 256 });
    expect(describeCertificate(makeCertificate({ commonName: "p384.example.com", key: { type: "ec", curve: "P-384" } }).der)).toMatchObject({ keyCurve: "P-384", keyBits: 384 });
    expect(describeCertificate(Buffer.from("not a certificate"))).toBeNull();
  });

  it("checks whether a certificate names the host: the SNI name, else the address", () => {
    const leaf = makeCertificate({ commonName: "core1.example.com", dnsNames: ["core1.example.com"], ipAddresses: ["192.0.2.1"] });
    expect(certificateNames(leaf.der, "core1.example.com", "198.51.100.9")).toBe(true);
    expect(certificateNames(leaf.der, undefined, "192.0.2.1")).toBe(true);
    expect(certificateNames(leaf.der, "other.example.com", "192.0.2.2")).toBe(false);
    expect(parseSans("DNS:a.example.com, IP Address:192.0.2.1")).toEqual(["DNS:a.example.com", "IP:192.0.2.1"]);
    expect(parseSans(undefined)).toEqual([]);
  });
});

describe("TLS inventory", () => {
  it("reads versions, suites, groups (post-quantum first), ALPN, and the chain of a modern server", async () => {
    lab = await startCryptoLab();
    const found = await inventoryTls(lab.probe, "192.0.2.1", 443, { servername: "core1.example.com", timeoutMs: 3000, take });
    expect(found.tls).toBe(true);
    expect(found.versions).toEqual(["TLSv1.3", "TLSv1.2"]);
    expect(found.negotiated).toEqual({ version: "TLSv1.3", suite: "TLS_AES_256_GCM_SHA384", group: "X25519MLKEM768" });
    const tls13 = found.suites.filter((suite) => suite.version === "TLSv1.3").map((suite) => suite.standardName);
    expect(tls13.sort()).toEqual(["TLS_AES_128_GCM_SHA256", "TLS_AES_256_GCM_SHA384", "TLS_CHACHA20_POLY1305_SHA256"]);
    expect(found.suites.some((suite) => suite.standardName === "TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384" && suite.version === "TLSv1.2")).toBe(true);
    expect(found.groups[0]).toEqual({ name: "X25519MLKEM768", postQuantum: true, bits: null });
    expect(found.groups.map((group) => group.name)).toEqual(expect.arrayContaining(["X25519", "P-256", "P-384"]));
    expect(found.alpn).toEqual(["h2", "http/1.1"]);
    expect(found.chain).toHaveLength(2);
    expect(new X509Certificate(found.chain[0]!).fingerprint256).toBe(lab.certs.core.fingerprint256);
    expect(new X509Certificate(found.chain[1]!).fingerprint256).toBe(lab.certs.ca.fingerprint256);
    // The probe trusts the lab CA, as a company trusts its own.
    expect(found.trusted).toBe(true);
    expect(found.trustError).toBe("");
    expect(found.handshakes).toBeGreaterThan(20);
    expect(found.handshakes).toBeLessThan(45);
    expect(found.incomplete).toBe(false);
  });

  it("lists exactly the suites a TLS 1.2 server takes, by eliminating each one it picks", async () => {
    lab = await startCryptoLab();
    const found = await inventoryTls(lab.probe, "192.0.2.11", 443, { timeoutMs: 3000, take });
    expect(found.versions).toEqual(["TLSv1.2"]);
    expect(found.suites.map((suite) => suite.standardName).sort()).toEqual([
      "TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256",
      "TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384",
      "TLS_RSA_WITH_AES_128_CBC_SHA",
    ]);
    expect(found.groups.some((group) => group.postQuantum)).toBe(false);
    expect(found.alpn).toEqual([]);
    expect(found.trusted).toBe(false);
    expect(found.trustError).toBe("DEPTH_ZERO_SELF_SIGNED_CERT");
  });

  it("sees TLS 1.0 and 1.1 on a legacy server, and an expired certificate", async () => {
    lab = await startCryptoLab();
    const access = await inventoryTls(lab.probe, "192.0.2.21", 8443, { timeoutMs: 3000, take });
    expect(access.versions).toEqual(["TLSv1.2", "TLSv1.1", "TLSv1"]);
    expect(access.suites.filter((suite) => suite.version === "TLSv1").map((suite) => suite.standardName).sort()).toEqual([
      "TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA",
      "TLS_RSA_WITH_AES_256_CBC_SHA",
    ]);
    expect(access.trustError).toBe("CERT_HAS_EXPIRED");
    const ups = await inventoryTls(lab.probe, "192.0.2.250", 443, { timeoutMs: 3000, take });
    expect(ups.versions).toEqual(["TLSv1.1", "TLSv1"]);
  });

  it("offers each post-quantum group alone, and finds those a TLS 1.3-only server takes", async () => {
    lab = await startCryptoLab();
    const found = await inventoryTls(lab.probe, "192.0.2.254", 10443, { timeoutMs: 3000, take });
    expect(found.versions).toEqual(["TLSv1.3"]);
    expect(found.groups).toEqual([
      { name: "SecP256r1MLKEM768", postQuantum: true, bits: null },
      { name: "X25519MLKEM768", postQuantum: true, bits: null },
      { name: "X25519", postQuantum: false, bits: 253 },
    ]);
    expect(found.alpn).toEqual(["http/1.1"]);
    expect(isPostQuantumGroup("X25519MLKEM768")).toBe(true);
    expect(isPostQuantumGroup("X25519")).toBe(false);
  });

  it("records a port that answers something other than TLS after one handshake", async () => {
    lab = await startCryptoLab();
    const found = await inventoryTls(lab.probe, "192.0.2.1", 22, { timeoutMs: 3000, take });
    expect(found).toMatchObject({ tls: false, note: "Not TLS", handshakes: 1, versions: [], chain: [] });
  });

  it("stops when the scan is cancelled, and says what it found is incomplete", async () => {
    lab = await startCryptoLab();
    let left = 3;
    const found = await inventoryTls(lab.probe, "192.0.2.1", 443, { timeoutMs: 3000, take: async () => left-- > 0 });
    expect(found.handshakes).toBe(3);
    expect(found.incomplete).toBe(true);
    expect(found.tls).toBe(true);
  });

  it("names how a handshake failed, and answers nothing for an address outside its table", async () => {
    expect(classifyTlsError(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })).reason).toBe("refused");
    expect(classifyTlsError(Object.assign(new Error("x"), { code: "ERR_SSL_WRONG_VERSION_NUMBER" })).reason).toBe("notTls");
    expect(classifyTlsError(Object.assign(new Error("x"), { code: "ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE" }))).toEqual({
      ok: false,
      reason: "alert",
      detail: "Alert: handshake failure",
    });
    expect(classifyTlsError(Object.assign(new Error("Client network socket disconnected"), { code: "ECONNRESET" })).reason).toBe("closed");
    const probe = redirectCryptoProbe({ "192.0.2.5": {} });
    expect(await probe.tcp("192.0.2.5", 443, 100)).toBe("refused");
    expect(await probe.tcp("198.51.100.5", 443, 100)).toBe("silent");
    expect((await probe.tls("198.51.100.5", 443, { minVersion: "TLSv1.2", maxVersion: "TLSv1.3" }, 100)).ok).toBe(false);
  });
});

describe("crypto scan pacing and ports", () => {
  it("spaces connections evenly at the rate, and hands out none once cancelled", async () => {
    let now = 0;
    const slept: number[] = [];
    let cancelled = false;
    const pacer = new ConnectionPacer(
      10,
      () => cancelled,
      async (ms) => {
        slept.push(ms);
        now += ms;
      },
      () => now,
    );
    for (let i = 0; i < 4; i += 1) expect(await pacer.take()).toBe(true);
    expect(slept).toEqual([100, 100, 100]);
    expect(pacer.count).toBe(4);
    cancelled = true;
    expect(await pacer.take()).toBe(false);
    expect(pacer.count).toBe(4);
  });

  it("wakes in short steps while it waits, so a connection waiting for a slot far ahead sees a cancel at once", async () => {
    let now = 0;
    const slept: number[] = [];
    let cancelled = false;
    const pacer = new ConnectionPacer(
      1,
      () => cancelled,
      async (ms) => {
        slept.push(ms);
        now += ms;
        // The scan is cancelled 250 ms into the wait.
        if (now >= 250) cancelled = true;
      },
      () => now,
    );
    expect(await pacer.take()).toBe(true);
    // Its slot is a second ahead; the cancel comes after three steps, not a second.
    expect(await pacer.take()).toBe(false);
    expect(slept).toEqual([WAKE_MS, WAKE_MS, WAKE_MS]);
    expect(pacer.count).toBe(1);
  });

  it("runs at most the limit at once", async () => {
    let running = 0;
    let most = 0;
    await eachLimited([1, 2, 3, 4, 5, 6, 7], 3, async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
    });
    expect(most).toBe(3);
  });

  it("lists each port once, in order, and docs/crypto.md lists the same ports", () => {
    const ports = CRYPTO_PORTS.map((entry) => entry.port);
    expect(new Set(ports).size).toBe(ports.length);
    expect([...ports].sort((a, b) => a - b)).toEqual(ports);
    expect(ports).toEqual(expect.arrayContaining([22, 443, 636, 993, 8443, 3389, 6443, 8883]));
    const doc = readFileSync(join(import.meta.dirname, "..", "..", "docs", "crypto.md"), "utf8");
    const section = doc.slice(doc.indexOf("## Ports"), doc.indexOf("\n## ", doc.indexOf("## Ports") + 5));
    const documented = [...section.matchAll(/^\| (\d+) \| ([^|]+) \|/gm)].map((match) => ({ port: Number(match[1]), service: match[2]!.trim() }));
    expect(documented).toEqual(CRYPTO_PORTS);
    expect(portService(443)).toBe("HTTPS");
    expect(portService(1)).toBe("TCP 1");
    expect(versionLabel("TLSv1")).toBe("TLS 1.0");
    expect(versionLabel("TLSv1.3")).toBe("TLS 1.3");
  });
});

// --- the API -------------------------------------------------------------------

const AGENTS = {
  "192.0.2.1": syntheticDevice({ community: COMMUNITY, sysName: "core1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.2494", sysDescr: "Cisco IOS Software, IOS-XE Software, Version 17.9.4", interfaces: [{ ifIndex: 1, name: "Vlan10", ip: "192.0.2.1" }] }),
  "192.0.2.254": syntheticDevice({ community: COMMUNITY, sysName: "fw1.example.com", sysObjectId: "1.3.6.1.4.1.12356.101.1.1004", sysDescr: "FortiGate-100F v7.2.8", interfaces: [{ ifIndex: 1, name: "port1", ip: "192.0.2.254" }] }),
};

async function setup() {
  lab = await startCryptoLab();
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(AGENTS), cryptoProbe: lab.probe });
  const admin = await adminAgent(test);
  const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
  // The scan's limits, raised so the test is quick; they still pace every connection.
  expect((await admin.put("/api/settings").send({ cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 32, cryptoPerHost: 4, cryptoTimeoutMs: 2000 })).status).toBe(200);
  const created = await admin.post("/api/networks").send({ name: "HQ", targets: "192.0.2.0/27\n192.0.2.250\n192.0.2.254", snmpCredentialIds: [snmp.body.credential.id], snmpTimeoutMs: 250 });
  expect(created.status).toBe(201);
  const networkId = created.body.network.id as number;
  await admin.post(`/api/networks/${networkId}/scan`).send();
  await test.ctx.discovery.idle();
  return { admin, networkId, body: { name: "HQ", targets: "192.0.2.0/27\n192.0.2.250\n192.0.2.254", snmpCredentialIds: [snmp.body.credential.id], snmpTimeoutMs: 250 } };
}

async function finished(admin: Awaited<ReturnType<typeof setup>>["admin"], scanId: number) {
  await test!.ctx.cryptoScans.idle();
  return (await admin.get(`/api/crypto/scans/${scanId}`)).body as { scan: Record<string, unknown>; log: string };
}

describe("crypto scans", () => {
  it("refuses a scan until an administrator allows crypto scans of the network, and records who did", async () => {
    const { admin, networkId, body } = await setup();
    const network = (await admin.get(`/api/networks/${networkId}`)).body.network;
    expect(network).toMatchObject({ cryptoAllowed: false, cryptoAuthorizedBy: "", cryptoAuthorizedAt: null });
    const refused = await admin.post(`/api/networks/${networkId}/crypto-scan`).send({});
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain("not allowed");
    expect((await admin.get(`/api/networks/${networkId}/crypto-plan`)).body.error).toContain("Allow crypto scans");

    const allowed = await admin.put(`/api/networks/${networkId}`).send({ ...body, cryptoAllowed: true });
    expect(allowed.status).toBe(200);
    expect(allowed.body.network).toMatchObject({ cryptoAllowed: true, cryptoAuthorizedBy: "admin" });
    expect(allowed.body.network.cryptoAuthorizedAt).toMatch(/^\d{4}-/);
    // A save that leaves the field out keeps it.
    expect((await admin.put(`/api/networks/${networkId}`).send(body)).body.network.cryptoAllowed).toBe(true);
    const audit = test!.ctx.db.all<{ action: string; target: string }>("SELECT action, target FROM audit_log WHERE action LIKE 'network.crypto%'");
    expect(audit).toEqual([{ action: "network.crypto_authorize", target: "HQ" }]);

    const plan = await admin.get(`/api/networks/${networkId}/crypto-plan?scope=devices`);
    expect(plan.body).toEqual({ scope: "devices", addresses: 2, devices: 2, ports: CRYPTO_PORTS.length, connections: 2 * CRYPTO_PORTS.length, error: "" });
    // Every target address: 30 in the /27, 192.0.2.250, and fw1, which is also a device.
    expect((await admin.get(`/api/networks/${networkId}/crypto-plan?scope=all`)).body.addresses).toBe(32);

    // Stopping crypto scans is recorded too.
    await admin.put(`/api/networks/${networkId}`).send({ ...body, cryptoAllowed: false });
    expect(test!.ctx.db.get<{ action: string }>("SELECT action FROM audit_log WHERE action = 'network.crypto_revoke'")).toBeTruthy();
  });

  it("refuses crypto scans of a cloud network", async () => {
    lab = await startCryptoLab();
    test = await makeTestApp({ cryptoProbe: lab.probe });
    const admin = await adminAgent(test);
    const aws = await admin.post("/api/credentials").send({ kind: "aws", name: "AWS", username: "AKIAEXAMPLEPLACEHOLD", secrets: { secret: "placeholder-aws-secret" } });
    const created = await admin.post("/api/networks").send({ name: "Cloud", kind: "aws", cloudCredentialId: aws.body.credential.id, cloudScope: "us-east-1", cryptoAllowed: true });
    expect(created.status).toBe(400);
    expect(created.body.error).toContain("cryptoAllowed");
  });

  it("scans the discovered devices: every TLS port, its certificates once each, and the device it belongs to", async () => {
    const { admin, networkId, body } = await setup();
    await admin.put(`/api/networks/${networkId}`).send({ ...body, cryptoAllowed: true });
    const started = await admin.post(`/api/networks/${networkId}/crypto-scan`).send({ scope: "devices" });
    expect(started.status).toBe(202);
    expect(started.body.scan).toMatchObject({ networkId, networkName: "HQ", scope: "devices", requestedBy: "admin" });
    const { scan, log } = await finished(admin, started.body.scan.id);
    expect(scan).toMatchObject({ status: "completed", hostsTotal: 2, hostsDone: 2, portsPerHost: CRYPTO_PORTS.length, openPorts: 4, tlsEndpoints: 3, certificates: 3 });
    expect(scan.connections as number).toBeGreaterThan(2 * CRYPTO_PORTS.length);
    expect(log).toContain("Crypto scan of 2 addresses on");
    expect(log).toContain("192.0.2.1:443 (core1.example.com) HTTPS: TLS. TLS 1.3, TLS 1.2;");
    expect(log).toContain("certificate core1.example.com, EC P-256");
    expect(log).toContain("192.0.2.1:22 (core1.example.com) SSH: open, not TLS.");
    expect(log).toMatch(/Done: 2 addresses, 4 open ports, 3 speaking TLS, 3 certificates, \d+ connections\./);
    expect(test!.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'crypto.scan_start'")!.n).toBe(1);

    const endpoints = (await admin.get(`/api/crypto/endpoints?networkId=${networkId}`)).body;
    expect(endpoints.total).toBe(4);
    const core = endpoints.items.find((item: { address: string; port: number }) => item.address === "192.0.2.1" && item.port === 443);
    expect(core).toMatchObject({
      service: "HTTPS",
      servername: "core1.example.com",
      tls: true,
      tlsVersions: ["TLSv1.3", "TLSv1.2"],
      alpn: ["h2", "http/1.1"],
      negotiated: { version: "TLSv1.3", group: "X25519MLKEM768" },
      trusted: true,
      nameMatches: true,
      networkName: "HQ",
      certificate: { commonName: "core1.example.com", keyType: "EC", keyCurve: "P-256", issuerCommonName: "NerdPoll Lab CA" },
    });
    expect(core.device).toMatchObject({ name: "core1.example.com" });
    const detail = (await admin.get(`/api/crypto/endpoints/${core.id}`)).body.endpoint;
    expect(detail.chain.map((cert: { commonName: string }) => cert.commonName)).toEqual(["core1.example.com", "NerdPoll Lab CA"]);

    // The same certificate on two ports of fw1 is one certificate, sent by two endpoints.
    const certificates = (await admin.get(`/api/crypto/certificates?networkId=${networkId}`)).body;
    expect(certificates.total).toBe(3);
    const fw = certificates.items.find((cert: { commonName: string }) => cert.commonName === "fw1.example.com");
    expect(fw).toMatchObject({ endpointCount: 2, keyType: "EC", keyCurve: "P-384", signatureAlgorithm: "sha384WithRSAEncryption", sans: ["DNS:fw1.example.com", "DNS:vpn.example.com"] });
    const ca = certificates.items.find((cert: { commonName: string }) => cert.commonName === "NerdPoll Lab CA");
    expect(ca).toMatchObject({ isCa: true, selfSigned: true, endpointCount: 3 });

    // The device page's card asks by device.
    const fwDevice = (await admin.get("/api/devices?search=fw1")).body.items[0];
    const onDevice = (await admin.get(`/api/crypto/endpoints?deviceId=${fwDevice.id}`)).body;
    expect(onDevice.items.map((item: { port: number }) => item.port).sort((a: number, b: number) => a - b)).toEqual([443, 10443]);

    const pem = await admin.get(`/api/crypto/certificates/${fw.id}/pem`);
    expect(pem.status).toBe(200);
    expect(pem.headers["content-disposition"]).toBe('attachment; filename="fw1.example.com.pem"');
    expect(new X509Certificate(pem.text).fingerprint256).toBe(lab!.certs.edge.fingerprint256);

    const list = (await admin.get(`/api/crypto/scans?networkId=${networkId}`)).body;
    expect(list.items.map((item: { id: number }) => item.id)).toEqual([started.body.scan.id]);
  });

  it("scans every target address and filters what it found by version, key, expiry, TLS, and text; the summary counts it", async () => {
    const { admin, networkId, body } = await setup();
    await admin.put(`/api/networks/${networkId}`).send({ ...body, cryptoAllowed: true });
    const started = await admin.post(`/api/networks/${networkId}/crypto-scan`).send({});
    expect(started.body.scan.scope).toBe("all");
    const { scan } = await finished(admin, started.body.scan.id);
    expect(scan).toMatchObject({ status: "completed", hostsTotal: 32, hostsDone: 32, openPorts: 7, tlsEndpoints: 6 });

    const get = async (query: string) => (await admin.get(`/api/crypto/endpoints?${query}`)).body.items.map((item: { address: string; port: number }) => `${item.address}:${item.port}`).sort();
    expect(await get("tlsVersion=TLSv1")).toEqual(["192.0.2.21:8443", "192.0.2.250:443"]);
    expect(await get("tlsVersion=TLSv1.3")).toEqual(["192.0.2.1:443", "192.0.2.254:10443", "192.0.2.254:443"]);
    expect(await get("keyType=RSA")).toEqual(["192.0.2.11:443", "192.0.2.21:8443", "192.0.2.250:443"]);
    expect(await get(`expiresBefore=${new Date(Date.now() + 30 * DAY).toISOString()}`)).toEqual(["192.0.2.21:8443", "192.0.2.254:10443", "192.0.2.254:443"]);
    expect(await get(`expiresBefore=${new Date(Date.now() + 30 * DAY).toISOString().slice(0, 10)}`)).toHaveLength(3);
    expect(await get("tls=false")).toEqual(["192.0.2.1:22"]);
    // What the summary's cards count, each as a filter of its own.
    expect(await get("tlsVersion=legacy")).toEqual(["192.0.2.21:8443", "192.0.2.250:443"]);
    expect(await get("postQuantum=true")).toEqual(["192.0.2.1:443", "192.0.2.254:10443", "192.0.2.254:443"]);
    expect(await get("postQuantum=false")).toEqual(["192.0.2.11:443", "192.0.2.21:8443", "192.0.2.250:443"]);
    expect(await get("trusted=false")).toEqual(["192.0.2.11:443", "192.0.2.21:8443", "192.0.2.250:443"]);
    expect(await get("trusted=true")).toEqual(["192.0.2.1:443", "192.0.2.254:10443", "192.0.2.254:443"]);
    expect(await get(`expiresAfter=${new Date().toISOString()}&expiresBefore=${new Date(Date.now() + 30 * DAY).toISOString()}`)).toEqual([
      "192.0.2.254:10443",
      "192.0.2.254:443",
    ]);
    expect(await get("port=10443")).toEqual(["192.0.2.254:10443"]);
    expect(await get("address=192.0.2.11")).toEqual(["192.0.2.11:443"]);
    expect(await get("q=access1")).toEqual(["192.0.2.21:8443"]);
    expect((await admin.get("/api/crypto/endpoints?tlsVersion=SSLv3")).status).toBe(400);
    expect((await admin.get("/api/crypto/endpoints?unknown=1")).status).toBe(400);

    const certs = async (query: string) => (await admin.get(`/api/crypto/certificates?${query}`)).body.items.map((cert: { commonName: string }) => cert.commonName).sort();
    expect(await certs("selfSigned=true")).toEqual(["NerdPoll Lab CA", "access1.example.com", "dist1.example.com", "ups1.example.com"]);
    expect(await certs(`expiresBefore=${new Date().toISOString()}`)).toEqual(["access1.example.com"]);
    expect(await certs(`expiresAfter=${new Date().toISOString()}&expiresBefore=${new Date(Date.now() + 30 * DAY).toISOString()}`)).toEqual(["fw1.example.com"]);
    expect(await certs("keyType=EC")).toEqual(["core1.example.com", "fw1.example.com"]);
    expect(await certs("q=vpn.example")).toEqual(["fw1.example.com"]);

    const summary = (await admin.get(`/api/crypto/summary?networkId=${networkId}`)).body.summary;
    expect(summary).toMatchObject({
      endpoints: 7,
      tlsEndpoints: 6,
      certificates: 6,
      expired: 1,
      expiringIn30Days: 1,
      selfSigned: 4,
      untrusted: 3,
      legacyTls: 2,
      postQuantum: 3,
      tls13: 3,
    });
    expect(summary.lastScan.id).toBe(started.body.scan.id);
    expect((await admin.get("/api/crypto/summary")).body.summary.endpoints).toBe(7);
  });

  it("forgets a port a later scan no longer finds, and certificates no endpoint sends; deleting the network removes the rest", async () => {
    const { admin, networkId, body } = await setup();
    await admin.put(`/api/networks/${networkId}`).send({ ...body, cryptoAllowed: true });
    await finished(admin, (await admin.post(`/api/networks/${networkId}/crypto-scan`).send({ scope: "devices" })).body.scan.id);
    const before = (await admin.get(`/api/crypto/endpoints?networkId=${networkId}&port=443`)).body.items;
    delete lab!.table["192.0.2.254"]![10443];
    delete lab!.table["192.0.2.1"]![443];
    await finished(admin, (await admin.post(`/api/networks/${networkId}/crypto-scan`).send({ scope: "devices" })).body.scan.id);
    const after = (await admin.get(`/api/crypto/endpoints?networkId=${networkId}`)).body.items.map((item: { address: string; port: number }) => `${item.address}:${item.port}`).sort();
    expect(after).toEqual(["192.0.2.1:22", "192.0.2.254:443"]);
    // fw1's 443 is the same endpoint, seen again.
    const fw = (await admin.get(`/api/crypto/endpoints?address=192.0.2.254`)).body.items[0];
    expect(fw.id).toBe(before.find((item: { address: string }) => item.address === "192.0.2.254").id);
    expect((await admin.get("/api/crypto/certificates")).body.items.map((cert: { commonName: string }) => cert.commonName).sort()).toEqual(["NerdPoll Lab CA", "fw1.example.com"]);

    expect((await admin.delete(`/api/networks/${networkId}`)).status).toBe(200);
    expect((await admin.get("/api/crypto/endpoints")).body.total).toBe(0);
    expect((await admin.get("/api/crypto/certificates")).body.total).toBe(0);
  });

  it("POST /api/crypto/scans/:id/cancel stops a running crypto scan and keeps what it found; stopping crypto scans also stops it", async () => {
    const { admin, networkId, body } = await setup();
    await admin.put(`/api/networks/${networkId}`).send({ ...body, cryptoAllowed: true });
    await admin.put("/api/settings").send({ cryptoConnectionsPerSecond: 20 });
    const started = await admin.post(`/api/networks/${networkId}/crypto-scan`).send({});
    // Asking again while it runs answers the same scan.
    const again = await admin.post(`/api/networks/${networkId}/crypto-scan`).send({});
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ alreadyRunning: true, scan: { id: started.body.scan.id } });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const cancel = await admin.post(`/api/crypto/scans/${started.body.scan.id}/cancel`).send();
    expect(cancel.status).toBe(200);
    const { scan, log } = await finished(admin, started.body.scan.id);
    expect(scan.status).toBe("cancelled");
    expect(scan.hostsDone as number).toBeLessThan(32);
    expect(log).toContain("Cancelled.");
    expect((await admin.post(`/api/crypto/scans/${started.body.scan.id}/cancel`).send()).status).toBe(409);
    expect(test!.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'crypto.scan_cancel'")!.n).toBe(1);

    const second = await admin.post(`/api/networks/${networkId}/crypto-scan`).send({});
    await admin.put(`/api/networks/${networkId}`).send({ ...body, cryptoAllowed: false });
    expect((await finished(admin, second.body.scan.id)).scan.status).toBe("cancelled");
  });

  it("marks a crypto scan that was running when NerdPoll stopped as failed, and says why", async () => {
    const { admin, networkId } = await setup();
    const store = test!.ctx.crypto;
    const running = store.createScan(networkId, "all", "admin");
    store.startScan(running.id, 32, 60);
    const queued = store.createScan(networkId, "devices", "admin");
    expect(store.failInterrupted()).toBe(2);
    for (const id of [running.id, queued.id]) {
      const { scan } = (await admin.get(`/api/crypto/scans/${id}`)).body;
      expect(scan).toMatchObject({ status: "failed", error: "NerdPoll stopped while this scan was running." });
      expect(scan.finishedAt).not.toBeNull();
    }
    expect(store.failInterrupted()).toBe(0);
  });

  it("lets a viewer read the inventory, never start or cancel a crypto scan, and checks the scan's settings", async () => {
    const { admin, networkId, body } = await setup();
    await admin.put(`/api/networks/${networkId}`).send({ ...body, cryptoAllowed: true });
    const started = await admin.post(`/api/networks/${networkId}/crypto-scan`).send({ scope: "devices" });
    await finished(admin, started.body.scan.id);
    await admin.put("/api/settings").send({ allowUserScans: true });
    const { agent: viewer } = await userAgent(test!, admin);
    expect((await viewer.get("/api/crypto/endpoints")).body.total).toBe(4);
    expect((await viewer.get("/api/crypto/summary")).body.summary.tlsEndpoints).toBe(3);
    expect((await viewer.get(`/api/crypto/scans/${started.body.scan.id}`)).body.log).toContain("Done:");
    expect((await viewer.post(`/api/networks/${networkId}/crypto-scan`).send({})).status).toBe(403);
    expect((await viewer.post(`/api/crypto/scans/${started.body.scan.id}/cancel`).send()).status).toBe(403);

    for (const bad of [{ cryptoConnectionsPerSecond: 0 }, { cryptoConnectionsPerSecond: 501 }, { cryptoPerHost: 9 }, { cryptoMaxInFlight: 0 }, { cryptoTimeoutMs: 100 }]) {
      expect((await admin.put("/api/settings").send(bad)).status).toBe(400);
    }
    expect((await admin.put(`/api/networks/${networkId}/crypto-scan`).send({})).status).toBe(404);
    expect((await admin.post(`/api/networks/${networkId}/crypto-scan`).send({ scope: "everything" })).status).toBe(400);
  });
});
