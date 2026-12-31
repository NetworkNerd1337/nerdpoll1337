// QUIC by hand (#332): packet protection against the values of RFC 9001 and
// RFC 9369, and what NerdPoll reads from the lab's QUIC server (quicLab.ts) on
// 127.0.0.1: versions, groups, suites, protocols, and the certificate.
import { createSocket, type Socket } from "node:dgram";
import { afterEach, describe, expect, it } from "vitest";
import { netUdpSession } from "../src/crypto/probe.js";
import { ackFrame, CryptoStream, cryptoFrame, initialKeys, inventoryQuic, openPacket, packetKeys, QUIC_SUITES, quicVersionName, readFrames, readPackets, readVarint, sealPacket, varint } from "../src/crypto/quic.js";
import { makeCertificate } from "./certs.js";
import { quicServer, type QuicServerSpec } from "./quicLab.js";

const open: Socket[] = [];
afterEach(() => {
  for (const socket of open.splice(0)) socket.close();
});

const cert = makeCertificate({ commonName: "web.example.com", dnsNames: ["web.example.com"], key: { type: "ec", curve: "P-256" } });
const V1 = 1;
const V2 = 0x6b3343cf;
const modern: QuicServerSpec = { versions: [V1], suites: [0x1302, 0x1301], groups: [0x11ec, 0x001d, 0x0017], alpn: ["h3"], chain: [cert.der] };

async function read(spec: QuicServerSpec, timeoutMs = 400) {
  const server = await quicServer(spec);
  open.push(server);
  const { port } = server.address();
  let taken = 0;
  const result = await inventoryQuic(() => netUdpSession("127.0.0.1", port), { servername: "web.example.com", timeoutMs, take: async () => ((taken += 1), true) });
  // The last goodbye may still be on its way.
  await new Promise((resolve) => setTimeout(resolve, 20));
  return { result, server, taken };
}

describe("QUIC packets", () => {
  const hex = (keys: { key: Buffer; iv: Buffer; hp: Buffer }) => [keys.key, keys.iv, keys.hp].map((part) => part.toString("hex"));
  const id = Buffer.from("8394c8f03e515708", "hex");

  it("makes the keys of RFC 9001, appendix A, and RFC 9369, appendix A", () => {
    const one = initialKeys("QUICv1", id);
    expect(hex(one.client)).toEqual(["1f369613dd76d5467730efcbe3b1a22d", "fa044b2f42a3fd3b46fb255c", "9f50449e04a0e810283a1e9933adedd2"]);
    expect(hex(one.server)).toEqual(["cf3a5331653c364c88f0f379b6067e37", "0ac1493ca1905853b0bba03e", "c206b8d9b9f0f37644430b490eeaa314"]);
    expect(hex(initialKeys("QUICv2", id).client)).toEqual(["8b1a0bc121284290a29e0971b5cd045d", "91f73e2351d8fa91660e909f", "45b95e15235d6f45a6b19cbcb0294ba9"]);
    const chacha = QUIC_SUITES.find((suite) => suite.code === 0x1303)!;
    expect(hex(packetKeys("QUICv1", chacha, Buffer.from("9ac312a7f877468ebe69422748ad00a15443f18203a07d6060f688f30f21632b", "hex")))).toEqual([
      "c6d98ff3441c3fe1b2182094f69caa2ed4b716b65488960a7a984979fb23e1c8",
      "e0459b3474bdd0e44a41c144",
      "25a282b9e82f06f21f488917a4fc8f1b73573685608597d0efcb076b0ab7a7a4",
    ]);
  });

  it("seals and opens a packet with every suite and version, and refuses a changed one", () => {
    for (const version of ["QUICv1", "QUICv2"] as const) {
      for (const suite of QUIC_SUITES) {
        const keys = packetKeys(version, suite, Buffer.alloc(suite.hash === "sha384" ? 48 : 32, 7));
        const sealed = sealPacket({ version, space: "handshake", destination: id, source: Buffer.from("aabb", "hex"), packetNumber: 9, payload: Buffer.from([1]) }, keys);
        const packet = readPackets(sealed)![0]!;
        if (packet.kind !== "handshake") throw new Error(packet.kind);
        expect(openPacket(packet, keys)).toEqual({ packetNumber: 9, payload: Buffer.from([1, 0, 0, 0]) });
        const changed = Buffer.from(sealed);
        changed[changed.length - 1]! ^= 1;
        expect(openPacket(readPackets(changed)![0] as typeof packet, keys)).toBeNull();
      }
    }
  });

  it("reads numbers, frames, and a stream in any order, and never past the end of what it was sent", () => {
    for (const value of [0, 63, 64, 16383, 16384, 1_000_000]) expect(readVarint(varint(value), 0)).toEqual({ value, next: varint(value).length });
    expect(readVarint(Buffer.from([0xc0, 1]), 0)).toBeNull();
    const frames = readFrames(Buffer.concat([ackFrame([5, 4, 1]), Buffer.alloc(3), cryptoFrame(70, Buffer.from("abc")), Buffer.from([0x1c, 0x41, 0x28, 6, 0])]));
    expect(frames).toEqual([{ kind: "crypto", offset: 70, data: Buffer.from("abc") }, { kind: "close", code: 0x128 }]);
    expect(readFrames(Buffer.from([6, 0, 0x7f, 0xff, 1]))).toEqual([]);
    const stream = new CryptoStream();
    stream.add(3, Buffer.from([2, 9, 9]));
    expect(stream.messages()).toEqual([]);
    stream.add(0, Buffer.from([8, 0, 0]));
    expect(stream.messages()).toEqual([{ type: 8, body: Buffer.from([9, 9]), raw: Buffer.from([8, 0, 0, 2, 9, 9]) }]);
    for (const junk of ["", "00", "c0", "c000000001", "c0000000010000", "c00000000100004100", "400102030405060708090a"]) expect(readPackets(Buffer.from(junk, "hex")) ?? []).toEqual([]);
    expect([V1, V2, 0xff00001d, 0x1a2a3a4a, 0x51303530].map(quicVersionName)).toEqual(["QUICv1", "QUICv2", "QUIC draft-29", "", "QUIC 0x51303530"]);
  });
});

