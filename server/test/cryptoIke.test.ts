import type { Socket } from "node:dgram";
import { afterEach, describe, expect, it } from "vitest";
import {
  broadProposals,
  buildMainMode,
  buildSaInit,
  IKE_VENDOR_ID,
  inventoryIke,
  keyExchangeData,
  NOTIFY,
  questions,
  readMainModeReply,
  readSaInitReply,
  V1_OFFER,
  V1_WEAK_OFFER,
} from "../src/crypto/ike.js";
import { netUdpSession } from "../src/crypto/probe.js";
import { ikeResponder, type IkeResponderSpec } from "./ikeLab.js";

const SPI = Buffer.from("0102030405060708", "hex");

const open: Socket[] = [];
afterEach(() => {
  for (const socket of open.splice(0)) socket.close();
});

async function gateway(spec: IkeResponderSpec): Promise<number> {
  const socket = await ikeResponder(spec);
  open.push(socket);
  return socket.address().port;
}

async function inventory(port: number, natT = false, enumerate = true) {
  const session = await netUdpSession("127.0.0.1", port);
  let sent = 0;
  try {
    const result = await inventoryIke(session, natT ? 4500 : 500, {
      timeoutMs: 250,
      enumerate,
      take: async () => {
        sent += 1;
        return true;
      },
    });
    return { ...result, taken: sent };
  } finally {
    session.close();
  }
}

/** The payload types of a message, in order, from its header on. */
function payloadTypes(message: Buffer): number[] {
  const types: number[] = [];
  let next = message[16]!;
  let at = 28;
  while (next !== 0) {
    types.push(next);
    const length = message.readUInt16BE(at + 2);
    next = message[at]!;
    at += length;
  }
  expect(at).toBe(message.length);
  return types;
}

function payloadBody(message: Buffer, type: number): Buffer {
  let next = message[16]!;
  let at = 28;
  while (next !== 0) {
    const length = message.readUInt16BE(at + 2);
    if (next === type) return message.subarray(at + 4, at + length);
    next = message[at]!;
    at += length;
  }
  throw new Error(`no payload ${type}`);
}

