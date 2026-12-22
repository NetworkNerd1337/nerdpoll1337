// TLS servers on 127.0.0.1 for the crypto inventory (#88): the tests' and the
// lab's "devices" for crypto scans. Each stands in for a port of a synthetic
// device at a documentation address; redirectCryptoProbe sends the scan's
// connections to them. Their certificates and keys are made when this runs
// (certs.ts) and live only in memory.
import { generateKeyPairSync } from "node:crypto";
import { createServer as createTcpServer, type Server, type Socket } from "node:net";
import { createSecureContext, createServer as createTlsServer, TLSSocket, type TlsOptions } from "node:tls";
import ssh2 from "ssh2";
import { redirectCryptoProbe, type CryptoProbe } from "../src/crypto/probe.js";
import { LDAP_STARTTLS_REQUEST, POSTGRES_SSL_REQUEST, RDP_CONNECTION_REQUEST, type StartTlsProtocol } from "../src/crypto/starttls.js";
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
  certs: Record<"ca" | "core" | "dist" | "access" | "edge" | "ups" | "mail" | "rdp", MadeCertificate>;
  close: () => Promise<void>;
};

/** A service that upgrades plain text to TLS: upgrade does; none offers no STARTTLS; refuse offers it and says no. */
type StartTlsSpec = { protocol: StartTlsProtocol; mode: "upgrade" | "none" | "refuse"; tls: TlsOptions };

type Spec = { address: string; port: number } & (
  | { tls: TlsOptions }
  | { banner: string }
  | { raw: Buffer }
  | { ssh: ssh2.ServerConfig }
  | { starttls: StartTlsSpec }
);

/**
 * A plain-text server for one STARTTLS protocol, as small as the dialogue
 * needs: it greets, answers the capability query and the upgrade command,
 * and on upgrade hands the socket to TLS. Anything else gets the protocol's
 * error or is ignored. It takes no login and stores nothing.
 */
