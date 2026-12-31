import { createCipheriv, createDecipheriv, createHash, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, randomBytes, type CipherGCMTypes, type KeyObject } from "node:crypto";
import { verifyChain } from "./dtls.js";
import { alertName } from "./hello.js";
import type { UdpSession } from "./probe.js";
import { PQ_GROUPS, type TlsInventory } from "./tls.js";

/**
 * QUIC by hand (#332). Node has no QUIC client, so NerdPoll builds the first
 * packets itself, as it does for DTLS (dtls.ts), with node:crypto. QUIC always
 * carries TLS 1.3. A server encrypts its certificate, so NerdPoll agrees on
 * the handshake keys as every client does, reads the server's ALPN choice and
 * certificate, and closes the connection. It never sends its Finished, so the
 * connection is never made and no request can be sent.
 *
 * RFC 8999 (what every version shares), RFC 9000 (QUIC 1), RFC 9001 (TLS in
 * QUIC), RFC 9369 (QUIC 2), RFC 8446 (TLS 1.3).
 */

export type QuicVersion = "QUICv1" | "QUICv2";

type VersionFacts = { wire: number; salt: Buffer; label: string; types: { initial: number; handshake: number; retry: number } };

export const QUIC: Record<QuicVersion, VersionFacts> = {
  QUICv1: { wire: 0x00000001, salt: Buffer.from("38762cf7f55934b34d179ae6a4c80cadccbb7f0a", "hex"), label: "quic", types: { initial: 0, handshake: 2, retry: 3 } },
  QUICv2: { wire: 0x6b3343cf, salt: Buffer.from("0dede3def700a6db819381be6e269dcbf9bd2ed9", "hex"), label: "quicv2", types: { initial: 1, handshake: 3, retry: 0 } },
};

/** A version of the form 0x?a?a?a?a makes a server list its own (RFC 9000, section 15). */
const ASK_VERSIONS = 0x1a2a3a4a;

/** A version as NerdPoll stores it: QUICv1, QUICv2, a draft, or its number. Empty for one that is only there to be ignored. */
export function quicVersionName(wire: number): string {
  if (((wire & 0x0f0f0f0f) >>> 0) === 0x0a0a0a0a) return "";
  if (wire === QUIC.QUICv1.wire) return "QUICv1";
  if (wire === QUIC.QUICv2.wire) return "QUICv2";
  if (wire >>> 8 === 0xff0000) return `QUIC draft-${wire & 0xff}`;
  return `QUIC 0x${wire.toString(16).padStart(8, "0")}`;
}

/** `QUIC 1` for QUICv1. */
export const quicVersionText = (version: string): string => version.replace(/^QUICv/, "QUIC ");

// --- Packet protection (RFC 9001, section 5) ----------------------------------

type SuiteFacts = { code: number; name: string; hash: "sha256" | "sha384"; cipher: "aes-128-gcm" | "aes-256-gcm" | "chacha20-poly1305" | "aes-128-ccm"; keyLength: number };

/** The TLS 1.3 suites QUIC allows. TLS_AES_128_CCM_8_SHA256 is not one (RFC 9001, section 5.3). */
export const QUIC_SUITES: readonly SuiteFacts[] = [
  { code: 0x1302, name: "TLS_AES_256_GCM_SHA384", hash: "sha384", cipher: "aes-256-gcm", keyLength: 32 },
  { code: 0x1301, name: "TLS_AES_128_GCM_SHA256", hash: "sha256", cipher: "aes-128-gcm", keyLength: 16 },
  { code: 0x1303, name: "TLS_CHACHA20_POLY1305_SHA256", hash: "sha256", cipher: "chacha20-poly1305", keyLength: 32 },
  { code: 0x1304, name: "TLS_AES_128_CCM_SHA256", hash: "sha256", cipher: "aes-128-ccm", keyLength: 16 },
];
const suiteOf = (code: number): SuiteFacts | undefined => QUIC_SUITES.find((suite) => suite.code === code);
const INITIAL_SUITE = suiteOf(0x1301)!;

/** The groups NerdPoll asks about. The post-quantum ones need no key share: a server that has one answers with its name. */
export const QUIC_GROUPS: readonly { code: number; name: string }[] = [
  { code: 0x11ec, name: "X25519MLKEM768" },
  { code: 0x11eb, name: "SecP256r1MLKEM768" },
  { code: 0x11ed, name: "SecP384r1MLKEM1024" },
  { code: 0x001d, name: "X25519" },
  { code: 0x0017, name: "P-256" },
  { code: 0x0018, name: "P-384" },
  { code: 0x0019, name: "P-521" },
  { code: 0x001e, name: "X448" },
];
const groupName = (code: number): string => QUIC_GROUPS.find((group) => group.code === code)?.name ?? `group 0x${code.toString(16).padStart(4, "0")}`;

const u16 = (value: number): Buffer => Buffer.from([(value >> 8) & 0xff, value & 0xff]);
const u24 = (value: number): Buffer => Buffer.from([(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]);
const u32 = (value: number): Buffer => {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value >>> 0);
  return out;
};
const prefixed = (bytes: Buffer): Buffer => Buffer.concat([Buffer.from([bytes.length]), bytes]);
const hmac = (hash: string, key: Buffer, data: Buffer): Buffer => createHmac(hash, key).update(data).digest();

