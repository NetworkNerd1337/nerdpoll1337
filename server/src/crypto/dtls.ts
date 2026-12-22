import { generateKeyPairSync, randomBytes, X509Certificate } from "node:crypto";
import { rootCertificates } from "node:tls";
import type { UdpSession } from "./probe.js";
import { alertName } from "./hello.js";
import { versionText, type TlsGroupFound, type TlsInventory, type TlsSuiteFound } from "./tls.js";

/**
 * DTLS by hand (#93). Node has no DTLS, so NerdPoll builds the ClientHello
 * itself, as it does for legacy TLS (hello.ts), and sends it over node:dgram.
 * It answers a HelloVerifyRequest with the cookie, as every DTLS client
 * must, then reads the server's first flight: the ServerHello, and in DTLS
 * 1.0 and 1.2 the certificate chain and the key exchange group. It never
 * sends a key exchange of its own, so no session is made.
 *
 * RFC 6347 (DTLS 1.2, and 1.0 as its earlier version), RFC 9147 (DTLS 1.3),
 * RFC 8996 (DTLS 1.0 deprecated).
 */

export type DtlsVersion = "DTLSv1.3" | "DTLSv1.2" | "DTLSv1";

/** DTLS counts down: 1.0 is 0xfeff, 1.2 is 0xfefd, 1.3 is 0xfefc. */
export const DTLS_WIRE: Record<DtlsVersion, number> = { "DTLSv1.3": 0xfefc, "DTLSv1.2": 0xfefd, DTLSv1: 0xfeff };
const VERSION_OF = new Map(Object.entries(DTLS_WIRE).map(([name, wire]) => [wire, name as DtlsVersion]));

export type DtlsSuite = { code: number; name: string; standardName: string; tls13?: boolean };

/**
 * The suites NerdPoll asks about, by IANA code, with OpenSSL's and IANA's names:
 * what DTLS servers use (AES-GCM, ChaCha20, the CCM suites of CoAP), with
 * PSK suites (CoAP devices without certificates) and the old ones a finding
 * names. RC4 is left out: DTLS never allowed it.
 */
