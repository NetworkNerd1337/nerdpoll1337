import { randomBytes } from "node:crypto";

/**
 * Legacy TLS by hand (#91). Node's OpenSSL 3.5 cannot offer SSL 3.0, RC4,
 * 3DES, single DES, export, or NULL suites, so a server that still takes
 * them would look as if it refused them. NerdPoll builds a ClientHello itself
 * for these: an ordinary first message, as any client of that era would send,
 * listing only the suites it asks about. It reads the server's first answer,
 * a ServerHello or an alert, and once the certificate the server sends after
 * it in clear text (#328). Then it closes the connection. No key exchange
 * starts, and nothing more is sent.
 *
 * RFC 6101 (SSL 3.0), RFC 2246 (TLS 1.0), RFC 4346 (TLS 1.1), RFC 5246 (TLS 1.2).
 */

export type LegacyVersion = "SSLv3" | "TLSv1" | "TLSv1.1" | "TLSv1.2";

/** Why a suite is past its time: the rule a finding cites (#91). */
export type LegacySuiteKind = "RC4" | "3DES" | "DES" | "EXPORT" | "NULL" | "CBC";

export type HelloSuite = { code: number; name: string; standardName: string; kind: LegacySuiteKind };

const VERSION_BYTES: Record<LegacyVersion, number> = { SSLv3: 0x0300, TLSv1: 0x0301, "TLSv1.1": 0x0302, "TLSv1.2": 0x0303 };
const VERSIONS_BY_BYTES = new Map(Object.entries(VERSION_BYTES).map(([name, code]) => [code, name as LegacyVersion]));

/**
 * The suites OpenSSL here cannot offer, which the hand-built ClientHello asks
 * about. Names as OpenSSL and IANA give them.
 */
export const LEGACY_SUITES: readonly HelloSuite[] = [
  { code: 0x0005, name: "RC4-SHA", standardName: "TLS_RSA_WITH_RC4_128_SHA", kind: "RC4" },
  { code: 0x0004, name: "RC4-MD5", standardName: "TLS_RSA_WITH_RC4_128_MD5", kind: "RC4" },
  { code: 0xc011, name: "ECDHE-RSA-RC4-SHA", standardName: "TLS_ECDHE_RSA_WITH_RC4_128_SHA", kind: "RC4" },
  { code: 0xc007, name: "ECDHE-ECDSA-RC4-SHA", standardName: "TLS_ECDHE_ECDSA_WITH_RC4_128_SHA", kind: "RC4" },
  { code: 0x000a, name: "DES-CBC3-SHA", standardName: "TLS_RSA_WITH_3DES_EDE_CBC_SHA", kind: "3DES" },
  { code: 0x0016, name: "EDH-RSA-DES-CBC3-SHA", standardName: "TLS_DHE_RSA_WITH_3DES_EDE_CBC_SHA", kind: "3DES" },
  { code: 0xc012, name: "ECDHE-RSA-DES-CBC3-SHA", standardName: "TLS_ECDHE_RSA_WITH_3DES_EDE_CBC_SHA", kind: "3DES" },
  { code: 0xc008, name: "ECDHE-ECDSA-DES-CBC3-SHA", standardName: "TLS_ECDHE_ECDSA_WITH_3DES_EDE_CBC_SHA", kind: "3DES" },
  { code: 0x0009, name: "DES-CBC-SHA", standardName: "TLS_RSA_WITH_DES_CBC_SHA", kind: "DES" },
  { code: 0x0015, name: "EDH-RSA-DES-CBC-SHA", standardName: "TLS_DHE_RSA_WITH_DES_CBC_SHA", kind: "DES" },
  { code: 0x0003, name: "EXP-RC4-MD5", standardName: "TLS_RSA_EXPORT_WITH_RC4_40_MD5", kind: "EXPORT" },
  { code: 0x0006, name: "EXP-RC2-CBC-MD5", standardName: "TLS_RSA_EXPORT_WITH_RC2_CBC_40_MD5", kind: "EXPORT" },
  { code: 0x0008, name: "EXP-DES-CBC-SHA", standardName: "TLS_RSA_EXPORT_WITH_DES40_CBC_SHA", kind: "EXPORT" },
  { code: 0x0014, name: "EXP-EDH-RSA-DES-CBC-SHA", standardName: "TLS_DHE_RSA_EXPORT_WITH_DES40_CBC_SHA", kind: "EXPORT" },
  { code: 0x0001, name: "NULL-MD5", standardName: "TLS_RSA_WITH_NULL_MD5", kind: "NULL" },
  { code: 0x0002, name: "NULL-SHA", standardName: "TLS_RSA_WITH_NULL_SHA", kind: "NULL" },
  { code: 0x003b, name: "NULL-SHA256", standardName: "TLS_RSA_WITH_NULL_SHA256", kind: "NULL" },
  { code: 0xc010, name: "ECDHE-RSA-NULL-SHA", standardName: "TLS_ECDHE_RSA_WITH_NULL_SHA", kind: "NULL" },
  { code: 0xc006, name: "ECDHE-ECDSA-NULL-SHA", standardName: "TLS_ECDHE_ECDSA_WITH_NULL_SHA", kind: "NULL" },
];

