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
import { LDAP_STARTTLS_REQUEST, MSSQL_PRELOGIN, MYSQL_SSL_REQUEST, POSTGRES_SSL_REQUEST, RDP_CONNECTION_REQUEST, tdsTunnel, type StartTlsProtocol } from "../src/crypto/starttls.js";
import { makeCertificate, type MadeCertificate } from "./certs.js";
import { dtlsServer } from "./dtlsLab.js";
import { ikeResponder } from "./ikeLab.js";
import { quicServer } from "./quicLab.js";
import { sshHybridServer, type SshHybridSpec } from "./sshHybridLab.js";

const DAY = 86_400_000;

/** A ClientHello as a server reads it: for tests of the hand-built one (#91), and for the lab's legacy server. */
export type ClientHelloRead = { recordVersion: number; version: number; suites: number[]; servername: string; extensions: number[] };

/** The first record's ClientHello, or null while it is not all there. Throws on what is not one. */
export function parseClientHello(data: Buffer): ClientHelloRead | null {
  if (data.length < 5) return null;
  if (data[0] !== 0x16) throw new Error("Not a handshake record");
  const length = data.readUInt16BE(3);
  if (data.length < 5 + length) return null;
  const body = data.subarray(5, 5 + length);
  if (body[0] !== 1) throw new Error("Not a ClientHello");
  const size = (body[1]! << 16) | (body[2]! << 8) | body[3]!;
  if (size !== body.length - 4) throw new Error("A ClientHello whose length is wrong");
  let at = 4;
  const version = body.readUInt16BE(at);
  at += 2 + 32;
  at += 1 + body[at]!;
  const suiteBytes = body.readUInt16BE(at);
  const suites: number[] = [];
  for (let i = 0; i < suiteBytes; i += 2) suites.push(body.readUInt16BE(at + 2 + i));
  at += 2 + suiteBytes;
  at += 1 + body[at]!;
  const extensions: number[] = [];
  let servername = "";
  if (at < body.length) {
    const end = at + 2 + body.readUInt16BE(at);
    if (end !== body.length) throw new Error("Extensions whose length is wrong");
    at += 2;
    while (at < end) {
      const type = body.readUInt16BE(at);
      const extLength = body.readUInt16BE(at + 2);
      const ext = body.subarray(at + 4, at + 4 + extLength);
      extensions.push(type);
      if (type === 0) servername = ext.subarray(5, 5 + ext.readUInt16BE(3)).toString("ascii");
      at += 4 + extLength;
    }
  }
  return { recordVersion: data.readUInt16BE(1), version, suites, servername, extensions };
}

export type LegacyTlsSpec = { versions: number[]; suites: number[]; chain?: Buffer[] };

/** A Certificate message of TLS 1.2 and older. */
function certificateMessage(chain: Buffer[]): Buffer {
  const sized = (body: Buffer) => Buffer.concat([Buffer.from([body.length >> 16, (body.length >> 8) & 0xff, body.length & 0xff]), body]);
  return Buffer.concat([Buffer.from([11]), sized(sized(Buffer.concat(chain.map(sized))))]);
}

/**
 * An old TLS stack, by hand: it speaks only the versions and suites it is
 * given, which Node's OpenSSL cannot offer, so it answers OpenSSL's
 * handshakes with an alert, and a hand-built ClientHello with a ServerHello.
 * With a chain, its certificates follow the ServerHello (#328), split over two
 * records as a large chain is; without one it goes no further.
 */