export const DTLS_SUITES: readonly DtlsSuite[] = [
  { code: 0x1302, name: "TLS_AES_256_GCM_SHA384", standardName: "TLS_AES_256_GCM_SHA384", tls13: true },
  { code: 0x1301, name: "TLS_AES_128_GCM_SHA256", standardName: "TLS_AES_128_GCM_SHA256", tls13: true },
  { code: 0x1303, name: "TLS_CHACHA20_POLY1305_SHA256", standardName: "TLS_CHACHA20_POLY1305_SHA256", tls13: true },
  { code: 0x1304, name: "TLS_AES_128_CCM_SHA256", standardName: "TLS_AES_128_CCM_SHA256", tls13: true },
  { code: 0x1305, name: "TLS_AES_128_CCM_8_SHA256", standardName: "TLS_AES_128_CCM_8_SHA256", tls13: true },
  { code: 0xc02c, name: "ECDHE-ECDSA-AES256-GCM-SHA384", standardName: "TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384" },
  { code: 0xc02b, name: "ECDHE-ECDSA-AES128-GCM-SHA256", standardName: "TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256" },
  { code: 0xc030, name: "ECDHE-RSA-AES256-GCM-SHA384", standardName: "TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384" },
  { code: 0xc02f, name: "ECDHE-RSA-AES128-GCM-SHA256", standardName: "TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256" },
  { code: 0xcca9, name: "ECDHE-ECDSA-CHACHA20-POLY1305", standardName: "TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256" },
  { code: 0xcca8, name: "ECDHE-RSA-CHACHA20-POLY1305", standardName: "TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256" },
  { code: 0xc0ac, name: "ECDHE-ECDSA-AES128-CCM", standardName: "TLS_ECDHE_ECDSA_WITH_AES_128_CCM" },
  { code: 0xc0ae, name: "ECDHE-ECDSA-AES128-CCM8", standardName: "TLS_ECDHE_ECDSA_WITH_AES_128_CCM_8" },
  { code: 0x009f, name: "DHE-RSA-AES256-GCM-SHA384", standardName: "TLS_DHE_RSA_WITH_AES_256_GCM_SHA384" },
  { code: 0x009e, name: "DHE-RSA-AES128-GCM-SHA256", standardName: "TLS_DHE_RSA_WITH_AES_128_GCM_SHA256" },
  { code: 0xc024, name: "ECDHE-ECDSA-AES256-SHA384", standardName: "TLS_ECDHE_ECDSA_WITH_AES_256_CBC_SHA384" },
  { code: 0xc023, name: "ECDHE-ECDSA-AES128-SHA256", standardName: "TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA256" },
  { code: 0xc028, name: "ECDHE-RSA-AES256-SHA384", standardName: "TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA384" },
  { code: 0xc027, name: "ECDHE-RSA-AES128-SHA256", standardName: "TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA256" },
  { code: 0xc00a, name: "ECDHE-ECDSA-AES256-SHA", standardName: "TLS_ECDHE_ECDSA_WITH_AES_256_CBC_SHA" },
  { code: 0xc009, name: "ECDHE-ECDSA-AES128-SHA", standardName: "TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA" },
  { code: 0xc014, name: "ECDHE-RSA-AES256-SHA", standardName: "TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA" },
  { code: 0xc013, name: "ECDHE-RSA-AES128-SHA", standardName: "TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA" },
  { code: 0x009d, name: "AES256-GCM-SHA384", standardName: "TLS_RSA_WITH_AES_256_GCM_SHA384" },
  { code: 0x009c, name: "AES128-GCM-SHA256", standardName: "TLS_RSA_WITH_AES_128_GCM_SHA256" },
  { code: 0x003d, name: "AES256-SHA256", standardName: "TLS_RSA_WITH_AES_256_CBC_SHA256" },
  { code: 0x003c, name: "AES128-SHA256", standardName: "TLS_RSA_WITH_AES_128_CBC_SHA256" },
  { code: 0x0035, name: "AES256-SHA", standardName: "TLS_RSA_WITH_AES_256_CBC_SHA" },
  { code: 0x002f, name: "AES128-SHA", standardName: "TLS_RSA_WITH_AES_128_CBC_SHA" },
  { code: 0x00a8, name: "PSK-AES128-GCM-SHA256", standardName: "TLS_PSK_WITH_AES_128_GCM_SHA256" },
  { code: 0xc0a8, name: "PSK-AES128-CCM8", standardName: "TLS_PSK_WITH_AES_128_CCM_8" },
  { code: 0x00ae, name: "PSK-AES128-CBC-SHA256", standardName: "TLS_PSK_WITH_AES_128_CBC_SHA256" },
  { code: 0xc012, name: "ECDHE-RSA-DES-CBC3-SHA", standardName: "TLS_ECDHE_RSA_WITH_3DES_EDE_CBC_SHA" },
  { code: 0x000a, name: "DES-CBC3-SHA", standardName: "TLS_RSA_WITH_3DES_EDE_CBC_SHA" },
  { code: 0x0009, name: "DES-CBC-SHA", standardName: "TLS_RSA_WITH_DES_CBC_SHA" },
  { code: 0x003b, name: "NULL-SHA256", standardName: "TLS_RSA_WITH_NULL_SHA256" },
  { code: 0x0002, name: "NULL-SHA", standardName: "TLS_RSA_WITH_NULL_SHA" },
];

const SUITE_BY_CODE = new Map(DTLS_SUITES.map((suite) => [suite.code, suite]));

export function dtlsSuite(code: number): DtlsSuite | undefined {
  return SUITE_BY_CODE.get(code);
}

/** Named groups, by code, as the TLS inventory names them. */
const GROUPS: Record<number, string> = { 0x0017: "P-256", 0x0018: "P-384", 0x0019: "P-521", 0x001d: "X25519", 0x001e: "X448", 0x11ec: "X25519MLKEM768" };

export function dtlsGroupName(code: number): string {
  return GROUPS[code] ?? `group 0x${code.toString(16).padStart(4, "0")}`;
}

function u16(value: number): Buffer {
  const out = Buffer.alloc(2);
  out.writeUInt16BE(value);
  return out;
}

