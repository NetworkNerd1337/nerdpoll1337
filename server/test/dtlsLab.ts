import { createSocket, type Socket } from "node:dgram";
import { randomBytes } from "node:crypto";
import { DTLS_WIRE, dtlsRecord, readFragments, readRecords, type DtlsVersion } from "../src/crypto/dtls.js";

/**
 * A lab DTLS server (#93): it answers a ClientHello as a server configured
 * with `spec` would, with a HelloVerifyRequest first when it wants a cookie,
 * then its first flight: ServerHello, its certificates in fragments, and
 * ServerHelloDone. It never reads a key exchange, so no session is made.
 * Tests and the lab run it on 127.0.0.1 only.
 */
export type DtlsServerSpec = {
  /** The versions it takes. */
  versions: DtlsVersion[];
  /** DTLS 1.0 and 1.2 suites it takes, most preferred first. */
  suites: number[];
  /** DTLS 1.3 suites it takes, most preferred first. */
  tls13Suites?: number[];
  /** DER, its own certificate first. */
  chain: Buffer[];
  /** The ECDHE group it uses. */
  group?: number;
  /** It asks for a cookie before it answers. */
  cookie?: boolean;
  /** The largest handshake fragment it sends in one datagram. */
  fragment?: number;
};

function u16(value: number): Buffer {
  const out = Buffer.alloc(2);
  out.writeUInt16BE(value);
  return out;
}

function u24(value: number): Buffer {
  return Buffer.from([(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]);
}

type Hello = { version: number; cookie: Buffer; suites: number[]; supported: number[]; cookieExt: Buffer | null };

function readHello(body: Buffer): Hello | null {
  let at = 34;
  at += 1 + body[at]!;
  const cookie = body.subarray(at + 1, at + 1 + body[at]!);
  at += 1 + body[at]!;
  const suiteBytes = body.readUInt16BE(at);
  const suites: number[] = [];
  for (let index = 0; index < suiteBytes; index += 2) suites.push(body.readUInt16BE(at + 2 + index));
  at += 2 + suiteBytes;
  at += 1 + body[at]!;
  const supported: number[] = [];
  let cookieExt: Buffer | null = null;
  if (at + 2 <= body.length) {
    const end = at + 2 + body.readUInt16BE(at);
    at += 2;
    while (at + 4 <= end) {
      const type = body.readUInt16BE(at);
      const size = body.readUInt16BE(at + 2);
      const data = body.subarray(at + 4, at + 4 + size);
      if (type === 0x002b) for (let index = 1; index + 1 < data.length + 1 && index + 1 <= data[0]!; index += 2) supported.push(data.readUInt16BE(index));
      if (type === 0x002c) cookieExt = data.subarray(2);
      at += 4 + size;
    }
  }
  return { version: body.readUInt16BE(0), cookie: Buffer.from(cookie), suites, supported, cookieExt };
}

/** A handshake message cut into fragments of at most `size` bytes, each in a record of its own. */
function fragments(type: number, messageSeq: number, body: Buffer, size: number, version: number, firstSeq: number): Buffer[] {
  const out: Buffer[] = [];
  for (let offset = 0; offset === 0 || offset < body.length; offset += size) {
    const piece = body.subarray(offset, offset + size);
    const fragment = Buffer.concat([Buffer.from([type]), u24(body.length), u16(messageSeq), u24(offset), u24(piece.length), piece]);
    out.push(dtlsRecord(22, version, firstSeq + out.length, fragment));
    if (body.length === 0) break;
  }
  return out;
}

function serverHello(version: number, suite: number, extensions: Buffer): Buffer {
  return Buffer.concat([u16(version), randomBytes(32), Buffer.from([0]), u16(suite), Buffer.from([0]), u16(extensions.length), extensions]);
}

/** Start a lab DTLS server on 127.0.0.1. */
export async function dtlsServer(spec: DtlsServerSpec): Promise<Socket> {
  const socket = createSocket("udp4");
  const secret = randomBytes(16);
  socket.on("error", () => undefined);
  socket.on("message", (datagram, from) => {
    const send = (packets: Buffer[]) => {
      for (const packet of packets) socket.send(packet, from.port, from.address);
    };
    const alert = (version: number, description: number) => send([dtlsRecord(21, version, 0, Buffer.from([2, description]))]);
    const record = readRecords(datagram)?.find((item) => item.type === 22);
    const piece = record ? readFragments(record.fragment)?.find((item) => item.type === 1) : undefined;
    if (!piece) return;
    const hello = readHello(piece.data);
    if (!hello) return;
    const expected = Buffer.concat([secret, Buffer.from(from.address), u16(from.port)]).subarray(0, 20);
    if (hello.supported.includes(DTLS_WIRE["DTLSv1.3"])) {
      if (!spec.versions.includes("DTLSv1.3")) return alert(DTLS_WIRE["DTLSv1.2"], 70);
      const suite = (spec.tls13Suites ?? []).find((code) => hello.suites.includes(code));
      if (suite === undefined) return alert(DTLS_WIRE["DTLSv1.2"], 40);
      const share = Buffer.concat([u16(0x001d), u16(32), randomBytes(32)]);
      const extensions = Buffer.concat([u16(0x002b), u16(2), u16(DTLS_WIRE["DTLSv1.3"]), u16(0x0033), u16(share.length), share]);
      return send(fragments(2, 0, serverHello(DTLS_WIRE["DTLSv1.2"], suite, extensions), 1200, DTLS_WIRE["DTLSv1.2"], 0));
    }
    if (spec.cookie && !hello.cookie.equals(expected)) {
      const body = Buffer.concat([u16(DTLS_WIRE.DTLSv1), Buffer.from([expected.length]), expected]);
      return send(fragments(3, 0, body, 1200, DTLS_WIRE.DTLSv1, 0));
    }
    // DTLS counts down, so a version the client takes is one at or above its number.
    const version = (["DTLSv1.2", "DTLSv1"] as const).find((name) => spec.versions.includes(name) && DTLS_WIRE[name] >= hello.version);
    if (!version) return alert(DTLS_WIRE.DTLSv1, 70);
    const wire = DTLS_WIRE[version];
    const suite = spec.suites.find((code) => hello.suites.includes(code));
    if (suite === undefined) return alert(wire, 40);
    const size = spec.fragment ?? 1200;
    let seq = spec.cookie ? 1 : 0;
    let recordSeq = seq;
    const flight: Buffer[] = [];
    const add = (type: number, body: Buffer) => {
      const packets = fragments(type, seq, body, size, wire, recordSeq);
      flight.push(...packets);
      recordSeq += packets.length;
      seq += 1;
    };
    add(2, serverHello(wire, suite, Buffer.alloc(0)));
    const psk = [0x00a8, 0xc0a8, 0x00ae].includes(suite);
    if (!psk) {
      const list = Buffer.concat(spec.chain.map((der) => Buffer.concat([u24(der.length), der])));
      add(11, Buffer.concat([u24(list.length), list]));
    }
    if (spec.group !== undefined && [0xc0, 0xcc].includes(suite >> 8)) {
      add(12, Buffer.concat([Buffer.from([3]), u16(spec.group), Buffer.from([32]), randomBytes(32), u16(0x0403), u16(8), randomBytes(8)]));
    }
    add(14, Buffer.alloc(0));
    send(flight);
  });
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", resolve));
  return socket;
}