export function legacyTlsServer(spec: LegacyTlsSpec): Server {
  return createTcpServer((socket) => {
    socket.on("error", () => undefined);
    let data = Buffer.alloc(0);
    const record = (type: number, version: number, body: Buffer) => {
      const head = Buffer.alloc(5);
      head[0] = type;
      head.writeUInt16BE(version, 1);
      head.writeUInt16BE(body.length, 3);
      return Buffer.concat([head, body]);
    };
    socket.on("data", (chunk: Buffer) => {
      data = Buffer.concat([data, chunk]);
      let hello: ClientHelloRead | null;
      try {
        hello = parseClientHello(data);
      } catch {
        return void socket.end(record(0x15, 0x0301, Buffer.from([2, 50])));
      }
      if (!hello) return;
      socket.removeAllListeners("data");
      const version = spec.versions.filter((v) => v <= hello.version).sort((a, b) => b - a)[0];
      if (version === undefined) return void socket.end(record(0x15, 0x0301, Buffer.from([2, 70])));
      const suite = spec.suites.find((code) => hello.suites.includes(code));
      if (suite === undefined) return void socket.end(record(0x15, version, Buffer.from([2, 40])));
      const body = Buffer.alloc(2 + 32 + 1 + 2 + 1);
      body.writeUInt16BE(version, 0);
      body.fill(0x11, 2, 34);
      body[34] = 0;
      body.writeUInt16BE(suite, 35);
      body[37] = 0;
      const handshake = Buffer.concat([Buffer.from([2, 0, 0, body.length]), body]);
      // The ServerHello in two pieces, as a slow stack sends it, then the certificates in two records; then nothing more.
      // Each piece waits for the one before it: timers of different lengths can fire out of order on a busy machine.
      const out = record(0x16, version, handshake);
      const pieces = [out.subarray(0, 7), out.subarray(7)];
      if (spec.chain) {
        const certificates = certificateMessage(spec.chain);
        pieces.push(record(0x16, version, certificates.subarray(0, 100)), record(0x16, version, Buffer.concat([certificates.subarray(100), Buffer.from([14, 0, 0, 0])])));
      }
      const sendNext = () => {
        socket.write(pieces.shift()!);
        if (pieces.length > 0) setTimeout(sendNext, 5);
      };
      sendNext();
      socket.setTimeout(5000, () => socket.destroy());
    });
  });
}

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

/** The public half of a private host key, as a server sends it. */
export function publicHostKey(pem: string): Buffer {
  const key = ssh2.utils.parseKey(pem);
  if (key instanceof Error) throw key;
  return (Array.isArray(key) ? key[0]! : key).getPublicSSH();
}

/**
 * An Ed25519 host key made now, in the OpenSSH format ssh2's server reads. ssh2 before 2.0 made a key it could
 * not read itself about once in 250 (`Malformed OpenSSH private key`), which failed a lab start now and then:
 * make another until ssh2 reads it.
 */
export function ed25519HostKey(): string {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const key = ssh2.utils.generateKeyPairSync("ed25519").private;
    if (!(ssh2.utils.parseKey(key) instanceof Error)) return key;
  }
  throw new Error("ssh2 made no Ed25519 key it can read in 20 attempts.");
}

/** Host keys made now, in the formats ssh2's server reads. */
function sshHostKeys(): { ed25519: string; ecdsa: string; rsa1024: string } {
  const pem = (key: ReturnType<typeof generateKeyPairSync>["privateKey"], type: "pkcs1" | "sec1") => key.export({ type, format: "pem" }).toString();
  return {
    ed25519: ed25519HostKey(),
    ecdsa: pem(generateKeyPairSync("ec", { namedCurve: "secp384r1" }).privateKey, "sec1"),
    rsa1024: pem(generateKeyPairSync("rsa", { modulusLength: 1024 }).privateKey, "pkcs1"),
  };
}

export type CryptoLab = {
  probe: CryptoProbe;
  /** Documentation address → port → the 127.0.0.1 port that answers for it. */
  table: Record<string, Record<number, number>>;
  /** The same for UDP (#93): IKE and DTLS. */
  udpTable: Record<string, Record<number, number>>;
  certs: Record<"ca" | "core" | "dist" | "access" | "edge" | "ups" | "mail" | "rdp" | "app" | "appRenewed" | "db" | "gateway", MadeCertificate>;
  /**
   * What changes on app1 between two crypto scans (#92): HTTPS on 443 stops answering, and the RabbitMQ
   * console on 15671 sends a renewed certificate. undo puts both back.
   */
  changeApp: () => void;
  undoApp: () => void;
  close: () => Promise<void>;
};

/** app1, outside every network's targets but its own (#92): its services sit on a default, an extended, and a custom port. */
export const APP_ADDRESS = "198.51.100.40";
/** Where the renewed certificate is served from; no network targets it. */
const APP_RENEWED_ADDRESS = "198.51.100.41";