/** HKDF-Expand-Label (RFC 8446, section 7.1). */
export function expandLabel(hash: "sha256" | "sha384", secret: Buffer, label: string, context: Buffer, length: number): Buffer {
  const info = Buffer.concat([u16(length), prefixed(Buffer.from(`tls13 ${label}`)), prefixed(context)]);
  let out: Buffer = Buffer.alloc(0);
  let block: Buffer = Buffer.alloc(0);
  for (let counter = 1; out.length < length; counter += 1) {
    block = hmac(hash, secret, Buffer.concat([block, info, Buffer.from([counter])]));
    out = Buffer.concat([out, block]);
  }
  return out.subarray(0, length);
}

export type PacketKeys = { suite: SuiteFacts; key: Buffer; iv: Buffer; hp: Buffer };

export function packetKeys(version: QuicVersion, suite: SuiteFacts, secret: Buffer): PacketKeys {
  const { label } = QUIC[version];
  const part = (name: string, length: number) => expandLabel(suite.hash, secret, `${label} ${name}`, Buffer.alloc(0), length);
  return { suite, key: part("key", suite.keyLength), iv: part("iv", 12), hp: part("hp", suite.keyLength) };
}

/** The Initial keys, which anyone who sees the client's first packet can work out. */
export function initialKeys(version: QuicVersion, destination: Buffer): { client: PacketKeys; server: PacketKeys } {
  const secret = hmac("sha256", QUIC[version].salt, destination);
  const side = (name: string) => packetKeys(version, INITIAL_SUITE, expandLabel("sha256", secret, name, Buffer.alloc(0), 32));
  return { client: side("client in"), server: side("server in") };
}

/** The TLS 1.3 handshake traffic keys, from the shared secret and the hash of the messages up to the ServerHello. */
export function handshakeKeys(version: QuicVersion, suite: SuiteFacts, shared: Buffer, transcript: Buffer): { client: PacketKeys; server: PacketKeys } {
  const size = suite.hash === "sha384" ? 48 : 32;
  const zeros = Buffer.alloc(size);
  const early = hmac(suite.hash, zeros, zeros);
  const secret = hmac(suite.hash, expandLabel(suite.hash, early, "derived", createHash(suite.hash).digest(), size), shared);
  const side = (label: string) => packetKeys(version, suite, expandLabel(suite.hash, secret, label, transcript, size));
  return { client: side("c hs traffic"), server: side("s hs traffic") };
}

function headerMask(keys: PacketKeys, sample: Buffer): Buffer {
  if (keys.suite.cipher === "chacha20-poly1305") return createCipheriv("chacha20", keys.hp, sample).update(Buffer.alloc(5));
  const cipher = createCipheriv(keys.suite.keyLength === 32 ? "aes-256-ecb" : "aes-128-ecb", keys.hp, null);
  return cipher.update(sample).subarray(0, 5);
}

function nonceOf(keys: PacketKeys, packetNumber: number): Buffer {
  const nonce = Buffer.from(keys.iv);
  const tail = Buffer.alloc(8);
  tail.writeBigUInt64BE(BigInt(packetNumber));
  for (let index = 0; index < 8; index += 1) nonce[4 + index]! ^= tail[index]!;
  return nonce;
}

/** Node types AES-CCM, GCM, and ChaCha20-Poly1305 apart; all three take these options. */
const aead = (name: SuiteFacts["cipher"]) => name as CipherGCMTypes;

export function varint(value: number): Buffer {
  if (value < 0x40) return Buffer.from([value]);
  if (value < 0x4000) return u16(0x4000 | value);
  return u32((0x80000000 | value) >>> 0);
}

/** Read a variable-length integer; null when the bytes end first. */
export function readVarint(data: Buffer, at: number): { value: number; next: number } | null {
  if (at >= data.length) return null;
  const size = 1 << (data[at]! >> 6);
  if (at + size > data.length) return null;
  let value = data[at]! & 0x3f;
  for (let index = 1; index < size; index += 1) value = value * 256 + data[at + index]!;
  return { value, next: at + size };
}

export type LongPacket = { version: QuicVersion; space: "initial" | "handshake"; destination: Buffer; source: Buffer; token?: Buffer; packetNumber: number; payload: Buffer };

/** One protected long-header packet, with a 4-byte packet number. */
export function sealPacket(packet: LongPacket, keys: PacketKeys): Buffer {
  const { wire, types } = QUIC[packet.version];
  // Protection needs 4 bytes after the packet number's start, and a 16-byte sample: a short payload is padded.
  const payload = packet.payload.length >= 4 ? packet.payload : Buffer.concat([packet.payload, Buffer.alloc(4 - packet.payload.length)]);
  const header = Buffer.concat([
    Buffer.from([0xc0 | (types[packet.space] << 4) | 3]),
    u32(wire),
    prefixed(packet.destination),
    prefixed(packet.source),
    ...(packet.space === "initial" ? [varint(packet.token?.length ?? 0), packet.token ?? Buffer.alloc(0)] : []),
    varint(4 + payload.length + 16),
    u32(packet.packetNumber),
  ]);
  const cipher = createCipheriv(aead(keys.suite.cipher), keys.key, nonceOf(keys, packet.packetNumber), { authTagLength: 16 });
  cipher.setAAD(header, { plaintextLength: payload.length } as never);
  const sealed = Buffer.concat([header, cipher.update(payload), cipher.final(), cipher.getAuthTag()]);
  const at = header.length - 4;
  const mask = headerMask(keys, sealed.subarray(at + 4, at + 20));
  sealed[0]! ^= mask[0]! & 0x0f;
  for (let index = 0; index < 4; index += 1) sealed[at + index]! ^= mask[1 + index]!;
  return sealed;
}

