import { createECDH, generateKeyPairSync, getDiffieHellman, randomBytes } from "node:crypto";

/**
 * IKE by hand (#93). A VPN gateway tells what it accepts in the first
 * exchange of IKE, before anyone authenticates: NerdPoll sends one
 * IKE_SA_INIT (IKEv2) or one Main Mode first message (IKEv1) and reads the
 * gateway's answer, the proposal it chose or why it chose none. It never
 * sends IKE_AUTH or a later Main Mode message, so no security association is
 * ever made, and the gateway drops its half-open state after its own timeout.
 *
 * RFC 7296 (IKEv2), RFC 2408 and RFC 2409 (ISAKMP and IKEv1), RFC 3948
 * (UDP 4500 and its non-ESP marker), RFC 9370 (additional key exchanges, for
 * ML-KEM), RFC 8247 and RFC 9395 (what is past its time).
 */

/** Transform type numbers (RFC 7296 section 3.3.2, RFC 9370 section 2.2.1). */
const ENCR = 1;
const PRF = 2;
const INTEG = 3;
const KE = 4;
const ADDKE_FIRST = 6;
const ADDKE_LAST = 12;

/** IKEv2 payload types (RFC 7296 section 3.2). */
const PAYLOAD_SA = 33;
const PAYLOAD_KE = 34;
const PAYLOAD_NONCE = 40;
const PAYLOAD_NOTIFY = 41;
const PAYLOAD_VENDOR = 43;

/** IKEv2 notify types NerdPoll acts on or names. */
export const NOTIFY = {
  INVALID_MAJOR_VERSION: 5,
  INVALID_SYNTAX: 7,
  NO_PROPOSAL_CHOSEN: 14,
  INVALID_KE_PAYLOAD: 17,
  COOKIE: 16390,
} as const;

const NOTIFY_NAMES: Record<number, string> = {
  1: "UNSUPPORTED_CRITICAL_PAYLOAD",
  4: "INVALID_IKE_SPI",
  5: "INVALID_MAJOR_VERSION",
  7: "INVALID_SYNTAX",
  9: "INVALID_MESSAGE_ID",
  11: "INVALID_SPI",
  14: "NO_PROPOSAL_CHOSEN",
  17: "INVALID_KE_PAYLOAD",
  24: "AUTHENTICATION_FAILED",
  43: "TEMPORARY_FAILURE",
  16390: "COOKIE",
};

export function notifyName(type: number): string {
  return NOTIFY_NAMES[type] ?? `notify ${type}`;
}

/** What NerdPoll calls itself in a Vendor ID payload, as its SSH client calls itself SSH-2.0-NerdPoll_crypto. */
export const IKE_VENDOR_ID = Buffer.from("NerdPoll_crypto", "ascii");

/** Encryption transforms (IANA "Transform Type 1"). keyLength in bits for those that take one. */
const ENCR_NAMES: Record<number, string> = {
  1: "DES-IV64",
  2: "DES",
  3: "3DES",
  11: "NULL",
  12: "AES-CBC",
  13: "AES-CTR",
  14: "AES-CCM-8",
  15: "AES-CCM-12",
  16: "AES-CCM-16",
  18: "AES-GCM-8",
  19: "AES-GCM-12",
  20: "AES-GCM-16",
  23: "CAMELLIA-CBC",
  28: "ChaCha20-Poly1305",
};
/** AEAD transforms: they need no integrity transform. */
const AEAD = new Set([14, 15, 16, 18, 19, 20, 28]);

const PRF_NAMES: Record<number, string> = {
  1: "HMAC-MD5",
  2: "HMAC-SHA1",
  4: "AES128-XCBC",
  5: "HMAC-SHA2-256",
  6: "HMAC-SHA2-384",
  7: "HMAC-SHA2-512",
  8: "AES128-CMAC",
};

const INTEG_NAMES: Record<number, string> = {
  1: "HMAC-MD5-96",
  2: "HMAC-SHA1-96",
  5: "AES-XCBC-96",
  12: "HMAC-SHA2-256-128",
  13: "HMAC-SHA2-384-192",
  14: "HMAC-SHA2-512-256",
};

/** Key exchange methods (IANA "Transform Type 4"), the same numbers IKEv1 uses for its groups. */
const KE_NAMES: Record<number, string> = {
  1: "MODP-768",
  2: "MODP-1024",
  5: "MODP-1536",
  14: "MODP-2048",
  15: "MODP-3072",
  16: "MODP-4096",
  17: "MODP-6144",
  18: "MODP-8192",
  19: "ECP-256",
  20: "ECP-384",
  21: "ECP-521",
  22: "MODP-1024-160",
  23: "MODP-2048-224",
  24: "MODP-2048-256",
  25: "ECP-192",
  26: "ECP-224",
  27: "brainpoolP224r1",
  28: "brainpoolP256r1",
  29: "brainpoolP384r1",
  30: "brainpoolP512r1",
  31: "Curve25519",
  32: "Curve448",
  35: "ML-KEM-512",
  36: "ML-KEM-768",
  37: "ML-KEM-1024",
};

