// The crypto inventory (#88): TLS read with ordinary handshakes from TLS
// servers this test runs on 127.0.0.1 (cryptoLab.ts), standing in for
// synthetic devices at documentation addresses. Certificates and keys are made
// at run time (certs.ts). No connection goes anywhere else.
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import ssh2 from "ssh2";
import { ConnectionPacer, eachLimited, WAKE_MS } from "../src/crypto/limiter.js";
import { CRYPTO_PORTS, portService } from "../src/crypto/ports.js";
import { classifyTlsError, netSshHostKey, redirectCryptoProbe } from "../src/crypto/probe.js";
import { versionLabel } from "../src/crypto/service.js";
import { snmpKnown } from "../src/crypto/known.js";
import { describeHostKey, hostKeyFingerprint, hostKeyReads, inventorySsh, isKexMarker, isPostQuantumKex, legacySshAlgorithms, parseKexinit, readHello, softwareOf } from "../src/crypto/ssh.js";
import { certificateNames, describeCertificate, inventoryTls, isPostQuantumGroup, parseSans } from "../src/crypto/tls.js";
import { ssh2Runner } from "../src/discovery/ssh.js";
import { makeCertificate } from "./certs.js";
import { ed25519HostKey, kexinitPayload, sshPacket, startCryptoLab, type CryptoLab } from "./cryptoLab.js";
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

// --- SSH -------------------------------------------------------------------------

const MODERN = { kex: ["mlkem768x25519-sha256", "curve25519-sha256"], hostKey: ["ssh-ed25519", "rsa-sha2-512"], ciphers: ["aes256-gcm@openssh.com"], macs: ["hmac-sha2-256-etm@openssh.com"] };

