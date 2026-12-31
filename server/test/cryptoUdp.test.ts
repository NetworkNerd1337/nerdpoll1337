// UDP in crypto scans (#93): IKE on VPN gateways and DTLS, against the lab's
// responders (cryptoLab.ts, ikeLab.ts, dtlsLab.ts) on 127.0.0.1. The network
// setting, the estimate in datagrams, what a scan records and logs, silence,
// what changed, and the docs' port list.
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { UDP_DATAGRAMS_PER_ADDRESS, UDP_PORTS } from "../src/crypto/ports.js";
import { startCryptoLab, type CryptoLab } from "./cryptoLab.js";
import { cycloneDxProblems } from "./cyclonedx.js";
import { adminAgent, makeTestApp, type TestApp } from "./helpers.js";

let lab: CryptoLab | undefined;
let test: TestApp | undefined;
const hooks: Server[] = [];
afterEach(async () => {
  for (const server of hooks.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()));
  await test?.close();
  test = undefined;
  await lab?.close();
  lab = undefined;
});

const TARGETS = "192.0.2.11\n192.0.2.21\n192.0.2.22\n192.0.2.254\n192.0.2.30";

async function vpnNetwork(udp = true) {
  lab = await startCryptoLab();
  test = await makeTestApp({ cryptoProbe: lab.probe });
  const admin = await adminAgent(test);
  const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: "placeholder-community" } });
  expect((await admin.put("/api/settings").send({ cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 64, cryptoPerHost: 8, cryptoTimeoutMs: 1500 })).status).toBe(200);
  const body = { name: "VPN", targets: TARGETS, snmpCredentialIds: [snmp.body.credential.id] };
  const created = await admin.post("/api/networks").send({ ...body, cryptoAllowed: true, cryptoUdp: udp });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const networkId = created.body.network.id as number;
  const ctx = test.ctx;
  const scan = async () => {
    const started = await admin.post(`/api/networks/${networkId}/crypto-scan`).send({ scope: "all" });
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    await ctx.cryptoScans.idle();
    return (await admin.get(`/api/crypto/scans/${started.body.scan.id}`)).body as { scan: Record<string, unknown>; log: string; changes: Record<string, unknown>[] };
  };
  const endpoints = async (query = "") =>
    (await admin.get(`/api/crypto/endpoints?networkId=${networkId}&transport=udp${query}`)).body.items as Record<string, unknown>[];
  return { admin, networkId, body, ctx, scan, endpoints };
}

describe("UDP ports", () => {
  it("lists each UDP port once, in order, and docs/crypto.md lists the same", () => {
    const ports = UDP_PORTS.map((entry) => entry.port);
    expect([...new Set(ports)].sort((a, b) => a - b)).toEqual(ports);
    expect(UDP_DATAGRAMS_PER_ADDRESS).toBe(UDP_PORTS.reduce((sum, entry) => sum + entry.datagrams, 0));
    const doc = readFileSync(join(import.meta.dirname, "..", "..", "docs", "crypto.md"), "utf8");
    const start = doc.indexOf("### UDP ports");
    expect(start).toBeGreaterThan(0);
    const section = doc.slice(start, doc.indexOf("\n## ", start));
    const documented = [...section.matchAll(/^\| (\d+) \| ([^|]+) \| (IKE|DTLS|QUIC) \| (\d+) \|/gm)].map((match) => ({
      port: Number(match[1]),
      service: match[2]!.trim(),
      protocol: match[3]!.toLowerCase(),
      datagrams: Number(match[4]),
    }));
    expect(documented).toEqual(UDP_PORTS);
  });
});