export function encrName(id: number, keyLength?: number): string {
  const base = ENCR_NAMES[id] ?? `ENCR ${id}`;
  return keyLength ? `${base}-${keyLength}` : base;
}

export function prfName(id: number): string {
  return PRF_NAMES[id] ?? `PRF ${id}`;
}

export function integName(id: number): string {
  return id === 0 ? "NONE" : (INTEG_NAMES[id] ?? `INTEG ${id}`);
}

/** "MODP-2048 (14)": the name with its group number, as VPN configurations name groups. */
export function keName(id: number): string {
  return `${KE_NAMES[id] ?? "group"} (${id})`;
}

/** The number in a key exchange name made by keName. */
export function keId(name: string): number | null {
  const match = /\((\d+)\)$/.exec(name);
  return match ? Number(match[1]) : null;
}

/** ML-KEM (FIPS 203), offered as an additional key exchange (RFC 9370) or the main one. */
export function isPostQuantumKe(id: number): boolean {
  return id >= 35 && id <= 37;
}

/** Groups RFC 8247 says not to use: MODP under 2048 bits, and the MODP groups with small subgroups. */
export function isWeakGroup(id: number): boolean {
  return [1, 2, 5, 22, 23, 24].includes(id);
}

export function isWeakEncryption(name: string): boolean {
  return /^(DES|DES-IV64|3DES|NULL)(-|$)/.test(name);
}

export function isWeakHash(name: string): boolean {
  return /MD5|SHA1/.test(name);
}

// --- Building blocks ---

function u16(value: number): Buffer {
  const out = Buffer.alloc(2);
  out.writeUInt16BE(value);
  return out;
}

function u32(value: number): Buffer {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value >>> 0);
  return out;
}

/** An encryption transform as offered: its number and, for AES, its key length. */
export type EncrOffer = { id: number; keyLength?: number };

/** One proposal of an IKE_SA_INIT: the transforms of each type it offers, any of which the responder may choose. */
export type IkeProposal = { encr: EncrOffer[]; prf: number[]; integ: number[]; ke: number[]; addke?: number[] };

function transformBytes(type: number, id: number, last: boolean, keyLength?: number): Buffer {
  const attributes = keyLength ? Buffer.concat([u16(0x800e), u16(keyLength)]) : Buffer.alloc(0);
  const length = 8 + attributes.length;
  return Buffer.concat([Buffer.from([last ? 0 : 3, 0]), u16(length), Buffer.from([type, 0]), u16(id), attributes]);
}

/** One proposal substructure (RFC 7296 section 3.3.1); exported for the lab responder, which answers with one. */
export function proposalBytes(proposal: IkeProposal, number: number, last: boolean): Buffer {
  const items: { type: number; id: number; keyLength?: number }[] = [
    ...proposal.encr.map((offer) => ({ type: ENCR, id: offer.id, keyLength: offer.keyLength })),
    ...proposal.prf.map((id) => ({ type: PRF, id })),
    ...proposal.integ.map((id) => ({ type: INTEG, id })),
    ...proposal.ke.map((id) => ({ type: KE, id })),
    // RFC 9370: the first additional key exchange, with NONE so a responder may take none.
    ...(proposal.addke ?? []).map((id) => ({ type: ADDKE_FIRST, id })),
  ];
  const transforms = Buffer.concat(items.map((item, index) => transformBytes(item.type, item.id, index === items.length - 1, item.keyLength)));
  const length = 8 + transforms.length;
  return Buffer.concat([Buffer.from([last ? 0 : 2, 0]), u16(length), Buffer.from([number, 1, 0, items.length]), transforms]);
}

function payload(next: number, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from([next, 0]), u16(body.length + 4), body]);
}

/** The non-ESP marker that starts an IKE message on UDP 4500 (RFC 3948 section 2.2). */
const NON_ESP_MARKER = Buffer.alloc(4);

/** A key exchange value of the right size for the group, from a real key pair so a strict responder reads it. */
const keyValues = new Map<number, Buffer>();

export function keyExchangeData(group: number): Buffer {
  const cached = keyValues.get(group);
  if (cached) return cached;
  let value: Buffer;
  const modp: Record<number, string> = { 1: "modp1", 2: "modp2", 5: "modp5", 14: "modp14", 15: "modp15", 16: "modp16", 17: "modp17", 18: "modp18" };
  const ecp: Record<number, string> = { 19: "prime256v1", 20: "secp384r1", 21: "secp521r1" };
  if (modp[group]) {
    const dh = getDiffieHellman(modp[group]!);
    const key = dh.generateKeys();
    const size = dh.getPrime().length;
    value = Buffer.concat([Buffer.alloc(size - key.length), key]);
  } else if (ecp[group]) {
    // IKEv2 sends x and y without the uncompressed-point byte (RFC 5903 section 7).
    value = createECDH(ecp[group]!).generateKeys().subarray(1);
  } else if (group === 31 || group === 32) {
    const pair = group === 31 ? generateKeyPairSync("x25519") : generateKeyPairSync("x448");
    const jwk = pair.publicKey.export({ format: "jwk" });
    value = Buffer.from(jwk.x!, "base64url");
  } else {
    throw new Error(`NerdPoll does not offer key exchange ${group}`);
  }
  keyValues.set(group, value);
  return value;
}