describe("IKEv2 IKE_SA_INIT, by hand", () => {
  it("builds a request: its header, an SA of three proposals, the key exchange, a nonce, and NerdPoll's Vendor ID", () => {
    const message = buildSaInit({ spi: SPI, proposals: broadProposals(), keGroup: 19, nonce: Buffer.alloc(32, 7) });
    expect(message.subarray(0, 8)).toEqual(SPI);
    expect(message.subarray(8, 16)).toEqual(Buffer.alloc(8));
    // Version 2.0, IKE_SA_INIT, the initiator flag, message ID 0, and the whole length.
    expect([message[17], message[18], message[19]]).toEqual([0x20, 34, 0x08]);
    expect(message.readUInt32BE(20)).toBe(0);
    expect(message.readUInt32BE(24)).toBe(message.length);
    expect(payloadTypes(message)).toEqual([33, 34, 40, 43]);
    const ke = payloadBody(message, 34);
    expect(ke.readUInt16BE(0)).toBe(19);
    // ECP-256: x and y, 32 bytes each, without the point format byte.
    expect(ke.length - 4).toBe(64);
    expect(payloadBody(message, 40)).toEqual(Buffer.alloc(32, 7));
    expect(payloadBody(message, 43)).toEqual(IKE_VENDOR_ID);
    const sa = payloadBody(message, 33);
    // Three proposals, numbered 1 to 3, the last marked last; each for IKE (protocol 1) with no SPI.
    let at = 0;
    const proposals: number[][] = [];
    for (;;) {
      expect([sa[at + 4], sa[at + 5], sa[at + 6]]).toEqual([proposals.length + 1, 1, 0]);
      proposals.push([sa[at]!, sa[at + 7]!]);
      if (sa[at] === 0) break;
      at += sa.readUInt16BE(at + 2);
    }
    expect(proposals.map(([more]) => more)).toEqual([2, 2, 0]);
    // AEAD with ML-KEM and NONE as additional key exchanges, AEAD alone, and CBC with integrity.
    expect(proposals.map(([, count]) => count)).toEqual([3 + 5 + 11 + 4, 3 + 5 + 11, 4 + 5 + 5 + 11]);
    expect(message.length).toBeLessThan(1200);
  });

  it("puts a cookie first when the responder asked for one, and the non-ESP marker before the message on UDP 4500", () => {
    const cookie = Buffer.from("cookie-from-the-responder");
    const message = buildSaInit({ spi: SPI, proposals: broadProposals(), keGroup: 31, cookie, natT: true });
    expect(message.subarray(0, 4)).toEqual(Buffer.alloc(4));
    const ike = message.subarray(4);
    expect(payloadTypes(ike)).toEqual([41, 33, 34, 40, 43]);
    const notify = payloadBody(ike, 41);
    expect(notify.readUInt16BE(2)).toBe(NOTIFY.COOKIE);
    expect(notify.subarray(4)).toEqual(cookie);
    expect(payloadBody(ike, 34).length - 4).toBe(32);
  });

  it("makes a key exchange value of each group's size", () => {
    const sizes: Record<number, number> = { 1: 96, 2: 128, 5: 192, 14: 256, 15: 384, 16: 512, 19: 64, 20: 96, 21: 132, 31: 32, 32: 56 };
    for (const [group, size] of Object.entries(sizes)) expect(keyExchangeData(Number(group)).length, `group ${group}`).toBe(size);
    expect(() => keyExchangeData(36)).toThrow(/does not offer/);
  });

  it("reads only an answer to its own SPI, and tells a notify, IKEv1, and what is not IKE apart", () => {
    const answer = (next: number, version: number, body: Buffer, spi = SPI) => {
      const header = Buffer.concat([spi, Buffer.alloc(8, 9), Buffer.from([next, version, 34, 0x20]), Buffer.alloc(4), Buffer.alloc(4)]);
      const message = Buffer.concat([header, body]);
      message.writeUInt32BE(message.length, 24);
      return message;
    };
    const notify = (type: number, data: Buffer) => {
      const body = Buffer.concat([Buffer.from([0, 0]), Buffer.from([type >> 8, type & 0xff]), data]);
      return Buffer.concat([Buffer.from([0, 0, 0, body.length + 4]), body]);
    };
    expect(readSaInitReply(answer(41, 0x20, notify(14, Buffer.alloc(0)), Buffer.alloc(8, 1)), SPI)).toBeNull();
    expect(readSaInitReply(answer(41, 0x20, notify(14, Buffer.alloc(0))), SPI)).toEqual({ kind: "notify", type: 14, data: Buffer.alloc(0) });
    expect(readSaInitReply(answer(41, 0x20, notify(17, Buffer.from([0, 14]))), SPI)).toEqual({ kind: "notify", type: 17, data: Buffer.from([0, 14]) });
    expect(readSaInitReply(answer(41, 0x10, notify(5, Buffer.alloc(0))), SPI)).toMatchObject({ kind: "ikev1" });
    expect(readSaInitReply(Buffer.from("HTTP/1.1 400 Bad Request\r\n\r\n"), SPI)).toMatchObject({ kind: "notIke" });
    // A payload that says it is longer than the message.
    const broken = answer(41, 0x20, notify(14, Buffer.alloc(0)));
    broken.writeUInt16BE(400, 30);
    expect(readSaInitReply(broken, SPI)).toEqual({ kind: "notIke", detail: "An IKE message that cannot be read" });
    // On UDP 4500 the answer starts with the marker.
    expect(readSaInitReply(Buffer.concat([Buffer.alloc(4), answer(41, 0x20, notify(14, Buffer.alloc(0)))]), SPI, true)).toMatchObject({ kind: "notify", type: 14 });
  });

  it("asks about each other transform with what the responder chose for the rest", () => {
    const asked = questions({ encr: "AES-GCM-16-256", prf: "HMAC-SHA2-256", integ: "", ke: "ECP-256 (19)", addke: [] });
    const byKind = (kind: string) => asked.filter((question) => question.kind === kind).map((question) => question.name);
    expect(byKind("encr")).toEqual(["AES-GCM-16-128", "ChaCha20-Poly1305", "AES-CBC-256", "AES-CBC-128", "3DES", "DES"]);
    expect(byKind("prf")).toEqual(["HMAC-SHA2-512", "HMAC-SHA2-384", "HMAC-SHA1", "HMAC-MD5"]);
    expect(byKind("integ")).toEqual(["HMAC-SHA2-512-256", "HMAC-SHA2-384-192", "HMAC-SHA2-256-128", "HMAC-SHA1-96", "HMAC-MD5-96"]);
    expect(byKind("ke")).toHaveLength(10);
    expect(byKind("addke")).toEqual(["ML-KEM-768 (36)", "ML-KEM-512 (35)", "ML-KEM-1024 (37)"]);
    // Each question is one proposal: a CBC cipher with an integrity transform, a group with its own key exchange.
    const cbc = asked.find((question) => question.name === "3DES")!;
    expect(cbc.proposal).toEqual({ encr: [{ id: 3 }], prf: [5], integ: [12], ke: [19] });
    const group = asked.find((question) => question.name === "MODP-1024 (2)")!;
    expect(group.keGroup).toBe(2);
    expect(asked.length).toBe(28);
  });
});