/** An SSH string: a length, then the bytes. */
function sshString(value: Buffer | string): Buffer {
  const bytes = typeof value === "string" ? Buffer.from(value, "latin1") : value;
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

describe("SSH parsing", () => {
  it("reads a KEXINIT's lists, joining the two directions without repeats", () => {
    expect(parseKexinit(kexinitPayload(MODERN))).toEqual({ ...MODERN, compression: ["none"] });
    const payload = kexinitPayload({ ...MODERN, compression: ["none", "zlib@openssh.com"] });
    expect(parseKexinit(payload).compression).toEqual(["none", "zlib@openssh.com"]);
    expect(() => parseKexinit(Buffer.from([21]))).toThrow();
    // A list that says it runs past the message.
    const long = kexinitPayload(MODERN);
    long.writeUInt32BE(9000, 17);
    expect(() => parseKexinit(long)).toThrow(/ends early/);
  });

  it("reads the identification line and the KEXINIT, waits for more, and names what is not SSH or is malformed", () => {
    const hello = Buffer.concat([Buffer.from("SSH-2.0-OpenSSH_9.9 Debian-1\r\n"), sshPacket(kexinitPayload(MODERN))]);
    expect(readHello(hello)).toMatchObject({ state: "done", banner: "SSH-2.0-OpenSSH_9.9 Debian-1", algorithms: { kex: MODERN.kex } });
    expect(softwareOf("SSH-2.0-OpenSSH_9.9 Debian-1")).toBe("OpenSSH_9.9 Debian-1");
    // Lines before the identification line, an IGNORE packet before the KEXINIT, and bytes arriving in pieces.
    const chatty = Buffer.concat([Buffer.from("Welcome to fw1\r\nSSH-1.99-Cisco-1.25\r\n"), sshPacket(Buffer.from([2, 0, 0, 0, 0])), sshPacket(kexinitPayload(MODERN))]);
    expect(readHello(chatty)).toMatchObject({ state: "done", banner: "SSH-1.99-Cisco-1.25" });
    for (let cut = 1; cut < hello.length; cut += 37) expect(readHello(hello.subarray(0, cut)).state).toBe("more");

    expect(readHello(Buffer.from("HTTP/1.1 400 Bad Request\r\n\r\n")).state).toBe("notSsh");
    expect(readHello(Buffer.from([0x16, 0x03, 0x01, 0x00, 0x2a, 0x02]))).toEqual({ state: "notSsh" });
    expect(readHello(Buffer.from("SSH-1.5-OldServer\r\n"))).toMatchObject({ state: "malformed", detail: "it speaks only SSH protocol 1" });
    const huge = Buffer.alloc(5);
    huge.writeUInt32BE(1_000_000);
    expect(readHello(Buffer.concat([Buffer.from("SSH-2.0-x\r\n"), huge]))).toMatchObject({ state: "malformed" });
    const broken = kexinitPayload(MODERN);
    broken.writeUInt32BE(9000, 17);
    expect(readHello(Buffer.concat([Buffer.from("SSH-2.0-x\r\n"), sshPacket(broken)]))).toEqual({ state: "malformed", banner: "SSH-2.0-x", detail: "its KEXINIT is malformed: the message ends early" });
  });

  it("describes host keys by type, size, and curve, with OpenSSH's fingerprint", () => {
    const ed = Buffer.concat([sshString("ssh-ed25519"), sshString(Buffer.alloc(32, 1))]);
    expect(describeHostKey(ed)).toEqual({ type: "ssh-ed25519", bits: 256, curve: "", fingerprint: hostKeyFingerprint(ed) });
    expect(hostKeyFingerprint(ed)).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
    const modulus = Buffer.concat([Buffer.from([0x00, 0xc1]), Buffer.alloc(255, 0xff)]);
    expect(describeHostKey(Buffer.concat([sshString("ssh-rsa"), sshString(Buffer.from([1, 0, 1])), sshString(modulus)]))).toMatchObject({ type: "ssh-rsa", bits: 2048 });
    expect(describeHostKey(Buffer.concat([sshString("ecdsa-sha2-nistp384"), sshString("nistp384"), sshString(Buffer.alloc(97, 4))]))).toMatchObject({ bits: 384, curve: "P-384" });
    expect(describeHostKey(Buffer.from([0, 0, 0, 9, 1]))).toBeNull();
  });

  it("reads each host key type once, RSA by its best signature, and flags post-quantum and legacy algorithms", () => {
    expect(hostKeyReads(["rsa-sha2-512", "rsa-sha2-256", "ssh-rsa", "ssh-ed25519", "ecdsa-sha2-nistp256", "ssh-ed25519-cert-v01@openssh.com"])).toEqual([
      { family: "ssh-rsa", algorithms: ["rsa-sha2-512", "rsa-sha2-256", "ssh-rsa"] },
      { family: "ssh-ed25519", algorithms: ["ssh-ed25519"] },
      { family: "ecdsa-sha2-nistp256", algorithms: ["ecdsa-sha2-nistp256"] },
    ]);
    expect(["mlkem768x25519-sha256", "sntrup761x25519-sha512@openssh.com", "curve25519-sha256"].map(isPostQuantumKex)).toEqual([true, true, false]);
    expect(["kex-strict-s-v00@openssh.com", "ext-info-c", "curve25519-sha256"].map(isKexMarker)).toEqual([true, true, false]);
    expect(
      legacySshAlgorithms({
        kex: ["curve25519-sha256", "diffie-hellman-group14-sha1", "diffie-hellman-group1-sha1", "diffie-hellman-group-exchange-sha1", "diffie-hellman-group14-sha256"],
        hostKey: ["ssh-ed25519", "rsa-sha2-512", "ssh-rsa", "ssh-dss"],
        ciphers: ["aes128-ctr", "aes128-cbc", "3des-cbc", "arcfour256", "chacha20-poly1305@openssh.com"],
        macs: ["hmac-sha2-256", "hmac-sha1", "hmac-md5-96", "umac-64@openssh.com", "umac-128@openssh.com", "hmac-sha1-etm@openssh.com"],
        compression: ["none"],
      }),
    ).toEqual([
      "diffie-hellman-group14-sha1",
      "diffie-hellman-group1-sha1",
      "diffie-hellman-group-exchange-sha1",
      "ssh-rsa",
      "ssh-dss",
      "aes128-cbc",
      "3des-cbc",
      "arcfour256",
      "hmac-sha1",
      "hmac-md5-96",
      "umac-64@openssh.com",
      "hmac-sha1-etm@openssh.com",
    ]);
  });

  it("reads real SSH servers' algorithms and host keys without signing in, and says why a key could not be read", async () => {
    lab = await startCryptoLab();
    const read = (address: string) => inventorySsh(lab!.probe, address, 22, { timeoutMs: 3000, take });
    const core = await read("192.0.2.1");
    expect(core).toMatchObject({ ssh: true, banner: "SSH-2.0-OpenSSH_9.6", note: "", hostKeyNotes: [], connections: 3 });
    expect(legacySshAlgorithms(core.algorithms!)).toEqual([]);
    expect(core.hostKeys.map((key) => `${key.type} ${key.bits}${key.curve ? ` ${key.curve}` : ""} via ${key.algorithm}`)).toEqual([
      "ssh-ed25519 256 via ssh-ed25519",
      "ecdsa-sha2-nistp384 384 P-384 via ecdsa-sha2-nistp384",
    ]);
    const dist = await read("192.0.2.11");
    expect(dist.hostKeys).toMatchObject([{ type: "ssh-rsa", bits: 1024, algorithm: "ssh-rsa" }]);
    expect(legacySshAlgorithms(dist.algorithms!)).toEqual(["diffie-hellman-group14-sha1", "diffie-hellman-group1-sha1", "ssh-rsa", "aes128-cbc", "3des-cbc", "hmac-sha1", "hmac-md5"]);
    const fw = await read("192.0.2.254");
    expect(fw).toMatchObject({ banner: "SSH-2.0-OpenSSH_10.0", hostKeys: [], hostKeyNotes: [{ family: "ssh-ed25519", detail: "No key exchange in common with NerdPoll's SSH client" }] });
    expect(fw.algorithms!.kex.filter(isPostQuantumKex)).toHaveLength(3);
    expect(await read("192.0.2.250")).toMatchObject({ ssh: true, banner: "SSH-2.0-dropbear_2012.55", algorithms: null, note: "SSH, but its KEXINIT is malformed: the message ends early." });
    // A TLS port is not SSH: one connection, nothing recorded.
    expect(await inventorySsh(lab.probe, "192.0.2.1", 443, { timeoutMs: 2000, take })).toMatchObject({ ssh: false, connections: 1 });
  });

  it.each([
    ["one with ML-KEM only", "OpenSSH_10.0", ["mlkem768x25519-sha256"]],
    ["one with elliptic curves only", "Cisco-1.25", ["ecdh-sha2-nistp256"]],
    ["one with Diffie-Hellman only", "Cisco-1.25", ["diffie-hellman-group14-sha256"]],
  ])("runs commands over SSH and reads the host key of %s", async (_name, ident, kex) => {
    const seen: string[] = [];
    const server = new ssh2.Server({ hostKeys: [ed25519HostKey()], ident, algorithms: { kex } as unknown as ssh2.ServerConfig["algorithms"] }, (client) => {
      client.on("error", () => undefined);
      client.on("handshake", (used) => seen.push(used.kex));
      client.on("authentication", (request) => (request.method === "password" && request.password === "placeholder-ssh-1" ? request.accept() : request.reject(["password"])));
      client.on("session", (accept) => {
        accept().on("exec", (acceptExec, _reject, info) => {
          const stream = acceptExec();
          stream.write(`ran ${info.command}`);
          stream.exit(0);
          stream.end();
        });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as { port: number };
      const { hostKey, outputs } = await ssh2Runner.run("127.0.0.1", port, { id: 1, name: "Lab", kind: "ssh", username: "nerdpoll", password: "placeholder-ssh-1", privateKey: null, passphrase: null }, ["show version"], "", 5_000);
      expect(outputs).toEqual({ "show version": "ran show version" });
      expect(seen).toEqual(kex);
      const read = await netSshHostKey("127.0.0.1", port, ["ssh-ed25519"], 5_000);
      expect(read.ok && hostKeyFingerprint(read.key)).toBe(hostKey);
    } finally {
      server.close();
    }
  });

  it("rates the SNMP protection discovery uses, without a secret", () => {
    expect(snmpKnown("v2c", null, null, null)).toMatchObject({ subject: "SNMP v2c", tone: "bad" });
    expect(snmpKnown("v3", "noAuthNoPriv", null, null)).toMatchObject({ tone: "bad" });
    expect(snmpKnown("v3", "authNoPriv", "sha256", null)).toMatchObject({ detail: "authNoPriv: SHA-256 authentication, no encryption", tone: "warn" });
    expect(snmpKnown("v3", "authPriv", "sha512", "aes256r")).toEqual({ subject: "SNMPv3", detail: "authPriv: SHA-512 authentication, AES-256 (Reeder) privacy", tone: "ok", advice: "" });
    expect(snmpKnown("v3", "authPriv", "md5", "des")).toMatchObject({ tone: "warn", advice: "MD5 authentication and DES privacy are past their time. Prefer SHA-256 or stronger and AES." });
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

  it("makes lab SSH host keys ssh2 reads every time", () => {
    // ssh2 before 2.0 made about one Ed25519 key in 250 that it could not read; 2,000 without the retry failed almost surely.
    for (let index = 0; index < 2000; index += 1) expect(ssh2.utils.parseKey(ed25519HostKey())).not.toBeInstanceOf(Error);
  });

  it("lists each port once, in order, and docs/crypto.md lists the same ports", () => {
    const ports = CRYPTO_PORTS.map((entry) => entry.port);
    expect(new Set(ports).size).toBe(ports.length);
    expect([...ports].sort((a, b) => a - b)).toEqual(ports);
    expect(ports).toEqual(expect.arrayContaining([22, 443, 636, 993, 8443, 3389, 6443, 8883]));
    const doc = readFileSync(join(import.meta.dirname, "..", "..", "docs", "crypto.md"), "utf8");
    // The default list; the extended list is under its own heading (#92, cryptoPorts.test.ts).
    const section = doc.slice(doc.indexOf("### Default ports"), doc.indexOf("### Extended ports"));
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
    expect(plan.body).toEqual({
      scope: "devices",
      portTier: "default",
      addresses: 2,
      devices: 2,
      ports: CRYPTO_PORTS.length,
      connections: 2 * CRYPTO_PORTS.length,
      udpPorts: 0,
      datagrams: 0,
      perSecond: 500,
      seconds: 1,
      nodes: [],
      error: "",
    });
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
    // Before the first crypto scan the summary is empty, with no last scan: the page shows how to start (#101).
    expect((await admin.get(`/api/crypto/summary?networkId=${networkId}`)).body.summary).toMatchObject({ endpoints: 0, certificates: 0, lastScan: null });
    const started = await admin.post(`/api/networks/${networkId}/crypto-scan`).send({ scope: "devices" });
    expect(started.status).toBe(202);
    expect(started.body.scan).toMatchObject({ networkId, networkName: "HQ", scope: "devices", requestedBy: "admin" });
    const { scan, log } = await finished(admin, started.body.scan.id);
    expect(scan).toMatchObject({ status: "completed", hostsTotal: 2, hostsDone: 2, portsPerHost: CRYPTO_PORTS.length, openPorts: 5, tlsEndpoints: 3, sshEndpoints: 2, certificates: 3 });
    expect(scan.connections as number).toBeGreaterThan(2 * CRYPTO_PORTS.length);
    expect(log).toContain("Crypto scan of 2 addresses on");
    expect(log).toContain("192.0.2.1:443 (core1.example.com) HTTPS: TLS. TLS 1.3, TLS 1.2;");
    expect(log).toContain("certificate core1.example.com, EC P-256");
    expect(log).toMatch(/192\.0\.2\.1:22 \(core1\.example\.com\) SSH: SSH, OpenSSH_9\.6\. \d+ key exchanges, none post-quantum; .*host keys ssh-ed25519 SHA256:/);
    expect(log).toContain("192.0.2.254:22 (fw1.example.com) SSH: SSH, OpenSSH_10.0. 3 key exchanges, post-quantum mlkem768nistp256-sha256, sntrup761x25519-sha512, sntrup761x25519-sha512@openssh.com;");
    expect(log).toContain("ssh-ed25519 not read: no key exchange in common with NerdPoll's SSH client.");
    expect(log).toMatch(/Done: 2 addresses, 5 open ports, 3 speaking TLS, 2 speaking SSH, 0 STARTTLS ports, 3 certificates, \d+ connections\./);
    expect(test!.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'crypto.scan_start'")!.n).toBe(1);

    const endpoints = (await admin.get(`/api/crypto/endpoints?networkId=${networkId}`)).body;
    expect(endpoints.total).toBe(5);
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
    expect(onDevice.items.map((item: { port: number }) => item.port).sort((a: number, b: number) => a - b)).toEqual([22, 443, 10443]);

    const pem = await admin.get(`/api/crypto/certificates/${fw.id}/pem`);
    expect(pem.status).toBe(200);
    expect(pem.headers["content-disposition"]).toBe('attachment; filename="fw1.example.com.pem"');
    expect(new X509Certificate(pem.text).fingerprint256).toBe(lab!.certs.edge.fingerprint256);

    // A certificate's details (#101): the certificate, and each endpoint that sends it, with where in its chain.
    const fwDetail = (await admin.get(`/api/crypto/certificates/${fw.id}`)).body;
    expect(fwDetail.certificate).toMatchObject({ id: fw.id, commonName: "fw1.example.com", fingerprint: fw.fingerprint, endpointCount: 2 });
    expect(fwDetail.endpoints.map((item: { port: number; position: number; networkName: string; device: { name: string } | null; transport: string }) => [item.port, item.position, item.networkName, item.device?.name, item.transport])).toEqual([
      [443, 0, "HQ", "fw1.example.com", "tcp"],
      [10443, 0, "HQ", "fw1.example.com", "tcp"],
    ]);
    const caDetail = (await admin.get(`/api/crypto/certificates/${ca.id}`)).body;
    expect(caDetail.endpoints).toHaveLength(3);
    expect(caDetail.endpoints.every((item: { position: number }) => item.position === 1)).toBe(true);
    const missing = await admin.get("/api/crypto/certificates/999999");
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe("Certificate not found.");

    const list = (await admin.get(`/api/crypto/scans?networkId=${networkId}`)).body;
    expect(list.items.map((item: { id: number }) => item.id)).toEqual([started.body.scan.id]);
  });

  it("scans every target address and filters what it found by version, key, expiry, TLS, and text; the summary counts it", async () => {
    const { admin, networkId, body } = await setup();
    await admin.put(`/api/networks/${networkId}`).send({ ...body, cryptoAllowed: true });
    const started = await admin.post(`/api/networks/${networkId}/crypto-scan`).send({});
    expect(started.body.scan.scope).toBe("all");
    const { scan, log } = await finished(admin, started.body.scan.id);
    expect(log).toContain("192.0.2.250:992 Telnet over TLS: TLS, legacy only. A modern client is refused: it takes only TLS 1.0 and SSL 3.0, with 3DES and RC4; 4 suites.");
    expect(scan).toMatchObject({ status: "completed", hostsTotal: 32, hostsDone: 32, openPorts: 20, tlsEndpoints: 14, sshEndpoints: 4, starttlsEndpoints: 9 });

    const get = async (query: string) => (await admin.get(`/api/crypto/endpoints?${query}`)).body.items.map((item: { address: string; port: number }) => `${item.address}:${item.port}`).sort();
    expect(await get("tlsVersion=TLSv1")).toEqual(["192.0.2.21:8443", "192.0.2.22:389", "192.0.2.250:443", "192.0.2.250:992"]);
    // SSL 3.0 is found only by a hand-built ClientHello (#91).
    expect(await get("tlsVersion=SSLv3")).toEqual(["192.0.2.250:992"]);
    expect(await get("tlsVersion=TLSv1.3")).toEqual(["192.0.2.1:443", "192.0.2.22:143", "192.0.2.22:25", "192.0.2.22:3389", "192.0.2.22:5222", "192.0.2.22:5432", "192.0.2.254:10443", "192.0.2.254:443"]);
    expect(await get("keyType=RSA")).toEqual(["192.0.2.11:443", "192.0.2.21:8443", "192.0.2.22:3389", "192.0.2.250:443"]);
    expect(await get(`expiresBefore=${new Date(Date.now() + 30 * DAY).toISOString()}`)).toEqual(["192.0.2.21:8443", "192.0.2.254:10443", "192.0.2.254:443"]);
    expect(await get(`expiresBefore=${new Date(Date.now() + 30 * DAY).toISOString().slice(0, 10)}`)).toHaveLength(3);
    expect(await get("tls=false")).toEqual(["192.0.2.11:22", "192.0.2.1:22", "192.0.2.22:110", "192.0.2.22:587", "192.0.2.250:22", "192.0.2.254:22"]);
    // What the summary's cards count, each as a filter of its own.
    expect(await get("tlsVersion=legacy")).toEqual(["192.0.2.21:8443", "192.0.2.22:389", "192.0.2.250:443", "192.0.2.250:992"]);
    expect(await get("postQuantum=true")).toEqual(["192.0.2.1:443", "192.0.2.22:143", "192.0.2.22:25", "192.0.2.22:3389", "192.0.2.22:5222", "192.0.2.22:5432", "192.0.2.254:10443", "192.0.2.254:443"]);
    expect(await get("postQuantum=false")).toEqual(["192.0.2.11:443", "192.0.2.21:8443", "192.0.2.22:21", "192.0.2.22:389", "192.0.2.250:443", "192.0.2.250:992"]);
    expect(await get("trusted=false")).toEqual(["192.0.2.11:443", "192.0.2.21:8443", "192.0.2.22:3389", "192.0.2.250:443"]);
    expect(await get("trusted=true")).toEqual(["192.0.2.1:443", "192.0.2.22:143", "192.0.2.22:21", "192.0.2.22:25", "192.0.2.22:389", "192.0.2.22:5222", "192.0.2.22:5432", "192.0.2.254:10443", "192.0.2.254:443"]);
    expect(await get(`expiresAfter=${new Date().toISOString()}&expiresBefore=${new Date(Date.now() + 30 * DAY).toISOString()}`)).toEqual([
      "192.0.2.254:10443",
      "192.0.2.254:443",
    ]);
    expect(await get("port=10443")).toEqual(["192.0.2.254:10443"]);
    expect(await get("address=192.0.2.11")).toEqual(["192.0.2.11:22", "192.0.2.11:443"]);
    expect(await get("q=access1")).toEqual(["192.0.2.21:8443"]);
    expect((await admin.get("/api/crypto/endpoints?tlsVersion=SSLv2")).status).toBe(400);
    expect((await admin.get("/api/crypto/endpoints?unknown=1")).status).toBe(400);

    const certs = async (query: string) => (await admin.get(`/api/crypto/certificates?${query}`)).body.items.map((cert: { commonName: string }) => cert.commonName).sort();
    expect(await certs("selfSigned=true")).toEqual(["NerdPoll Lab CA", "access1.example.com", "access2.example.com", "dist1.example.com", "ups1.example.com"]);
    expect(await certs(`expiresBefore=${new Date().toISOString()}`)).toEqual(["access1.example.com"]);
    expect(await certs(`expiresAfter=${new Date().toISOString()}&expiresBefore=${new Date(Date.now() + 30 * DAY).toISOString()}`)).toEqual(["fw1.example.com"]);
    expect(await certs("keyType=EC")).toEqual(["access2.example.com", "core1.example.com", "fw1.example.com"]);
    expect(await certs("q=vpn.example")).toEqual(["fw1.example.com"]);

    const summary = (await admin.get(`/api/crypto/summary?networkId=${networkId}`)).body.summary;
    expect(summary).toMatchObject({
      endpoints: 20,
      tlsEndpoints: 14,
      certificates: 8,
      expired: 1,
      expiringSoon: 1,
      selfSigned: 5,
      untrusted: 4,
      legacyTls: 4,
      postQuantum: 8,
      tls13: 8,
      sshEndpoints: 4,
      sshPostQuantum: 1,
      sshLegacy: 1,
      hostKeys: 3,
      starttlsEndpoints: 9,
      starttlsUpgraded: 7,
      starttlsMissing: 2,
    });
    expect(summary.lastScan.id).toBe(started.body.scan.id);
    expect((await admin.get("/api/crypto/summary")).body.summary.endpoints).toBe(20);
  });

  it("lists SSH endpoints with their algorithms and host keys, filters them, and matches the key discovery pinned", async () => {
    const { admin, networkId, body } = await setup();
    await admin.put(`/api/networks/${networkId}`).send({ ...body, cryptoAllowed: true });
    const core = (await admin.get("/api/devices?search=core1")).body.items[0];
    const fwDevice = (await admin.get("/api/devices?search=fw1")).body.items[0];
    const { log } = await finished(admin, (await admin.post(`/api/networks/${networkId}/crypto-scan`).send({})).body.scan.id);
    expect(log).toContain("192.0.2.250:22 SSH: SSH, dropbear_2012.55, but its KEXINIT is malformed: the message ends early. Skipped.");
    expect(log).toContain("192.0.2.11:22 SSH: SSH, Cisco-1.25. 3 key exchanges, none post-quantum; 3 ciphers, 2 MACs; legacy diffie-hellman-group14-sha1,");

    const ssh = async (query = "") => (await admin.get(`/api/crypto/ssh?${query}`)).body.items.map((item: { address: string; port: number }) => `${item.address}:${item.port}`).sort();
    expect(await ssh()).toEqual(["192.0.2.11:22", "192.0.2.1:22", "192.0.2.250:22", "192.0.2.254:22"]);
    expect(await ssh("postQuantum=true")).toEqual(["192.0.2.254:22"]);
    // An SSH endpoint whose algorithms could not be read is neither.
    expect(await ssh("postQuantum=false")).toEqual(["192.0.2.11:22", "192.0.2.1:22"]);
    expect(await ssh("legacy=true")).toEqual(["192.0.2.11:22"]);
    expect(await ssh("legacy=false")).toEqual(["192.0.2.1:22", "192.0.2.254:22"]);
    expect(await ssh("algorithm=3des-cbc")).toEqual(["192.0.2.11:22"]);
    expect(await ssh("algorithm=curve25519-sha256")).toEqual(["192.0.2.1:22"]);
    expect(await ssh("hostKeyType=ecdsa-sha2-nistp384")).toEqual(["192.0.2.1:22"]);
    expect(await ssh("q=dropbear")).toEqual(["192.0.2.250:22"]);
    expect(await ssh(`deviceId=${fwDevice.id}`)).toEqual(["192.0.2.254:22"]);
    expect(await ssh("q=OpenSSH_10")).toEqual(["192.0.2.254:22"]);
    expect((await admin.get("/api/crypto/ssh?algorithm=a%20b")).status).toBe(400);
    expect((await admin.get("/api/crypto/ssh?tls=true")).status).toBe(400);
    // The endpoint list takes the same filters, and an SSH port is not TLS.
    expect((await admin.get("/api/crypto/endpoints?ssh=true")).body.total).toBe(4);

    const coreSsh = (await admin.get("/api/crypto/ssh?address=192.0.2.1")).body.items[0];
    expect(coreSsh).toMatchObject({ ssh: true, tls: false, sshBanner: "SSH-2.0-OpenSSH_9.6", sshSoftware: "OpenSSH_9.6", sshLegacy: [], sshPostQuantum: false, hostKeyNotes: [], pinnedHostKey: null, device: { name: "core1.example.com" } });
    expect(coreSsh.sshAlgorithms.kex).toContain("curve25519-sha256");
    expect(coreSsh.hostKeys.map((key: { type: string; bits: number; pinned: boolean }) => `${key.type} ${key.bits} ${key.pinned}`)).toEqual(["ecdsa-sha2-nistp384 384 false", "ssh-ed25519 256 false"]);
    const dist = (await admin.get("/api/crypto/ssh?address=192.0.2.11")).body.items[0];
    expect(dist).toMatchObject({ sshLegacy: ["diffie-hellman-group14-sha1", "diffie-hellman-group1-sha1", "ssh-rsa", "aes128-cbc", "3des-cbc", "hmac-sha1", "hmac-md5"], hostKeys: [{ type: "ssh-rsa", bits: 1024 }] });
    const fw = (await admin.get(`/api/crypto/endpoints/${(await admin.get("/api/crypto/ssh?address=192.0.2.254")).body.items[0].id}`)).body.endpoint;
    expect(fw).toMatchObject({ sshPostQuantum: true, hostKeys: [], hostKeyNotes: [{ family: "ssh-ed25519", detail: "No key exchange in common with NerdPoll's SSH client" }] });
    const ups = (await admin.get("/api/crypto/ssh?address=192.0.2.250")).body.items[0];
    expect(ups).toMatchObject({ sshAlgorithms: null, note: "SSH, but its KEXINIT is malformed: the message ends early." });

    // The key discovery pinned for core1 is one the scan saw; fw1's is not.
    const ed = coreSsh.hostKeys.find((key: { type: string }) => key.type === "ssh-ed25519");
    test!.ctx.db.run("UPDATE devices SET ssh_host_key = ? WHERE id = ?", [ed.fingerprint, core.id]);
    test!.ctx.db.run("UPDATE devices SET ssh_host_key = ? WHERE id = ?", ["SHA256:PlaceholderPinnedKeyThatNoScanSaw0000000000", fwDevice.id]);
    const pinned = (await admin.get("/api/crypto/ssh?address=192.0.2.1")).body.items[0];
    expect(pinned.pinnedHostKey).toEqual({ fingerprint: ed.fingerprint, seen: true });
    expect(pinned.hostKeys.filter((key: { pinned: boolean }) => key.pinned)).toHaveLength(1);
    expect((await admin.get("/api/crypto/ssh?address=192.0.2.254")).body.items[0].pinnedHostKey).toEqual({ fingerprint: "SHA256:PlaceholderPinnedKeyThatNoScanSaw0000000000", seen: false });

    // From discovery: the SNMP each device answered, and each pinned key against what the scan saw.
    const known = (await admin.get(`/api/crypto/known?networkId=${networkId}`)).body;
    expect(known.items.map((item: { kind: string; device: { name: string }; subject: string; tone: string }) => `${item.device.name} ${item.subject} ${item.tone}`)).toEqual([
      "core1.example.com SNMP v2c bad",
      "core1.example.com SSH host key ",
      "fw1.example.com SNMP v2c bad",
      "fw1.example.com SSH host key ",
    ]);
    expect(known.items[1].advice).toContain("the last crypto scan saw the same key");
    // fw1's key exchange is post-quantum only, so the scan read no key to compare.
    expect(known.items[3].advice).toContain("No crypto scan has read this address's host keys yet.");
    test!.ctx.db.run("UPDATE devices SET ssh_host_key = ? WHERE id = ?", ["SHA256:PlaceholderPinnedKeyThatNoScanSaw0000000000", core.id]);
    const changed = (await admin.get(`/api/crypto/known?deviceId=${core.id}&kind=sshHostKey`)).body.items[0];
    expect(changed).toMatchObject({ tone: "warn" });
    expect(changed.advice).toContain("the last crypto scan saw other keys");
    test!.ctx.db.run("UPDATE devices SET ssh_host_key = ? WHERE id = ?", [ed.fingerprint, core.id]);
    expect(JSON.stringify(known)).not.toContain(COMMUNITY);
    expect((await admin.get(`/api/crypto/known?deviceId=${core.id}&kind=sshHostKey`)).body.items).toMatchObject([{ detail: ed.fingerprint }]);
    expect((await admin.get("/api/crypto/known?kind=tls")).status).toBe(400);
    const summary = (await admin.get(`/api/crypto/summary?networkId=${networkId}`)).body.summary;
    expect(summary).toMatchObject({ sshEndpoints: 4, sshPostQuantum: 1, sshLegacy: 1, hostKeys: 3 });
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
    expect(after).toEqual(["192.0.2.1:22", "192.0.2.254:22", "192.0.2.254:443"]);
    // fw1's 443 is the same endpoint, seen again.
    const fw = (await admin.get(`/api/crypto/endpoints?address=192.0.2.254`)).body.items[0];
    expect(fw.id).toBe(before.find((item: { address: string }) => item.address === "192.0.2.254").id);
    expect((await admin.get("/api/crypto/certificates")).body.items.map((cert: { commonName: string }) => cert.commonName).sort()).toEqual(["NerdPoll Lab CA", "fw1.example.com"]);

    expect((await admin.delete(`/api/networks/${networkId}`)).status).toBe(200);
    expect((await admin.get("/api/crypto/endpoints")).body.total).toBe(0);
    expect((await admin.get("/api/crypto/certificates")).body.total).toBe(0);
  });

  it("forgets what was found at an address that left the network, but not at one the scan did not read or could not look up (#192)", async () => {
    const { admin, networkId, body } = await setup();
    // fw1 is a device; core1 stays one too. A server is in the targets by address, and one by name.
    lab!.table["192.0.2.77"] = { 443: lab!.table["192.0.2.254"]![443]! };
    lab!.table["192.0.2.78"] = { 443: lab!.table["192.0.2.254"]![443]! };
    const targets = (extra: string) => admin.put(`/api/networks/${networkId}`).send({ ...body, targets: `192.0.2.1\n192.0.2.254\n${extra}`, cryptoAllowed: true });
    const scan = async (scope: string) => finished(admin, (await admin.post(`/api/networks/${networkId}/crypto-scan`).send({ scope })).body.scan.id);
    const addresses = async () => [...new Set((await admin.get(`/api/crypto/endpoints?networkId=${networkId}&pageSize=200`)).body.items.map((item: { address: string }) => item.address))].sort();
    expect((await targets("192.0.2.77\n192.0.2.78")).status).toBe(200);
    await scan("all");
    expect(await addresses()).toEqual(["192.0.2.1", "192.0.2.254", "192.0.2.77", "192.0.2.78"]);
    // As if 192.0.2.78 had been found by a name that DNS does not find now.
    test!.ctx.db.run("UPDATE crypto_endpoints SET servername = 'App.example.com' WHERE address = '192.0.2.78'");
    expect((await targets("192.0.2.77\napp.example.com")).status).toBe(200);
    // A scan of the devices alone read neither: both are still in the targets.
    await scan("devices");
    expect(await addresses()).toEqual(["192.0.2.1", "192.0.2.254", "192.0.2.77", "192.0.2.78"]);

    expect((await targets("app.example.com")).status).toBe(200);
    const { scan: run, log } = await scan("devices");
    expect(await addresses()).toEqual(["192.0.2.1", "192.0.2.254", "192.0.2.78"]);
    expect(run.changes).toMatchObject({ endpointsGone: 1 });
    expect(log).toContain("192.0.2.77: no longer in this network, so what was found there is removed.");
    // Excluded, it is no longer scanned either.
    await admin.put(`/api/networks/${networkId}`).send({ ...body, targets: "192.0.2.1", exclusions: "192.0.2.254", cryptoAllowed: true });
    await scan("devices");
    expect(await addresses()).toEqual(["192.0.2.1"]);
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

  it("resumes a crypto scan that was running when NerdPoll stopped, and runs one it left queued (#110)", async () => {
    const { admin, networkId, body } = await setup();
    await admin.put(`/api/networks/${networkId}`).send({ ...body, cryptoAllowed: true });
    const store = test!.ctx.crypto;
    const running = store.createScan(networkId, "all", "admin");
    store.startScan(running.id, 32, 60);
    const queued = store.createScan(networkId, "devices", "admin");
    expect(test!.ctx.cryptoScans.resumeInterrupted()).toBe(2);
    await test!.ctx.cryptoScans.idle();
    const first = (await admin.get(`/api/crypto/scans/${running.id}`)).body;
    expect(first.scan).toMatchObject({ status: "completed", resumes: 1, error: "" });
    expect(first.log).toContain("NerdPoll stopped while this crypto scan ran, and started again: the scan resumes.");
    expect(first.log).toContain("The crypto scan had saved no checkpoint yet, so it starts again from the first address.");
    const second = (await admin.get(`/api/crypto/scans/${queued.id}`)).body;
    expect(second.scan).toMatchObject({ status: "completed", resumes: 0 });
    expect(second.log).not.toContain("resumes");
    expect(test!.ctx.cryptoScans.resumeInterrupted()).toBe(0);
  });

  it("lets a viewer read the inventory, never start or cancel a crypto scan, and checks the scan's settings", async () => {
    const { admin, networkId, body } = await setup();
    await admin.put(`/api/networks/${networkId}`).send({ ...body, cryptoAllowed: true });
    const started = await admin.post(`/api/networks/${networkId}/crypto-scan`).send({ scope: "devices" });
    await finished(admin, started.body.scan.id);
    await admin.put("/api/settings").send({ allowUserScans: true });
    const { agent: viewer } = await userAgent(test!, admin);
    expect((await viewer.get("/api/crypto/endpoints")).body.total).toBe(5);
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