/**
 * An IKE_SA_INIT request (RFC 7296 section 1.2): a COOKIE notify when the
 * responder asked for one, the SA payload with the proposals, a KE payload of
 * `keGroup`, a nonce, and a Vendor ID naming NerdPoll. On UDP 4500 it starts with
 * the non-ESP marker.
 */
export function buildSaInit(options: { spi: Buffer; proposals: IkeProposal[]; keGroup: number; nonce?: Buffer; cookie?: Buffer; natT?: boolean }): Buffer {
  if (options.spi.length !== 8) throw new Error("An IKE SPI is 8 bytes");
  const nonce = options.nonce ?? randomBytes(32);
  const sa = Buffer.concat(options.proposals.map((proposal, index) => proposalBytes(proposal, index + 1, index === options.proposals.length - 1)));
  const ke = Buffer.concat([u16(options.keGroup), u16(0), keyExchangeData(options.keGroup)]);
  const parts: { type: number; body: Buffer }[] = [];
  if (options.cookie) parts.push({ type: PAYLOAD_NOTIFY, body: Buffer.concat([Buffer.from([0, 0]), u16(NOTIFY.COOKIE), options.cookie]) });
  parts.push({ type: PAYLOAD_SA, body: sa }, { type: PAYLOAD_KE, body: ke }, { type: PAYLOAD_NONCE, body: nonce }, { type: PAYLOAD_VENDOR, body: IKE_VENDOR_ID });
  const body = Buffer.concat(parts.map((part, index) => payload(parts[index + 1]?.type ?? 0, part.body)));
  const header = Buffer.concat([options.spi, Buffer.alloc(8), Buffer.from([parts[0]!.type, 0x20, 34, 0x08]), u32(0), u32(28 + body.length)]);
  return Buffer.concat([options.natT ? NON_ESP_MARKER : Buffer.alloc(0), header, body]);
}

/** What a responder chose, by name. integ is empty for an AEAD cipher. */
export type IkeChosen = { encr: string; prf: string; integ: string; ke: string; addke: string[] };

export type IkeV2Reply =
  | { kind: "sa"; chosen: IkeChosen; keGroup: number | null; vendorIds: Buffer[] }
  | { kind: "notify"; type: number; data: Buffer }
  | { kind: "ikev1"; detail: string }
  | { kind: "notIke"; detail: string };

type RawPayload = { type: number; body: Buffer };

/** The payloads of a message, from the header's next payload on; null when one runs past the message. */
function walk(message: Buffer, first: number, from: number): RawPayload[] | null {
  const out: RawPayload[] = [];
  let next = first;
  let at = from;
  while (next !== 0) {
    if (message.length < at + 4) return null;
    const length = message.readUInt16BE(at + 2);
    if (length < 4 || at + length > message.length) return null;
    out.push({ type: next, body: message.subarray(at + 4, at + length) });
    next = message[at]!;
    at += length;
    if (out.length > 64) return null;
  }
  return out;
}

/** The transforms of an SA payload's first proposal: the one a responder chose. */
function chosenOf(sa: Buffer): IkeChosen | null {
  if (sa.length < 8) return null;
  const length = sa.readUInt16BE(2);
  const spiSize = sa[6]!;
  const count = sa[7]!;
  if (length > sa.length || length < 8 + spiSize) return null;
  const chosen: IkeChosen = { encr: "", prf: "", integ: "", ke: "", addke: [] };
  let at = 8 + spiSize;
  for (let index = 0; index < count; index += 1) {
    if (at + 8 > length) return null;
    const size = sa.readUInt16BE(at + 2);
    if (size < 8 || at + size > length) return null;
    const type = sa[at + 4]!;
    const id = sa.readUInt16BE(at + 6);
    let keyLength: number | undefined;
    for (let attr = at + 8; attr + 4 <= at + size; ) {
      const head = sa.readUInt16BE(attr);
      if (head & 0x8000) {
        if ((head & 0x7fff) === 14) keyLength = sa.readUInt16BE(attr + 2);
        attr += 4;
      } else {
        attr += 4 + sa.readUInt16BE(attr + 2);
      }
    }
    if (type === ENCR) chosen.encr = encrName(id, keyLength);
    else if (type === PRF) chosen.prf = prfName(id);
    else if (type === INTEG) chosen.integ = id === 0 ? "" : integName(id);
    else if (type === KE) chosen.ke = id === 0 ? "" : keName(id);
    else if (type >= ADDKE_FIRST && type <= ADDKE_LAST && id !== 0) chosen.addke.push(keName(id));
    at += size;
  }
  return chosen.encr ? chosen : null;
}

