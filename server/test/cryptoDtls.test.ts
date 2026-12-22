import type { Socket } from "node:dgram";
import { afterEach, describe, expect, it } from "vitest";
import { buildDtlsClientHello, dtlsHello, dtlsVersionText, inventoryDtls, readFragments, readRecords, verifyChain, DTLS_SUITES } from "../src/crypto/dtls.js";
import { netUdpSession } from "../src/crypto/probe.js";
import { makeCertificate } from "./certs.js";
import { dtlsServer, type DtlsServerSpec } from "./dtlsLab.js";

const DAY = 86_400_000;
const ca = makeCertificate({ commonName: "NerdPoll Lab CA", organization: "Example Lab", isCa: true, key: { type: "rsa", bits: 2048 } });
const leaf = makeCertificate({ commonName: "vpn.example.com", dnsNames: ["vpn.example.com"], issuer: ca, key: { type: "ec", curve: "P-256" } });
const old = makeCertificate({ commonName: "rdgw.example.com", key: { type: "rsa", bits: 2048 }, notAfter: new Date(Date.now() + 10 * DAY) });

const open: Socket[] = [];
afterEach(() => {
  for (const socket of open.splice(0)) socket.close();
});

async function server(spec: DtlsServerSpec): Promise<number> {
  const socket = await dtlsServer(spec);
  open.push(socket);
  return socket.address().port;
}

function scan(port: number, extraCa: string[] = []) {
  let taken = 0;
  return inventoryDtls(() => netUdpSession("127.0.0.1", port), {
    servername: "vpn.example.com",
    timeoutMs: 250,
    extraCa,
    take: async () => {
      taken += 1;
      return true;
    },
  }).then((result) => ({ ...result, taken }));
}

describe("DTLS ClientHello, by hand", () => {
  it("builds a DTLS 1.2 hello: one record, one whole handshake fragment, the cookie field, and the suites with the renegotiation SCSV", () => {
    const cookie = Buffer.from("0123456789abcdef");
    const hello = buildDtlsClientHello({ version: "DTLSv1.2", suites: [0xc02b, 0x002f], cookie, servername: "vpn.example.com", messageSeq: 1 });
    const records = readRecords(hello)!;
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ type: 22, version: 0xfeff, epoch: 0 });
    const [piece] = readFragments(records[0]!.fragment)!;
    expect(piece).toMatchObject({ type: 1, messageSeq: 1, offset: 0 });
    expect(piece!.data.length).toBe(piece!.length);
    const body = piece!.data;
    expect(body.readUInt16BE(0)).toBe(0xfefd);
    expect(body[34]).toBe(0);
    expect(body.subarray(36, 36 + body[35]!)).toEqual(cookie);
    const at = 36 + cookie.length;
    expect(body.readUInt16BE(at)).toBe(6);
    expect([body.readUInt16BE(at + 2), body.readUInt16BE(at + 4), body.readUInt16BE(at + 6)]).toEqual([0xc02b, 0x002f, 0x00ff]);
    expect(body.includes(Buffer.from("vpn.example.com"))).toBe(true);
  });

  it("builds a DTLS 1.3 hello: 1.2 in the hello, 1.3 in supported_versions, an X25519 key share, and no cookie field", () => {
    const hello = buildDtlsClientHello({ version: "DTLSv1.3", suites: [0x1301], cookie: Buffer.from("abc") });
    const body = readFragments(readRecords(hello)![0]!.fragment)![0]!.data;
    expect(body.readUInt16BE(0)).toBe(0xfefd);
    expect(body[35]).toBe(0);
    expect(body.includes(Buffer.from([0x00, 0x2b, 0x00, 0x03, 0x02, 0xfe, 0xfc]))).toBe(true);
    expect(body.includes(Buffer.from([0x00, 0x33, 0x00, 0x26, 0x00, 0x24, 0x00, 0x1d, 0x00, 0x20]))).toBe(true);
    // Its cookie goes in the cookie extension.
    expect(body.includes(Buffer.from([0x00, 0x2c, 0x00, 0x05, 0x00, 0x03, 0x61, 0x62, 0x63]))).toBe(true);
  });

  it("names every suite it asks about once, with no RC4", () => {
    expect(new Set(DTLS_SUITES.map((suite) => suite.code)).size).toBe(DTLS_SUITES.length);
    expect(DTLS_SUITES.some((suite) => /RC4/.test(suite.standardName))).toBe(false);
    expect(dtlsVersionText("DTLSv1")).toBe("DTLS 1.0");
    expect(dtlsVersionText("DTLSv1.2")).toBe("DTLS 1.2");
  });

  it("verifies a chain to a CA it is given, and says why one does not verify", () => {
    expect(verifyChain([leaf.der, ca.der], [ca.cert])).toEqual({ trusted: true, trustError: "" });
    expect(verifyChain([leaf.der], [ca.cert])).toEqual({ trusted: true, trustError: "" });
    expect(verifyChain([leaf.der, ca.der])).toEqual({ trusted: false, trustError: "Self-signed certificate" });
    expect(verifyChain([old.der])).toEqual({ trusted: false, trustError: "Self-signed certificate" });
    expect(verifyChain([ca.der, leaf.der], [ca.cert]).trusted).toBe(false);
    expect(verifyChain([])).toEqual({ trusted: false, trustError: "No certificate" });
  });
});

