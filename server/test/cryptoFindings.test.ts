// Crypto findings and post-quantum readiness (#91): the rules on synthetic
// endpoints and certificates, and every finding of a crypto scan of the lab
// (cryptoLab.ts), whose weak endpoints are weak on purpose.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { certificateFindings, endpointFindings, FINDING_RULES, SEVERITIES } from "../src/crypto/findings.js";
import type { PublicCertificate, PublicCryptoEndpoint } from "../src/crypto/store.js";
import { startCryptoLab, type CryptoLab } from "./cryptoLab.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";

const COMMUNITY = "placeholder-community";
const DAY = 86_400_000;
const NOW = Date.parse("2026-06-01T00:00:00Z");

let lab: CryptoLab | undefined;
let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
  await lab?.close();
  lab = undefined;
});

function cert(overrides: Partial<PublicCertificate> = {}): PublicCertificate {
  return {
    id: 1,
    fingerprint: "AA:BB",
    subject: "CN=host.example.com",
    commonName: "host.example.com",
    sans: ["DNS:host.example.com"],
    issuer: "CN=Example CA",
    issuerCommonName: "Example CA",
    serial: "01",
    notBefore: "2026-01-01T00:00:00.000Z",
    notAfter: "2027-01-01T00:00:00.000Z",
    keyType: "EC",
    keyBits: 256,
    keyCurve: "P-256",
    signatureAlgorithm: "ecdsa-with-SHA256",
    selfSigned: false,
    isCa: false,
    endpointCount: 1,
    firstSeenAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function endpoint(overrides: Partial<PublicCryptoEndpoint> = {}): PublicCryptoEndpoint {
  return {
    id: 1,
    networkId: 1,
    networkName: "HQ",
    address: "192.0.2.10",
    port: 443,
    transport: "tcp",
    service: "HTTPS",
    servername: "host.example.com",
    device: null,
    heldBy: [],
    tls: true,
    note: "",
    tlsVersions: ["TLSv1.3", "TLSv1.2"],
    suites: [
      { version: "TLSv1.3", name: "TLS_AES_256_GCM_SHA384", standardName: "TLS_AES_256_GCM_SHA384" },
      { version: "TLSv1.2", name: "ECDHE-ECDSA-AES128-GCM-SHA256", standardName: "TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256" },
    ],
    groups: [{ name: "X25519MLKEM768", postQuantum: true, bits: null }],
    alpn: [],
    negotiated: { version: "TLSv1.3", suite: "TLS_AES_256_GCM_SHA384", group: "X25519MLKEM768" },
    trusted: true,
    trustError: "",
    nameMatches: true,
    handshakes: 20,
    incomplete: false,
    certificate: cert(),
    ssh: false,
    sshBanner: "",
    sshSoftware: "",
    sshAlgorithms: null,
    sshLegacy: [],
    sshPostQuantum: false,
    hostKeys: [],
    hostKeyNotes: [],
    pinnedHostKey: null,
    starttls: null,
    ike: null,
    quic: null,
    lastScanId: 1,
    firstSeenAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const rules = (found: { rule: string }[]) => found.map((item) => item.rule).sort();

describe("finding rules", () => {
  it("finds nothing on a modern endpoint or certificate", () => {
    expect(endpointFindings(endpoint())).toEqual([]);
    expect(certificateFindings(cert(), NOW, 30)).toEqual([]);
  });

  it("names each legacy suite by its rule, whether OpenSSL or a hand-built ClientHello found it", () => {
    const old = endpoint({
      tlsVersions: ["TLSv1.2", "TLSv1", "SSLv3"],
      suites: [
        { version: "TLSv1.2", name: "NULL-SHA256", standardName: "TLS_RSA_WITH_NULL_SHA256" },
        { version: "TLSv1", name: "EXP-RC4-MD5", standardName: "TLS_RSA_EXPORT_WITH_RC4_40_MD5" },
        { version: "TLSv1", name: "DES-CBC-SHA", standardName: "TLS_RSA_WITH_DES_CBC_SHA" },
        { version: "TLSv1", name: "RC4-MD5", standardName: "TLS_RSA_WITH_RC4_128_MD5" },
        { version: "SSLv3", name: "DES-CBC3-SHA", standardName: "TLS_RSA_WITH_3DES_EDE_CBC_SHA" },
        { version: "TLSv1.2", name: "AES128-SHA", standardName: "TLS_RSA_WITH_AES_128_CBC_SHA" },
      ],
    });
    const found = endpointFindings(old);
    expect(rules(found)).toEqual(["tls-3des", "tls-des", "tls-export", "tls-legacy-version", "tls-null", "tls-rc4", "tls-ssl3"]);
    expect(found.find((item) => item.rule === "tls-legacy-version")?.detail).toBe("TLS 1.0");
    expect(found.find((item) => item.rule === "tls-rc4")?.detail).toBe("TLS_RSA_WITH_RC4_128_MD5");
  });

  it("finds CBC-only suites only without TLS 1.3 and without AEAD", () => {
    const cbc = [
      { version: "TLSv1.2", name: "AES128-SHA", standardName: "TLS_RSA_WITH_AES_128_CBC_SHA" },
      { version: "TLSv1.2", name: "AES256-SHA256", standardName: "TLS_RSA_WITH_AES_256_CBC_SHA256" },
    ];
    expect(endpointFindings(endpoint({ tlsVersions: ["TLSv1.2"], suites: cbc }))).toEqual([{ rule: "tls-cbc-only", detail: "2 CBC suites, no AES-GCM or ChaCha20-Poly1305" }]);
    expect(endpointFindings(endpoint({ tlsVersions: ["TLSv1.3", "TLSv1.2"], suites: cbc }))).toEqual([]);
    expect(endpointFindings(endpoint({ tlsVersions: ["TLSv1.2"], suites: [...cbc, { version: "TLSv1.2", name: "x", standardName: "TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256" }] }))).toEqual([]);
  });

  it("checks the chain and the name only where a certificate was read, and the name only where NerdPoll sent one", () => {
    expect(endpointFindings(endpoint({ trusted: false, trustError: "DEPTH_ZERO_SELF_SIGNED_CERT" }))).toEqual([{ rule: "tls-untrusted", detail: "DEPTH_ZERO_SELF_SIGNED_CERT" }]);
    expect(endpointFindings(endpoint({ nameMatches: false, servername: "other.example.com" }))).toEqual([
      { rule: "tls-name-mismatch", detail: "Reached as other.example.com; it names host.example.com" },
    ]);
    expect(endpointFindings(endpoint({ nameMatches: false, servername: "" }))).toEqual([]);
    expect(endpointFindings(endpoint({ negotiated: null, certificate: null, trusted: false, nameMatches: false }))).toEqual([]);
    // A legacy server's certificate counts too, though no handshake finished (#328).
    expect(endpointFindings(endpoint({ negotiated: null, trusted: false, trustError: "Self-signed certificate" }))).toEqual([{ rule: "tls-untrusted", detail: "Self-signed certificate" }]);
  });

  it("finds plain text where a service offers no STARTTLS, and Remote Desktop without TLS", () => {
    const base = { tls: false, tlsVersions: [], suites: [], negotiated: null, certificate: null };
    expect(endpointFindings(endpoint({ ...base, starttls: { protocol: "smtp", label: "SMTP", status: "notOffered", detail: "Its EHLO reply lists no STARTTLS", sent: [] } }))).toEqual([
      { rule: "plain-text-only", detail: "SMTP: Its EHLO reply lists no STARTTLS" },
    ]);
    expect(rules(endpointFindings(endpoint({ ...base, starttls: { protocol: "rdp", label: "RDP", status: "notOffered", detail: "It chose standard RDP security", sent: [] } })))).toEqual([
      "rdp-standard-security",
    ]);
    expect(endpointFindings(endpoint({ starttls: { protocol: "imap", label: "IMAP", status: "upgraded", detail: "", sent: [] } }))).toEqual([]);
  });

  it("reads SSH: SHA-1 key exchange, DSA, ssh-rsa, weak ciphers and MACs, small RSA keys, and Terrapin", () => {
    const ssh = (algorithms: { kex: string[]; hostKey?: string[]; ciphers?: string[]; macs?: string[] }, hostKeys: PublicCryptoEndpoint["hostKeys"] = []) =>
      endpointFindings(
        endpoint({
          tls: false,
          ssh: true,
          port: 22,
          tlsVersions: [],
          suites: [],
          negotiated: null,
          certificate: null,
          hostKeys,
          sshAlgorithms: { hostKey: ["ssh-ed25519"], ciphers: ["aes256-gcm@openssh.com"], macs: ["hmac-sha2-256-etm@openssh.com"], compression: ["none"], ...algorithms },
        }),
      );
    expect(ssh({ kex: ["mlkem768x25519-sha256", "kex-strict-s-v00@openssh.com"] })).toEqual([]);
    expect(rules(ssh({ kex: ["diffie-hellman-group1-sha1", "kex-strict-s-v00@openssh.com"], hostKey: ["ssh-dss", "ssh-rsa"], ciphers: ["3des-cbc", "arcfour"], macs: ["hmac-md5"] }))).toEqual([
      "ssh-dss",
      "ssh-kex-sha1",
      "ssh-rsa-sha1",
      "ssh-weak-cipher",
      "ssh-weak-mac",
    ]);
    // Terrapin: ChaCha20-Poly1305, or CBC with an encrypt-then-MAC, and no strict key exchange.
    expect(ssh({ kex: ["curve25519-sha256"], ciphers: ["chacha20-poly1305@openssh.com"] })).toEqual([
      { rule: "ssh-terrapin", detail: "chacha20-poly1305@openssh.com, no kex-strict-s-v00@openssh.com" },
    ]);
    expect(rules(ssh({ kex: ["curve25519-sha256"], ciphers: ["aes128-cbc"], macs: ["hmac-sha2-256-etm@openssh.com"] }))).toEqual(["ssh-terrapin", "ssh-weak-cipher"]);
    expect(ssh({ kex: ["curve25519-sha256", "kex-strict-s-v00@openssh.com"], ciphers: ["chacha20-poly1305@openssh.com"] })).toEqual([]);
    const key = { id: 1, fingerprint: "SHA256:x", curve: "", algorithm: "ssh-rsa", pinned: false, firstSeenAt: "", lastSeenAt: "" };
    expect(ssh({ kex: ["curve25519-sha256", "kex-strict-s-v00@openssh.com"] }, [{ ...key, type: "ssh-rsa", bits: 1024 }, { ...key, type: "ssh-rsa", bits: 3072 }])).toEqual([
      { rule: "ssh-rsa-small", detail: "RSA 1024, SHA256:x" },
    ]);
  });

  it("finds expired and expiring certificates, small RSA keys, and SHA-1 or MD5 signatures, but not a root's own signature", () => {
    expect(certificateFindings(cert({ notAfter: "2026-05-31T00:00:00.000Z" }), NOW, 30)).toEqual([{ rule: "certificate-expired", detail: "Expired 2026-05-31" }]);
    expect(certificateFindings(cert({ notAfter: new Date(NOW + 10 * DAY).toISOString() }), NOW, 30)).toEqual([{ rule: "certificate-expiring", detail: "Expires 2026-06-11, in 10 days" }]);
    expect(certificateFindings(cert({ notAfter: new Date(NOW + 10 * DAY).toISOString() }), NOW, 7)).toEqual([]);
    expect(certificateFindings(cert({ notAfter: new Date(NOW + DAY).toISOString() }), NOW, 30)[0]?.detail).toBe("Expires 2026-06-02, in 1 day");
    expect(rules(certificateFindings(cert({ keyType: "RSA-PSS", keyBits: 1024, signatureAlgorithm: "md5WithRSAEncryption" }), NOW, 30))).toEqual(["certificate-rsa-small", "certificate-weak-signature"]);
    expect(certificateFindings(cert({ keyType: "RSA", keyBits: 2048, signatureAlgorithm: "sha1WithRSAEncryption", selfSigned: true, isCa: true }), NOW, 30)).toEqual([]);
    expect(rules(certificateFindings(cert({ signatureAlgorithm: "sha1WithRSAEncryption", selfSigned: true }), NOW, 30))).toEqual(["certificate-weak-signature"]);
  });

  it("lists every rule once, most severe first, each with a source; docs/crypto.md lists the same rules", () => {
    expect(new Set(FINDING_RULES.map((rule) => rule.id)).size).toBe(FINDING_RULES.length);
    const order = FINDING_RULES.map((rule) => SEVERITIES.indexOf(rule.severity));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    for (const rule of FINDING_RULES) for (const field of [rule.title, rule.why, rule.fix, rule.source]) expect(field.length).toBeGreaterThan(3);
    const doc = readFileSync(join(import.meta.dirname, "../../docs/crypto.md"), "utf8");
    const section = doc.slice(doc.indexOf("### Finding rules"), doc.indexOf("\n## ", doc.indexOf("### Finding rules")));
    const rows = section.split("\n").filter((line) => /^\| `[a-z0-9-]+` \|/.test(line));
    expect(rows.map((row) => /^\| `([a-z0-9-]+)`/.exec(row)?.[1])).toEqual(FINDING_RULES.map((rule) => rule.id));
    for (const rule of FINDING_RULES) {
      const row = rows.find((line) => line.startsWith(`| \`${rule.id}\` |`))!;
      expect(row, rule.id).toContain(`| ${rule.severity[0]!.toUpperCase()}${rule.severity.slice(1)} |`);
      expect(row, rule.id).toContain(rule.title);
      expect(row, rule.id).toContain(rule.source);
    }
  });
});

const AGENTS = {
  "192.0.2.1": syntheticDevice({ community: COMMUNITY, sysName: "core1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.2494", sysDescr: "Cisco IOS Software, IOS-XE Software, Version 17.9.4", interfaces: [{ ifIndex: 1, name: "Vlan10", ip: "192.0.2.1" }] }),
  "192.0.2.254": syntheticDevice({ community: COMMUNITY, sysName: "fw1.example.com", sysObjectId: "1.3.6.1.4.1.12356.101.1.1004", sysDescr: "FortiGate-100F v7.2.8", interfaces: [{ ifIndex: 1, name: "port1", ip: "192.0.2.254" }] }),
};

describe("findings of a crypto scan", () => {
  it("finds exactly what the lab's weak endpoints get wrong and nothing on its strong ones; filters, counts, and the setting", async () => {
    lab = await startCryptoLab();
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory(AGENTS), cryptoProbe: lab.probe });
    const admin = await adminAgent(test);
    const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
    expect((await admin.put("/api/settings").send({ cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 32, cryptoPerHost: 4, cryptoTimeoutMs: 2000 })).status).toBe(200);
    const body = { name: "HQ", targets: "192.0.2.0/27\n192.0.2.250\n192.0.2.254", snmpCredentialIds: [snmp.body.credential.id], snmpTimeoutMs: 250 };
    const networkId = (await admin.post("/api/networks").send(body)).body.network.id as number;
    await admin.post(`/api/networks/${networkId}/scan`).send();
    await test.ctx.discovery.idle();
    // Before any crypto scan, discovery's SNMP v2c is already a finding.
    expect((await admin.get("/api/crypto/findings")).body.items.map((item: { rule: string; label: string }) => `${item.rule} ${item.label}`)).toEqual([
      "snmp-unprotected core1.example.com",
      "snmp-unprotected fw1.example.com",
    ]);
    await admin.put(`/api/networks/${networkId}`).send({ ...body, cryptoAllowed: true });
    await admin.post(`/api/networks/${networkId}/crypto-scan`).send({});
    await test.ctx.cryptoScans.idle();

    const { agent: viewer } = await userAgent(test, admin);
    const found = await viewer.get("/api/crypto/findings?pageSize=500");
    expect(found.status).toBe(200);
    const lines = found.body.items.map((item: { severity: string; rule: string; label: string; detail: string }) => `${item.severity} ${item.rule} ${item.label}: ${item.detail}`);
    expect(lines).toEqual([
      "critical tls-ssl3 192.0.2.250:992 Telnet over TLS: SSL 3.0",
      "critical certificate-expired access1.example.com (certificate): Expired " + lines.find((line: string) => line.startsWith("critical certificate-expired"))!.slice(-10),
      "high ssh-kex-sha1 192.0.2.11:22 SSH: diffie-hellman-group14-sha1, diffie-hellman-group1-sha1",
      "high ssh-rsa-small 192.0.2.11:22 SSH: " + lines.find((line: string) => line.includes("ssh-rsa-small"))!.split(": ")[1],
      "high tls-legacy-version 192.0.2.21:8443 HTTPS (alternate): TLS 1.1, TLS 1.0",
      "high plain-text-only 192.0.2.22:110 POP3 (STARTTLS): POP3: TLS is turned off on this server",
      "high tls-legacy-version 192.0.2.22:389 LDAP (StartTLS): TLS 1.1, TLS 1.0",
      "high plain-text-only 192.0.2.22:587 SMTP submission (STARTTLS): SMTP: Its EHLO reply lists no STARTTLS",
      "high tls-legacy-version 192.0.2.250:443 HTTPS: TLS 1.1, TLS 1.0",
      "high tls-3des 192.0.2.250:992 Telnet over TLS: TLS_RSA_WITH_3DES_EDE_CBC_SHA",
      "high tls-legacy-version 192.0.2.250:992 Telnet over TLS: TLS 1.0",
      "high tls-rc4 192.0.2.250:992 Telnet over TLS: TLS_RSA_WITH_RC4_128_SHA",
      "high certificate-rsa-small access1.example.com (certificate): RSA 1024",
      "high certificate-weak-signature access1.example.com (certificate): sha1WithRSAEncryption",
      "high snmp-unprotected core1.example.com: SNMP v2c: Community string, sent in clear text; no encryption",
      "high snmp-unprotected fw1.example.com: SNMP v2c: Community string, sent in clear text; no encryption",
      "medium ssh-rsa-sha1 192.0.2.11:22 SSH: ssh-rsa",
      "medium ssh-weak-cipher 192.0.2.11:22 SSH: aes128-cbc, 3des-cbc",
      "medium tls-untrusted 192.0.2.11:443 HTTPS: DEPTH_ZERO_SELF_SIGNED_CERT",
      "medium tls-untrusted 192.0.2.21:8443 HTTPS (alternate): CERT_HAS_EXPIRED",
      "medium tls-untrusted 192.0.2.22:3389 Remote Desktop (X.224, then TLS): DEPTH_ZERO_SELF_SIGNED_CERT",
      "medium tls-untrusted 192.0.2.250:443 HTTPS: DEPTH_ZERO_SELF_SIGNED_CERT",
      "medium certificate-expiring fw1.example.com (certificate): " + lines.find((line: string) => line.includes("certificate-expiring"))!.split(": ")[1],
      "low ssh-weak-mac 192.0.2.11:22 SSH: hmac-sha1, hmac-md5",
      "low tls-cbc-only 192.0.2.250:443 HTTPS: 4 CBC suites, no AES-GCM or ChaCha20-Poly1305",
    ]);
    // The strong ones: core1's HTTPS and SSH, fw1's HTTPS, SSL VPN, and SSH, and access2's upgraded mail, chat, and database.
    for (const strong of ["192.0.2.1:", "192.0.2.254:", "192.0.2.22:25 ", "192.0.2.22:143", "192.0.2.22:5222", "192.0.2.22:5432", "192.0.2.22:21 "]) {
      expect(lines.filter((line: string) => line.includes(` ${strong}`)), strong).toEqual([]);
    }
    expect(lines.find((line: string) => line.includes("certificate-expiring"))).toMatch(/Expires \d{4}-\d{2}-\d{2}, in (19|20) days$/);
    expect(found.body).toMatchObject({ total: 25, page: 1, pageSize: 500, counts: { critical: 2, high: 14, medium: 7, low: 2 } });
    expect(found.body.byRule).toMatchObject({ "tls-legacy-version": 4, "tls-untrusted": 4, "plain-text-only": 2, "snmp-unprotected": 2 });
    expect(found.body.rules).toHaveLength(FINDING_RULES.length);
    const item = found.body.items[0];
    expect(item).toMatchObject({ key: expect.stringMatching(/^tls-ssl3:endpoint:\d+:tcp:992:192\.0\.2\.250$/), title: "SSL 3.0 offered", networkId, networkName: "HQ", target: { kind: "endpoint", address: "192.0.2.250", port: 992 } });

    const list = async (query: string) => (await admin.get(`/api/crypto/findings?${query}`)).body.items.map((entry: { rule: string; label: string }) => `${entry.rule} ${entry.label}`);
    expect(await list("severity=critical")).toEqual(["tls-ssl3 192.0.2.250:992 Telnet over TLS", "certificate-expired access1.example.com (certificate)"]);
    expect(await list("rule=tls-rc4")).toEqual(["tls-rc4 192.0.2.250:992 Telnet over TLS"]);
    expect(await list("q=ldap")).toEqual(["tls-legacy-version 192.0.2.22:389 LDAP (StartTLS)"]);
    const core = (await admin.get("/api/devices?search=core1")).body.items[0];
    expect(await list(`deviceId=${core.id}`)).toEqual(["snmp-unprotected core1.example.com"]);
    const filtered = (await admin.get("/api/crypto/findings?severity=low")).body;
    // Counts are of everything in scope, before the severity and rule filters, so the filter's own choices keep their numbers.
    expect(filtered).toMatchObject({ total: 2, counts: { critical: 2, high: 14, medium: 7, low: 2 } });
    const paged = (await admin.get("/api/crypto/findings?pageSize=5&page=2")).body;
    expect(paged.items).toHaveLength(5);
    expect(paged.items[0].key).toBe(found.body.items[5].key);
    expect((await admin.get(`/api/crypto/findings?networkId=${networkId + 1}`)).body).toMatchObject({ total: 0, counts: { critical: 0, high: 0, medium: 0, low: 0 } });
    for (const bad of ["rule=no-such-rule", "severity=info", "unknown=1", "pageSize=501"]) expect((await admin.get(`/api/crypto/findings?${bad}`)).status, bad).toBe(400);

    const summary = (await viewer.get(`/api/crypto/summary?networkId=${networkId}`)).body.summary;
    expect(summary).toMatchObject({
      findings: { critical: 2, high: 14, medium: 7, low: 2 },
      expiringSoon: 1,
      expiringDays: 30,
      readiness: {
        keyExchange: { endpoints: 16, postQuantum: 9 },
        certificateKeys: [
          { type: "RSA", count: 5, postQuantum: false },
          { type: "EC", count: 3, postQuantum: false },
        ],
        hostKeys: [
          { type: "ssh-ed25519", count: 2, postQuantum: false },
          { type: "ecdsa-sha2-nistp384", count: 1, postQuantum: false },
          { type: "ssh-rsa", count: 1, postQuantum: false },
        ],
      },
    });

    // The setting moves the window for findings and the summary alike.
    expect((await admin.put("/api/settings").send({ cryptoExpiryWarningDays: 10 })).body.settings.cryptoExpiryWarningDays).toBe(10);
    expect(await list("rule=certificate-expiring")).toEqual([]);
    expect((await admin.get("/api/crypto/summary")).body.summary).toMatchObject({ expiringSoon: 0, expiringDays: 10 });
    expect((await admin.put("/api/settings").send({ cryptoExpiryWarningDays: 0 })).status).toBe(400);
  });
});
