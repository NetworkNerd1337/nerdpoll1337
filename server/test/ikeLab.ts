import { createSocket, type Socket } from "node:dgram";
import { randomBytes } from "node:crypto";
import { encrName, integName, prfName, proposalBytes, type EncrOffer } from "../src/crypto/ike.js";

/**
 * A lab VPN gateway (#93): it answers IKE_SA_INIT and the first Main Mode
 * message as a gateway configured with `spec` would, from its own list of
 * what it takes, and goes no further. It holds no keys and makes no SA: the
 * crypto scan never sends a second message. Tests and the lab run it on
 * 127.0.0.1 only.
 */
export type IkeResponderSpec = {
  /** IKEv2: what it takes, most preferred first; cookie: it asks each new initiator for a cookie first. */
  v2?: { encr: string[]; prf: string[]; integ: string[]; ke: number[]; addke?: number[]; cookie?: boolean };
  /** IKEv1 Main Mode: the transforms it takes, as `encr/hash/group`, such as `3DES/SHA1/2`. */
  v1?: string[];
  /** UDP 4500: messages start with the non-ESP marker. */
  natT?: boolean;
};

type Offer = { type: number; id: number; keyLength?: number };
type RequestProposal = { encr: EncrOffer[]; prf: number[]; integ: number[]; ke: number[]; addke: number[] | null };

function u16(value: number): Buffer {
  const out = Buffer.alloc(2);
  out.writeUInt16BE(value);
  return out;
}

function u32(value: number): Buffer {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value);
  return out;
}

function payloads(message: Buffer, first: number): { type: number; body: Buffer }[] {
  const out: { type: number; body: Buffer }[] = [];
  let next = first;
  let at = 28;
  while (next !== 0 && at + 4 <= message.length) {
    const length = message.readUInt16BE(at + 2);
    if (length < 4) break;
    out.push({ type: next, body: message.subarray(at + 4, at + length) });
    next = message[at]!;
    at += length;
  }
  return out;
}

/** The transforms of an SA payload: its proposals, or (IKEv1) the attribute values of each transform. */
function readProposals(sa: Buffer): RequestProposal[] {
  const out: RequestProposal[] = [];
  let at = 0;
  while (at + 8 <= sa.length) {
    const length = sa.readUInt16BE(at + 2);
    const spiSize = sa[at + 6]!;
    const count = sa[at + 7]!;
    const proposal: RequestProposal = { encr: [], prf: [], integ: [], ke: [], addke: null };
    let t = at + 8 + spiSize;
    for (let index = 0; index < count && t + 8 <= at + length; index += 1) {
      const size = sa.readUInt16BE(t + 2);
      const offer: Offer = { type: sa[t + 4]!, id: sa.readUInt16BE(t + 6) };
      if (size >= 12 && sa.readUInt16BE(t + 8) === 0x800e) offer.keyLength = sa.readUInt16BE(t + 10);
      if (offer.type === 1) proposal.encr.push({ id: offer.id, keyLength: offer.keyLength });
      else if (offer.type === 2) proposal.prf.push(offer.id);
      else if (offer.type === 3) proposal.integ.push(offer.id);
      else if (offer.type === 4) proposal.ke.push(offer.id);
      else if (offer.type === 6) (proposal.addke ??= []).push(offer.id);
      t += size;
    }
    out.push(proposal);
    if (sa[at] === 0) break;
    at += length;
  }
  return out;
}

const AEAD = /GCM|CCM|ChaCha/;

function choose(spec: NonNullable<IkeResponderSpec["v2"]>, proposal: RequestProposal) {
  const encr = spec.encr.map((name) => proposal.encr.find((offer) => encrName(offer.id, offer.keyLength) === name)).find(Boolean);
  const prf = spec.prf.map((name) => proposal.prf.find((id) => prfName(id) === name)).find((id) => id !== undefined);
  const ke = spec.ke.find((id) => proposal.ke.includes(id));
  if (!encr || prf === undefined || ke === undefined) return null;
  let integ: number | undefined;
  if (!AEAD.test(encrName(encr.id))) {
    integ = spec.integ.map((name) => proposal.integ.find((id) => integName(id) === name)).find((id) => id !== undefined);
    if (integ === undefined) return null;
  }
  let addke: number | undefined;
  if (proposal.addke) {
    addke = (spec.addke ?? []).find((id) => proposal.addke!.includes(id));
    if (addke === undefined) {
      if (!proposal.addke.includes(0)) return null;
      addke = 0;
    }
  }
  return { encr, prf, integ, ke, addke };
}