function u24(value: number): Buffer {
  return Buffer.from([(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]);
}

function u48(value: number): Buffer {
  const out = Buffer.alloc(6);
  out.writeUIntBE(value, 0, 6);
  return out;
}

function extension(type: number, body: Buffer): Buffer {
  return Buffer.concat([u16(type), u16(body.length), body]);
}

function list16(values: number[]): Buffer {
  return Buffer.concat([u16(values.length * 2), ...values.map(u16)]);
}

/** One DTLS record (RFC 6347 section 4.1). */
export function dtlsRecord(type: number, version: number, sequence: number, fragment: Buffer): Buffer {
  return Buffer.concat([Buffer.from([type]), u16(version), u16(0), u48(sequence), u16(fragment.length), fragment]);
}

/** A whole handshake message in one fragment (RFC 6347 section 4.2.2). */
export function dtlsHandshake(type: number, messageSeq: number, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from([type]), u24(body.length), u16(messageSeq), u24(0), u24(body.length), body]);
}

const x25519Share = (() => {
  let share: Buffer | null = null;
  return () => (share ??= Buffer.from(generateKeyPairSync("x25519").publicKey.export({ format: "jwk" }).x!, "base64url"));
})();

/**
 * A DTLS ClientHello. DTLS 1.0 and 1.2 carry their version in the hello and a
 * cookie field; DTLS 1.3 says 1.2 there and names itself in supported_versions,
 * with an X25519 key share, and takes its cookie as an extension.
 */
export function buildDtlsClientHello(options: { version: DtlsVersion; suites: number[]; cookie?: Buffer; servername?: string; messageSeq?: number; random?: Buffer }): Buffer {
  const random = options.random ?? randomBytes(32);
  const tls13 = options.version === "DTLSv1.3";
  const parts: Buffer[] = [];
  const name = options.servername?.replace(/\.$/, "");
  if (name && /^[a-z0-9.-]+$/i.test(name) && /[a-z]/i.test(name) && name.length <= 253) {
    const host = Buffer.from(name, "ascii");
    const entry = Buffer.concat([Buffer.from([0]), u16(host.length), host]);
    parts.push(extension(0x0000, Buffer.concat([u16(entry.length), entry])));
  }
  parts.push(extension(0x000a, list16([0x001d, 0x0017, 0x0018])));
  parts.push(extension(0x000b, Buffer.from([1, 0])));
  if (options.version !== "DTLSv1") {
    // ECDSA, RSA-PSS, and RSA with SHA-256 and SHA-384, Ed25519, and SHA-1 for an old server.
    parts.push(extension(0x000d, list16([0x0403, 0x0804, 0x0401, 0x0503, 0x0805, 0x0501, 0x0807, 0x0201, 0x0203])));
  }
  parts.push(extension(0x0017, Buffer.alloc(0)));
  if (tls13) {
    parts.push(extension(0x002b, Buffer.from([2, 0xfe, 0xfc])));
    const share = x25519Share();
    const entry = Buffer.concat([u16(0x001d), u16(share.length), share]);
    parts.push(extension(0x0033, Buffer.concat([u16(entry.length), entry])));
    if (options.cookie) parts.push(extension(0x002c, Buffer.concat([u16(options.cookie.length), options.cookie])));
  } else {
    parts.push(extension(0xff01, Buffer.from([0])));
  }
  const extensions = Buffer.concat(parts);
  const cookie = !tls13 && options.cookie ? options.cookie : Buffer.alloc(0);
  const body = Buffer.concat([
    u16(tls13 ? DTLS_WIRE["DTLSv1.2"] : DTLS_WIRE[options.version]),
    random,
    Buffer.from([0]),
    Buffer.from([cookie.length]),
    cookie,
    list16(tls13 ? options.suites : [...options.suites, 0x00ff]),
    Buffer.from([1, 0]),
    u16(extensions.length),
    extensions,
  ]);
  const seq = options.messageSeq ?? 0;
  return dtlsRecord(22, DTLS_WIRE.DTLSv1, seq, dtlsHandshake(1, seq, body));
}