/** lo-rtr1's loopback (#253), whose HTTPS stops with changeApp(). */
const LOOPBACK_ADDRESS = "198.51.100.182";

/** Hosts nobody polls (#201): a NAS, a firewall, a Linux server, and one that gives nothing away. */
export const UNKNOWN_HOSTS = { nas: "198.51.100.52", firewall: "198.51.100.53", server: "198.51.100.54", blank: "198.51.100.55" } as const;

/** db1 and db2 (#327): MySQL and SQL Server with TLS, and without. No network targets them but their own. */
export const DB_ADDRESS = "198.51.100.186";
export const DB_PLAIN_ADDRESS = "198.51.100.187";

/** A service that upgrades plain text to TLS: upgrade does; none offers no STARTTLS; refuse offers it and says no. */
type StartTlsSpec = { protocol: StartTlsProtocol; mode: "upgrade" | "none" | "refuse"; tls: TlsOptions };

type Spec = { address: string; port: number } & (
  | { tls: TlsOptions }
  | { banner: string }
  | { raw: Buffer }
  | { hybrid: SshHybridSpec }
  | { ssh: ssh2.ServerConfig }
  | { starttls: StartTlsSpec }
  | { legacyTls: LegacyTlsSpec }
);

/** MySQL's greeting, version 10: CLIENT_SSL among its capabilities only when it takes TLS. */
export function mysqlGreeting(tls: boolean): Buffer {
  const capabilities = Buffer.from([0xff, tls ? 0xff : 0xf7]);
  const body = Buffer.concat([Buffer.from("\n8.4.3\0", "latin1"), Buffer.from([9, 0, 0, 0]), Buffer.from("abcdefgh\0", "latin1"), capabilities, Buffer.from([0xff, 0x02, 0x00, 0xff, 0xdf, 21]), Buffer.alloc(10), Buffer.from("ijklmnopqrst\0caching_sha2_password\0", "latin1")]);
  return Buffer.concat([Buffer.from([body.length, 0, 0, 0]), body]);
}