/** Strip the non-ESP marker of UDP 4500, when the message has one. */
function unmark(datagram: Buffer, natT: boolean): Buffer {
  return natT && datagram.length >= 4 && datagram.readUInt32BE(0) === 0 ? datagram.subarray(4) : datagram;
}

/**
 * A responder's answer to an IKE_SA_INIT: null when it is not an answer to
 * this request (another SPI), so the caller waits for the next datagram.
 */
export function readSaInitReply(datagram: Buffer, spi: Buffer, natT = false): IkeV2Reply | null {
  const message = unmark(datagram, natT);
  if (message.length < 28) return { kind: "notIke", detail: "Too short to be IKE" };
  const major = message[17]! >> 4;
  // Not IKE at all is an answer; IKE for another SPI is someone else's.
  if (major !== 1 && major !== 2) return { kind: "notIke", detail: "Not IKE" };
  if (!message.subarray(0, 8).equals(spi)) return null;
  if (major === 1) return { kind: "ikev1", detail: "It answered in IKEv1" };
  const length = message.readUInt32BE(24);
  if (length < 28 || length > message.length) return { kind: "notIke", detail: "An IKE message of an impossible length" };
  const payloads = walk(message.subarray(0, length), message[16]!, 28);
  if (!payloads) return { kind: "notIke", detail: "An IKE message that cannot be read" };
  const notifies = payloads
    .filter((item) => item.type === PAYLOAD_NOTIFY && item.body.length >= 4)
    .map((item) => {
      const spiSize = item.body[1]!;
      return { type: item.body.readUInt16BE(2), data: item.body.subarray(4 + spiSize) };
    });
  const error = notifies.find((notify) => notify.type < 16384);
  if (error) return { kind: "notify", type: error.type, data: error.data };
  const sa = payloads.find((item) => item.type === PAYLOAD_SA);
  if (sa) {
    const chosen = chosenOf(sa.body);
    if (!chosen) return { kind: "notIke", detail: "A chosen proposal that cannot be read" };
    const ke = payloads.find((item) => item.type === PAYLOAD_KE && item.body.length >= 2);
    return {
      kind: "sa",
      chosen,
      keGroup: ke ? ke.body.readUInt16BE(0) : null,
      vendorIds: payloads.filter((item) => item.type === PAYLOAD_VENDOR).map((item) => Buffer.from(item.body)),
    };
  }
  const cookie = notifies.find((notify) => notify.type === NOTIFY.COOKIE);
  if (cookie) return { kind: "notify", type: NOTIFY.COOKIE, data: cookie.data };
  return { kind: "notIke", detail: "An answer with no proposal" };
}

// --- IKEv1 ---

/** One IKEv1 Phase 1 transform: encryption (with an AES key length), hash, authentication method, and group. */
export type V1Transform = { encr: number; keyLength?: number; hash: number; auth: number; group: number };

const V1_ENCR: Record<number, string> = { 1: "DES", 2: "IDEA", 3: "Blowfish", 4: "RC5", 5: "3DES", 6: "CAST", 7: "AES-CBC", 8: "Camellia-CBC" };
const V1_HASH: Record<number, string> = { 1: "MD5", 2: "SHA1", 3: "Tiger", 4: "SHA2-256", 5: "SHA2-384", 6: "SHA2-512" };
const V1_AUTH: Record<number, string> = { 1: "pre-shared key", 2: "DSS signatures", 3: "RSA signatures", 4: "RSA encryption", 5: "revised RSA encryption" };

/** An IKEv1 transform by name: `AES-CBC-256, SHA2-256, pre-shared key, MODP-2048 (14)`. */
export type V1Chosen = { encr: string; hash: string; auth: string; group: string };

function v1Names(transform: { encr: number; keyLength?: number; hash: number; auth: number; group: number }): V1Chosen {
  const encr = V1_ENCR[transform.encr] ?? `cipher ${transform.encr}`;
  return {
    encr: transform.keyLength ? `${encr}-${transform.keyLength}` : encr,
    hash: V1_HASH[transform.hash] ?? `hash ${transform.hash}`,
    auth: V1_AUTH[transform.auth] ?? (transform.auth >= 64221 ? "hybrid or XAUTH" : `method ${transform.auth}`),
    group: keName(transform.group),
  };
}

export function isWeakV1(chosen: V1Chosen): boolean {
  return isWeakEncryption(chosen.encr) || isWeakHash(chosen.hash) || isWeakGroup(keId(chosen.group) ?? 0);
}