describe("IKEv1 Main Mode, by hand", () => {
  it("builds the first message: one proposal of the transforms, strongest first, and a Vendor ID; no key exchange", () => {
    const cookie = Buffer.alloc(8, 3);
    const message = buildMainMode({ cookie, transforms: V1_OFFER });
    expect([message[16], message[17], message[18], message[19]]).toEqual([1, 0x10, 2, 0]);
    expect(message.readUInt32BE(24)).toBe(message.length);
    expect(payloadTypes(message)).toEqual([1, 13]);
    const sa = payloadBody(message, 1);
    // DOI IPsec, identity only; one ISAKMP proposal with every transform.
    expect(sa.readUInt32BE(0)).toBe(1);
    expect(sa.readUInt32BE(4)).toBe(1);
    expect(sa[8 + 7]).toBe(V1_OFFER.length);
    expect(V1_WEAK_OFFER.length).toBeGreaterThan(3);
    expect(V1_WEAK_OFFER.every((transform) => transform.encr !== 7 || transform.hash !== 4)).toBe(true);
    // Weakest first: DES with MODP-768 leads, and nothing weak only by its hash is asked about.
    expect(V1_WEAK_OFFER[0]).toMatchObject({ encr: 1, group: 1 });
    expect(V1_WEAK_OFFER.some((transform) => transform.encr === 7 && [14, 19].includes(transform.group))).toBe(false);
    expect(readMainModeReply(message, Buffer.alloc(8, 4))).toBeNull();
  });
});