describe("QUIC services", () => {
  it("reads versions, groups with ML-KEM, suites, the protocol, and the certificate, and closes every connection unfinished", async () => {
    const { result, server, taken } = await read({ ...modern, versions: [V2, V1] });
    expect(result).toMatchObject({ status: "answered", note: "QUIC 2, QUIC 1" });
    expect(result.found).toMatchObject({
      tls: true,
      versions: ["TLSv1.3"],
      quic: ["QUICv2", "QUICv1"],
      suites: [{ name: "TLS_AES_256_GCM_SHA384" }, { name: "TLS_AES_128_GCM_SHA256" }],
      groups: [
        { name: "X25519MLKEM768", postQuantum: true },
        { name: "X25519", postQuantum: false },
        { name: "P-256", postQuantum: false },
      ],
      alpn: ["h3"],
      negotiated: { version: "TLSv1.3", suite: "TLS_AES_256_GCM_SHA384", group: "X25519MLKEM768" },
      trusted: false,
      incomplete: false,
    });
    expect(result.found!.chain).toEqual([cert.der]);
    // Every datagram took its slot, and the port's estimate holds.
    expect(result.messages).toBe(taken);
    expect(taken).toBeLessThanOrEqual(25);
    expect(server.seen.finished).toBe(0);
    expect(server.seen.closed).toBeGreaterThan(3);
    expect(server.seen.hellos[0]).toMatchObject({ servername: "web.example.com", alpn: ["h3", "doq", "smb"] });
  });

  it("answers a Retry and a HelloRetryRequest, and reads a long chain a server holds back until the address is shown to be real", async () => {
    const ca = makeCertificate({ commonName: "Example CA", isCa: true, key: { type: "rsa", bits: 2048 } });
    const retried = await read({ ...modern, retry: true, groups: [0x0018] });
    expect(retried.result.found).toMatchObject({ groups: [{ name: "P-384" }], negotiated: { group: "P-384" }, alpn: ["h3"], incomplete: false });
    expect(retried.result.found!.chain).toEqual([cert.der]);
    const chain = [cert.der, ca.der, ca.der, ca.der];
    const held = await read({ ...modern, chain, hold: 1 });
    expect(held.result.found!.chain).toEqual(chain);
    expect(held.result.found!.incomplete).toBe(false);
  });

  it("reads QUIC 2 alone, a server that lists no versions, and more than one protocol", async () => {
    expect((await read({ ...modern, versions: [V2] })).result.found).toMatchObject({ quic: ["QUICv2"], alpn: ["h3"] });
    const quiet = await read({ ...modern, quiet: true, alpn: ["smb", "h3"] }, 150);
    expect(quiet.result.found).toMatchObject({ quic: ["QUICv1"], alpn: ["smb", "h3"] });
    expect(quiet.result.found!.chain).toEqual([cert.der]);
  });

  it("says when a service refuses every protocol, or speaks only versions NerdPoll does not", async () => {
    const other = await read({ ...modern, alpn: ["other"] });
    expect(other.result).toMatchObject({ status: "answered", found: { tls: false, quic: ["QUICv1"], versions: [], note: "QUIC, but it refused every handshake: no application protocol" } });
    const draft = await read({ ...modern, versions: [0xff00001d] });
    expect(draft.result).toMatchObject({ status: "answered", found: { tls: false, quic: ["QUIC draft-29"] } });
    expect(draft.result.note).toBe("QUIC, but none of the versions NerdPoll speaks: QUIC draft-29");
  });

  it("tells silence, a closed port, and a service that is not QUIC apart", async () => {
    const plain = async (answer: string) => {
      const socket = createSocket("udp4");
      open.push(socket);
      if (answer) socket.on("message", (_data, from) => socket.send(answer, from.port, from.address));
      await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", resolve));
      return socket.address().port;
    };
    const ask = async (port: number) => inventoryQuic(() => netUdpSession("127.0.0.1", port), { timeoutMs: 100, take: async () => true });
    expect(await ask(await plain(""))).toEqual({ found: null, status: "silent", note: "No answer: open or filtered, UDP cannot tell", messages: 2 });
    expect(await ask(await plain("hello"))).toMatchObject({ found: null, status: "other", note: "Answered, but not QUIC", messages: 1 });
    const gone = createSocket("udp4");
    await new Promise<void>((resolve) => gone.bind(0, "127.0.0.1", resolve));
    const { port } = gone.address();
    await new Promise<void>((resolve) => gone.close(() => resolve()));
    expect(await ask(port)).toMatchObject({ found: null, status: "refused" });
  });
});