/** What NerdPoll offers in IKEv1, strongest first: a responder takes the first it allows. */
export const V1_OFFER: readonly V1Transform[] = [
  { encr: 7, keyLength: 256, hash: 4, auth: 1, group: 14 },
  { encr: 7, keyLength: 256, hash: 4, auth: 3, group: 14 },
  { encr: 7, keyLength: 256, hash: 4, auth: 1, group: 19 },
  { encr: 7, keyLength: 128, hash: 4, auth: 1, group: 14 },
  { encr: 7, keyLength: 256, hash: 2, auth: 1, group: 14 },
  { encr: 7, keyLength: 128, hash: 2, auth: 1, group: 14 },
  { encr: 7, keyLength: 128, hash: 2, auth: 3, group: 14 },
  { encr: 7, keyLength: 256, hash: 2, auth: 1, group: 5 },
  { encr: 7, keyLength: 128, hash: 2, auth: 1, group: 2 },
  { encr: 5, hash: 2, auth: 1, group: 2 },
  { encr: 5, hash: 2, auth: 3, group: 2 },
  { encr: 5, hash: 1, auth: 1, group: 2 },
  { encr: 1, hash: 2, auth: 1, group: 1 },
  { encr: 1, hash: 1, auth: 1, group: 1 },
];

/**
 * Only what is broken in its cipher or its group, weakest first, to ask whether a responder still takes
 * them: a responder takes the first it allows, so its answer is the worst it takes.
 */
export const V1_WEAK_OFFER: readonly V1Transform[] = V1_OFFER.filter((transform) => {
  const names = v1Names(transform);
  return isWeakEncryption(names.encr) || isWeakGroup(transform.group);
}).toReversed();

function v1Attributes(transform: V1Transform): Buffer {
  const tv = (type: number, value: number) => Buffer.concat([u16(0x8000 | type), u16(value)]);
  return Buffer.concat([
    tv(1, transform.encr),
    ...(transform.keyLength ? [tv(14, transform.keyLength)] : []),
    tv(2, transform.hash),
    tv(3, transform.auth),
    tv(4, transform.group),
    // Lifetime: 28800 seconds, the usual default.
    tv(11, 1),
    tv(12, 28800),
  ]);
}

/**
 * The first Main Mode message of IKEv1 (RFC 2409 section 5): the ISAKMP header,
 * an SA payload with one proposal of the given transforms, and a Vendor ID.
 * No key exchange is sent: that is Main Mode's second message, never sent.
 */
export function buildMainMode(options: { cookie: Buffer; transforms: readonly V1Transform[] }): Buffer {
  if (options.cookie.length !== 8) throw new Error("An ISAKMP cookie is 8 bytes");
  const transforms = options.transforms.map((item, index) => {
    const body = Buffer.concat([Buffer.from([index + 1, 1]), u16(0), v1Attributes(item)]);
    return Buffer.concat([Buffer.from([index === options.transforms.length - 1 ? 0 : 3, 0]), u16(body.length + 4), body]);
  });
  const proposalBody = Buffer.concat([Buffer.from([1, 1, 0, options.transforms.length]), ...transforms]);
  const proposal = Buffer.concat([Buffer.from([0, 0]), u16(proposalBody.length + 4), proposalBody]);
  const saBody = Buffer.concat([u32(1), u32(1), proposal]);
  // SA (1), then Vendor ID (13).
  const sa = Buffer.concat([Buffer.from([13, 0]), u16(saBody.length + 4), saBody]);
  const vendor = Buffer.concat([Buffer.from([0, 0]), u16(IKE_VENDOR_ID.length + 4), IKE_VENDOR_ID]);
  const body = Buffer.concat([sa, vendor]);
  const header = Buffer.concat([options.cookie, Buffer.alloc(8), Buffer.from([1, 0x10, 2, 0]), u32(0), u32(28 + body.length)]);
  return Buffer.concat([header, body]);
}

export type IkeV1Reply = { kind: "sa"; chosen: V1Chosen } | { kind: "notify"; type: number } | { kind: "notIke"; detail: string };

/** A responder's answer to the first Main Mode message; null when it is for another cookie. */
export function readMainModeReply(datagram: Buffer, cookie: Buffer): IkeV1Reply | null {
  if (datagram.length < 28) return { kind: "notIke", detail: "Too short to be IKE" };
  if (datagram[17]! >> 4 !== 1) return { kind: "notIke", detail: "Not IKEv1" };
  if (!datagram.subarray(0, 8).equals(cookie)) return null;
  const length = datagram.readUInt32BE(24);
  if (length < 28 || length > datagram.length) return { kind: "notIke", detail: "An IKE message of an impossible length" };
  const payloads = walk(datagram.subarray(0, length), datagram[16]!, 28);
  if (!payloads) return { kind: "notIke", detail: "An IKE message that cannot be read" };
  const notify = payloads.find((item) => item.type === 11 && item.body.length >= 8);
  if (notify) return { kind: "notify", type: notify.body.readUInt16BE(6) };
  const sa = payloads.find((item) => item.type === 1);
  if (!sa || sa.body.length < 8 + 8 + 8) return { kind: "notIke", detail: "An answer with no proposal" };
  // DOI (4), situation (4), then the proposal payload: header (4), number, protocol, SPI size, transform count, SPI.
  const proposal = sa.body.subarray(8);
  const spiSize = proposal[6]!;
  const transformAt = 8 + spiSize;
  if (proposal.length < transformAt + 8) return { kind: "notIke", detail: "A chosen proposal that cannot be read" };
  const transformLength = proposal.readUInt16BE(transformAt + 2);
  const end = Math.min(transformAt + transformLength, proposal.length);
  const values: Record<number, number> = {};
  for (let at = transformAt + 8; at + 4 <= end; ) {
    const head = proposal.readUInt16BE(at);
    if (head & 0x8000) {
      values[head & 0x7fff] = proposal.readUInt16BE(at + 2);
      at += 4;
    } else {
      at += 4 + proposal.readUInt16BE(at + 2);
    }
  }
  if (!values[1]) return { kind: "notIke", detail: "A chosen proposal that cannot be read" };
  return { kind: "sa", chosen: v1Names({ encr: values[1], keyLength: values[14], hash: values[2] ?? 0, auth: values[3] ?? 0, group: values[4] ?? 0 }) };
}