describe("crypto scans over UDP", () => {
  it("is off until a network asks for it; the setting is kept, refused for a cloud network, and the estimate counts datagrams", async () => {
    const { admin, networkId, body, scan, endpoints } = await vpnNetwork(false);
    const off = await scan();
    expect(off.scan).toMatchObject({ status: "completed", udpPorts: 0, datagrams: 0, ikeEndpoints: 0, dtlsEndpoints: 0, quicEndpoints: 0 });
    expect(off.log).not.toContain("UDP");
    expect(await endpoints()).toEqual([]);

    const plan = async (query = "") => (await admin.get(`/api/networks/${networkId}/crypto-plan?scope=all${query}`)).body as Record<string, unknown>;
    expect(await plan()).toMatchObject({ addresses: 5, udpPorts: 0, datagrams: 0 });
    expect(await plan("&udp=true")).toMatchObject({ addresses: 5, udpPorts: 7, datagrams: 5 * UDP_DATAGRAMS_PER_ADDRESS, seconds: Math.ceil((5 * 61 + 5 * UDP_DATAGRAMS_PER_ADDRESS) / 500) });

    const saved = await admin.put(`/api/networks/${networkId}`).send({ ...body, cryptoUdp: true });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.network.cryptoUdp).toBe(true);
    // A body without the field keeps it.
    expect((await admin.put(`/api/networks/${networkId}`).send({ ...body, description: "VPN gateways" })).body.network.cryptoUdp).toBe(true);
    expect(await plan()).toMatchObject({ udpPorts: 7, datagrams: 5 * UDP_DATAGRAMS_PER_ADDRESS });
    expect(await plan("&udp=false")).toMatchObject({ udpPorts: 0, datagrams: 0 });

    const estimate = await admin.post("/api/networks/crypto-estimate").send({ targets: "192.0.2.0/30", portTier: "default", udp: true });
    expect(estimate.body).toEqual({
      addresses: 2,
      ports: 61,
      connections: 122,
      udpPorts: 7,
      datagrams: 2 * UDP_DATAGRAMS_PER_ADDRESS,
      perSecond: 500,
      seconds: Math.ceil((122 + 2 * UDP_DATAGRAMS_PER_ADDRESS) / 500),
      tooMany: false,
      error: "",
    });
    const cloud = await admin.post("/api/networks").send({ name: "Cloud", kind: "aws", targets: "", cryptoUdp: true });
    expect(cloud.status).toBe(400);
    expect(cloud.body.error).toMatch(/^cryptoUdp: /);
  });

  it("reads IKE, DTLS, and QUIC: what each gateway chose and takes, IKEv1, DTLS versions, suites, and certificates; silence is not closed", async () => {
    const { scan, endpoints } = await vpnNetwork();
    const { scan: row, log } = await scan();
    expect(row).toMatchObject({ status: "completed", udpPorts: 7, ikeEndpoints: 4, dtlsEndpoints: 2, quicEndpoints: 1 });
    // Every datagram took the pacer; no address took more than the estimate allows for it.
    expect(row.datagrams as number).toBeGreaterThan(50);
    expect(row.datagrams as number).toBeLessThanOrEqual(5 * UDP_DATAGRAMS_PER_ADDRESS);
    expect(log).toContain("and 7 UDP ports (IKE, DTLS, and QUIC)");
    expect(log).toContain("over UDP, IKE_SA_INIT and IKEv1 Main Mode first messages (with the Vendor ID NerdPoll_crypto), DTLS ClientHellos, and QUIC openings up to the server's certificate, never a finished handshake or a login");
    expect(log).toContain("192.0.2.254:500 UDP IKE (IPsec VPN): IKEv2; chose AES-GCM-16-256, HMAC-SHA2-512, Curve25519 (31), ML-KEM-768 (36).");
    expect(log).toContain("192.0.2.21:500 UDP IKE (IPsec VPN): IKEv1.");
    expect(log).toContain("192.0.2.30:500 UDP IKE (IPsec VPN): No answer: open or filtered, UDP cannot tell.");
    expect(log).toMatch(/192\.0\.2\.254:4433 UDP DTLS VPN \(F5 and others\): DTLS\. DTLS 1\.3, DTLS 1\.2; 6 suites; groups X25519; certificate fw1\.example\.com, EC P-384, expires \d{4}-\d\d-\d\d, verifies\./);
    expect(log).toContain("over UDP, 4 IKE endpoints, 2 DTLS endpoints, 1 QUIC endpoint, 28 silent ports (open or filtered: UDP cannot tell)");

    expect(log).toMatch(/192\.0\.2\.254:443 UDP HTTP\/3 and SMB over QUIC: QUIC\. QUIC 1, QUIC 2, TLS 1\.3; 3 suites; groups X25519MLKEM768, X25519, P-256; certificate fw1\.example\.com, EC P-384, expires \d{4}-\d\d-\d\d, verifies\./);

    const found = await endpoints();
    const at = (address: string, port: number) => found.find((endpoint) => endpoint.address === address && endpoint.port === port)!;
    // Only what answered is an endpoint: silence is neither open nor closed.
    expect(found.map((endpoint) => `${endpoint.address}:${endpoint.port}`).sort()).toEqual([
      "192.0.2.11:500",
      "192.0.2.21:500",
      "192.0.2.22:3391",
      "192.0.2.254:443",
      "192.0.2.254:4433",
      "192.0.2.254:4500",
      "192.0.2.254:500",
    ]);
    expect(found.every((endpoint) => endpoint.transport === "udp")).toBe(true);

    expect(at("192.0.2.254", 500)).toMatchObject({
      service: "IKE (IPsec VPN)",
      tls: false,
      ike: {
        versions: ["IKEv2"],
        natT: false,
        chosen: { encr: "AES-GCM-16-256", prf: "HMAC-SHA2-512", integ: "", ke: "Curve25519 (31)", addke: ["ML-KEM-768 (36)"] },
        accepted: {
          encr: ["AES-GCM-16-256", "AES-GCM-16-128"],
          prf: ["HMAC-SHA2-512", "HMAC-SHA2-384", "HMAC-SHA2-256"],
          integ: [],
          ke: ["Curve25519 (31)", "ECP-256 (19)", "ECP-384 (20)"],
          addke: ["ML-KEM-768 (36)"],
        },
        enumerated: true,
        incomplete: false,
        v1: null,
        postQuantum: true,
      },
    });
    // On 4500 one broad question: what it chose, not each transform.
    expect(at("192.0.2.254", 4500).ike).toMatchObject({ natT: true, enumerated: false, accepted: { encr: ["AES-GCM-16-256"] }, postQuantum: true });
    expect(at("192.0.2.11", 500).ike).toMatchObject({
      versions: ["IKEv2", "IKEv1"],
      accepted: { encr: ["AES-CBC-256", "AES-CBC-128", "3DES"], prf: ["HMAC-SHA2-256", "HMAC-SHA1"], integ: ["HMAC-SHA2-256-128", "HMAC-SHA1-96"], ke: ["MODP-2048 (14)", "MODP-1024 (2)"] },
      v1: { chosen: { encr: "AES-CBC-256", hash: "SHA1", group: "MODP-2048 (14)" }, weak: { encr: "3DES", hash: "SHA1", group: "MODP-1024 (2)" } },
      postQuantum: false,
    });
    expect(at("192.0.2.21", 500).ike).toMatchObject({ versions: ["IKEv1"], chosen: null, v1: { chosen: { encr: "3DES" }, weak: { encr: "DES", hash: "MD5", group: "MODP-768 (1)" } } });

    expect(at("192.0.2.254", 4433)).toMatchObject({
      tls: true,
      ike: null,
      tlsVersions: ["DTLSv1.3", "DTLSv1.2"],
      negotiated: { version: "DTLSv1.3", suite: "TLS_AES_256_GCM_SHA384", group: "X25519" },
      trusted: true,
      nameMatches: false,
      certificate: { commonName: "fw1.example.com", keyType: "EC", keyCurve: "P-384" },
    });
    expect(at("192.0.2.254", 443)).toMatchObject({
      tls: true,
      ike: null,
      quic: ["QUICv1", "QUICv2"],
      tlsVersions: ["TLSv1.3"],
      alpn: ["h3"],
      negotiated: { version: "TLSv1.3", suite: "TLS_AES_256_GCM_SHA384", group: "X25519MLKEM768" },
      trusted: true,
      certificate: { commonName: "fw1.example.com" },
    });
    expect(at("192.0.2.254", 4433).quic).toBeNull();
    expect(at("192.0.2.22", 3391)).toMatchObject({
      tls: true,
      tlsVersions: ["DTLSv1.2", "DTLSv1"],
      suites: expect.arrayContaining([{ version: "DTLSv1.2", name: "DES-CBC3-SHA", standardName: "TLS_RSA_WITH_3DES_EDE_CBC_SHA" }]),
      trusted: false,
      trustError: "Self-signed certificate",
      certificate: { commonName: "access2.example.com", selfSigned: true },
    });

    // QUIC alone, and DTLS without it.
    expect((await endpoints("&quic=true")).map((endpoint) => endpoint.port)).toEqual([443]);
    expect((await endpoints("&tls=true&quic=false")).map((endpoint) => endpoint.port).sort()).toEqual([3391, 4433]);
    // The filters: IKE alone, DTLS 1.0, and TCP still apart from UDP.
    expect((await endpoints("&ike=true")).map((endpoint) => `${endpoint.address}:${endpoint.port}`).sort()).toEqual(["192.0.2.11:500", "192.0.2.21:500", "192.0.2.254:4500", "192.0.2.254:500"]);
    expect((await endpoints("&tlsVersion=DTLSv1")).map((endpoint) => endpoint.port)).toEqual([3391]);
    expect((await endpoints("&tlsVersion=legacy")).map((endpoint) => endpoint.port)).toEqual([3391]);
  });

  it("lists a UDP endpoint gone or new since the scan before, apart from a TCP one on the same port", async () => {
    const { admin, networkId, body, scan } = await vpnNetwork();
    await scan();
    expect((await admin.put(`/api/networks/${networkId}`).send({ ...body, cryptoPortTier: "custom", cryptoCustomPorts: "500" })).status).toBe(200);
    const dist = lab!.udpTable["192.0.2.11"]![500]!;
    delete lab!.udpTable["192.0.2.11"]![500];
    // A TCP service on UDP 500's number stays its own endpoint.
    lab!.table["192.0.2.21"]![500] = lab!.table["192.0.2.21"]![8443]!;
    const second = await scan();
    expect(second.changes).toEqual(
      expect.arrayContaining([
        { kind: "gone", address: "192.0.2.11", port: 500, service: "IKE (IPsec VPN)", detail: "was IKE", transport: "udp", device: null, heldBy: [] },
        expect.objectContaining({ kind: "new", address: "192.0.2.21", port: 500, transport: "tcp" }),
      ]),
    );
    expect(second.log).toContain("192.0.2.11:500 UDP IKE (IPsec VPN): No answer: open or filtered, UDP cannot tell.");
    const both = (await admin.get(`/api/crypto/endpoints?networkId=${networkId}&address=192.0.2.21&port=500`)).body.items as { transport: string; ike: unknown }[];
    expect(both.map((endpoint) => endpoint.transport).sort()).toEqual(["tcp", "udp"]);
    lab!.udpTable["192.0.2.11"]![500] = dist;
    const third = await scan();
    expect(third.changes).toEqual(expect.arrayContaining([{ kind: "new", address: "192.0.2.11", port: 500, service: "IKE (IPsec VPN)", detail: "IKE (IKEv2, IKEv1)", transport: "udp", device: null, heldBy: [] }]));
  });
});