function v2Reply(request: Buffer, spec: NonNullable<IkeResponderSpec["v2"]>, cookie: Buffer): Buffer | null {
  const items = payloads(request, request[16]!);
  const sa = items.find((item) => item.type === 33);
  const keGroup = items.find((item) => item.type === 34)?.body.readUInt16BE(0);
  const hasCookie = items.some((item) => item.type === 41 && item.body.readUInt16BE(2) === 16390 && item.body.subarray(4).equals(cookie));
  if (!sa) return null;
  const reply = (parts: { type: number; body: Buffer }[]) => {
    const body = Buffer.concat(parts.map((part, index) => Buffer.concat([Buffer.from([parts[index + 1]?.type ?? 0, 0]), u16(part.body.length + 4), part.body])));
    return Buffer.concat([request.subarray(0, 8), randomBytes(8), Buffer.from([parts[0]!.type, 0x20, 34, 0x20]), u32(0), u32(28 + body.length), body]);
  };
  const notify = (type: number, data: Buffer) => reply([{ type: 41, body: Buffer.concat([Buffer.from([0, 0]), u16(type), data]) }]);
  const chosen = readProposals(sa.body).map((proposal) => choose(spec, proposal)).find(Boolean);
  if (!chosen) return notify(14, Buffer.alloc(0));
  if (spec.cookie && !hasCookie) return notify(16390, cookie);
  if (keGroup !== chosen.ke) return notify(17, u16(chosen.ke));
  const proposal = proposalBytes(
    {
      encr: [chosen.encr],
      prf: [chosen.prf],
      integ: chosen.integ === undefined ? [] : [chosen.integ],
      ke: [chosen.ke],
      addke: chosen.addke === undefined ? undefined : [chosen.addke],
    },
    1,
    true,
  );
  return reply([
    { type: 33, body: proposal },
    { type: 34, body: Buffer.concat([u16(chosen.ke), u16(0), randomBytes(32)]) },
    { type: 40, body: randomBytes(32) },
  ]);
}

const V1_ENCR: Record<number, string> = { 1: "DES", 5: "3DES", 7: "AES-CBC" };
const V1_HASH: Record<number, string> = { 1: "MD5", 2: "SHA1", 4: "SHA2-256" };

function v1Reply(request: Buffer, accept: string[]): Buffer | null {
  const sa = payloads(request, request[16]!).find((item) => item.type === 1);
  if (!sa) return null;
  const proposal = sa.body.subarray(8);
  const count = proposal[7]!;
  let at = 8 + proposal[6]!;
  let chosen: Buffer | null = null;
  for (let index = 0; index < count && at + 8 <= proposal.length; index += 1) {
    const length = proposal.readUInt16BE(at + 2);
    const values: Record<number, number> = {};
    for (let a = at + 8; a + 4 <= at + length; a += 4) values[proposal.readUInt16BE(a) & 0x7fff] = proposal.readUInt16BE(a + 2);
    const encr = `${V1_ENCR[values[1]!] ?? "?"}${values[14] ? `-${values[14]}` : ""}`;
    if (accept.includes(`${encr}/${V1_HASH[values[2]!] ?? "?"}/${values[4]}`)) {
      chosen = Buffer.from(proposal.subarray(at, at + length));
      break;
    }
    at += length;
  }
  const header = (next: number, exchange: number, body: Buffer) =>
    Buffer.concat([request.subarray(0, 8), randomBytes(8), Buffer.from([next, 0x10, exchange, 0]), u32(0), u32(28 + body.length), body]);
  if (!chosen) {
    const body = Buffer.concat([u32(1), Buffer.from([1, 0]), u16(14)]);
    return header(11, 5, Buffer.concat([Buffer.from([0, 0]), u16(body.length + 4), body]));
  }
  chosen[0] = 0;
  const proposalBody = Buffer.concat([Buffer.from([1, 1, 0, 1]), chosen]);
  const saBody = Buffer.concat([u32(1), u32(1), Buffer.from([0, 0]), u16(proposalBody.length + 4), proposalBody]);
  return header(1, 2, Buffer.concat([Buffer.from([0, 0]), u16(saBody.length + 4), saBody]));
}

/** Start a lab gateway on 127.0.0.1; it answers as `spec` says, and nothing when it does not speak what arrived. */
export async function ikeResponder(spec: IkeResponderSpec): Promise<Socket> {
  const socket = createSocket("udp4");
  const cookie = randomBytes(16);
  socket.on("error", () => undefined);
  socket.on("message", (datagram, from) => {
    let message = datagram;
    if (spec.natT) {
      if (message.length < 4 || message.readUInt32BE(0) !== 0) return;
      message = message.subarray(4);
    }
    if (message.length < 28) return;
    const major = message[17]! >> 4;
    let reply: Buffer | null = null;
    if (major === 2 && message[18] === 34 && spec.v2) reply = v2Reply(message, spec.v2, cookie);
    else if (major === 1 && message[18] === 2 && spec.v1 && !spec.natT) reply = v1Reply(message, spec.v1);
    if (reply) socket.send(spec.natT ? Buffer.concat([Buffer.alloc(4), reply]) : reply, from.port, from.address);
  });
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", resolve));
  return socket;
}