// --- What NerdPoll offers in IKEv2 ---

const AEAD_ENCR: EncrOffer[] = [{ id: 20, keyLength: 256 }, { id: 20, keyLength: 128 }, { id: 28 }];
const CBC_ENCR: EncrOffer[] = [{ id: 12, keyLength: 256 }, { id: 12, keyLength: 128 }, { id: 3 }, { id: 2 }];
const PRFS = [7, 6, 5, 2, 1];
const INTEGS = [14, 13, 12, 2, 1];
/** Groups offered and asked about, strongest first. 17 and 18 are left out: their keys are large and no gateway takes only them. */
const GROUPS = [31, 19, 20, 21, 32, 16, 15, 14, 5, 2, 1];
const ML_KEM = [36, 35, 37];

/**
 * The first IKE_SA_INIT's proposals: AEAD with ML-KEM as an additional key
 * exchange; the same without it, for a responder that does not know RFC 9370;
 * and CBC with integrity. Each offers every group, so a responder answers
 * with its choice, or asks for its group by INVALID_KE_PAYLOAD.
 */
export function broadProposals(): IkeProposal[] {
  return [
    { encr: AEAD_ENCR, prf: PRFS, integ: [], ke: GROUPS, addke: [...ML_KEM, 0] },
    { encr: AEAD_ENCR, prf: PRFS, integ: [], ke: GROUPS },
    { encr: CBC_ENCR, prf: PRFS, integ: INTEGS, ke: GROUPS },
  ];
}

function encrOffer(name: string): EncrOffer | null {
  for (const offer of [...AEAD_ENCR, ...CBC_ENCR]) if (encrName(offer.id, offer.keyLength) === name) return offer;
  return null;
}

function idOf(names: Record<number, string>, name: string): number | null {
  const found = Object.entries(names).find(([, value]) => value === name);
  return found ? Number(found[0]) : null;
}

/** One question about one transform: a proposal that differs from what the responder chose in that transform alone. */
export type IkeQuestion = { kind: "encr" | "prf" | "integ" | "ke" | "addke"; name: string; proposal: IkeProposal; keGroup: number };

/** Each transform NerdPoll asks about, with what the responder chose for the rest. */
export function questions(chosen: IkeChosen): IkeQuestion[] {
  const out: IkeQuestion[] = [];
  const encr = encrOffer(chosen.encr);
  const prf = idOf(PRF_NAMES, chosen.prf);
  const integ = chosen.integ ? idOf(INTEG_NAMES, chosen.integ) : null;
  const ke = keId(chosen.ke);
  if (!encr || prf === null || ke === null || !GROUPS.includes(ke)) return out;
  const base = (override: Partial<IkeProposal>): IkeProposal => ({ encr: [encr], prf: [prf], integ: integ === null ? [] : [integ], ke: [ke], ...override });
  for (const offer of [...AEAD_ENCR, ...CBC_ENCR]) {
    const name = encrName(offer.id, offer.keyLength);
    if (name === chosen.encr) continue;
    // A CBC cipher needs an integrity transform: the one chosen, or SHA2-256 when an AEAD cipher was chosen.
    const needs = AEAD.has(offer.id) ? [] : [integ ?? 12];
    out.push({ kind: "encr", name, proposal: base({ encr: [offer], integ: needs }), keGroup: ke });
  }
  for (const id of PRFS) if (prfName(id) !== chosen.prf) out.push({ kind: "prf", name: prfName(id), proposal: base({ prf: [id] }), keGroup: ke });
  // Integrity only matters with a CBC cipher: ask with the chosen one, or with AES-CBC-256 when the responder chose AEAD.
  const cbc = encr && !AEAD.has(encr.id) ? encr : CBC_ENCR[0]!;
  for (const id of INTEGS) if (integName(id) !== chosen.integ) out.push({ kind: "integ", name: integName(id), proposal: base({ encr: [cbc], integ: [id] }), keGroup: ke });
  for (const id of GROUPS) if (id !== ke) out.push({ kind: "ke", name: keName(id), proposal: base({ ke: [id] }), keGroup: id });
  if (chosen.addke.length === 0) for (const id of ML_KEM) out.push({ kind: "addke", name: keName(id), proposal: base({ addke: [id] }), keGroup: ke });
  return out;
}