describe("what UDP adds to findings, the summary, the CBOM, and the CSV", () => {
  it("finds IKEv1, DES, 3DES, MD5, SHA-1, and weak groups on VPN gateways, and DTLS 1.0 and 3DES; counts them; and exports them", async () => {
    const { admin, networkId, scan, ctx } = await vpnNetwork();
    const hook = await receiver();
    expect((await admin.post("/api/webhooks").send({ name: "Certificates", url: hook.url, format: "json", events: ["crypto.certificate_expiring"], allowHttp: true })).status).toBe(201);
    await scan();
    await ctx.webhooks.idle();
    // fw1's certificate expires within the warning; the alert names its DTLS port with /udp.
    const fw1 = hook.received.flatMap((batch) => batch.events).find((event) => event.subject === "fw1.example.com")!;
    expect(fw1.text).toMatch(/^Certificate fw1\.example\.com: expires \d{4}-\d{2}-\d{2}, in \d+ days\. Sent by .*192\.0\.2\.254:4433\/udp/);

    const findings = (await admin.get(`/api/crypto/findings?networkId=${networkId}&pageSize=500`)).body as { items: { rule: string; label: string; detail: string; severity: string }[] };
    const udp = findings.items.filter((item) => / UDP /.test(item.label)).map((item) => `${item.severity} ${item.rule} ${item.label}: ${item.detail}`);
    expect(udp).toEqual([
      "critical ike-des 192.0.2.21:500 UDP IKE (IPsec VPN): IKEv1 DES",
      "high ike-3des 192.0.2.11:500 UDP IKE (IPsec VPN): IKEv2 3DES, IKEv1 3DES",
      "high ike-weak-group 192.0.2.11:500 UDP IKE (IPsec VPN): IKEv2 MODP-1024 (2), IKEv1 MODP-1024 (2)",
      "high ike-3des 192.0.2.21:500 UDP IKE (IPsec VPN): IKEv1 3DES",
      "high ike-v1-only 192.0.2.21:500 UDP IKE (IPsec VPN): IKEv1 answered; IKEv2 did not",
      "high ike-weak-group 192.0.2.21:500 UDP IKE (IPsec VPN): IKEv1 MODP-1024 (2), IKEv1 MODP-768 (1)",
      "high tls-3des 192.0.2.22:3391 UDP Remote Desktop Gateway (DTLS): TLS_RSA_WITH_3DES_EDE_CBC_SHA",
      "high tls-legacy-version 192.0.2.22:3391 UDP Remote Desktop Gateway (DTLS): DTLS 1.0",
      "medium ike-v1 192.0.2.11:500 UDP IKE (IPsec VPN): IKEv1 and IKEv2 both answered",
      "medium ike-weak-integrity 192.0.2.11:500 UDP IKE (IPsec VPN): IKEv2 HMAC-SHA1, IKEv2 HMAC-SHA1-96, IKEv1 SHA1",
      "medium ike-weak-integrity 192.0.2.21:500 UDP IKE (IPsec VPN): IKEv1 SHA1, IKEv1 MD5",
      "medium tls-untrusted 192.0.2.22:3391 UDP Remote Desktop Gateway (DTLS): Self-signed certificate",
    ]);
    // The modern gateway, on 500, 4500, 4433, and 443, has none.
    expect(findings.items.filter((item) => item.label.startsWith("192.0.2.254:") && / UDP /.test(item.label))).toEqual([]);
    expect((await admin.get(`/api/crypto/findings?networkId=${networkId}&rule=ike-des`)).body.total).toBe(1);
    // The IKE tab's filters: the gateways that still answer IKEv1, and those that take ML-KEM.
    const ikeList = async (filter: string) =>
      ((await admin.get(`/api/crypto/endpoints?networkId=${networkId}&ike=true&${filter}`)).body.items as { address: string; port: number }[]).map((item) => `${item.address}:${item.port}`).sort();
    expect(await ikeList("ikeVersion=IKEv1")).toEqual(["192.0.2.11:500", "192.0.2.21:500"]);
    expect(await ikeList("ikeVersion=IKEv2")).toEqual(["192.0.2.11:500", "192.0.2.254:4500", "192.0.2.254:500"]);
    expect(await ikeList("ikePostQuantum=true")).toEqual(["192.0.2.254:4500", "192.0.2.254:500"]);
    expect(await ikeList("ikePostQuantum=false")).toEqual(["192.0.2.11:500", "192.0.2.21:500"]);
    expect((await admin.get(`/api/crypto/endpoints?ikeVersion=IKEv3`)).status).toBe(400);

    const summary = (await admin.get(`/api/crypto/summary?networkId=${networkId}`)).body.summary as Record<string, unknown> & { readiness: { keyExchange: { endpoints: number; postQuantum: number } } };
    expect(summary).toEqual(expect.objectContaining({ ikeEndpoints: 4, ikePostQuantum: 2, ikeV1: 2, dtlsEndpoints: 2, quicEndpoints: 1 }));
    // Key exchange counts the IKE endpoints that chose a proposal (.254 on 500 and 4500, .11; not .21,
    // which answered only IKEv1) and the DTLS and QUIC ones that completed a handshake: 6 of the 19, 3 of them
    // post-quantum (.254's IKE, with ML-KEM-768, and its QUIC).
    expect(summary.readiness.keyExchange).toEqual({ endpoints: 19, postQuantum: 11 });
    const tcpOnly = (await admin.get(`/api/crypto/endpoints?networkId=${networkId}&transport=tcp&pageSize=200`)).body.total as number;
    expect(summary.endpoints).toBe(tcpOnly + 7);

    const bom = JSON.parse((await admin.get(`/api/crypto/cbom?networkIds=${networkId}`)).text) as { vulnerabilities: { id: string; affects: { ref: string }[] }[]; components: { name: string; "bom-ref": string; cryptoProperties: { assetType: string; protocolProperties?: Record<string, unknown>; algorithmProperties?: Record<string, unknown> }; properties?: { name: string; value: string }[] }[] };
    expect(cycloneDxProblems(bom)).toEqual([]);
    const protocol = (name: string) => bom.components.find((component) => component.name === name)!;
    expect(protocol("IKEv2 at 192.0.2.254:500/udp").cryptoProperties.protocolProperties).toEqual(expect.objectContaining({
      type: "ike",
      version: "2",
      ikev2TransformTypes: {
        encr: [
          { name: "AES-GCM-16-256", keyLength: 256, algorithm: "crypto/algorithm/aes-256-gcm" },
          { name: "AES-GCM-16-128", keyLength: 128, algorithm: "crypto/algorithm/aes-128-gcm" },
        ],
        prf: ["512", "384", "256"].map((bits) => ({ name: `HMAC-SHA2-${bits}`, algorithm: `crypto/algorithm/hmac-sha-${bits}` })),
        ke: [
          { group: 31, algorithm: "crypto/algorithm/x25519" },
          { group: 19, algorithm: "crypto/algorithm/ecdh-secp256r1" },
          { group: 20, algorithm: "crypto/algorithm/ecdh-secp384r1" },
          { group: 36, algorithm: "crypto/algorithm/ml-kem-768" },
        ],
      },
    }));
    // The same as CycloneDX 1.6 (#182), whose transforms are lists of algorithms and which has no DTLS type.
    const old = JSON.parse((await admin.get(`/api/crypto/cbom?networkIds=${networkId}&specVersion=1.6`)).text) as typeof bom;
    expect(cycloneDxProblems(old)).toEqual([]);
    const oldProtocol = (name: string) => old.components.find((component) => component.name === name)!.cryptoProperties.protocolProperties;
    expect(oldProtocol("IKEv2 at 192.0.2.254:500/udp")).toEqual(expect.objectContaining({ ikev2TransformTypes: expect.objectContaining({ encr: ["crypto/algorithm/aes-256-gcm", "crypto/algorithm/aes-128-gcm"] }) }));
    expect(oldProtocol("DTLS 1.0 at 192.0.2.22:3391/udp")).toEqual(expect.objectContaining({ type: "tls", version: "1.0" }));
    // A finding about IKE affects the gateway's IKE, in the version it is about.
    const affects = (id: string) => bom.vulnerabilities.find((item) => item.id === id)!.affects.map((item) => bom.components.find((component) => component["bom-ref"] === item.ref)!.name);
    expect(affects("ike-v1")).toEqual(["IKEv1 at 192.0.2.11:500/udp"]);
    expect(affects("tls-3des")).toContain("DTLS 1.2 at 192.0.2.22:3391/udp");
    expect(protocol("IKEv2 at 192.0.2.254:500/udp").properties).toEqual(expect.arrayContaining([
      { name: "nerdpoll:transport", value: "udp" },
      { name: "nerdpoll:chosen", value: "AES-GCM-16-256, HMAC-SHA2-512, Curve25519 (31), ML-KEM-768 (36)" },
      { name: "nerdpoll:postQuantum", value: "true" },
    ]));
    expect(protocol("IKEv1 at 192.0.2.21:500/udp").properties).toEqual(expect.arrayContaining([{ name: "nerdpoll:weakestTaken", value: "DES, MD5, MODP-768 (1), pre-shared key" }]));
    expect(protocol("DTLS 1.0 at 192.0.2.22:3391/udp").cryptoProperties.protocolProperties).toEqual(expect.objectContaining({ type: "dtls", version: "1.0" }));
    // QUIC (#332): a type of its own in 1.7, with its TLS 1.3 suites; in 1.6 TLS, with a property that says QUIC.
    const quic = protocol("QUIC 1, 2 at 192.0.2.254:443/udp");
    expect(quic.cryptoProperties.protocolProperties).toMatchObject({ type: "quic", version: "1, 2", cipherSuites: [{ name: "TLS_AES_256_GCM_SHA384", tlsGroups: ["X25519MLKEM768", "X25519", "P-256"] }, {}, {}] });
    expect(quic.properties).toEqual(expect.arrayContaining([{ name: "nerdpoll:tlsVersion", value: "TLS 1.3" }]));
    const oldQuic = old.components.find((component) => component.name === quic.name)!;
    expect(oldQuic.cryptoProperties.protocolProperties).toMatchObject({ type: "tls", version: "1.3" });
    expect(oldQuic.properties).toEqual(expect.arrayContaining([{ name: "nerdpoll:protocol", value: "quic" }, { name: "nerdpoll:quicVersion", value: "1, 2" }]));
    const plan = (await admin.get(`/api/crypto/cbom/plan?networkIds=${networkId}`)).body;
    expect(JSON.stringify(plan)).not.toContain("DTLS 1.3 here");
    const mlKem = bom.components.find((component) => component.name === "ML-KEM-768")!;
    expect(mlKem.cryptoProperties).toEqual(expect.objectContaining({ assetType: "algorithm", oid: "2.16.840.1.101.3.4.4.2", algorithmProperties: expect.objectContaining({ primitive: "kem", nistQuantumSecurityLevel: 3 }) }));
    expect(bom.components.find((component) => component.name === "MODP-768")!.cryptoProperties.algorithmProperties).toEqual(expect.objectContaining({ primitive: "key-agree", nistQuantumSecurityLevel: 0 }));

    const csv = records((await admin.get(`/api/crypto/endpoints.csv?networkId=${networkId}&transport=udp`)).text);
    // The list's order; here sorted, to read.
    const listed = (await admin.get(`/api/crypto/endpoints?networkId=${networkId}&transport=udp&pageSize=200`)).body.items as { address: string; port: number }[];
    expect(csv.map((row) => `${row.address}:${row.port}`)).toEqual(listed.map((item) => `${item.address}:${item.port}`));
    expect(csv.map((row) => `${row.address}:${row.port} ${row.transport} ${row.protocol}`).sort()).toEqual([
      "192.0.2.11:500 udp IKE",
      "192.0.2.21:500 udp IKE",
      "192.0.2.22:3391 udp DTLS",
      "192.0.2.254:443 udp QUIC",
      "192.0.2.254:4433 udp DTLS",
      "192.0.2.254:4500 udp IKE",
      "192.0.2.254:500 udp IKE",
    ]);
    const row = (address: string, port: string) => csv.find((item) => item.address === address && item.port === port)!;
    expect(row("192.0.2.254", "500")).toEqual(expect.objectContaining({ ike_versions: "IKEv2", ike_chosen: "AES-GCM-16-256 HMAC-SHA2-512 Curve25519 (31) ML-KEM-768 (36)", post_quantum: "yes", ike_encryption: "AES-GCM-16-256 AES-GCM-16-128" }));
    expect(row("192.0.2.21", "500")).toEqual(expect.objectContaining({ ike_versions: "IKEv1", ike_chosen: "", post_quantum: "", ike_v1_chosen: "3DES SHA1 MODP-1024 (2) pre-shared key", ike_v1_weakest: "DES MD5 MODP-768 (1) pre-shared key" }));
    // A DTLS certificate's expiry series is marked /udp, so it never shares its labels with TLS on the same port.
    const metrics = (await admin.get("/api/metrics")).text;
    expect(metrics).toMatch(/^nerdpoll_crypto_certificate_expiry_timestamp_seconds\{network="VPN",endpoint="192\.0\.2\.254:4433\/udp",chain_position="0",[^}]*subject="fw1\.example\.com"\} \d+$/m);
    const series = metrics.split("\n").filter((line) => line.startsWith("nerdpoll_crypto_certificate_expiry_timestamp_seconds{")).map((line) => line.slice(0, line.lastIndexOf(" ")));
    expect(new Set(series).size).toBe(series.length);
    expect(row("192.0.2.22", "3391")).toEqual(expect.objectContaining({ tls_versions: "DTLS 1.2 DTLS 1.0", negotiated_version: "DTLS 1.2", trusted: "no" }));
  });
});

/** A webhook endpoint on 127.0.0.1 that keeps what it is sent. */
async function receiver() {
  const received: { events: { event: string; text: string; subject?: string }[] }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      received.push(JSON.parse(body));
      res.writeHead(200).end();
    });
  });
  hooks.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`, received };
}

/** The rows of a CSV file as objects, by its header. Fields here hold no line breaks. */
function records(text: string): Record<string, string>[] {
  const parse = (line: string) => {
    const fields: string[] = [];
    let field = "";
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const char = line[i]!;
      if (quoted && char === '"' && line[i + 1] === '"') { field += '"'; i += 1; }
      else if (char === '"') quoted = !quoted;
      else if (char === "," && !quoted) { fields.push(field); field = ""; }
      else field += char;
    }
    fields.push(field);
    return fields;
  };
  const [header, ...rows] = text.trimEnd().split("\r\n").map(parse);
  return rows.map((row) => Object.fromEntries(header!.map((name, i) => [name, row[i] ?? ""])));
}
