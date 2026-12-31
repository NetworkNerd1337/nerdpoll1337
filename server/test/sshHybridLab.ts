import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:net";
import { parseKexinit } from "../src/crypto/ssh.js";
import { readSshPackets, sshPacket } from "../src/crypto/sshHybrid.js";
import { kexinitPayload } from "./cryptoLab.js";

/** The client's half of each hybrid key exchange, in bytes: the post-quantum public key, then the classical one. */
export const HYBRID_SIZES: Record<string, number> = {
  "sntrup761x25519-sha512": 1158 + 32,
  "sntrup761x25519-sha512@openssh.com": 1158 + 32,
  "mlkem768nistp256-sha256": 1184 + 65,
  "mlkem1024nistp384-sha384": 1568 + 97,
};

export type SshHybridSpec = {
  kex: string[];
  /** The public host key it sends for each algorithm it offers. */
  keys: Record<string, Buffer>;
  ciphers?: string[];
  macs?: string[];
  answer?: "key" | "disconnect" | "nonsense";
};

/**
 * A lab SSH server that takes only what `spec` lists (#333): it answers the
 * client's half of a hybrid key exchange with its host key and bytes in place
 * of the shared secret's half and the signature, which NerdPoll reads neither
 * of. Tests and the lab run it on 127.0.0.1 only.
 */
export function sshHybridServer(spec: SshHybridSpec): Server & { seen: { inits: { kex: string; size: number }[]; after: number } } {
  const seen = { inits: [] as { kex: string; size: number }[], after: 0 };
  const string = (bytes: Buffer) => {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(bytes.length);
    return Buffer.concat([size, bytes]);
  };
  const server = createServer((socket) => {
    let received = Buffer.alloc(0);
    let done = 0;
    let kex = "";
    let algorithm = "";
    socket.on("error", () => undefined);
    socket.setTimeout(5000, () => socket.destroy());
    socket.write(
      Buffer.concat([
        Buffer.from("SSH-2.0-OpenSSH_10.0\r\n"),
        sshPacket(kexinitPayload({ kex: spec.kex, hostKey: Object.keys(spec.keys), ciphers: spec.ciphers ?? ["aes256-ctr"], macs: spec.macs ?? ["hmac-sha2-256"] })),
      ]),
    );
    socket.on("data", (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      for (const payload of readSshPackets(received).payloads.slice(done)) {
        done += 1;
        if (payload[0] === 20) {
          const asked = parseKexinit(payload);
          kex = asked.kex.find((name) => spec.kex.includes(name)) ?? "";
          algorithm = asked.hostKey.find((name) => spec.keys[name]) ?? "";
          if (!kex || !algorithm) return void socket.end();
        } else if (payload[0] === 30) {
          const size = payload.readUInt32BE(1);
          seen.inits.push({ kex, size });
          if (spec.answer === "disconnect" || size !== HYBRID_SIZES[kex]) socket.end(sshPacket(Buffer.concat([Buffer.from([1, 0, 0, 0, 3]), Buffer.alloc(8)])));
          else if (spec.answer === "nonsense") socket.write(sshPacket(Buffer.from([31, 0xff, 0xff, 0xff, 0xff, 0])));
          else socket.write(sshPacket(Buffer.concat([Buffer.from([31]), string(spec.keys[algorithm]!), string(randomBytes(1071)), string(randomBytes(83))])));
        } else seen.after += 1;
      }
    });
  });
  return Object.assign(server, { seen });
}