/** What NerdPoll found on an IKE port: which versions answered and what each takes. Stored with the endpoint. */
export type IkeFound = {
  /** IKEv2 and IKEv1, as they answered. */
  versions: ("IKEv2" | "IKEv1")[];
  /** UDP 4500, where IKE starts with the non-ESP marker. */
  natT: boolean;
  /** What the responder chose from the first IKE_SA_INIT; null when it chose nothing. */
  chosen: IkeChosen | null;
  /** Each transform it takes, the chosen ones included, when NerdPoll asked about each. */
  accepted: { encr: string[]; prf: string[]; integ: string[]; ke: string[]; addke: string[] };
  /** NerdPoll asked about each transform (one IKE_SA_INIT each). */
  enumerated: boolean;
  /** Some questions got no answer, so the accepted lists may be short. */
  incomplete: boolean;
  /** IKEv1 Main Mode: what it chose from NerdPoll's offer, and from the weak transforms alone. */
  v1: { chosen: V1Chosen | null; weak: V1Chosen | null } | null;
  /** It offers or took an ML-KEM key exchange. */
  postQuantum: boolean;
  /** What else it said: a cookie asked for, a group wanted, a proposal refused. */
  notes: string[];
};

/** One UDP conversation, as the crypto probe gives it (probe.ts). */
export type IkeSession = {
  send(datagram: Buffer): Promise<void>;
  receive(waitMs: number): Promise<Buffer | null | "refused">;
};

export type IkeOptions = {
  timeoutMs: number;
  /** One datagram may be sent: false when the scan was cancelled. */
  take: () => Promise<boolean>;
  /** Ask about each transform. */
  enumerate: boolean;
};

type Exchange = { reply: IkeV2Reply | null; sent: number; refused: boolean };

/** Send an IKE_SA_INIT and wait for the answer to it, answering a COOKIE and an INVALID_KE_PAYLOAD once each. */
async function saInit(session: IkeSession, proposals: IkeProposal[], keGroup: number, options: IkeOptions, natT: boolean, attempts: number): Promise<Exchange> {
  let sent = 0;
  let cookie: Buffer | undefined;
  let group = keGroup;
  let spi = randomBytes(8);
  let retriedKe = false;
  for (let round = 0; round < 4; round += 1) {
    let reply: IkeV2Reply | null = null;
    for (let attempt = 0; attempt < attempts && !reply; attempt += 1) {
      if (!(await options.take())) return { reply: null, sent, refused: false };
      await session.send(buildSaInit({ spi, proposals, keGroup: group, cookie, natT }));
      sent += 1;
      const deadline = Date.now() + options.timeoutMs;
      while (!reply && Date.now() < deadline) {
        const datagram = await session.receive(deadline - Date.now());
        if (datagram === "refused") return { reply: null, sent, refused: true };
        if (datagram === null) break;
        reply = readSaInitReply(datagram, spi, natT);
      }
    }
    if (!reply) return { reply: null, sent, refused: false };
    if (reply.kind === "notify" && reply.type === NOTIFY.COOKIE && !cookie && reply.data.length > 0 && reply.data.length <= 64) {
      cookie = Buffer.from(reply.data);
      continue;
    }
    if (reply.kind === "notify" && reply.type === NOTIFY.INVALID_KE_PAYLOAD && !retriedKe && reply.data.length >= 2) {
      const wanted = reply.data.readUInt16BE(0);
      if (!proposals.some((proposal) => proposal.ke.includes(wanted)) || wanted === group) return { reply, sent, refused: false };
      retriedKe = true;
      group = wanted;
      cookie = undefined;
      spi = randomBytes(8);
      continue;
    }
    return { reply, sent, refused: false };
  }
  return { reply: null, sent, refused: false };
}

async function mainMode(session: IkeSession, transforms: readonly V1Transform[], options: IkeOptions, attempts: number): Promise<{ reply: IkeV1Reply | null; sent: number; refused: boolean }> {
  const cookie = randomBytes(8);
  let sent = 0;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (!(await options.take())) return { reply: null, sent, refused: false };
    await session.send(buildMainMode({ cookie, transforms }));
    sent += 1;
    const deadline = Date.now() + options.timeoutMs;
    while (Date.now() < deadline) {
      const datagram = await session.receive(deadline - Date.now());
      if (datagram === "refused") return { reply: null, sent, refused: true };
      if (datagram === null) break;
      const reply = readMainModeReply(datagram, cookie);
      if (reply) return { reply, sent, refused: false };
    }
  }
  return { reply: null, sent, refused: false };
}

export type IkeInventory = {
  found: IkeFound | null;
  /** Datagrams sent. */
  messages: number;
  /** answered: an IKE answer; silent: none at all; refused: ICMP said the port is closed; other: something that is not IKE answered. */
  status: "answered" | "silent" | "refused" | "other";
  note: string;
};