/** The CBC suites an SSL 3.0 server most often takes, offered with LEGACY_SUITES when asking about SSL 3.0. */
export const SSL3_CBC_SUITES: readonly HelloSuite[] = [
  { code: 0x002f, name: "AES128-SHA", standardName: "TLS_RSA_WITH_AES_128_CBC_SHA", kind: "CBC" },
  { code: 0x0035, name: "AES256-SHA", standardName: "TLS_RSA_WITH_AES_256_CBC_SHA", kind: "CBC" },
  { code: 0x0033, name: "DHE-RSA-AES128-SHA", standardName: "TLS_DHE_RSA_WITH_AES_128_CBC_SHA", kind: "CBC" },
  { code: 0x0039, name: "DHE-RSA-AES256-SHA", standardName: "TLS_DHE_RSA_WITH_AES_256_CBC_SHA", kind: "CBC" },
  { code: 0xc013, name: "ECDHE-RSA-AES128-SHA", standardName: "TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA", kind: "CBC" },
  { code: 0xc014, name: "ECDHE-RSA-AES256-SHA", standardName: "TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA", kind: "CBC" },
  { code: 0xc009, name: "ECDHE-ECDSA-AES128-SHA", standardName: "TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA", kind: "CBC" },
  { code: 0xc00a, name: "ECDHE-ECDSA-AES256-SHA", standardName: "TLS_ECDHE_ECDSA_WITH_AES_256_CBC_SHA", kind: "CBC" },
];

const SUITES_BY_CODE = new Map([...LEGACY_SUITES, ...SSL3_CBC_SUITES].map((suite) => [suite.code, suite]));

export function helloSuite(code: number): HelloSuite | undefined {
  return SUITES_BY_CODE.get(code);
}

/** TLS_EMPTY_RENEGOTIATION_INFO_SCSV (RFC 5746): an old server expects it, and it says nothing of the suites. */
const RENEGOTIATION_SCSV = 0x00ff;

function u16(value: number): Buffer {
  const out = Buffer.alloc(2);
  out.writeUInt16BE(value);
  return out;
}

