// TLS servers on 127.0.0.1 for the crypto inventory (#88): the tests' and the
// lab's "devices" for crypto scans. Each stands in for a port of a synthetic
// device at a documentation address; redirectCryptoProbe sends the scan's
// connections to them. Their certificates and keys are made when this runs
// (certs.ts) and live only in memory.
import { generateKeyPairSync } from "node:crypto";
import { createServer as createTcpServer, type Server } from "node:net";
import { createServer as createTlsServer, type TlsOptions } from "node:tls";
import ssh2 from "ssh2";
import { redirectCryptoProbe, type CryptoProbe } from "../src/crypto/probe.js";
import { makeCertificate, type MadeCertificate } from "./certs.js";

const DAY = 86_400_000;

/** An SSH name-list. */
function nameList(names: string[]): Buffer {
  const text = Buffer.from(names.join(","), "latin1");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(text.length);
  return Buffer.concat([length, text]);
}

export type KexinitLists = { kex: string[]; hostKey: string[]; ciphers: string[]; macs: string[]; compression?: string[] };

/** An SSH_MSG_KEXINIT payload as a server sends it. */
export function kexinitPayload(lists: KexinitLists): Buffer {
  const compression = lists.compression ?? ["none"];
  return Buffer.concat([
    Buffer.from([20]),
    Buffer.alloc(16, 7),
    ...[lists.kex, lists.hostKey, lists.ciphers, lists.ciphers, lists.macs, lists.macs, compression, compression, [], []].map(nameList),
    Buffer.from([0, 0, 0, 0, 0]),
  ]);
}

/** A payload in an unencrypted SSH binary packet, padded as RFC 4253 asks. */
export function sshPacket(payload: Buffer): Buffer {
  let padding = 8 - ((payload.length + 5) % 8);
  if (padding < 4) padding += 8;
  const header = Buffer.alloc(5);
  header.writeUInt32BE(payload.length + padding + 1);
  header[4] = padding;
  return Buffer.concat([header, payload, Buffer.alloc(padding)]);
}

/** Host keys made now, in the formats ssh2's server reads. */
function sshHostKeys(): { ed25519: string; ecdsa: string; rsa1024: string } {
  const pem = (key: ReturnType<typeof generateKeyPairSync>["privateKey"], type: "pkcs1" | "sec1") => key.export({ type, format: "pem" }).toString();
  return {
    ed25519: ssh2.utils.generateKeyPairSync("ed25519").private,
    ecdsa: pem(generateKeyPairSync("ec", { namedCurve: "secp384r1" }).privateKey, "sec1"),
    rsa1024: pem(generateKeyPairSync("rsa", { modulusLength: 1024 }).privateKey, "pkcs1"),
  };
}

export type CryptoLab = {
  probe: CryptoProbe;
  /** Documentation address → port → the 127.0.0.1 port that answers for it. */
  table: Record<string, Record<number, number>>;
  certs: Record<"ca" | "core" | "dist" | "access" | "edge" | "ups", MadeCertificate>;
  close: () => Promise<void>;
};

type Spec = { address: string; port: number } & ({ tls: TlsOptions } | { banner: string } | { raw: Buffer } | { ssh: ssh2.ServerConfig });