/**
 * What a VPN gateway takes on one UDP port: one broad IKE_SA_INIT, then (with
 * enumerate) one IKE_SA_INIT per other transform, then IKEv1 Main Mode on
 * UDP 500. A port that does not answer is silent, never closed: UDP gives no
 * other sign, and a gateway may answer only peers it knows.
 */
export async function inventoryIke(session: IkeSession, port: number, options: IkeOptions): Promise<IkeInventory> {
  const natT = port === 4500;
  let messages = 0;
  const notes: string[] = [];
  const first = await saInit(session, broadProposals(), 19, options, natT, 2);
  messages += first.sent;
  if (first.refused) return { found: null, messages, status: "refused", note: "Closed: the host said the port is unreachable" };
  const found: IkeFound = {
    versions: [],
    natT,
    chosen: null,
    accepted: { encr: [], prf: [], integ: [], ke: [], addke: [] },
    enumerated: false,
    incomplete: false,
    v1: null,
    postQuantum: false,
    notes,
  };
  let other = "";
  const reply = first.reply;
  if (reply?.kind === "sa") {
    found.versions.push("IKEv2");
    found.chosen = reply.chosen;
    const add = (kind: keyof IkeFound["accepted"], name: string) => {
      if (name && !found.accepted[kind].includes(name)) found.accepted[kind].push(name);
    };
    add("encr", reply.chosen.encr);
    add("prf", reply.chosen.prf);
    add("integ", reply.chosen.integ);
    add("ke", reply.chosen.ke);
    for (const name of reply.chosen.addke) add("addke", name);
    if (options.enumerate) {
      found.enumerated = true;
      for (const question of questions(reply.chosen)) {
        const asked = await saInit(session, [question.proposal], question.keGroup, options, natT, 1);
        messages += asked.sent;
        if (asked.sent === 0) break;
        if (!asked.reply) found.incomplete = true;
        else if (asked.reply.kind === "sa") add(question.kind, question.name);
      }
    }
  } else if (reply?.kind === "notify") {
    if (reply.type === NOTIFY.INVALID_MAJOR_VERSION) notes.push("IKEv2 refused: INVALID_MAJOR_VERSION");
    else {
      found.versions.push("IKEv2");
      notes.push(
        reply.type === NOTIFY.NO_PROPOSAL_CHOSEN
          ? "IKEv2: no proposal chosen from NerdPoll's offer"
          : reply.type === NOTIFY.INVALID_KE_PAYLOAD
            ? `IKEv2: it asked for key exchange ${reply.data.length >= 2 ? keName(reply.data.readUInt16BE(0)) : "(unreadable)"}, which NerdPoll does not offer`
            : `IKEv2: ${notifyName(reply.type)}`,
      );
    }
  } else if (reply?.kind === "ikev1") {
    notes.push("IKEv2 answered in IKEv1");
  } else if (reply?.kind === "notIke") {
    other = reply.detail;
  }
  // IKEv1 lives on UDP 500; on 4500 it only follows NAT detection in a Main Mode already under way.
  if (!natT) {
    const v1 = await mainMode(session, V1_OFFER, options, found.versions.length > 0 || reply ? 1 : 2);
    messages += v1.sent;
    if (v1.reply?.kind === "sa") {
      found.versions.push("IKEv1");
      found.v1 = { chosen: v1.reply.chosen, weak: isWeakV1(v1.reply.chosen) ? v1.reply.chosen : null };
      // The worst it still takes, even when its first choice is weak already: SHA-1 with AES is not DES with MODP-768.
      if (options.enumerate) {
        const weak = await mainMode(session, V1_WEAK_OFFER, options, 1);
        messages += weak.sent;
        if (weak.reply?.kind === "sa") found.v1.weak = weak.reply.chosen;
      }
    } else if (v1.reply?.kind === "notify") {
      if (v1.reply.type === 14) {
        found.versions.push("IKEv1");
        found.v1 = { chosen: null, weak: null };
        notes.push("IKEv1: no proposal chosen from NerdPoll's offer");
      }
    } else if (v1.reply?.kind === "notIke" && !other) {
      other = v1.reply.detail;
    }
  }
  found.postQuantum = found.accepted.addke.length > 0 || found.accepted.ke.some((name) => isPostQuantumKe(keId(name) ?? 0));
  if (found.versions.length === 0) {
    if (other) return { found: null, messages, status: "other", note: `Answered, but not IKE: ${other.charAt(0).toLowerCase()}${other.slice(1)}` };
    return { found: null, messages, status: "silent", note: "No answer: open or filtered, UDP cannot tell" };
  }
  const summary = found.chosen
    ? `${found.versions.join(" and ")}; chose ${[found.chosen.encr, found.chosen.prf, found.chosen.integ, found.chosen.ke, ...found.chosen.addke].filter(Boolean).join(", ")}`
    : found.versions.join(" and ");
  return { found, messages, status: "answered", note: summary };
}