function startTlsServer(spec: StartTlsSpec): Server {
  const context = createSecureContext(spec.tls);
  const offer = spec.mode !== "none";
  return createTcpServer((socket: Socket) => {
    socket.on("error", () => undefined);
    socket.setTimeout(5000, () => socket.destroy());
    let buffered = Buffer.alloc(0);
    let upgraded = false;
    let opened = false;
    const upgrade = () => {
      upgraded = true;
      socket.removeAllListeners("data");
      const secure = new TLSSocket(socket, { isServer: true, secureContext: context });
      secure.on("error", () => undefined);
      secure.on("secure", () => secure.end());
    };
    const say = (text: string) => socket.write(text.replace(/\n/g, "\r\n"));
    const lines = (): string[] => {
      const all = buffered.toString("latin1");
      const end = all.lastIndexOf("\n");
      if (end < 0) return [];
      buffered = Buffer.from(all.slice(end + 1), "latin1");
      return all.slice(0, end).split("\n").map((line) => line.replace(/\r$/, ""));
    };
    const greet: Record<StartTlsProtocol, string> = {
      smtp: "220 access2.example.com ESMTP Lab\n",
      imap: `* OK [CAPABILITY IMAP4rev1${offer ? " STARTTLS" : ""} LOGINDISABLED] Lab IMAP ready\n`,
      pop3: "+OK Lab POP3 ready\n",
      ftp: "220-Lab FTP\n220 Ready\n",
      xmpp: "",
      ldap: "",
      postgres: "",
      rdp: "",
    };
    if (greet[spec.protocol]) say(greet[spec.protocol]);
    socket.on("data", (chunk: Buffer) => {
      if (upgraded) return;
      buffered = Buffer.concat([buffered, chunk]);
      if (spec.protocol === "ldap") {
        if (buffered.length < LDAP_STARTTLS_REQUEST.length) return;
        // An ExtendedResponse, message ID 1: success, or unwillingToPerform (53).
        const code = spec.mode === "upgrade" ? 0 : spec.mode === "refuse" ? 53 : 2;
        socket.write(Buffer.from([0x30, 0x0c, 0x02, 0x01, 0x01, 0x78, 0x07, 0x0a, 0x01, code, 0x04, 0x00, 0x04, 0x00]));
        if (spec.mode === "upgrade") upgrade();
        return;
      }
      if (spec.protocol === "rdp") {
        if (buffered.length < RDP_CONNECTION_REQUEST.length) return;
        // A Connection Confirm: an RDP_NEG_RSP choosing TLS (1), or an RDP_NEG_FAILURE (2: TLS not allowed; 3: no certificate).
        const answer = spec.mode === "upgrade" ? [0x02, 0x00, 0x08, 0x00, 0x01] : [0x03, 0x00, 0x08, 0x00, spec.mode === "none" ? 2 : 3];
        socket.write(Buffer.from([0x03, 0x00, 0x00, 0x13, 0x0e, 0xd0, 0x00, 0x00, 0x12, 0x34, 0x00, ...answer, 0x00, 0x00, 0x00]));
        if (spec.mode === "upgrade") upgrade();
        else socket.end();
        return;
      }
      if (spec.protocol === "postgres") {
        if (buffered.length < POSTGRES_SSL_REQUEST.length) return;
        socket.write(spec.mode === "upgrade" ? "S" : "N");
        if (spec.mode === "upgrade") upgrade();
        return;
      }
      if (spec.protocol === "xmpp") {
        const text = buffered.toString("latin1");
        if (!opened && /<stream:stream\b[^>]*>/.test(text)) {
          opened = true;
          buffered = Buffer.from(text.replace(/^[\s\S]*?<stream:stream\b[^>]*>/, ""), "latin1");
          say(
            "<?xml version='1.0'?><stream:stream from='example.com' id='lab1' version='1.0' xmlns='jabber:client' xmlns:stream='http://etherx.jabber.org/streams'>" +
              `<stream:features>${offer ? "<starttls xmlns='urn:ietf:params:xml:ns:xmpp-tls'><required/></starttls>" : ""}<mechanisms xmlns='urn:ietf:params:xml:ns:xmpp-sasl'><mechanism>SCRAM-SHA-256</mechanism></mechanisms></stream:features>`,
          );
        }
        const rest = buffered.toString("latin1");
        if (opened && /<starttls\b/.test(rest)) {
          if (spec.mode === "upgrade") {
            say("<proceed xmlns='urn:ietf:params:xml:ns:xmpp-tls'/>");
            return upgrade();
          }
          buffered = Buffer.alloc(0);
          say("<failure xmlns='urn:ietf:params:xml:ns:xmpp-tls'/></stream:stream>");
        } else if (/<\/stream:stream>/.test(rest)) socket.end("</stream:stream>");
        return;
      }
      for (const line of lines()) {
        const command = line.trim().toUpperCase();
        if (spec.protocol === "smtp") {
          if (command.startsWith("EHLO")) say(`250-access2.example.com\n250-PIPELINING\n${offer ? "250-STARTTLS\n" : ""}250 8BITMIME\n`);
          else if (command === "STARTTLS") {
            if (spec.mode === "upgrade") {
              say("220 2.0.0 Ready to start TLS\n");
              return upgrade();
            }
            say("454 4.7.0 TLS not available due to temporary reason\n");
          } else if (command === "QUIT") socket.end("221 2.0.0 Bye\r\n");
          else say("502 5.5.1 Not implemented here\n");
        } else if (spec.protocol === "imap") {
          const [tag = "", verb = ""] = line.split(" ");
          if (verb.toUpperCase() === "CAPABILITY") say(`* CAPABILITY IMAP4rev1${offer ? " STARTTLS" : ""} LOGINDISABLED\n${tag} OK CAPABILITY completed\n`);
          else if (verb.toUpperCase() === "STARTTLS") {
            if (spec.mode === "upgrade") {
              say(`${tag} OK Begin TLS negotiation now\n`);
              return upgrade();
            }
            say(`${tag} NO TLS is not available\n`);
          } else if (verb.toUpperCase() === "LOGOUT") socket.end(`* BYE Logging out\r\n${tag} OK LOGOUT completed\r\n`);
          else say(`${tag} BAD Not here\n`);
        } else if (spec.protocol === "pop3") {
          if (command === "CAPA") say(`+OK Capability list follows\nUSER\n${offer ? "STLS\n" : ""}.\n`);
          else if (command === "STLS") {
            if (spec.mode === "upgrade") {
              say("+OK Begin TLS negotiation\n");
              return upgrade();
            }
            say("-ERR TLS is turned off on this server\n");
          } else if (command === "QUIT") socket.end("+OK Bye\r\n");
          else say("-ERR Not here\n");
        } else if (spec.protocol === "ftp") {
          if (command === "FEAT") say(`211-Features:\n${offer ? " AUTH TLS\n PBSZ\n PROT\n" : ""} UTF8\n211 End\n`);
          else if (command === "AUTH TLS") {
            if (spec.mode === "upgrade") {
              say("234 Proceed with negotiation.\n");
              return upgrade();
            }
            say("534 Request denied for policy reasons.\n");
          } else if (command === "QUIT") socket.end("221 Goodbye.\r\n");
          else say("502 Command not implemented.\n");
        }
      }
    });
  });
}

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
 *  - access2 (192.0.2.22) runs the lab's mail, file, chat, directory, and database services, so one address shows
 *    every STARTTLS protocol, with an EC P-256 certificate from the lab CA: SMTP on 25 (TLS 1.2 and 1.3), IMAP on
 *    143 (TLS 1.3), FTP on 21 (TLS 1.2), XMPP on 5222, LDAP on 389 (TLS 1.0 to 1.2), and PostgreSQL on 5432
 *    (TLS 1.3, post-quantum key exchange) all upgrade; SMTP submission on 587 offers no STARTTLS; POP3 on 110
 *    offers STLS and refuses it. Remote Desktop on 3389 chooses TLS in its X.224 answer, with its own self-signed
 *    RSA 2048 certificate.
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
  const mail = makeCertificate({ commonName: "access2.example.com", dnsNames: ["access2.example.com", "mail.example.com"], issuer: ca });
  // Remote Desktop makes its own self-signed certificate, named for the host.
  const rdp = makeCertificate({ commonName: "access2.example.com", key: { type: "rsa", bits: 2048 } });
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
    ...(
      [
        [25, "smtp", "upgrade", { minVersion: "TLSv1.2" }],
        [587, "smtp", "none", {}],
        [143, "imap", "upgrade", { minVersion: "TLSv1.3" }],
        [110, "pop3", "refuse", {}],
        [21, "ftp", "upgrade", { minVersion: "TLSv1.2", maxVersion: "TLSv1.2", ciphers: "ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384" }],
        [5222, "xmpp", "upgrade", { minVersion: "TLSv1.2" }],
        [389, "ldap", "upgrade", { minVersion: "TLSv1", maxVersion: "TLSv1.2", ciphers: `ECDHE-ECDSA-AES128-SHA:ECDHE-ECDSA-AES256-GCM-SHA384:${legacy}` }],
        [5432, "postgres", "upgrade", { minVersion: "TLSv1.3", ecdhCurve: "X25519MLKEM768:X25519" }],
      ] as const
    ).map(([port, protocol, mode, options]) => ({
      address: "192.0.2.22",
      port,
      starttls: { protocol, mode, tls: { key: mail.key, cert: chain(mail), ...options } as TlsOptions },
    })),
    { address: "192.0.2.22", port: 3389, starttls: { protocol: "rdp", mode: "upgrade", tls: { key: rdp.key, cert: rdp.cert, minVersion: "TLSv1.2" } } },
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
      "starttls" in spec
        ? startTlsServer(spec.starttls)
        : "tls" in spec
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
    certs: { ca, core, dist, access, edge, ups, mail, rdp },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
    },
  };
}
