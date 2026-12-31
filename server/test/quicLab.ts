import { createHash, createPublicKey, diffieHellman, generateKeyPairSync, randomBytes } from "node:crypto";
import { createSocket, type Socket } from "node:dgram";
import {
  CryptoStream,
  QUIC,
  QUIC_SUITES,
  RETRY_RANDOM,
  cryptoFrame,
  handshakeKeys,
  initialKeys,
  openPacket,
  readFrames,
  readPackets,
  sealPacket,
  type PacketKeys,
  type QuicVersion,
} from "../src/crypto/quic.js";

/**
 * A lab QUIC server (#332): it answers a client's first packets as a server
 * configured with `spec` would, up to its certificate, with a Retry first
 * when it wants to know the address is real. It signs nothing and never reads
 * a Finished, so no connection is made. Tests and the lab run it on 127.0.0.1
 * only.
 */
export type QuicServerSpec = {
  versions: number[];
  /** Suites and groups it takes, most preferred first. */
  suites: number[];
  groups: number[];
  /** The application protocols it takes; it refuses a client that has none of them. */
  alpn?: string[];
  /** DER, its own certificate first. */
  chain: Buffer[];
  /** Check the address with a Retry first. */
  retry?: boolean;
  /** It never lists its versions: a packet of an unknown version is dropped. */
  quiet?: boolean;
  /** Bytes it sends before the client has answered, as a server that keeps to three times what it received does. */
  hold?: number;
};

const u16 = (value: number) => Buffer.from([value >> 8, value & 0xff]);
const u24 = (value: number) => Buffer.from([value >> 16, (value >> 8) & 0xff, value & 0xff]);
const u32 = (value: number) => {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value);
  return out;
};
const prefixed = (bytes: Buffer) => Buffer.concat([Buffer.from([bytes.length]), bytes]);
const extension = (type: number, body: Buffer) => Buffer.concat([u16(type), u16(body.length), body]);
const message = (type: number, body: Buffer) => Buffer.concat([Buffer.from([type]), u24(body.length), body]);

type Hello = { suites: number[]; groups: number[]; alpn: string[]; shares: Map<number, Buffer>; servername: string };

function readHello(body: Buffer): Hello {
  const out: Hello = { suites: [], groups: [], alpn: [], shares: new Map(), servername: "" };
  const list = (data: Buffer) => Array.from({ length: data.readUInt16BE(0) / 2 }, (_, index) => data.readUInt16BE(2 + index * 2));
  let at = 35 + body[34]!;
  out.suites = list(body.subarray(at));
  at += 2 + body.readUInt16BE(at);
  at += 1 + body[at]! + 2;
  while (at + 4 <= body.length) {
    const type = body.readUInt16BE(at);
    const data = body.subarray(at + 4, at + 4 + body.readUInt16BE(at + 2));
    at += 4 + data.length;
    if (type === 0x000a) out.groups = list(data);
    if (type === 0x0000) out.servername = data.subarray(5).toString("ascii");
    if (type === 0x0010) for (let p = 2; p < data.length; p += 1 + data[p]!) out.alpn.push(data.subarray(p + 1, p + 1 + data[p]!).toString("ascii"));
    if (type === 0x0033) for (let p = 2; p < data.length; p += 4 + data.readUInt16BE(p + 2)) out.shares.set(data.readUInt16BE(p), data.subarray(p + 4, p + 4 + data.readUInt16BE(p + 2)));
  }
  return out;
}

const CURVES: Record<number, string> = { 0x0017: "P-256", 0x0018: "P-384", 0x0019: "P-521" };