export type QuicPacket =
  | { kind: "versions"; source: Buffer; versions: number[] }
  | { kind: "retry"; version: QuicVersion; source: Buffer; token: Buffer }
  /** Still protected: `numberAt` is where its packet number starts in `bytes`, which is the whole packet. */
  | { kind: "initial" | "handshake"; version: QuicVersion; destination: Buffer; source: Buffer; token: Buffer; bytes: Buffer; numberAt: number };

type ProtectedPacket = Extract<QuicPacket, { kind: "initial" | "handshake" }>;

/** The long-header packets of a datagram; null when it is not QUIC. A packet NerdPoll has no use for ends the list. */
export function readPackets(datagram: Buffer): QuicPacket[] | null {
  const out: QuicPacket[] = [];
  let at = 0;
  while (at < datagram.length) {
    const start = at;
    const first = datagram[at]!;
    // A short header (1-RTT), or padding after the last packet.
    if ((first & 0x80) === 0) return out.length > 0 ? out : null;
    if (datagram.length < at + 7) return out.length > 0 ? out : null;
    const wire = datagram.readUInt32BE(at + 1);
    at += 5;
    const id = (): Buffer | null => {
      const size = datagram[at] ?? 255;
      if (at + 1 + size > datagram.length) return null;
      const value = datagram.subarray(at + 1, at + 1 + size);
      at += 1 + size;
      return value;
    };
    const destination = id();
    const source = destination && id();
    if (!destination || !source) return out.length > 0 ? out : null;
    if (wire === 0) {
      if ((datagram.length - at) % 4 !== 0 || datagram.length === at) return null;
      const versions: number[] = [];
      for (; at < datagram.length; at += 4) versions.push(datagram.readUInt32BE(at));
      return [{ kind: "versions", source, versions }];
    }
    if ((first & 0x40) === 0) return out.length > 0 ? out : null;
    const version = (Object.keys(QUIC) as QuicVersion[]).find((name) => QUIC[name].wire === wire);
    if (!version) return out.length > 0 ? out : null;
    const { types } = QUIC[version];
    const type = (first >> 4) & 3;
    if (type === types.retry) {
      if (datagram.length < at + 16) return null;
      return [...out, { kind: "retry", version, source, token: datagram.subarray(at, datagram.length - 16) }];
    }
    let token: Buffer = Buffer.alloc(0);
    if (type === types.initial) {
      const size = readVarint(datagram, at);
      if (!size || size.next + size.value > datagram.length) return out.length > 0 ? out : null;
      token = datagram.subarray(size.next, size.next + size.value);
      at = size.next + size.value;
    }
    const length = readVarint(datagram, at);
    if (!length || length.next + length.value > datagram.length || length.value < 20) return out.length > 0 ? out : null;
    at = length.next + length.value;
    if (type === types.initial || type === types.handshake) {
      out.push({ kind: type === types.initial ? "initial" : "handshake", version, destination, source, token, bytes: datagram.subarray(start, at), numberAt: length.next - start });
    }
  }
  return out;
}

/** Take a packet's protection off: its number and frames, or null when the keys do not fit. */
export function openPacket(packet: ProtectedPacket, keys: PacketKeys): { packetNumber: number; payload: Buffer } | null {
  const bytes = Buffer.from(packet.bytes);
  const at = packet.numberAt;
  const mask = headerMask(keys, bytes.subarray(at + 4, at + 20));
  bytes[0]! ^= mask[0]! & 0x0f;
  const size = (bytes[0]! & 3) + 1;
  let packetNumber = 0;
  for (let index = 0; index < size; index += 1) {
    bytes[at + index]! ^= mask[1 + index]!;
    packetNumber = packetNumber * 256 + bytes[at + index]!;
  }
  if (bytes.length < at + size + 16) return null;
  const body = bytes.subarray(at + size, bytes.length - 16);
  try {
    const decipher = createDecipheriv(aead(keys.suite.cipher), keys.key, nonceOf(keys, packetNumber), { authTagLength: 16 });
    decipher.setAuthTag(bytes.subarray(bytes.length - 16));
    decipher.setAAD(bytes.subarray(0, at + size), { plaintextLength: body.length } as never);
    return { packetNumber, payload: Buffer.concat([decipher.update(body), decipher.final()]) };
  } catch {
    return null;
  }
}

// --- Frames (RFC 9000, section 19) --------------------------------------------

export type QuicFrame = { kind: "crypto"; offset: number; data: Buffer } | { kind: "close"; code: number };

/** The CRYPTO and CONNECTION_CLOSE frames of a packet. An unknown frame ends the list: its length is not known. */
export function readFrames(payload: Buffer): QuicFrame[] {
  const out: QuicFrame[] = [];
  let at = 0;
  const next = (): number | null => {
    const read = readVarint(payload, at);
    if (!read) return null;
    at = read.next;
    return read.value;
  };
  while (at < payload.length) {
    const type = payload[at]!;
    at += 1;
    if (type === 0 || type === 1) continue;
    if (type === 2 || type === 3) {
      next();
      next();
      const ranges = next();
      next();
      if (ranges === null || ranges > payload.length) return out;
      for (let index = 0; index < ranges * 2 + (type === 3 ? 3 : 0); index += 1) if (next() === null) return out;
      continue;
    }
    if (type === 6) {
      const offset = next();
      const size = next();
      if (offset === null || size === null || at + size > payload.length) return out;
      out.push({ kind: "crypto", offset, data: payload.subarray(at, at + size) });
      at += size;
      continue;
    }
    if (type === 0x1c || type === 0x1d) {
      const code = next();
      if (code !== null) out.push({ kind: "close", code });
      return out;
    }
    return out;
  }
  return out;
}