/**
 * The lab's crypto endpoints:
 * The probe trusts the lab CA, as a company trusts its own private CA, so core1 and fw1 verify.
 *  - core1 (192.0.2.1): HTTPS with TLS 1.3 and 1.2, an EC P-256 certificate from the lab CA that names it,
 *    h2 and http/1.1, post-quantum key exchange; and SSH on 22 with modern algorithms and two host keys
 *    (Ed25519 and ECDSA P-384).
 *  - dist1 (192.0.2.11) also has SSH on 22 with legacy algorithms: SHA-1 key exchange, CBC and 3DES, HMAC-MD5
 *    and HMAC-SHA1, and only an ssh-rsa host key of 1024 bits.
 *  - fw1 (192.0.2.254) also has SSH on 22 that offers only post-quantum key exchange (ML-KEM and sntrup761
 *    hybrids), which NerdPoll's SSH client cannot do, so its host key cannot be read.
 *  - ups1 (192.0.2.250) also has SSH on 22 whose KEXINIT is malformed: a name-list runs past the packet.
 *  - edge1 (203.0.113.10, the browser lab's Edge network) has SSH on 22 with an Ed25519 key made now, which is
 *    not the placeholder key discovery pins for it: a host key that changed since discovery signed in.
 *  - dist1 (192.0.2.11): HTTPS with TLS 1.2 only, a self-signed RSA 2048 certificate, three suites, no ALPN.
 *  - access1 (192.0.2.21): HTTPS on 8443 with TLS 1.0 to 1.2 and an expired RSA 1024 certificate signed with SHA-1.
 *  - fw1 (192.0.2.254): HTTPS on 443 and an SSL VPN on 10443, TLS 1.3 only, the same EC P-384 certificate on
 *    both, from the lab CA, expiring in 20 days.
 *  - ups1 (192.0.2.250): HTTPS with TLS 1.0 and 1.1 only.
 */