/** The records of a datagram; null when it is not DTLS. */
export function readRecords(datagram: Buffer): { type: number; version: number; epoch: number; fragment: Buffer }[] | null {
  const out: { type: number; version: number; epoch: number; fragment: Buffer }[] = [];
  let at = 0;
  while (at < datagram.length) {
    if (datagram.length < at + 13) return null;
    const type = datagram[at]!;
    const version = datagram.readUInt16BE(at + 1);
    const length = datagram.readUInt16BE(at + 11);
    if (type < 20 || type > 25 || datagram[at + 1] !== 0xfe || at + 13 + length > datagram.length) return null;
    out.push({ type, version, epoch: datagram.readUInt16BE(at + 3), fragment: datagram.subarray(at + 13, at + 13 + length) });
    at += 13 + length;
  }
  return out;
}

/** The handshake fragments in a record. */
export function readFragments(fragment: Buffer): { type: number; length: number; messageSeq: number; offset: number; data: Buffer }[] | null {
  const out: { type: number; length: number; messageSeq: number; offset: number; data: Buffer }[] = [];
  let at = 0;
  while (at < fragment.length) {
    if (fragment.length < at + 12) return null;
    const length = (fragment[at + 1]! << 16) | (fragment[at + 2]! << 8) | fragment[at + 3]!;
    const offset = (fragment[at + 6]! << 16) | (fragment[at + 7]! << 8) | fragment[at + 8]!;
    const size = (fragment[at + 9]! << 16) | (fragment[at + 10]! << 8) | fragment[at + 11]!;
    if (at + 12 + size > fragment.length || offset + size > length || length > 1 << 20) return null;
    out.push({ type: fragment[at]!, length, messageSeq: fragment.readUInt16BE(at + 4), offset, data: fragment.subarray(at + 12, at + 12 + size) });
    at += 12 + size;
  }
  return out;
}

/** Handshake messages put back together from their fragments, in any order. */
class Reassembly {
  readonly #messages = new Map<number, { type: number; body: Buffer; filled: Uint8Array; left: number }>();

  add(piece: { type: number; length: number; messageSeq: number; offset: number; data: Buffer }): void {
    let message = this.#messages.get(piece.messageSeq);
    if (!message) {
      message = { type: piece.type, body: Buffer.alloc(piece.length), filled: new Uint8Array(piece.length), left: piece.length };
      this.#messages.set(piece.messageSeq, message);
    }
    if (message.type !== piece.type || message.body.length !== piece.length) return;
    for (let index = 0; index < piece.data.length; index += 1) {
      const at = piece.offset + index;
      if (!message.filled[at]) {
        message.filled[at] = 1;
        message.left -= 1;
        message.body[at] = piece.data[index]!;
      }
    }
  }