export const cryptoFrame = (offset: number, data: Buffer): Buffer => Buffer.concat([Buffer.from([6]), varint(offset), varint(data.length), data]);

/** CONNECTION_CLOSE with no error, so the server forgets the connection at once. */
const CLOSE_FRAME = Buffer.from([0x1c, 0, 0, 0]);

/** An ACK of the packets received, as ranges from the newest down. */
export function ackFrame(received: Iterable<number>): Buffer {
  const numbers = [...new Set(received)].sort((a, b) => b - a);
  const ranges: { high: number; low: number }[] = [];
  for (const number of numbers) {
    const last = ranges.at(-1);
    if (last && last.low === number + 1) last.low = number;
    else ranges.push({ high: number, low: number });
  }
  const parts = [Buffer.from([2]), varint(ranges[0]!.high), varint(0), varint(ranges.length - 1), varint(ranges[0]!.high - ranges[0]!.low)];
  for (const [index, range] of ranges.entries()) if (index > 0) parts.push(varint(ranges[index - 1]!.low - range.high - 2), varint(range.high - range.low));
  return Buffer.concat(parts);
}

/** The most handshake bytes NerdPoll keeps for one connection: a long chain is far smaller. */
const MAX_CRYPTO = 256 * 1024;

/** A CRYPTO stream put back in order, in whole handshake messages. */
export class CryptoStream {
  readonly #pieces = new Map<number, Buffer>();
  #data = Buffer.alloc(0);