export async function startCryptoLab(): Promise<CryptoLab> {
  const ca = makeCertificate({ commonName: "NerdPoll Lab CA", organization: "Example Lab", isCa: true, key: { type: "rsa", bits: 2048 } });
  const core = makeCertificate({ commonName: "core1.example.com", dnsNames: ["core1.example.com"], ipAddresses: ["192.0.2.1"], issuer: ca });
  const dist = makeCertificate({ commonName: "dist1.example.com", dnsNames: ["dist1.example.com"], key: { type: "rsa", bits: 2048 } });
  const access = makeCertificate({
    commonName: "access1.example.com",
    key: { type: "rsa", bits: 1024 },
    hash: "sha1",
    notBefore: new Date(Date.now() - 800 * DAY),
    notAfter: new Date(Date.now() - 30 * DAY),
  });
  const edge = makeCertificate({
    commonName: "fw1.example.com",
    dnsNames: ["fw1.example.com", "vpn.example.com"],
    key: { type: "ec", curve: "P-384" },
    issuer: ca,
    hash: "sha384",
    notAfter: new Date(Date.now() + 20 * DAY),
  });
  const ups = makeCertificate({ commonName: "ups1.example.com", key: { type: "rsa", bits: 2048 } });
  const chain = (leaf: MadeCertificate) => `${leaf.cert}${ca.cert}`;
  const legacy = "@SECLEVEL=0";

  const hostKeys = sshHostKeys();
  const malformed = kexinitPayload({ kex: ["curve25519-sha256"], hostKey: ["ssh-rsa"], ciphers: ["aes128-ctr"], macs: ["hmac-sha1"] });
  // The key exchange list says it is far longer than the packet.
  malformed.writeUInt32BE(5000, 17);
  const specs: Spec[] = [
    { address: "192.0.2.1", port: 443, tls: { key: core.key, cert: chain(core), ALPNProtocols: ["h2", "http/1.1"] } },
    {
      address: "192.0.2.1",
      port: 22,
      ssh: {
        // No RSA key: ssh2 offers ssh-rsa (SHA-1 signatures) for one, whatever it is told.
        hostKeys: [hostKeys.ed25519, hostKeys.ecdsa],
        ident: "OpenSSH_9.6",
        // Nothing past its time: no SHA-1 key exchange or MAC. ssh2 takes a RegExp to remove; its types do not say so.
        algorithms: { kex: { remove: /sha1/ }, hmac: { remove: /sha1/ } } as unknown as ssh2.ServerConfig["algorithms"],
      },
    },
    {
      address: "192.0.2.11",
      port: 22,
      ssh: {
        hostKeys: [hostKeys.rsa1024],
        ident: "Cisco-1.25",
        algorithms: {
          kex: ["diffie-hellman-group14-sha1", "diffie-hellman-group1-sha1", "ecdh-sha2-nistp256"],
          serverHostKey: ["ssh-rsa"],
          cipher: ["aes128-cbc", "3des-cbc", "aes128-ctr"],
          hmac: ["hmac-sha1", "hmac-md5"],
        },
      },
    },
    {
      address: "192.0.2.254",
      port: 22,
      raw: Buffer.concat([
        Buffer.from("SSH-2.0-OpenSSH_10.0\r\n"),
        sshPacket(
          kexinitPayload({
            kex: ["mlkem768x25519-sha256", "sntrup761x25519-sha512", "sntrup761x25519-sha512@openssh.com", "kex-strict-s-v00@openssh.com"],
            hostKey: ["ssh-ed25519"],
            ciphers: ["chacha20-poly1305@openssh.com", "aes256-gcm@openssh.com"],
            macs: ["hmac-sha2-256-etm@openssh.com"],
          }),
        ),
      ]),
    },
    { address: "203.0.113.10", port: 22, ssh: { hostKeys: [ssh2.utils.generateKeyPairSync("ed25519").private], ident: "OpenSSH_9.8" } },
    { address: "192.0.2.250", port: 22, raw: Buffer.concat([Buffer.from("SSH-2.0-dropbear_2012.55\r\n"), sshPacket(malformed)]) },
    {
      address: "192.0.2.11",
      port: 443,
      tls: { key: dist.key, cert: dist.cert, minVersion: "TLSv1.2", maxVersion: "TLSv1.2", ciphers: "ECDHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-GCM-SHA384:AES128-SHA" },
    },
    { address: "192.0.2.21", port: 8443, tls: { key: access.key, cert: access.cert, minVersion: "TLSv1", maxVersion: "TLSv1.2", ciphers: `ECDHE-RSA-AES128-SHA:AES256-SHA:ECDHE-RSA-AES128-GCM-SHA256:${legacy}` } },
    ...[443, 10443].map((port) => ({
      address: "192.0.2.254",
      port,
      tls: { key: edge.key, cert: chain(edge), minVersion: "TLSv1.3" as const, ecdhCurve: "X25519MLKEM768:SecP256r1MLKEM768:X25519", ALPNProtocols: ["http/1.1"] },
    })),
    { address: "192.0.2.250", port: 443, tls: { key: ups.key, cert: ups.cert, minVersion: "TLSv1", maxVersion: "TLSv1.1", ciphers: `AES128-SHA:ECDHE-RSA-AES256-SHA:${legacy}` } },
  ];

  const servers: { close: (done: () => void) => void }[] = [];
  const sockets = new Set<{ destroy: () => void }>();
  const table: Record<string, Record<number, number>> = {};
  for (const spec of specs) {
    if ("ssh" in spec) {
      // A real SSH server, which refuses every sign-in: NerdPoll never tries one.
      const server = new ssh2.Server(spec.ssh, (client) => {
        client.on("error", () => undefined);
        client.on("authentication", (context) => context.reject());
        sockets.add({ destroy: () => client.end() });
      });
      server.on("error", () => undefined);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      (table[spec.address] ??= {})[spec.port] = (server.address() as { port: number }).port;
      servers.push(server);
      continue;
    }
    const server: Server =
      "tls" in spec
        ? createTlsServer(spec.tls, (socket) => socket.end())
        : createTcpServer((socket) => {
            socket.on("error", () => undefined);
            if ("raw" in spec) {
              // An SSH server of bytes: its opening, then nothing, until the client gives up.
              socket.write(spec.raw);
              socket.setTimeout(5000, () => socket.destroy());
            } else socket.end(spec.banner);
          });
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    server.on("tlsClientError", () => undefined);
    server.on("error", () => undefined);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const local = (server.address() as { port: number }).port;
    (table[spec.address] ??= {})[spec.port] = local;
    servers.push(server);
  }
  return {
    probe: redirectCryptoProbe(table, [ca.cert]),
    table,
    certs: { ca, core, dist, access, edge, ups },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
    },
  };
}