  /** The complete message of this type, if it has arrived whole. */
  complete(type: number): Buffer | null {
    for (const message of this.#messages.values()) if (message.type === type && message.left === 0) return message.body;
    return null;
  }
}

/** The random of a HelloRetryRequest (RFC 8446 section 4.1.3), which DTLS 1.3 shares. */
const RETRY_RANDOM = Buffer.from("cf21ad74e59a6111be1d8c021e65b891c2a211167abb8c5e079e09e2c8a8339c", "hex");

type ServerHelloRead = { version: DtlsVersion; suite: number; group: number | null; retry: boolean; cookie: Buffer | null };

function readServerHelloBody(body: Buffer): ServerHelloRead | null {
  if (body.length < 38) return null;
  const legacy = body.readUInt16BE(0);
  const random = body.subarray(2, 34);
  const sessionLength = body[34]!;
  let at = 35 + sessionLength;
  if (body.length < at + 3) return null;
  const suite = body.readUInt16BE(at);
  at += 3;
  let version = VERSION_OF.get(legacy) ?? null;
  let group: number | null = null;
  let cookie: Buffer | null = null;
  if (body.length >= at + 2) {
    const end = Math.min(body.length, at + 2 + body.readUInt16BE(at));
    at += 2;
    while (at + 4 <= end) {
      const type = body.readUInt16BE(at);
      const size = body.readUInt16BE(at + 2);
      const data = body.subarray(at + 4, at + 4 + size);
      if (type === 0x002b && data.length >= 2) version = VERSION_OF.get(data.readUInt16BE(0)) ?? version;
      if (type === 0x0033 && data.length >= 2) group = data.readUInt16BE(0);
      if (type === 0x002c && data.length >= 2) cookie = data.subarray(2, 2 + data.readUInt16BE(0));
      at += 4 + size;
    }
  }
  if (!version) return null;
  return { version, suite, group, retry: random.equals(RETRY_RANDOM), cookie };
}

/** The certificates of a Certificate message (DTLS 1.0 and 1.2): a 3-byte length, then each certificate with its own. */
function certificatesOf(body: Buffer): Buffer[] {
  const out: Buffer[] = [];
  if (body.length < 3) return out;
  const total = Math.min(body.length - 3, (body[0]! << 16) | (body[1]! << 8) | body[2]!);
  let at = 3;
  while (at + 3 <= 3 + total && out.length < 10) {
    const size = (body[at]! << 16) | (body[at + 1]! << 8) | body[at + 2]!;
    if (at + 3 + size > 3 + total) break;
    out.push(Buffer.from(body.subarray(at + 3, at + 3 + size)));
    at += 3 + size;
  }
  return out;
}

export type DtlsHelloOutcome =
  | { ok: true; version: DtlsVersion; suite: number; group: number | null; chain: Buffer[]; chainComplete: boolean }
  | { ok: false; reason: "alert" | "notDtls" | "timeout" | "refused"; detail: string };

/**
 * One handshake as far as the server's first flight, on its own conversation:
 * the ClientHello, the cookie again if the server asks, and what comes back.
 * Each attempt that sends takes one datagram from the pacer.
 */
export async function dtlsHello(
  session: UdpSession,
  options: { version: DtlsVersion; suites: number[]; servername?: string; timeoutMs: number; attempts: number; take: () => Promise<boolean> },
): Promise<DtlsHelloOutcome & { sent: number }> {
  let sent = 0;
  let cookie: Buffer | undefined;
  let messageSeq = 0;
  const random = randomBytes(32);
  const reassembly = new Reassembly();
  let hello: ServerHelloRead | null = null;
  let group: number | null = null;
  // attempts: how many times to send again after silence. A cookie's retry is not one of them.
  let silences = 0;
  while (sent < options.attempts + 3) {
    if (!(await options.take())) return { ok: false, reason: "timeout", detail: "Cancelled", sent };
    await session.send(buildDtlsClientHello({ version: options.version, suites: options.suites, servername: options.servername, cookie, messageSeq, random }));
    sent += 1;
    const deadline = Date.now() + options.timeoutMs;
    let retry = false;
    while (Date.now() < deadline) {
      const datagram = await session.receive(deadline - Date.now());
      if (datagram === "refused") return { ok: false, reason: "refused", detail: "Closed: the host said the port is unreachable", sent };
      if (datagram === null) break;
      const records = readRecords(datagram);
      if (!records) {
        if (hello) continue;
        return { ok: false, reason: "notDtls", detail: "Not DTLS", sent };
      }
      for (const record of records) {
        if (record.type === 21 && record.fragment.length >= 2 && record.epoch === 0) {
          if (hello) continue;
          return { ok: false, reason: "alert", detail: `Alert: ${alertName(record.fragment[1]!).replace(/_/g, " ")}`, sent };
        }
        if (record.type !== 22 || record.epoch !== 0) continue;
        for (const piece of readFragments(record.fragment) ?? []) {
          if (piece.type === 3 && !hello && !cookie && piece.offset === 0 && piece.data.length >= 3) {
            // HelloVerifyRequest: send the hello again with its cookie.
            const size = piece.data[2]!;
            cookie = Buffer.from(piece.data.subarray(3, 3 + size));
            retry = true;
          } else reassembly.add(piece);
        }
        if (!hello) {
          const body = reassembly.complete(2);
          if (body) {
            hello = readServerHelloBody(body);
            if (!hello) return { ok: false, reason: "notDtls", detail: "A ServerHello that cannot be read", sent };
            if (hello.version === "DTLSv1.3") {
              return { ok: true, version: hello.version, suite: hello.suite, group: hello.group, chain: [], chainComplete: true, sent };
            }
          }
        }
        const keyExchange = reassembly.complete(12);
        // ECDHE: curve type 3 (named curve), then the group.
        if (keyExchange && keyExchange.length >= 3 && keyExchange[0] === 3) group = keyExchange.readUInt16BE(1);
      }
      if (retry) break;
      if (hello) {
        const certificate = reassembly.complete(11);
        const done = reassembly.complete(14);
        if (done || (certificate && (group !== null || !/ECDHE/.test(dtlsSuite(hello.suite)?.name ?? "")))) {
          return { ok: true, version: hello.version, suite: hello.suite, group, chain: certificate ? certificatesOf(certificate) : [], chainComplete: true, sent };
        }
      }
    }
    if (hello) {
      const certificate = reassembly.complete(11);
      return { ok: true, version: hello.version, suite: hello.suite, group, chain: certificate ? certificatesOf(certificate) : [], chainComplete: false, sent };
    }
    if (retry) {
      messageSeq = 1;
      continue;
    }
    silences += 1;
    if (silences > options.attempts) break;
  }
  return { ok: false, reason: "timeout", detail: "No answer", sent };
}

/** Whether each certificate is signed by the next, and the last by a CA Node trusts (or extraCa, the lab's). */
export function verifyChain(chain: Buffer[], extraCa: string[] = []): { trusted: boolean; trustError: string } {
  if (chain.length === 0) return { trusted: false, trustError: "No certificate" };
  try {
    const certs = chain.map((der) => new X509Certificate(der));
    const now = Date.now();
    for (const [index, cert] of certs.entries()) {
      if (Date.parse(cert.validTo) < now) return { trusted: false, trustError: "Certificate has expired" };
      const issuer = certs[index + 1];
      if (issuer && !(cert.checkIssued(issuer) && cert.verify(issuer.publicKey))) return { trusted: false, trustError: "The chain is out of order" };
    }
    const last = certs.at(-1)!;
    for (const pem of [...rootCertificates, ...extraCa]) {
      const root = new X509Certificate(pem);
      if (last.fingerprint256 === root.fingerprint256 || (last.checkIssued(root) && last.verify(root.publicKey))) return { trusted: true, trustError: "" };
    }
    return last.checkIssued(last) ? { trusted: false, trustError: "Self-signed certificate" } : { trusted: false, trustError: "Unable to get local issuer certificate" };
  } catch {
    return { trusted: false, trustError: "A certificate that cannot be read" };
  }
}

export type DtlsInventory = { found: TlsInventory | null; status: "answered" | "silent" | "refused" | "other"; note: string; messages: number };

const MAX_SUITE_ROUNDS = 16;

/**
 * What a DTLS service takes on one UDP port: DTLS 1.2 with every suite, then
 * each suite it takes by leaving out the ones found; DTLS 1.0; and DTLS 1.3.
 * Each handshake is a conversation of its own. A port that never answers is
 * silent, never closed.
 */
export async function inventoryDtls(
  open: () => Promise<UdpSession>,
  options: { servername?: string; timeoutMs: number; take: () => Promise<boolean>; extraCa?: string[] },
): Promise<DtlsInventory> {
  let messages = 0;
  let incomplete = false;
  const hello = async (version: DtlsVersion, suites: number[], attempts: number) => {
    const session = await open();
    try {
      const outcome = await dtlsHello(session, { version, suites, servername: options.servername, timeoutMs: options.timeoutMs, attempts, take: options.take });
      messages += outcome.sent;
      return outcome;
    } finally {
      session.close();
    }
  };
  const older = DTLS_SUITES.filter((suite) => !suite.tls13).map((suite) => suite.code);
  const newer = DTLS_SUITES.filter((suite) => suite.tls13).map((suite) => suite.code);
  const suites: TlsSuiteFound[] = [];
  const versions = new Set<DtlsVersion>();
  const groups = new Map<string, TlsGroupFound>();
  const addSuite = (version: DtlsVersion, code: number) => {
    const suite = dtlsSuite(code);
    const name = suite?.name ?? `0x${code.toString(16).padStart(4, "0")}`;
    if (!suites.some((found) => found.version === version && found.name === name)) suites.push({ version, name, standardName: suite?.standardName ?? name });
  };
  const addGroup = (code: number | null) => {
    if (code === null) return;
    const name = dtlsGroupName(code);
    groups.set(name, { name, postQuantum: /MLKEM/.test(name), bits: null });
  };

  const first = await hello("DTLSv1.2", older, 1);
  if (!first.ok && (first.reason === "timeout" || first.reason === "refused" || first.reason === "notDtls")) {
    if (first.reason === "refused") return { found: null, status: "refused", note: first.detail, messages };
    if (first.reason === "notDtls") return { found: null, status: "other", note: "Answered, but not DTLS", messages };
  }
  let chain: Buffer[] = [];
  let negotiated: TlsInventory["negotiated"] = null;
  if (first.ok) {
    versions.add(first.version);
    addSuite(first.version, first.suite);
    addGroup(first.group);
    chain = first.chain;
    if (!first.chainComplete) incomplete = true;
    negotiated = { version: first.version, suite: dtlsSuite(first.suite)?.name ?? "", group: first.group === null ? "" : dtlsGroupName(first.group) };
    // Each suite it takes at that version: offer what is left, until it refuses or stops answering.
    let left = older.filter((code) => code !== first.suite);
    for (let round = 0; round < MAX_SUITE_ROUNDS && left.length > 0; round += 1) {
      const next = await hello(first.version, left, 0);
      if (!next.ok) {
        if (next.reason === "timeout" && next.detail !== "Cancelled") incomplete = true;
        break;
      }
      if (next.version !== first.version) break;
      addSuite(next.version, next.suite);
      addGroup(next.group);
      left = left.filter((code) => code !== next.suite);
    }
  }
  // DTLS 1.0, if the server's best is newer: does it still take the old one?
  if (!(first.ok && first.version === "DTLSv1") && (first.ok || first.reason === "alert")) {
    const old = await hello("DTLSv1", older, 0);
    if (old.ok && old.version === "DTLSv1") {
      versions.add("DTLSv1");
      addSuite("DTLSv1", old.suite);
    }
  }
  const modern = await hello("DTLSv1.3", newer, first.ok || (!first.ok && first.reason === "alert") ? 0 : 1);
  if (modern.ok && modern.version === "DTLSv1.3") {
    versions.add("DTLSv1.3");
    addSuite("DTLSv1.3", modern.suite);
    addGroup(modern.group);
    negotiated = { version: "DTLSv1.3", suite: dtlsSuite(modern.suite)?.name ?? "", group: modern.group === null ? "" : dtlsGroupName(modern.group) };
    let left = newer.filter((code) => code !== modern.suite);
    for (let round = 0; round < newer.length && left.length > 0; round += 1) {
      const next = await hello("DTLSv1.3", left, 0);
      if (!next.ok || next.version !== "DTLSv1.3") break;
      addSuite("DTLSv1.3", next.suite);
      left = left.filter((code) => code !== next.suite);
    }
  }
  if (versions.size === 0) {
    if (!first.ok && first.reason === "alert") {
      return { found: emptyInventory(`DTLS, but it refused every handshake: ${first.detail.replace(/^Alert: /, "")}`, messages), status: "answered", note: "DTLS, every handshake refused", messages };
    }
    return { found: null, status: "silent", note: "No answer: open or filtered, UDP cannot tell", messages };
  }
  const order: DtlsVersion[] = ["DTLSv1.3", "DTLSv1.2", "DTLSv1"];
  const listed = order.filter((version) => versions.has(version));
  const trust = verifyChain(chain, options.extraCa);
  const found: TlsInventory = {
    tls: true,
    note: "",
    versions: listed,
    suites: suites.sort((a, b) => order.indexOf(a.version as DtlsVersion) - order.indexOf(b.version as DtlsVersion)),
    groups: [...groups.values()],
    alpn: [],
    negotiated,
    chain,
    trusted: trust.trusted,
    trustError: chain.length > 0 ? trust.trustError : "",
    handshakes: messages,
    incomplete,
    starttls: null,
  };
  return { found, status: "answered", note: listed.map(dtlsVersionText).join(", "), messages };
}

function emptyInventory(note: string, handshakes: number): TlsInventory {
  return { tls: false, note, versions: [], suites: [], groups: [], alpn: [], negotiated: null, chain: [], trusted: false, trustError: "", handshakes, incomplete: false, starttls: null };
}

/** "DTLS 1.2" for "DTLSv1.2"; "DTLS 1.0" for "DTLSv1". */
export function dtlsVersionText(version: string): string {
  return versionText(version);
}