  add(offset: number, data: Buffer): void {
    if (offset + data.length > MAX_CRYPTO || this.#pieces.size > 1000) return;
    const held = this.#pieces.get(offset);
    if (!held || held.length < data.length) this.#pieces.set(offset, Buffer.from(data));
    for (let moved = true; moved; ) {
      moved = false;
      for (const [start, piece] of this.#pieces) {
        if (start > this.#data.length) continue;
        this.#pieces.delete(start);
        if (start + piece.length > this.#data.length) this.#data = Buffer.concat([this.#data, piece.subarray(this.#data.length - start)]);
        moved = true;
      }
    }
  }

  /** Each whole message, with its 4-byte header. */
  messages(): { type: number; body: Buffer; raw: Buffer }[] {
    const out: { type: number; body: Buffer; raw: Buffer }[] = [];
    let at = 0;
    while (this.#data.length >= at + 4) {
      const size = this.#data.readUIntBE(at + 1, 3);
      if (this.#data.length < at + 4 + size) break;
      out.push({ type: this.#data[at]!, body: this.#data.subarray(at + 4, at + 4 + size), raw: this.#data.subarray(at, at + 4 + size) });
      at += 4 + size;
    }
    return out;
  }
}

// --- TLS 1.3 messages ----------------------------------------------------------

const extension = (type: number, body: Buffer): Buffer => Buffer.concat([u16(type), u16(body.length), body]);
const list16 = (values: number[]): Buffer => Buffer.concat([u16(values.length * 2), ...values.map(u16)]);

type KeyShare = { group: number; public: Buffer; secret: (peer: Buffer) => Buffer };

/** SubjectPublicKeyInfo up to the key itself, for the curves NerdPoll makes key shares on. */
const SHARES: Record<number, { type: "x25519" } | { type: "ec"; curve: string; size: number }> = {
  0x001d: { type: "x25519" },
  0x0017: { type: "ec", curve: "P-256", size: 32 },
  0x0018: { type: "ec", curve: "P-384", size: 48 },
  0x0019: { type: "ec", curve: "P-521", size: 66 },
};

/** A key share on one classical curve; null for a group NerdPoll only asks about. */
export function makeShare(group: number): KeyShare | null {
  const facts = SHARES[group];
  if (!facts) return null;
  const shared = (privateKey: KeyObject, jwk: Record<string, string>) => diffieHellman({ privateKey, publicKey: createPublicKey({ key: jwk, format: "jwk" }) });
  if (facts.type === "x25519") {
    const pair = generateKeyPairSync("x25519");
    const own = Buffer.from(pair.publicKey.export({ format: "jwk" }).x!, "base64url");
    return { group, public: own, secret: (peer) => shared(pair.privateKey, { kty: "OKP", crv: "X25519", x: peer.toString("base64url") }) };
  }
  const pair = generateKeyPairSync("ec", { namedCurve: facts.curve });
  const jwk = pair.publicKey.export({ format: "jwk" });
  const own = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
  return {
    group,
    public: own,
    secret: (peer) => shared(pair.privateKey, { kty: "EC", crv: facts.curve, x: peer.subarray(1, 1 + facts.size).toString("base64url"), y: peer.subarray(1 + facts.size).toString("base64url") }),
  };
}

export type QuicHello = { suites: number[]; groups: number[]; alpn: string[]; share: KeyShare | null; servername?: string; source: Buffer; random: Buffer; cookie?: Buffer };

/** A TLS 1.3 ClientHello for QUIC, as a handshake message. With no share the server names the group it wants, if it has one (RFC 8446, section 4.2.8). */
export function buildQuicClientHello(hello: QuicHello): Buffer {
  const parts: Buffer[] = [];
  const name = hello.servername?.replace(/\.$/, "");
  if (name && /^[a-z0-9.-]+$/i.test(name) && /[a-z]/i.test(name) && name.length <= 253) {
    const entry = Buffer.concat([Buffer.from([0]), u16(name.length), Buffer.from(name, "ascii")]);
    parts.push(extension(0x0000, Buffer.concat([u16(entry.length), entry])));
  }
  parts.push(extension(0x000a, list16(hello.groups)));
  // ECDSA, RSA-PSS, Ed25519, and RSA with SHA-256 to SHA-512 for the certificates of a chain.
  parts.push(extension(0x000d, list16([0x0403, 0x0503, 0x0603, 0x0804, 0x0805, 0x0806, 0x0807, 0x0401, 0x0501, 0x0601, 0x0201])));
  const alpn = Buffer.concat(hello.alpn.map((item) => prefixed(Buffer.from(item, "ascii"))));
  parts.push(extension(0x0010, Buffer.concat([u16(alpn.length), alpn])));
  parts.push(extension(0x002b, Buffer.from([2, 3, 4])));
  parts.push(extension(0x002d, Buffer.from([1, 1])));
  const share = hello.share ? Buffer.concat([u16(hello.share.group), u16(hello.share.public.length), hello.share.public]) : Buffer.alloc(0);
  parts.push(extension(0x0033, Buffer.concat([u16(share.length), share])));
  if (hello.cookie) parts.push(extension(0x002c, Buffer.concat([u16(hello.cookie.length), hello.cookie])));
  // Transport parameters: the source connection ID, which a server must check, and room for no stream at all.
  parts.push(extension(0x0039, Buffer.concat([varint(0x0f), prefixed(hello.source), varint(0x01), prefixed(varint(5000))])));
  const extensions = Buffer.concat(parts);
  const body = Buffer.concat([u16(0x0303), hello.random, Buffer.from([0]), list16(hello.suites), Buffer.from([1, 0]), u16(extensions.length), extensions]);
  return Buffer.concat([Buffer.from([1]), u24(body.length), body]);
}

/** The random of a HelloRetryRequest (RFC 8446, section 4.1.3). */
export const RETRY_RANDOM = Buffer.from("cf21ad74e59a6111be1d8c021e65b891c2a211167abb8c5e079e09e2c8a8339c", "hex");

function* extensionsOf(body: Buffer, at: number): Generator<{ type: number; data: Buffer }> {
  if (body.length < at + 2) return;
  const end = Math.min(body.length, at + 2 + body.readUInt16BE(at));
  at += 2;
  while (at + 4 <= end) {
    const size = body.readUInt16BE(at + 2);
    yield { type: body.readUInt16BE(at), data: body.subarray(at + 4, Math.min(end, at + 4 + size)) };
    at += 4 + size;
  }
}

type ServerHello = { suite: number; retry: boolean; group: number | null; share: Buffer; cookie?: Buffer };

function readServerHello(body: Buffer): ServerHello | null {
  if (body.length < 38) return null;
  const at = 35 + body[34]!;
  if (body.length < at + 3) return null;
  const out: ServerHello = { suite: body.readUInt16BE(at), retry: body.subarray(2, 34).equals(RETRY_RANDOM), group: null, share: Buffer.alloc(0) };
  for (const { type, data } of extensionsOf(body, at + 3)) {
    if (type === 0x0033 && data.length >= 2) {
      out.group = data.readUInt16BE(0);
      if (data.length > 4) out.share = data.subarray(4, 4 + data.readUInt16BE(2));
    }
    if (type === 0x002c && data.length >= 2) out.cookie = data.subarray(2, 2 + data.readUInt16BE(0));
  }
  return out;
}

/** The protocol a server chose, in its EncryptedExtensions. */
function readAlpn(body: Buffer): string {
  for (const { type, data } of extensionsOf(body, 0)) if (type === 0x0010 && data.length > 3) return data.subarray(3, 3 + data[2]!).toString("latin1");
  return "";
}

/** The chain in a TLS 1.3 Certificate message: each certificate has extensions of its own. */
export function readCertificate13(body: Buffer): Buffer[] {
  const chain: Buffer[] = [];
  let at = 1 + (body[0] ?? 0) + 3;
  while (at + 3 <= body.length && chain.length < 10) {
    const size = body.readUIntBE(at, 3);
    if (size === 0 || at + 3 + size + 2 > body.length) break;
    chain.push(Buffer.from(body.subarray(at + 3, at + 3 + size)));
    at += 3 + size;
    at += 2 + body.readUInt16BE(at);
  }
  return chain;
}

// --- One connection ------------------------------------------------------------

type Pace = { timeoutMs: number; take: () => Promise<boolean> };

export type QuicOutcome =
  /** The server chose: a suite and a group, and, when NerdPoll read on, its protocol and certificate. */
  | { ok: true; suite: number; group: number | null; alpn: string; chain: Buffer[]; complete: boolean }
  /** alert: it speaks QUIC and refused. versions: it does not speak this version. */
  | { ok: false; reason: "alert" | "versions" | "notQuic" | "timeout" | "refused"; detail: string; versions?: number[] };

/** A QUIC datagram that starts a connection is at least 1,200 bytes (RFC 9000, section 14.1). */
const MIN_DATAGRAM = 1200;

/** Ask which versions a server has, with one it cannot have. */
export async function askQuicVersions(session: UdpSession, options: Pace & { attempts: number }): Promise<{ status: "answered" | "silent" | "refused" | "other"; versions: number[]; sent: number }> {
  let sent = 0;
  for (let attempt = 0; attempt < options.attempts; attempt += 1) {
    if (!(await options.take())) return { status: "silent", versions: [], sent };
    const head = Buffer.concat([Buffer.from([0xc0]), u32(ASK_VERSIONS), prefixed(randomBytes(8)), prefixed(randomBytes(8))]);
    await session.send(Buffer.concat([head, randomBytes(MIN_DATAGRAM - head.length)]));
    sent += 1;
    const answer = await session.receive(options.timeoutMs);
    if (answer === "refused") return { status: "refused", versions: [], sent };
    if (answer === null) continue;
    const packet = readPackets(answer)?.[0];
    return packet?.kind === "versions" ? { status: "answered", versions: packet.versions, sent } : { status: "other", versions: [], sent };
  }
  return { status: "silent", versions: [], sent };
}

/**
 * One connection, as far as the question needs: with `read` false, to the
 * server's choice of suite and group; with it true, on to its certificate. A
 * Retry (the server checks the address first) and a HelloRetryRequest are
 * answered. Then the connection is closed.
 */
export async function quicConnection(
  session: UdpSession,
  options: Pace & { version: QuicVersion; suites: number[]; groups: number[]; alpn: string[]; servername?: string; read: boolean; attempts: number },
): Promise<QuicOutcome & { sent: number }> {
  const { version } = options;
  const source = randomBytes(8);
  let destination: Buffer = randomBytes(8);
  let keys = initialKeys(version, destination);
  let token: Buffer = Buffer.alloc(0);
  let sent = 0;
  const numbers = { initial: 0, handshake: 0 };
  const received = { initial: new Set<number>(), handshake: new Set<number>() };
  const streams = { initial: new CryptoStream(), handshake: new CryptoStream() };
  let waiting: ProtectedPacket[] = [];
  let handshake: { client: PacketKeys; server: PacketKeys } | null = null;
  // Without a share a server would have to ask for one, and some refuse instead.
  let share = makeShare(options.groups.find((group) => SHARES[group]) ?? 0);
  const random = randomBytes(32);
  const helloOf = (cookie?: Buffer) => buildQuicClientHello({ suites: options.suites, groups: options.groups, alpn: options.alpn, share, servername: options.servername, source, random, cookie });
  let hello = helloOf();
  let helloAt = 0;
  /** What the handshake hash runs over, before the ServerHello. */
  let transcript: Buffer[] = [hello];
  let chosen: ServerHello | null = null;
  let retried = false;
  let sawRetry = false;
  let talks = false;

  const send = async (space: "initial" | "handshake", payload: Buffer, pad = false): Promise<boolean> => {
    if (!(await options.take())) return false;
    const use = space === "initial" ? keys.client : handshake!.client;
    const make = (body: Buffer) => sealPacket({ version, space, destination, source, token, packetNumber: numbers[space], payload: body }, use);
    let packet = make(payload);
    // Padding can grow the length field by a byte or two: pad to fit, then to what is left.
    for (let round = 0; pad && packet.length < MIN_DATAGRAM && round < 3; round += 1) {
      payload = Buffer.concat([payload, Buffer.alloc(MIN_DATAGRAM - packet.length)]);
      packet = make(payload);
    }
    numbers[space] += 1;
    await session.send(packet);
    sent += 1;
    return true;
  };
  const sendHello = () => send("initial", Buffer.concat([...(received.initial.size ? [ackFrame(received.initial)] : []), cryptoFrame(helloAt, hello)]), true);
  const finish = async (outcome: QuicOutcome): Promise<QuicOutcome & { sent: number }> => {
    // Say goodbye, so the server does not wait or send again. A server that refused has gone already.
    if (outcome.ok) await (handshake && received.handshake.size ? send("handshake", CLOSE_FRAME) : send("initial", CLOSE_FRAME, true));
    return { ...outcome, sent };
  };
  const partial = (): QuicOutcome => {
    const read = handshake ? streams.handshake.messages() : [];
    const certificate = read.find((message) => message.type === 11);
    const extensions = read.find((message) => message.type === 8);
    return { ok: true, suite: chosen!.suite, group: chosen!.group, alpn: extensions ? readAlpn(extensions.body) : "", chain: certificate ? readCertificate13(certificate.body) : [], complete: !options.read || !!certificate };
  };

  let silences = 0;
  let acks = 0;
  if (!(await sendHello())) return { ok: false, reason: "timeout", detail: "Cancelled", sent };
  let deadline = Date.now() + options.timeoutMs;
  for (;;) {
    // With handshake packets read and more to come, a server may be waiting to know the address is real.
    const pause = chosen !== null && received.handshake.size > 0 && acks < 4;
    const quiet = pause ? Math.min(deadline - Date.now(), 150) : deadline - Date.now();
    const datagram = await session.receive(Math.max(quiet, 0));
    if (datagram === "refused") return { ok: false, reason: "refused", detail: "Closed: the host said the port is unreachable", sent };
    if (datagram === null) {
      if (pause && Date.now() < deadline) {
        acks += 1;
        if (await send("handshake", ackFrame(received.handshake))) continue;
      }
      if (chosen) return finish(partial());
      silences += 1;
      if (silences > options.attempts || !(await sendHello())) return { ok: false, reason: "timeout", detail: talks ? "It stopped answering" : "No answer", sent };
      deadline = Date.now() + options.timeoutMs;
      continue;
    }
    const packets = readPackets(datagram);
    if (!packets) {
      if (talks) continue;
      return { ok: false, reason: "notQuic", detail: "Not QUIC", sent };
    }
    talks = true;
    const opened: { space: "initial" | "handshake"; payload: Buffer }[] = [];
    const open = (packet: ProtectedPacket, use: PacketKeys) => {
      const read = openPacket(packet, use);
      if (!read) return;
      received[packet.kind].add(read.packetNumber);
      opened.push({ space: packet.kind, payload: read.payload });
    };
    let again = false;
    for (const packet of packets) {
      if (packet.kind === "versions") return { ok: false, reason: "versions", detail: "It does not speak this version of QUIC", versions: packet.versions, sent };
      if (packet.kind === "retry") {
        if (sawRetry || received.initial.size) continue;
        sawRetry = true;
        destination = Buffer.from(packet.source);
        token = Buffer.from(packet.token);
        keys = initialKeys(version, destination);
        again = true;
        break;
      }
      if (packet.kind === "initial") {
        const before = received.initial.size;
        open(packet, keys.server);
        // From its first packet on, the server is addressed by the ID it chose. The keys stay.
        if (before === 0 && received.initial.size) destination = Buffer.from(packet.source);
      } else if (handshake) open(packet, handshake.server);
      else if (waiting.length < 32) waiting.push(packet);
    }
    const take = (list: typeof opened): QuicOutcome | null => {
      for (const { space, payload } of list) {
        for (const frame of readFrames(payload)) {
          if (frame.kind === "crypto") streams[space].add(frame.offset, frame.data);
          else {
            // Codes 0x0100 to 0x01ff are a TLS alert (RFC 9001, section 4.8).
            const alert = frame.code >= 0x100 && frame.code <= 0x1ff ? `Alert: ${alertName(frame.code & 0xff).replace(/_/g, " ")}` : `Closed with error 0x${frame.code.toString(16)}`;
            return chosen ? partial() : { ok: false, reason: "alert", detail: alert };
          }
        }
      }
      return null;
    };
    const ended = take(opened.splice(0));
    if (ended) return { ...ended, sent };
    if (!chosen && !again) {
      const message = streams.initial.messages().at(-1);
      const answer = message?.type === 2 ? readServerHello(message.body) : null;
      if (answer?.retry && !retried) {
        // The group it wants is the answer to the question. To read on, make a share in it.
        const next = options.read && answer.group !== null ? makeShare(answer.group) : null;
        if (!next) return finish({ ok: true, suite: answer.suite, group: answer.group, alpn: "", chain: [], complete: !options.read });
        retried = true;
        share = next;
        const suite = suiteOf(answer.suite);
        if (!suite) return finish({ ok: true, suite: answer.suite, group: answer.group, alpn: "", chain: [], complete: false });
        const digest = createHash(suite.hash).update(hello).digest();
        helloAt += hello.length;
        hello = helloOf(answer.cookie);
        transcript = [Buffer.concat([Buffer.from([254]), u24(digest.length), digest]), message!.raw, hello];
        again = true;
      } else if (answer && !answer.retry) {
        chosen = answer;
        const suite = suiteOf(answer.suite);
        if (!options.read || !suite || !share || answer.group !== share.group) return finish(partial());
        try {
          handshake = handshakeKeys(version, suite, share.secret(answer.share), createHash(suite.hash).update(Buffer.concat([...transcript, message!.raw])).digest());
        } catch {
          return finish(partial());
        }
      }
    }
    if (handshake && waiting.length) {
      for (const packet of waiting.splice(0)) open(packet, handshake.server);
      waiting = [];
      const late = take(opened.splice(0));
      if (late) return { ...late, sent };
    }
    if (again) {
      if (!(await sendHello())) return { ok: false, reason: "timeout", detail: "Cancelled", sent };
      deadline = Date.now() + options.timeoutMs;
      continue;
    }
    if (handshake && streams.handshake.messages().some((message) => message.type === 11)) return finish(partial());
  }
}

// --- What a port takes ---------------------------------------------------------

/** The protocols NerdPoll offers: HTTP/3, DNS over QUIC, and SMB over QUIC, the ones a network has. */
export const QUIC_ALPN = ["h3", "doq", "smb"];

export type QuicInventory = { found: TlsInventory | null; status: "answered" | "silent" | "refused" | "other"; note: string; messages: number };

/**
 * What a QUIC service takes on one UDP port: its versions, one connection as
 * a client makes it, then each group and suite by leaving out the ones found.
 * Each connection is a conversation of its own.
 */
export async function inventoryQuic(open: () => Promise<UdpSession>, options: Pace & { servername?: string; extraCa?: string[] }): Promise<QuicInventory> {
  let messages = 0;
  let incomplete = false;
  const talk = async <T extends { sent: number }>(use: (session: UdpSession) => Promise<T>): Promise<T> => {
    const session = await open();
    try {
      const outcome = await use(session);
      messages += outcome.sent;
      return outcome;
    } finally {
      session.close();
    }
  };
  const asked = await talk((session) => askQuicVersions(session, { ...options, attempts: 1 }));
  if (asked.status === "refused") return { found: null, status: "refused", note: "Closed: the host said the port is unreachable", messages };
  if (asked.status === "other") return { found: null, status: "other", note: "Answered, but not QUIC", messages };
  let listed = asked.versions;
  let version: QuicVersion | null = listed.length === 0 || listed.includes(QUIC.QUICv1.wire) ? "QUICv1" : listed.includes(QUIC.QUICv2.wire) ? "QUICv2" : null;
  const suites = QUIC_SUITES.map((suite) => suite.code);
  const groups = QUIC_GROUPS.map((group) => group.code);
  const classical = groups.filter((group) => SHARES[group]);
  const connect = (question: { suites?: number[]; groups?: number[]; alpn?: string[]; read: boolean; attempts: number }) =>
    talk((session) => quicConnection(session, { suites, groups: classical, alpn: QUIC_ALPN, servername: options.servername, timeoutMs: options.timeoutMs, take: options.take, ...question, version: version! }));
  const names = () => [...new Set(listed.map(quicVersionName).filter(Boolean))];
  const empty = (note: string): QuicInventory => ({
    status: "answered",
    note,
    messages,
    found: { tls: false, note, versions: [], suites: [], groups: [], alpn: [], negotiated: null, chain: [], trusted: false, trustError: "", handshakes: messages, incomplete: false, starttls: null, quic: names() },
  });
  if (!version) return empty(`QUIC, but none of the versions NerdPoll speaks: ${names().join(", ") || "none named"}`);
  let first = await connect({ read: true, attempts: listed.length ? 1 : 0 });
  if (!first.ok && first.reason === "versions" && listed.length === 0) {
    listed = first.versions ?? [];
    version = listed.includes(QUIC.QUICv2.wire) ? "QUICv2" : null;
    if (!version) return empty(`QUIC, but none of the versions NerdPoll speaks: ${names().join(", ") || "none named"}`);
    first = await connect({ read: true, attempts: 1 });
  }
  if (!first.ok && first.reason === "refused") return { found: null, status: "refused", note: first.detail, messages };
  if (!first.ok && first.reason === "notQuic") return { found: null, status: "other", note: "Answered, but not QUIC", messages };
  if (!first.ok && first.reason === "timeout" && listed.length === 0) return { found: null, status: "silent", note: "No answer: open or filtered, UDP cannot tell", messages };
  // A server that lists no versions but answers in one has that one.
  if (listed.length === 0) listed = [QUIC[version].wire];

  const suitesFound = new Set<number>();
  const groupsFound = new Set<number>();
  const note = (outcome: QuicOutcome) => {
    if (!outcome.ok) return;
    suitesFound.add(outcome.suite);
    if (outcome.group !== null) groupsFound.add(outcome.group);
  };
  note(first);
  if (first.ok && !first.complete) incomplete = true;
  /** Ask again without what was found, until the server refuses. */
  const eliminate = async (all: number[], pick: (outcome: Extract<QuicOutcome, { ok: true }>) => number | null, question: (left: number[]) => Parameters<typeof connect>[0]) => {
    let left = all;
    while (left.length > 0) {
      const next = await connect(question(left));
      if (!next.ok) {
        if (next.reason === "timeout") incomplete = true;
        return;
      }
      note(next);
      const got = pick(next);
      if (got === null || !left.includes(got)) return;
      left = left.filter((code) => code !== got);
    }
  };
  await eliminate(groups, (outcome) => outcome.group, (left) => ({ groups: left, read: false, attempts: 1 }));
  await eliminate(suites.filter((code) => !suitesFound.has(code)), (outcome) => outcome.suite, (left) => ({ suites: left, read: false, attempts: 1 }));
  const alpn = first.ok && first.alpn ? [first.alpn] : [];
  if (alpn.length) {
    // One more protocol on the same port is rare: ask once for the rest.
    const rest = await connect({ alpn: QUIC_ALPN.filter((name) => name !== alpn[0]), read: true, attempts: 0 });
    if (rest.ok && rest.alpn) alpn.push(rest.alpn);
  }
  if (suitesFound.size === 0) return empty(`QUIC, but it refused every handshake${!first.ok ? `: ${first.detail.replace(/^Alert: /, "")}` : ""}`);
  const chain = first.ok ? first.chain : [];
  const trust = verifyChain(chain, options.extraCa);
  const groupList = QUIC_GROUPS.filter((group) => groupsFound.has(group.code)).map((group) => group.name);
  for (const code of groupsFound) if (!QUIC_GROUPS.some((group) => group.code === code)) groupList.push(groupName(code));
  const isPq = (name: string) => (PQ_GROUPS as readonly string[]).includes(name);
  const found: TlsInventory = {
    tls: true,
    note: first.ok ? "" : `It refused a whole handshake: ${first.detail.replace(/^Alert: /, "")}`,
    versions: ["TLSv1.3"],
    suites: QUIC_SUITES.filter((suite) => suitesFound.has(suite.code)).map((suite) => ({ version: "TLSv1.3", name: suite.name, standardName: suite.name })),
    groups: groupList.map((name) => ({ name, postQuantum: isPq(name), bits: null })),
    alpn,
    // A client with ML-KEM asks for it first, so it gets it where the server has it.
    negotiated: { version: "TLSv1.3", suite: suiteOf(first.ok ? first.suite : [...suitesFound][0]!)?.name ?? "", group: groupList.find(isPq) ?? (first.ok && first.group !== null ? groupName(first.group) : (groupList[0] ?? "")) },
    chain,
    trusted: trust.trusted,
    trustError: chain.length > 0 ? trust.trustError : "",
    handshakes: messages,
    incomplete,
    starttls: null,
    quic: names(),
  };
  return { found, status: "answered", note: names().map(quicVersionText).join(", "), messages };
}