function u24(value: number): Buffer {
  return Buffer.from([(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]);
}

function extension(type: number, body: Buffer): Buffer {
  return Buffer.concat([u16(type), u16(body.length), body]);
}

function list16(values: number[]): Buffer {
  return Buffer.concat([u16(values.length * 2), ...values.map(u16)]);
}

/**
 * A ClientHello record offering `version` and `suites`. TLS adds the
 * extensions a client of its time sent: the server name (when it is a DNS
 * name), elliptic curves and point formats (for ECDHE suites), signature
 * algorithms (TLS 1.2), and secure renegotiation. SSL 3.0 sends none.
 */
export function buildClientHello(options: { version: LegacyVersion; suites: number[]; servername?: string; random?: Buffer }): Buffer {
  const version = VERSION_BYTES[options.version];
  const random = options.random ?? randomBytes(32);
  if (random.length !== 32) throw new Error("A ClientHello's random is 32 bytes");
  const suites = list16([...options.suites, RENEGOTIATION_SCSV]);
  let extensions = Buffer.alloc(0);
  if (options.version !== "SSLv3") {
    const parts: Buffer[] = [];
    const name = options.servername?.replace(/\.$/, "");
    if (name && /^[a-z0-9.-]+$/i.test(name) && /[a-z]/i.test(name) && name.length <= 253) {
      const host = Buffer.from(name, "ascii");
      const entry = Buffer.concat([Buffer.from([0]), u16(host.length), host]);
      parts.push(extension(0x0000, Buffer.concat([u16(entry.length), entry])));
    }
    // supported_groups: x25519, P-256, P-384; ec_point_formats: uncompressed.
    parts.push(extension(0x000a, list16([0x001d, 0x0017, 0x0018])));
    parts.push(extension(0x000b, Buffer.from([1, 0])));
    if (options.version === "TLSv1.2") {
      // RSA and ECDSA with SHA-256, SHA-384, and SHA-1, as a TLS 1.2 client of its time offered.
      parts.push(extension(0x000d, list16([0x0401, 0x0403, 0x0501, 0x0503, 0x0201, 0x0203])));
    }
    parts.push(extension(0xff01, Buffer.from([0])));
    const all = Buffer.concat(parts);
    extensions = Buffer.concat([u16(all.length), all]);
  }
  const body = Buffer.concat([u16(version), random, Buffer.from([0]), suites, Buffer.from([1, 0]), extensions]);
  const handshake = Buffer.concat([Buffer.from([1]), u24(body.length), body]);
  // The record says TLS 1.0 for every TLS version, as clients do, so an old server reads it; SSL 3.0 says SSL 3.0.
  const recordVersion = options.version === "SSLv3" ? 0x0300 : 0x0301;
  return Buffer.concat([Buffer.from([0x16]), u16(recordVersion), u16(handshake.length), handshake]);
}

/** What a server first answered to a hand-built ClientHello. */
export type ServerHelloReply =
  | { kind: "hello"; version: LegacyVersion; suite: number }
  | { kind: "alert"; level: number; description: number; detail: string }
  | { kind: "notTls"; detail: string };

/** RFC 5246 section 7.2 alert names, for the ones a server answers a ClientHello with. */
const ALERTS: Record<number, string> = {
  0: "close_notify",
  10: "unexpected_message",
  20: "bad_record_mac",
  40: "handshake_failure",
  47: "illegal_parameter",
  50: "decode_error",
  70: "protocol_version",
  71: "insufficient_security",
  80: "internal_error",
  86: "inappropriate_fallback",
  90: "user_canceled",
  112: "unrecognized_name",
  120: "no_application_protocol",
};

export function alertName(description: number): string {
  return ALERTS[description] ?? `alert ${description}`;
}

/** The most bytes read before deciding: a ServerHello is small, and a record is at most 16 KiB and some. */
export const HELLO_MAX_BYTES = 20 * 1024;

/**
 * The server's first answer, once enough has arrived: null while more is
 * needed. Only the first handshake message is read, from as many handshake
 * records as it takes; the certificate and anything after it are not.
 */
export function readServerHello(received: Buffer, offered: LegacyVersion): ServerHelloReply | null {
  const handshake: Buffer[] = [];
  let at = 0;
  for (;;) {
    if (received.length < at + 5) return received.length > HELLO_MAX_BYTES ? { kind: "notTls", detail: "Too long" } : null;
    const type = received[at]!;
    const major = received[at + 1]!;
    const length = received.readUInt16BE(at + 3);
    if (major !== 3 || (type !== 0x15 && type !== 0x16)) {
      if (at === 0 && type === 0x80) return { kind: "notTls", detail: "It answered in SSL 2.0" };
      return { kind: "notTls", detail: at === 0 ? "Not TLS" : "A record that is not TLS" };
    }
    if (length === 0 || length > 16384 + 2048) return { kind: "notTls", detail: "A record of an impossible length" };
    if (received.length < at + 5 + length) return received.length > HELLO_MAX_BYTES ? { kind: "notTls", detail: "Too long" } : null;
    const fragment = received.subarray(at + 5, at + 5 + length);
    at += 5 + length;
    if (type === 0x15) {
      if (handshake.length > 0) return { kind: "notTls", detail: "An alert inside its ServerHello" };
      if (fragment.length < 2) return { kind: "notTls", detail: "An alert too short to read" };
      const description = fragment[1]!;
      return { kind: "alert", level: fragment[0]!, description, detail: alertName(description) };
    }
    handshake.push(fragment);
    const message = Buffer.concat(handshake);
    if (message.length < 4) continue;
    if (message[0] !== 2) return { kind: "notTls", detail: "Its first message is not a ServerHello" };
    const size = (message[1]! << 16) | (message[2]! << 8) | message[3]!;
    if (size > 65536) return { kind: "notTls", detail: "A ServerHello of an impossible length" };
    if (message.length < 4 + size) continue;
    return parseServerHello(message.subarray(4, 4 + size), offered);
  }
}

/** The most bytes read for a certificate chain. */
export const CERTIFICATE_MAX_BYTES = 128 * 1024;

/** The certificates of a Certificate message (up to TLS 1.2): a 3-byte length, then each certificate with its own. */
export function certificatesOf(body: Buffer): Buffer[] {
  const chain: Buffer[] = [];
  if (body.length < 3) return chain;
  const end = Math.min(3 + body.readUIntBE(0, 3), body.length);
  let at = 3;
  while (at + 3 <= end && chain.length < 10) {
    const size = body.readUIntBE(at, 3);
    if (size === 0 || at + 3 + size > end) break;
    chain.push(Buffer.from(body.subarray(at + 3, at + 3 + size)));
    at += 3 + size;
  }
  return chain;
}

/**
 * The chain a server of TLS 1.2 or older sends right after its ServerHello:
 * null while more is needed, and empty when it sends none.
 */
export function readCertificates(received: Buffer): Buffer[] | null {
  const parts: Buffer[] = [];
  let at = 0;
  while (received.length >= at + 5) {
    const length = received.readUInt16BE(at + 3);
    if (received[at] !== 0x16 || received[at + 1] !== 3) return [];
    if (received.length < at + 5 + length) break;
    parts.push(received.subarray(at + 5, at + 5 + length));
    at += 5 + length;
  }
  const handshake = Buffer.concat(parts);
  let message = 0;
  while (handshake.length >= message + 4) {
    const size = handshake.readUIntBE(message + 1, 3);
    if (size > CERTIFICATE_MAX_BYTES) return [];
    if (handshake.length < message + 4 + size) return null;
    const type = handshake[message];
    if (type === 11) return certificatesOf(handshake.subarray(message + 4, message + 4 + size));
    // Anything but the ServerHello before it: this server sends no certificate.
    if (type !== 2) return [];
    message += 4 + size;
  }
  return null;
}

function parseServerHello(body: Buffer, offered: LegacyVersion): ServerHelloReply {
  // server_version (2), random (32), session_id (1 + up to 32), cipher_suite (2), compression_method (1).
  if (body.length < 38) return { kind: "notTls", detail: "A ServerHello too short to read" };
  const version = VERSIONS_BY_BYTES.get(body.readUInt16BE(0));
  if (!version) return { kind: "notTls", detail: "A ServerHello with an unknown version" };
  if (VERSION_BYTES[version] > VERSION_BYTES[offered]) return { kind: "notTls", detail: "A ServerHello with a version newer than was offered" };
  const sessionLength = body[34]!;
  if (sessionLength > 32 || body.length < 35 + sessionLength + 3) return { kind: "notTls", detail: "A ServerHello too short to read" };
  return { kind: "hello", version, suite: body.readUInt16BE(35 + sessionLength) };
}
