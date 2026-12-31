import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { alertName, buildClientHello, LEGACY_SUITES, readCertificates, readServerHello, SSL3_CBC_SUITES } from "../src/crypto/hello.js";
import { inventoryTls } from "../src/crypto/tls.js";
import { parseClientHello, startCryptoLab, type CryptoLab } from "./cryptoLab.js";

// The hand-built ClientHello and the ServerHello reader (#91), on synthetic bytes, and the lab's legacy-only server.

const RANDOM = Buffer.alloc(32, 7);

function record(type: number, version: number, body: Buffer): Buffer {
  const head = Buffer.alloc(5);
  head[0] = type;
  head.writeUInt16BE(version, 1);
  head.writeUInt16BE(body.length, 3);
  return Buffer.concat([head, body]);
}

/** A ServerHello handshake message: version, random, session id, suite, no compression. */
function serverHello(version: number, suite: number, sessionId = Buffer.alloc(0)): Buffer {
  const body = Buffer.concat([Buffer.from([version >> 8, version & 0xff]), Buffer.alloc(32, 1), Buffer.from([sessionId.length]), sessionId, Buffer.from([suite >> 8, suite & 0xff, 0])]);
  return Buffer.concat([Buffer.from([2, 0, body.length >> 8, body.length & 0xff]), body]);
}