describe("a VPN gateway's IKE, from the lab", () => {
  it("reads a modern gateway: a cookie first, its own group by INVALID_KE_PAYLOAD, then what it chose and each transform it takes", async () => {
    const port = await gateway({
      v2: { encr: ["AES-GCM-16-256", "AES-GCM-16-128"], prf: ["HMAC-SHA2-512", "HMAC-SHA2-256"], integ: [], ke: [31, 19, 20], addke: [36], cookie: true },
    });
    const result = await inventory(port);
    expect(result.status).toBe("answered");
    expect(result.found).toMatchObject({
      versions: ["IKEv2"],
      natT: false,
      chosen: { encr: "AES-GCM-16-256", prf: "HMAC-SHA2-512", integ: "", ke: "Curve25519 (31)", addke: ["ML-KEM-768 (36)"] },
      enumerated: true,
      incomplete: false,
      v1: null,
      postQuantum: true,
    });
    expect(result.found!.accepted).toEqual({
      encr: ["AES-GCM-16-256", "AES-GCM-16-128"],
      prf: ["HMAC-SHA2-512", "HMAC-SHA2-256"],
      integ: [],
      ke: ["Curve25519 (31)", "ECP-256 (19)", "ECP-384 (20)"],
      addke: ["ML-KEM-768 (36)"],
    });
    expect(result.note).toBe("IKEv2; chose AES-GCM-16-256, HMAC-SHA2-512, Curve25519 (31), ML-KEM-768 (36)");
    // Every datagram went through take(), the scan's pacer.
    expect(result.taken).toBe(result.messages);
  });

  it("reads an old gateway that still takes 3DES, MD5, SHA-1, and groups 2 and 5, in IKEv2 and IKEv1", async () => {
    const port = await gateway({
      v2: {
        encr: ["AES-CBC-256", "3DES"],
        prf: ["HMAC-SHA2-256", "HMAC-SHA1"],
        integ: ["HMAC-SHA2-256-128", "HMAC-SHA1-96", "HMAC-MD5-96"],
        ke: [14, 5, 2],
      },
      v1: ["AES-CBC-256/SHA2-256/14", "3DES/SHA1/2"],
    });
    const result = await inventory(port);
    const found = result.found!;
    expect(found.versions).toEqual(["IKEv2", "IKEv1"]);
    expect(found.chosen).toEqual({ encr: "AES-CBC-256", prf: "HMAC-SHA2-256", integ: "HMAC-SHA2-256-128", ke: "MODP-2048 (14)", addke: [] });
    expect(found.accepted.encr).toEqual(["AES-CBC-256", "3DES"]);
    expect(found.accepted.prf).toEqual(["HMAC-SHA2-256", "HMAC-SHA1"]);
    expect(found.accepted.integ).toEqual(["HMAC-SHA2-256-128", "HMAC-SHA1-96", "HMAC-MD5-96"]);
    expect(found.accepted.ke).toEqual(["MODP-2048 (14)", "MODP-1536 (5)", "MODP-1024 (2)"]);
    expect(found.postQuantum).toBe(false);
    // IKEv1 chose the strong transform first, then, asked about the weak ones alone, weakest first, took 3DES with SHA-1
    // and group 2; it takes any authentication, so the first of NerdPoll's two for that transform, RSA signatures.
    expect(found.v1).toEqual({
      chosen: { encr: "AES-CBC-256", hash: "SHA2-256", auth: "pre-shared key", group: "MODP-2048 (14)" },
      weak: { encr: "3DES", hash: "SHA1", auth: "RSA signatures", group: "MODP-1024 (2)" },
    });
  });

  it("reads a gateway that speaks IKEv1 only, waiting out its silence to IKEv2", async () => {
    const port = await gateway({ v1: ["3DES/SHA1/2", "DES/MD5/1"] });
    const result = await inventory(port);
    // Its first choice from NerdPoll's offer, strongest first, is 3DES; asked about the weak ones alone, weakest first, it takes DES with MD5.
    expect(result.found).toMatchObject({
      versions: ["IKEv1"],
      chosen: null,
      v1: {
        chosen: { encr: "3DES", hash: "SHA1", auth: "pre-shared key", group: "MODP-1024 (2)" },
        weak: { encr: "DES", hash: "MD5", auth: "pre-shared key", group: "MODP-768 (1)" },
      },
    });
    // Two IKE_SA_INITs (the second after silence) and two Main Mode messages.
    expect(result.messages).toBe(4);
  });

  it("reads UDP 4500 with the non-ESP marker, without IKEv1 and without asking about each transform", async () => {
    const port = await gateway({ v2: { encr: ["ChaCha20-Poly1305"], prf: ["HMAC-SHA2-384"], integ: [], ke: [19] }, natT: true });
    const result = await inventory(port, true, false);
    expect(result.found).toMatchObject({ versions: ["IKEv2"], natT: true, enumerated: false, chosen: { encr: "ChaCha20-Poly1305", ke: "ECP-256 (19)" } });
    expect(result.messages).toBe(1);
  });

  it("records a gateway that takes nothing NerdPoll offers, and calls a port that never answers silent, not closed", async () => {
    const strict = await gateway({ v2: { encr: ["AES-CCM-16-256"], prf: ["HMAC-SHA2-256"], integ: [], ke: [19] } });
    const refused = await inventory(strict);
    expect(refused.found).toMatchObject({ versions: ["IKEv2"], chosen: null, notes: ["IKEv2: no proposal chosen from NerdPoll's offer"] });
    expect(refused.note).toBe("IKEv2");
    const quiet = await gateway({});
    const silent = await inventory(quiet);
    expect(silent).toMatchObject({ found: null, status: "silent", note: "No answer: open or filtered, UDP cannot tell" });
    // IKEv2 twice and Main Mode twice: each tried again once, as a lost datagram would need.
    expect(silent.messages).toBe(4);
  });

  it("stops sending the moment the scan is cancelled", async () => {
    const port = await gateway({ v2: { encr: ["AES-GCM-16-256"], prf: ["HMAC-SHA2-256"], integ: [], ke: [19] } });
    const session = await netUdpSession("127.0.0.1", port);
    let left = 2;
    const result = await inventoryIke(session, 500, { timeoutMs: 250, enumerate: true, take: async () => left-- > 0 });
    session.close();
    expect(result.messages).toBe(2);
    expect(result.found?.versions).toEqual(["IKEv2"]);
  });
});
