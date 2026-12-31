import { generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { connect as netConnect } from "node:net";
import type { SshHostKeyOutcome } from "./probe.js";
import { SSH_BANNER, type SshAlgorithms } from "./ssh.js";

/**
 * A host key behind a key exchange NerdPoll's SSH client does not have
 * (#333). Some servers take only post-quantum hybrids, such as OpenSSH's
 * sntrup761x25519-sha512. The server sends its host key in its first answer,
 * in the clear, so NerdPoll needs only the client's half: two public keys. It
 * sends them, reads the host key, and closes the connection. It never works
 * out the shared secret, so no encrypted packet follows and no login is
 * possible.
 */

const MSG_DISCONNECT = 1;
const MSG_KEXINIT = 20;
/** SSH_MSG_KEX_HYBRID_INIT and _REPLY have ECDH's numbers. */
const MSG_KEX_INIT = 30;
const MSG_KEX_REPLY = 31;
const MAX_PACKET = 35_000;

const rawKey = (key: KeyObject, size: number): Buffer => (key.export({ format: "der", type: "spki" }) as Buffer).subarray(-size);
const x25519 = (): Buffer => rawKey(generateKeyPairSync("x25519").publicKey, 32);
const point = (curve: string, size: number): Buffer => rawKey(generateKeyPairSync("ec", { namedCurve: curve }).publicKey, size);
const mlKem = (set: 768 | 1024): Buffer => {
  const pair = set === 768 ? generateKeyPairSync("ml-kem-768") : generateKeyPairSync("ml-kem-1024");
  return rawKey(pair.publicKey, set === 768 ? 1184 : 1568);
};
/**
 * Streamlined NTRU Prime 761 takes any 1,158 bytes as a public key: a server
 * decodes them and encapsulates to them, whoever made them. NerdPoll has no
 * NTRU Prime, and never needs the private half.
 */
const sntrup761 = (): Buffer => randomBytes(1158);

/** The client's public keys by key exchange, the post-quantum one first (draft-ietf-sshm-mlkem-hybrid-kex, draft-ietf-sshm-ntruprime-ssh). */
const CLIENT_KEYS: Record<string, () => Buffer> = {
  "mlkem768x25519-sha256": () => Buffer.concat([mlKem(768), x25519()]),
  "mlkem768nistp256-sha256": () => Buffer.concat([mlKem(768), point("P-256", 65)]),
  "mlkem1024nistp384-sha384": () => Buffer.concat([mlKem(1024), point("P-384", 97)]),
  "sntrup761x25519-sha512": () => Buffer.concat([sntrup761(), x25519()]),
  "sntrup761x25519-sha512@openssh.com": () => Buffer.concat([sntrup761(), x25519()]),
};

/** Of the key exchanges a server offers, the first NerdPoll can open by hand. */
export function hybridKex(offered: string[]): string | null {
  return Object.keys(CLIENT_KEYS).find((name) => offered.includes(name)) ?? null;
}

const string = (bytes: Buffer): Buffer => {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(bytes.length);
  return Buffer.concat([size, bytes]);
};

/** An SSH packet before encryption (RFC 4253, section 6). */
export function sshPacket(payload: Buffer): Buffer {
  const padding = 4 + ((8 - ((5 + payload.length + 4) % 8)) % 8);
  const head = Buffer.alloc(5);
  head.writeUInt32BE(1 + payload.length + padding);
  head[4] = padding;
  return Buffer.concat([head, payload, randomBytes(padding)]);
}

/** The messages in what a server has sent after its identification line, and whether what follows can still be read. */
export function readSshPackets(data: Buffer): { payloads: Buffer[]; ok: boolean } {
  const payloads: Buffer[] = [];
  const text = data.toString("latin1");
  const banner = /(^|\n)SSH-[^\n]*\n/.exec(text);
  if (!banner) return { payloads, ok: data.length < 8 * 1024 };
  let at = banner.index + banner[0].length;
  while (data.length >= at + 5) {
    const size = data.readUInt32BE(at);
    const padding = data[at + 4]!;
    if (size < 12 || size > MAX_PACKET || padding < 4 || padding > size - 2) return { payloads, ok: false };
    if (data.length < at + 4 + size) break;
    payloads.push(data.subarray(at + 5, at + 4 + size - padding));
    at += 4 + size;
  }
  return { payloads, ok: true };
}

/** One host key, by hand: `kex` is one of the server's, and `offered` what it takes, so the rest of the opening is agreed. */
export function netSshHybridHostKey(host: string, port: number, kex: string, algorithms: string[], offered: SshAlgorithms, timeoutMs: number): Promise<SshHostKeyOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    let asked = false;
    let received = Buffer.alloc(0);
    const finish = (outcome: SshHostKeyOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(outcome);
    };
    const failed = (detail: string) => finish({ ok: false, detail });
    const socket = netConnect({ host, port });
    const timer = setTimeout(() => failed("No answer in time"), timeoutMs);
    socket.once("connect", () => {
      const lists = [[kex], algorithms, offered.ciphers, offered.ciphers, offered.macs, offered.macs, offered.compression, offered.compression, [], []];
      const kexinit = Buffer.concat([Buffer.from([MSG_KEXINIT]), randomBytes(16), ...lists.map((names) => string(Buffer.from(names.join(","), "latin1"))), Buffer.alloc(5)]);
      socket.write(Buffer.concat([Buffer.from(`${SSH_BANNER}\r\n`), sshPacket(kexinit)]));
    });
    socket.on("data", (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      if (received.length > 256 * 1024) return failed("The key exchange failed");
      const { payloads, ok } = readSshPackets(received);
      for (const payload of payloads) {
        if (payload[0] === MSG_DISCONNECT) return failed("The server closed the connection");
        if (payload[0] === MSG_KEXINIT && !asked) {
          asked = true;
          socket.write(sshPacket(Buffer.concat([Buffer.from([MSG_KEX_INIT]), string(CLIENT_KEYS[kex]!())])));
        }
        if (payload[0] === MSG_KEX_REPLY) {
          const size = payload.length >= 5 ? payload.readUInt32BE(1) : 0;
          if (size === 0 || payload.length < 5 + size) return failed("The key exchange failed");
          return finish({ ok: true, key: Buffer.from(payload.subarray(5, 5 + size)) });
        }
      }
      if (!ok) failed("The key exchange failed");
    });
    socket.once("error", (error: NodeJS.ErrnoException) => failed(error.code === "ECONNREFUSED" ? "Connection refused" : "The server closed the connection"));
    socket.once("close", () => failed("The server closed the connection"));
  });
}