/** The server's half of a key exchange. */
function agree(group: number, peer: Buffer): { share: Buffer; secret: Buffer } {
  if (group === 0x001d) {
    const pair = generateKeyPairSync("x25519");
    const publicKey = createPublicKey({ key: { kty: "OKP", crv: "X25519", x: peer.toString("base64url") }, format: "jwk" });
    return { share: Buffer.from(pair.publicKey.export({ format: "jwk" }).x!, "base64url"), secret: diffieHellman({ privateKey: pair.privateKey, publicKey }) };
  }
  const crv = CURVES[group]!;
  const pair = generateKeyPairSync("ec", { namedCurve: crv });
  const half = (peer.length - 1) / 2;
  const publicKey = createPublicKey({ key: { kty: "EC", crv, x: peer.subarray(1, 1 + half).toString("base64url"), y: peer.subarray(1 + half).toString("base64url") }, format: "jwk" });
  const own = pair.publicKey.export({ format: "jwk" });
  return { share: Buffer.concat([Buffer.from([4]), Buffer.from(own.x!, "base64url"), Buffer.from(own.y!, "base64url")]), secret: diffieHellman({ privateKey: pair.privateKey, publicKey }) };
}

type Connection = {
  version: QuicVersion;
  client: Buffer;
  id: Buffer;
  keys: { client: PacketKeys; server: PacketKeys };
  stream: CryptoStream;
  numbers: { initial: number; handshake: number };
  asked: Buffer[];
  server: PacketKeys | null;
  peer: PacketKeys | null;
  rest: Buffer[];
  answered: boolean;
};

export type QuicServer = Socket & { seen: { hellos: Hello[]; closed: number; finished: number } };