describe("a DTLS service, from the lab", () => {
  it("answers the cookie, puts the fragmented chain back together, and lists versions, suites, and the group", async () => {
    const port = await server({
      versions: ["DTLSv1.3", "DTLSv1.2"],
      suites: [0xc02b, 0xc02c, 0xc0ae],
      tls13Suites: [0x1302, 0x1301],
      chain: [leaf.der, ca.der],
      group: 0x001d,
      cookie: true,
      fragment: 300,
    });
    const result = await scan(port, [ca.cert]);
    expect(result.status).toBe("answered");
    const found = result.found!;
    expect(found.tls).toBe(true);
    expect(found.versions).toEqual(["DTLSv1.3", "DTLSv1.2"]);
    expect(found.suites.map((suite) => `${suite.version} ${suite.name}`)).toEqual([
      "DTLSv1.3 TLS_AES_256_GCM_SHA384",
      "DTLSv1.3 TLS_AES_128_GCM_SHA256",
      "DTLSv1.2 ECDHE-ECDSA-AES128-GCM-SHA256",
      "DTLSv1.2 ECDHE-ECDSA-AES256-GCM-SHA384",
      "DTLSv1.2 ECDHE-ECDSA-AES128-CCM8",
    ]);
    expect(found.groups.map((group) => group.name)).toEqual(["X25519"]);
    expect(found.negotiated).toEqual({ version: "DTLSv1.3", suite: "TLS_AES_256_GCM_SHA384", group: "X25519" });
    expect(found.chain).toEqual([leaf.der, ca.der]);
    expect(found).toMatchObject({ trusted: true, trustError: "", incomplete: false, alpn: [], starttls: null });
    expect(result.note).toBe("DTLS 1.3, DTLS 1.2");
    expect(result.taken).toBe(result.messages);
    expect(found.handshakes).toBe(result.messages);
  });

  it("finds an old Remote Desktop gateway's DTLS 1.0, its CBC and 3DES suites, and its self-signed certificate", async () => {
    const port = await server({ versions: ["DTLSv1.2", "DTLSv1"], suites: [0xc014, 0x000a], chain: [old.der], group: 0x0017 });
    const found = (await scan(port)).found!;
    expect(found.versions).toEqual(["DTLSv1.2", "DTLSv1"]);
    expect(found.suites.map((suite) => `${suite.version} ${suite.standardName}`)).toEqual([
      "DTLSv1.2 TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA",
      "DTLSv1.2 TLS_RSA_WITH_3DES_EDE_CBC_SHA",
      "DTLSv1 TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA",
    ]);
    expect(found.groups.map((group) => group.name)).toEqual(["P-256"]);
    expect(found).toMatchObject({ trusted: false, trustError: "Self-signed certificate", chain: [old.der] });
  });

  it("reads a CoAP device with a pre-shared key: no certificate to read", async () => {
    const port = await server({ versions: ["DTLSv1.2"], suites: [0xc0a8], chain: [] });
    const found = (await scan(port)).found!;
    expect(found.suites.map((suite) => suite.name)).toEqual(["PSK-AES128-CCM8"]);
    expect(found).toMatchObject({ chain: [], trusted: false, trustError: "" });
  });

  it("records a server that refuses every suite as DTLS, and a port that never answers as silent", async () => {
    const refusing = await server({ versions: ["DTLSv1.2"], suites: [0xffff], chain: [] });
    const refused = await scan(refusing);
    expect(refused.status).toBe("answered");
    expect(refused.found).toMatchObject({ tls: false, note: "DTLS, but it refused every handshake: handshake failure" });
    const quiet = await server({ versions: [], suites: [], chain: [] });
    const socket = open.at(-1)!;
    socket.removeAllListeners("message");
    const silent = await scan(quiet);
    expect(silent).toMatchObject({ found: null, status: "silent", note: "No answer: open or filtered, UDP cannot tell" });
    // DTLS 1.2 sent again once after silence, then DTLS 1.3 likewise.
    expect(silent.messages).toBe(4);
  });

  it("calls an answer that is not DTLS other, and stops the moment the scan is cancelled", async () => {
    const { createSocket } = await import("node:dgram");
    const echo = createSocket("udp4");
    echo.on("message", (message, from) => echo.send(Buffer.from("not dtls at all"), from.port, from.address));
    await new Promise<void>((resolve) => echo.bind(0, "127.0.0.1", resolve));
    open.push(echo);
    expect(await scan(echo.address().port)).toMatchObject({ found: null, status: "other", note: "Answered, but not DTLS" });
    const port = await server({ versions: ["DTLSv1.2"], suites: [0xc02b], chain: [leaf.der] });
    const session = await netUdpSession("127.0.0.1", port);
    const outcome = await dtlsHello(session, { version: "DTLSv1.2", suites: [0xc02b], timeoutMs: 250, attempts: 1, take: async () => false });
    session.close();
    expect(outcome).toMatchObject({ ok: false, detail: "Cancelled", sent: 0 });
  });
});