/** SQL Server's answer to a PRELOGIN: its version and what it says of encryption. */
export function mssqlAnswer(encryption: number): Buffer {
  const body = Buffer.from([0x00, 0x00, 0x0b, 0x00, 0x06, 0x01, 0x00, 0x11, 0x00, 0x01, 0xff, 0x10, 0x00, 0x03, 0xe8, 0x00, 0x00, encryption]);
  return Buffer.concat([Buffer.from([0x04, 0x01, 0x00, body.length + 8, 0x00, 0x00, 0x01, 0x00]), body]);
}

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
      // SQL Server's handshake travels inside its own packets; TLSSocket takes any stream, whatever its type says.
      const secure = new TLSSocket(spec.protocol === "mssql" ? (tdsTunnel(socket) as Socket) : socket, { isServer: true, secureContext: context });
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
      mysql: "",
      mssql: "",
    };
    if (spec.protocol === "mysql") socket.write(mysqlGreeting(offer));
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
      if (spec.protocol === "mysql") {
        // The SSLRequest is cut off before the user name; TLS follows it with no answer.
        if (buffered.length < MYSQL_SSL_REQUEST.length || !offer) return;
        // The ClientHello may have come with it: TLS reads it from here.
        const hello = buffered.subarray(MYSQL_SSL_REQUEST.length);
        socket.pause();
        if (hello.length > 0) socket.unshift(hello);
        upgrade();
        return;
      }
      if (spec.protocol === "mssql") {
        if (buffered.length < MSSQL_PRELOGIN.length) return;
        socket.write(mssqlAnswer(offer ? 1 : 2));
        if (offer) upgrade();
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
 *    hybrids), which NerdPoll's SSH client cannot do: its Ed25519 host key is read by hand (#333).
 *  - ups1 (192.0.2.250) also has SSH on 22 whose KEXINIT is malformed: a name-list runs past the packet.
 *  - edge1 (203.0.113.10, the browser lab's Edge network) has SSH on 22 with an Ed25519 key made now, which is
 *    not the placeholder key discovery pins for it: a host key that changed since discovery signed in.
 *  - dist1 (192.0.2.11): HTTPS with TLS 1.2 only, a self-signed RSA 2048 certificate, three suites, no ALPN.
 *  - access1 (192.0.2.21): HTTPS on 8443 with TLS 1.0 to 1.2 and an expired RSA 1024 certificate signed with SHA-1.
 *  - fw1 (192.0.2.254): HTTPS on 443 and an SSL VPN on 10443, TLS 1.3 only, the same EC P-384 certificate on
 *    both, from the lab CA, expiring in 20 days.
 *  - ups1 (192.0.2.250): HTTPS with TLS 1.0 and 1.1 only; and Telnet over TLS on 992 from an old stack that speaks
 *    only SSL 3.0 and TLS 1.0 with RC4 and 3DES, which only a hand-built ClientHello (#91) finds. It sends
 *    no certificate.
 *  - access2 (192.0.2.22) runs the lab's mail, file, chat, directory, and database services, so one address shows
 *    every STARTTLS protocol, with an EC P-256 certificate from the lab CA: SMTP on 25 (TLS 1.2 and 1.3), IMAP on
 *    143 (TLS 1.3), FTP on 21 (TLS 1.2), XMPP on 5222, LDAP on 389 (TLS 1.0 to 1.2), and PostgreSQL on 5432
 *    (TLS 1.3, post-quantum key exchange) all upgrade; SMTP submission on 587 offers no STARTTLS; POP3 on 110
 *    offers STLS and refuses it. Remote Desktop on 3389 chooses TLS in its X.224 answer, with its own self-signed
 *    RSA 2048 certificate.
 *  - 198.51.100.182 and .185: addresses of the lab's lo-rtr1 and of both lo-gw1 and lo-gw2, not their management addresses
 *    (#253): HTTPS with TLS 1.2 only, and with TLS 1.0 and SSL 3.0, which only a hand-built ClientHello finds, with a
 *    self-signed RSA 1024 certificate (#328).
 *  - app1 (198.51.100.40), an application server no lab network targets but its own (#92): HTTPS on 443 (the default
 *    list), a RabbitMQ console on 15671 (only the extended list has it), and a metrics endpoint on 8050 (no list has
 *    it: only a custom range finds it), all TLS 1.2 and 1.3 with one EC P-256 certificate from the lab CA, valid for
 *    three years. changeApp() stops 443, there and on lo-rtr1, and renews the certificate on 15671.
 *  - db1 (198.51.100.186) and db2 (198.51.100.187), outside every network but their own (#327): on db1, MySQL on 3306
 *    and SQL Server on 1433 take TLS 1.2 and 1.3 with an EC P-256 certificate from the lab CA; on db2 neither does.
 *  - Four hosts outside every network but their own, which answer no SNMP (#201, UNKNOWN_HOSTS): a NAS whose own
 *    certificate names Synology, a firewall whose certificates name Fortinet, a server whose SSH banner names Ubuntu,
 *    and one that says nothing of what it is.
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
  const app = makeCertificate({ commonName: "app1.example.com", dnsNames: ["app1.example.com"], issuer: ca, notAfter: new Date(Date.now() + 3 * 365 * DAY) });
  const appRenewed = makeCertificate({ commonName: "app1.example.com", dnsNames: ["app1.example.com"], issuer: ca, notAfter: new Date(Date.now() + 4 * 365 * DAY) });
  const gateway = makeCertificate({ commonName: "lo-gw.example.com", key: { type: "rsa", bits: 1024 } });
  const db = makeCertificate({ commonName: "db1.example.com", dnsNames: ["db1.example.com"], ipAddresses: [DB_ADDRESS], issuer: ca });
  const nas = makeCertificate({ commonName: "synology", organization: "Synology Inc.", dnsNames: ["synology"] });
  const firewall = makeCertificate({ commonName: "FGT60F-PLACEHOLDER-00012345", organization: "Fortinet" });
  const blank = makeCertificate({ commonName: "service.example.com", dnsNames: ["service.example.com"] });
  const chain = (leaf: MadeCertificate) => `${leaf.cert}${ca.cert}`;
  const legacy = "@SECLEVEL=0";

  const hostKeys = sshHostKeys();
  const malformed = kexinitPayload({ kex: ["curve25519-sha256"], hostKey: ["ssh-rsa"], ciphers: ["aes128-ctr"], macs: ["hmac-sha1"] });
  // The key exchange list says it is far longer than the packet.
  malformed.writeUInt32BE(5000, 17);
  const specs: Spec[] = [
    { address: LOOPBACK_ADDRESS, port: 443, tls: { key: dist.key, cert: dist.cert, minVersion: "TLSv1.2", maxVersion: "TLSv1.2" } },
    { address: "198.51.100.185", port: 443, legacyTls: { versions: [0x0300, 0x0301], suites: [0x0005, 0x000a], chain: [gateway.der] } },
    { address: "192.0.2.1", port: 443, tls: { key: core.key, cert: chain(core), ALPNProtocols: ["h2", "http/1.1"] } },
    {
      address: "192.0.2.1",
      port: 22,
      ssh: {
        // No RSA key: ssh2 offers ssh-rsa (SHA-1 signatures) for one, whatever it is told.
        hostKeys: [hostKeys.ed25519, hostKeys.ecdsa],
        ident: "OpenSSH_9.6",
        // Nothing past its time, and nothing post-quantum: no SHA-1 key exchange or MAC, and no ML-KEM, which ssh2 2.0
        // offers by itself. ssh2 takes a RegExp to remove; its types do not say so.
        algorithms: { kex: { remove: /sha1|mlkem/ }, hmac: { remove: /sha1/ } } as unknown as ssh2.ServerConfig["algorithms"],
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
      // ssh2 has mlkem768x25519-sha256 and none of these.
      hybrid: {
        kex: ["mlkem768nistp256-sha256", "sntrup761x25519-sha512", "sntrup761x25519-sha512@openssh.com", "kex-strict-s-v00@openssh.com"],
        keys: { "ssh-ed25519": publicHostKey(ed25519HostKey()) },
        ciphers: ["chacha20-poly1305@openssh.com", "aes256-gcm@openssh.com"],
        macs: ["hmac-sha2-256-etm@openssh.com"],
      },
    },
    {
      address: "203.0.113.10",
      port: 22,
      ssh: { hostKeys: [ed25519HostKey()], ident: "OpenSSH_9.8", algorithms: { kex: { remove: /mlkem/ } } as unknown as ssh2.ServerConfig["algorithms"] },
    },
    { address: UNKNOWN_HOSTS.nas, port: 443, tls: { key: nas.key, cert: nas.cert } },
    ...[443, 10443].map((port) => ({ address: UNKNOWN_HOSTS.firewall, port, tls: { key: firewall.key, cert: firewall.cert } })),
    { address: UNKNOWN_HOSTS.server, port: 22, ssh: { hostKeys: [ed25519HostKey()], ident: "OpenSSH_9.6p1 Ubuntu-3ubuntu13" } },
    { address: UNKNOWN_HOSTS.blank, port: 443, tls: { key: blank.key, cert: blank.cert } },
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
    // Telnet over TLS on an old UPS card: SSL 3.0 and TLS 1.0, RC4 and 3DES only, which OpenSSL cannot offer.
    { address: "192.0.2.250", port: 992, legacyTls: { versions: [0x0300, 0x0301], suites: [0x0005, 0x000a] } },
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
    ...[443, 15671, 8050].map((port) => ({ address: APP_ADDRESS, port, tls: { key: app.key, cert: chain(app), minVersion: "TLSv1.2" as const } })),
    ...([[3306, "mysql"], [1433, "mssql"]] as const).flatMap(([port, protocol]) => [
      { address: DB_ADDRESS, port, starttls: { protocol, mode: "upgrade" as const, tls: { key: db.key, cert: chain(db), minVersion: "TLSv1.2" as const } } },
      { address: DB_PLAIN_ADDRESS, port, starttls: { protocol, mode: "none" as const, tls: {} } },
    ]),
    { address: APP_RENEWED_ADDRESS, port: 15671, tls: { key: appRenewed.key, cert: chain(appRenewed), minVersion: "TLSv1.2" } },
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
      "hybrid" in spec
        ? sshHybridServer(spec.hybrid)
        : "legacyTls" in spec
        ? legacyTlsServer(spec.legacyTls)
        : "starttls" in spec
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
  // UDP (#93). fw1: a modern VPN gateway, IKEv2 only with ML-KEM, on 500 and 4500, DTLS 1.2 and 1.3 on 4433, and HTTP/3 with ML-KEM on 443 (#332).
  // dist1: an old gateway that still takes 3DES, SHA-1, and MODP-1024, and IKEv1. access1: IKEv1 only, with DES and MD5.
  // access2: a Remote Desktop gateway with DTLS 1.0 and CBC suites on 3391. wan-rtr1: the AWS VPN's customer gateway, IKEv1 only.
  const fw1Ike = { encr: ["AES-GCM-16-256", "AES-GCM-16-128"], prf: ["HMAC-SHA2-512", "HMAC-SHA2-384", "HMAC-SHA2-256"], integ: [], ke: [31, 20, 19], addke: [36], cookie: true };
  const udpSpecs: { address: string; port: number; start: () => Promise<{ close: () => void; address: () => { port: number } }> }[] = [
    { address: "192.0.2.254", port: 500, start: () => ikeResponder({ v2: fw1Ike }) },
    { address: "192.0.2.254", port: 4500, start: () => ikeResponder({ v2: fw1Ike, natT: true }) },
    {
      address: "192.0.2.254",
      port: 443,
      start: () => quicServer({ versions: [0x00000001, 0x6b3343cf], suites: [0x1302, 0x1301, 0x1303], groups: [0x11ec, 0x001d, 0x0017], alpn: ["h3"], chain: [edge.der, ca.der], retry: true }),
    },
    {
      address: "192.0.2.254",
      port: 4433,
      start: () =>
        dtlsServer({ versions: ["DTLSv1.3", "DTLSv1.2"], suites: [0xc02c, 0xc02b, 0xcca9], tls13Suites: [0x1302, 0x1301, 0x1303], chain: [edge.der, ca.der], group: 0x001d, cookie: true, fragment: 400 }),
    },
    {
      address: "192.0.2.11",
      port: 500,
      start: () =>
        ikeResponder({
          v2: { encr: ["AES-CBC-256", "AES-CBC-128", "3DES"], prf: ["HMAC-SHA2-256", "HMAC-SHA1"], integ: ["HMAC-SHA2-256-128", "HMAC-SHA1-96"], ke: [14, 2] },
          v1: ["AES-CBC-256/SHA1/14", "3DES/SHA1/2"],
        }),
    },
    { address: "192.0.2.21", port: 500, start: () => ikeResponder({ v1: ["DES/MD5/1", "3DES/SHA1/2"] }) },
    // wan-rtr1 (203.0.113.46), the fake AWS VPN's customer gateway (#136): an old gateway that answers IKEv1 only.
    { address: "203.0.113.46", port: 500, start: () => ikeResponder({ v1: ["AES-CBC-128/SHA1/2", "3DES/SHA1/2"] }) },
    { address: "192.0.2.22", port: 3391, start: () => dtlsServer({ versions: ["DTLSv1.2", "DTLSv1"], suites: [0xc014, 0xc013, 0x000a], chain: [rdp.der], group: 0x0017 }) },
  ];
  const udpTable: Record<string, Record<number, number>> = {};
  for (const spec of udpSpecs) {
    const socket = await spec.start();
    (udpTable[spec.address] ??= {})[spec.port] = socket.address().port;
    servers.push({ close: (done) => (socket.close(), done()) });
  }

  const appPorts = { ...table[APP_ADDRESS] };
  const loopbackPorts = { ...table[LOOPBACK_ADDRESS] };
  return {
    probe: redirectCryptoProbe(table, [ca.cert], udpTable),
    table,
    udpTable,
    certs: { ca, core, dist, access, edge, ups, mail, rdp, app, appRenewed, db, gateway },
    changeApp: () => {
      const ports = table[APP_ADDRESS]!;
      delete ports[443];
      ports[15671] = table[APP_RENEWED_ADDRESS]![15671]!;
      table[LOOPBACK_ADDRESS] = {};
    },
    undoApp: () => {
      table[APP_ADDRESS] = { ...appPorts };
      table[LOOPBACK_ADDRESS] = { ...loopbackPorts };
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
    },
  };
}