export function quicServer(spec: QuicServerSpec): Promise<QuicServer> {
  const socket = createSocket("udp4") as QuicServer;
  socket.seen = { hellos: [], closed: 0, finished: 0 };
  const connections = new Map<string, Connection>();
  const token = randomBytes(24);
  socket.on("message", (datagram, from) => {
    const reply = (data: Buffer) => socket.send(data, from.port, from.address);
    const wire = datagram.length > 6 ? datagram.readUInt32BE(1) : 0;
    const known = (Object.keys(QUIC) as QuicVersion[]).find((name) => QUIC[name].wire === wire && spec.versions.includes(wire));
    if (!known) {
      if (spec.quiet || datagram.length < 1200) return;
      const destination = datagram.subarray(6, 6 + datagram[5]!);
      const source = datagram.subarray(7 + destination.length, 7 + destination.length + datagram[6 + destination.length]!);
      reply(Buffer.concat([Buffer.from([0x80]), u32(0), prefixed(source), prefixed(destination), u32(0x3a4a5a6a), ...spec.versions.map(u32)]));
      return;
    }
    for (const packet of readPackets(datagram) ?? []) {
      if (packet.kind !== "initial" && packet.kind !== "handshake") continue;
      const key = `${from.port}`;
      let connection = connections.get(key);
      if (packet.kind === "initial" && spec.retry && !packet.token.equals(token)) {
        // The integrity tag is not made: NerdPoll does not check it.
        reply(Buffer.concat([Buffer.from([0xc0 | (QUIC[known].types.retry << 4)]), u32(wire), prefixed(packet.source), prefixed(randomBytes(8)), token, Buffer.alloc(16)]));
        continue;
      }
      if (!connection) {
        if (packet.kind !== "initial") continue;
        connection = {
          version: known,
          client: Buffer.from(packet.source),
          id: randomBytes(8),
          keys: initialKeys(known, Buffer.from(packet.destination)),
          stream: new CryptoStream(),
          numbers: { initial: 0, handshake: 0 },
          asked: [],
          server: null,
          peer: null,
          rest: [],
          answered: false,
        };
        connections.set(key, connection);
      }
      const opened = openPacket(packet, packet.kind === "initial" ? connection.keys.client : (connection.peer ?? connection.keys.client));
      if (!opened) continue;
      for (const frame of readFrames(opened.payload)) {
        if (frame.kind === "close") {
          socket.seen.closed += 1;
          connections.delete(key);
        } else if (packet.kind === "initial") connection.stream.add(frame.offset, frame.data);
        else socket.seen.finished += 1;
      }
      // An answer in the handshake shows the address is real: the rest may go.
      if (packet.kind === "handshake") for (const data of connection.rest.splice(0)) reply(data);
      if (packet.kind === "initial" && !connection.answered) answer(connection, reply);
    }
  });

  function answer(connection: Connection, reply: (data: Buffer) => void) {
    const { version, client, id } = connection;
    const seal = (space: "initial" | "handshake", payload: Buffer) =>
      sealPacket({ version, space, destination: client, source: id, packetNumber: connection.numbers[space]++, payload }, space === "initial" ? connection.keys.server : connection.server!);
    const hello = connection.stream.messages()[connection.asked.length === 0 ? 0 : 1];
    if (!hello) return;
    const asked = readHello(hello.body);
    socket.seen.hellos.push(asked);
    const refuse = (alert: number) => {
      connection.answered = true;
      reply(seal("initial", Buffer.concat([Buffer.from([0x1c]), u16(0x4100 | alert), Buffer.from([6, 0]), Buffer.alloc(20)])));
    };
    const suite = spec.suites.find((code) => asked.suites.includes(code));
    const group = spec.groups.find((code) => asked.groups.includes(code));
    if (suite === undefined || group === undefined) return refuse(40);
    const protocol = spec.alpn?.find((name) => asked.alpn.includes(name));
    if (spec.alpn && !protocol) return refuse(120);
    const facts = QUIC_SUITES.find((item) => item.code === suite)!;
    const head = (random: Buffer, extensions: Buffer[]) => {
      const body = Buffer.concat([extension(0x002b, u16(0x0304)), ...extensions]);
      return message(2, Buffer.concat([u16(0x0303), random, Buffer.from([0]), u16(suite), Buffer.from([0]), u16(body.length), body]));
    };
    const share = asked.shares.get(group);
    if (!share) {
      const retry = head(RETRY_RANDOM, [extension(0x0033, u16(group)), extension(0x002c, Buffer.concat([u16(4), Buffer.from("cook")]))]);
      const digest = createHash(facts.hash).update(hello.raw).digest();
      connection.asked = [message(254, digest), retry];
      reply(seal("initial", cryptoFrame(0, retry)));
      return;
    }
    connection.answered = true;
    const { share: own, secret } = agree(group, share);
    const serverHello = head(randomBytes(32), [extension(0x0033, Buffer.concat([u16(group), u16(own.length), own]))]);
    const transcript = createHash(facts.hash).update(Buffer.concat([...connection.asked, hello.raw, serverHello])).digest();
    const keys = handshakeKeys(version, facts, secret, transcript);
    connection.server = keys.server;
    connection.peer = keys.client;
    const chosen = protocol ? [extension(0x0010, Buffer.concat([u16(protocol.length + 1), prefixed(Buffer.from(protocol))]))] : [];
    const encrypted = Buffer.concat([...chosen, extension(0x0039, Buffer.alloc(0))]);
    const certificates = Buffer.concat(spec.chain.map((der) => Buffer.concat([u24(der.length), der, u16(0)])));
    const flight = Buffer.concat([message(8, Buffer.concat([u16(encrypted.length), encrypted])), message(11, Buffer.concat([Buffer.from([0]), u24(certificates.length), certificates]))]);
    const datagrams: Buffer[] = [];
    const before = connection.asked[1]?.length ?? 0;
    for (let at = 0; at < flight.length; at += 900) {
      const part = seal("handshake", cryptoFrame(at, flight.subarray(at, at + 900)));
      // The first Handshake packet shares a datagram with the ServerHello, as servers send it.
      datagrams.push(at === 0 ? Buffer.concat([seal("initial", cryptoFrame(before, serverHello)), part]) : part);
    }
    const hold = spec.hold ?? datagrams.length;
    connection.rest = datagrams.splice(hold);
    // Out of order, as UDP may be.
    for (const data of datagrams.reverse()) reply(data);
  }

  return new Promise((resolve, reject) => {
    socket.once("error", reject);
    socket.bind(0, "127.0.0.1", () => resolve(socket));
  });
}