describe("buildClientHello", () => {
  it("offers SSL 3.0 in an SSL 3.0 record, with no extensions", () => {
    const hello = parseClientHello(buildClientHello({ version: "SSLv3", suites: [0x0005, 0x000a], servername: "ups1.example.com", random: RANDOM }))!;
    expect(hello).toEqual({ recordVersion: 0x0300, version: 0x0300, suites: [0x0005, 0x000a, 0x00ff], servername: "", extensions: [] });
  });

  it("offers TLS 1.2 in a TLS 1.0 record, with the server name and TLS 1.2's signature algorithms", () => {
    const hello = parseClientHello(buildClientHello({ version: "TLSv1.2", suites: LEGACY_SUITES.map((suite) => suite.code), servername: "core1.example.com." }))!;
    expect(hello.recordVersion).toBe(0x0301);
    expect(hello.version).toBe(0x0303);
    expect(hello.servername).toBe("core1.example.com");
    expect(hello.suites).toEqual([...LEGACY_SUITES.map((suite) => suite.code), 0x00ff]);
    expect(hello.extensions).toEqual([0x0000, 0x000a, 0x000b, 0x000d, 0xff01]);
  });

  it("sends no server name for an address, and no signature algorithms before TLS 1.2", () => {
    const hello = parseClientHello(buildClientHello({ version: "TLSv1", suites: [0x0005], servername: "192.0.2.250" }))!;
    expect(hello.version).toBe(0x0301);
    expect(hello.extensions).toEqual([0x000a, 0x000b, 0xff01]);
    expect(parseClientHello(buildClientHello({ version: "TLSv1.1", suites: [0x0005], servername: "bad name!" }))!.extensions).not.toContain(0x0000);
  });

  it("lists only suites that are past their time, each with the rule it breaks", () => {
    expect(new Set(LEGACY_SUITES.map((suite) => suite.kind))).toEqual(new Set(["RC4", "3DES", "DES", "EXPORT", "NULL"]));
    expect(SSL3_CBC_SUITES.every((suite) => suite.kind === "CBC")).toBe(true);
    const codes = [...LEGACY_SUITES, ...SSL3_CBC_SUITES].map((suite) => suite.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(() => buildClientHello({ version: "TLSv1", suites: [5], random: Buffer.alloc(31) })).toThrow();
  });
});

describe("readServerHello", () => {
  it("reads the version and suite the server chose", () => {
    expect(readServerHello(record(0x16, 0x0300, serverHello(0x0300, 0x0005)), "SSLv3")).toEqual({ kind: "hello", version: "SSLv3", suite: 0x0005 });
    expect(readServerHello(record(0x16, 0x0301, serverHello(0x0302, 0x000a, Buffer.alloc(32, 9))), "TLSv1.2")).toEqual({ kind: "hello", version: "TLSv1.1", suite: 0x000a });
  });

  it("waits for a reply that arrives in pieces, or across records", () => {
    const whole = record(0x16, 0x0301, serverHello(0x0301, 0x0005));
    for (let cut = 0; cut < whole.length; cut += 1) expect(readServerHello(whole.subarray(0, cut), "TLSv1.2")).toBeNull();
    const message = serverHello(0x0303, 0xc011);
    const split = Buffer.concat([record(0x16, 0x0303, message.subarray(0, 10)), record(0x16, 0x0303, message.subarray(10))]);
    expect(readServerHello(split.subarray(0, 15), "TLSv1.2")).toBeNull();
    expect(readServerHello(split, "TLSv1.2")).toEqual({ kind: "hello", version: "TLSv1.2", suite: 0xc011 });
  });

  it("reads an alert", () => {
    expect(readServerHello(record(0x15, 0x0301, Buffer.from([2, 40])), "TLSv1.2")).toEqual({ kind: "alert", level: 2, description: 40, detail: "handshake_failure" });
    expect(readServerHello(record(0x15, 0x0300, Buffer.from([2, 70])), "SSLv3")).toMatchObject({ kind: "alert", detail: "protocol_version" });
    expect(alertName(200)).toBe("alert 200");
  });

  it("refuses what is not a ServerHello, without reading past it", () => {
    const cases: [Buffer, string][] = [
      [Buffer.from("HTTP/1.1 400 Bad Request\r\n\r\n"), "Not TLS"],
      [Buffer.from([0x80, 0x2e, 0x04, 0x00, 0x01]), "It answered in SSL 2.0"],
      [record(0x16, 0x0301, Buffer.from([11, 0, 0, 0])), "Its first message is not a ServerHello"],
      [record(0x16, 0x0301, serverHello(0x0304, 5)), "A ServerHello with an unknown version"],
      [record(0x16, 0x0301, Buffer.from([2, 0, 0, 4, 3, 1, 0, 0])), "A ServerHello too short to read"],
      [record(0x16, 0x0301, Buffer.concat([Buffer.from([2, 0, 0, 71, 3, 1]), Buffer.alloc(32), Buffer.from([33]), Buffer.alloc(36)])), "A ServerHello too short to read"],
      [record(0x16, 0x0301, Buffer.from([2, 0xff, 0, 0])), "A ServerHello of an impossible length"],
      [Buffer.from([0x16, 3, 1, 0xff, 0xff]), "A record of an impossible length"],
      [record(0x15, 0x0301, Buffer.from([2])), "An alert too short to read"],
      [Buffer.concat([record(0x16, 0x0301, Buffer.from([2, 0])), record(0x15, 0x0301, Buffer.from([2, 40]))]), "An alert inside its ServerHello"],
    ];
    for (const [bytes, detail] of cases) expect(readServerHello(bytes, "TLSv1.2"), detail).toEqual({ kind: "notTls", detail });
    expect(readServerHello(record(0x16, 0x0301, serverHello(0x0301, 5)), "SSLv3")).toEqual({ kind: "notTls", detail: "A ServerHello with a version newer than was offered" });
  });
});

describe("readCertificates", () => {
  const message = (type: number, body: Buffer) => Buffer.concat([Buffer.from([type, body.length >> 16, (body.length >> 8) & 0xff, body.length & 0xff]), body]);
  const sized = (body: Buffer) => Buffer.concat([Buffer.from([body.length >> 16, (body.length >> 8) & 0xff, body.length & 0xff]), body]);
  const hello = message(2, Buffer.alloc(38, 1));
  const certificate = message(11, sized(Buffer.concat([sized(Buffer.from("leaf")), sized(Buffer.from("issuer"))])));

  it("reads the chain across records, waits for the rest of it, and gives up on what is not one", () => {
    const whole = Buffer.concat([record(0x16, 0x0301, hello), record(0x16, 0x0301, certificate.subarray(0, 9)), record(0x16, 0x0301, certificate.subarray(9))]);
    expect(readCertificates(whole)?.map(String)).toEqual(["leaf", "issuer"]);
    expect(readCertificates(record(0x16, 0x0301, Buffer.concat([hello, certificate])))?.map(String)).toEqual(["leaf", "issuer"]);
    for (const cut of [3, 20, 60, whole.length - 1]) expect(readCertificates(whole.subarray(0, cut)), String(cut)).toBeNull();
    // An anonymous suite sends no certificate; an alert ends it; a length no server sends is not waited for.
    expect(readCertificates(record(0x16, 0x0301, Buffer.concat([hello, message(12, Buffer.alloc(4))])))).toEqual([]);
    expect(readCertificates(Buffer.concat([record(0x16, 0x0301, hello), record(0x15, 0x0301, Buffer.from([2, 40]))]))).toEqual([]);
    expect(readCertificates(record(0x16, 0x0301, Buffer.concat([hello, Buffer.from([11, 0xff, 0xff, 0xff])])))).toEqual([]);
    // A certificate whose length runs past the message is left out.
    expect(readCertificates(record(0x16, 0x0301, Buffer.concat([hello, message(11, sized(Buffer.from([0, 0xff, 0xff, 1])))])))).toEqual([]);
  });
});

describe("legacy TLS on the lab", () => {
  let lab: CryptoLab;
  beforeAll(async () => {
    lab = await startCryptoLab();
  });
  afterAll(async () => {
    await lab.close();
  });
  const take = async () => true;

  it("finds a server that takes only SSL 3.0 and TLS 1.0 with RC4 and 3DES, which OpenSSL cannot offer", async () => {
    const found = await inventoryTls(lab.probe, "192.0.2.250", 992, { servername: "ups1.example.com", timeoutMs: 2000, take });
    expect(found).toMatchObject({
      tls: true,
      negotiated: null,
      chain: [],
      versions: ["TLSv1", "SSLv3"],
      note: "A modern client is refused: it takes only TLS 1.0 and SSL 3.0, with 3DES and RC4",
      incomplete: false,
    });
    expect(found.suites).toEqual([
      { version: "TLSv1", name: "DES-CBC3-SHA", standardName: "TLS_RSA_WITH_3DES_EDE_CBC_SHA" },
      { version: "TLSv1", name: "RC4-SHA", standardName: "TLS_RSA_WITH_RC4_128_SHA" },
      { version: "SSLv3", name: "DES-CBC3-SHA", standardName: "TLS_RSA_WITH_3DES_EDE_CBC_SHA" },
      { version: "SSLv3", name: "RC4-SHA", standardName: "TLS_RSA_WITH_RC4_128_SHA" },
    ]);
  });

  it("reads the certificate such a server sends right after its ServerHello (#328)", async () => {
    const asked: (boolean | undefined)[] = [];
    const counting = { ...lab.probe, hello: async (...args: Parameters<typeof lab.probe.hello>) => (asked.push(args[2].certificate), lab.probe.hello(...args)) };
    const found = await inventoryTls(counting, "198.51.100.185", 443, { timeoutMs: 2000, take });
    expect(found).toMatchObject({ tls: true, negotiated: null, versions: ["TLSv1", "SSLv3"], chain: [lab.certs.gateway.der], trusted: false, trustError: "Self-signed certificate", incomplete: false });
    // One answer gives it: the handshakes after that do not wait for it.
    expect(asked[0]).toBe(true);
    expect(asked.slice(1).every((certificate) => !certificate)).toBe(true);
    // A CA NerdPoll trusts verifies here too.
    expect(await inventoryTls({ ...lab.probe, extraCa: [lab.certs.gateway.cert] }, "198.51.100.185", 443, { timeoutMs: 2000, take })).toMatchObject({ trusted: true, trustError: "" });
  });

  it("finds nothing more on a modern server, at the cost of two connections", async () => {
    const found = await inventoryTls(lab.probe, "192.0.2.254", 443, { servername: "fw1.example.com", timeoutMs: 2000, take });
    expect(found.versions).toEqual(["TLSv1.3"]);
    expect(found.suites.every((suite) => suite.version === "TLSv1.3")).toBe(true);
    const hellos: string[] = [];
    const counting = { ...lab.probe, hello: async (...args: Parameters<typeof lab.probe.hello>) => (hellos.push(args[2].version), lab.probe.hello(...args)) };
    await inventoryTls(counting, "192.0.2.254", 443, { servername: "fw1.example.com", timeoutMs: 2000, take });
    expect(hellos).toEqual(["SSLv3", "TLSv1.2"]);
  });

  it("asks over STARTTLS too, and stops when the scan's limit says so", async () => {
    const sent: string[] = [];
    const counting = { ...lab.probe, hello: async (...args: Parameters<typeof lab.probe.hello>) => (sent.push(`${args[2].version} ${args[2].starttls}`), lab.probe.hello(...args)) };
    const found = await inventoryTls(counting, "192.0.2.22", 25, { servername: "access2.example.com", starttls: "smtp", timeoutMs: 2000, take });
    expect(found.starttls?.status).toBe("upgraded");
    expect(sent).toEqual(["SSLv3 smtp", "TLSv1.2 smtp"]);
    expect(found.versions).not.toContain("SSLv3");
    let left = 1;
    const limited = await inventoryTls(lab.probe, "192.0.2.250", 992, { timeoutMs: 2000, take: async () => left-- > 0 });
    expect(limited).toMatchObject({ tls: true, versions: [], incomplete: true });
  });
});
