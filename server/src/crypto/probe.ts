import { createSocket } from "node:dgram";
import { connect as netConnect, isIP } from "node:net";
import type { Duplex } from "node:stream";
import ssh2 from "ssh2";
import { rootCertificates, connect as tlsConnect, type PeerCertificate, type TLSSocket } from "node:tls";
import { netTcpProbe, type TcpAnswer, type TcpProbe } from "../discovery/tcp.js";
import { contextWithoutTrustStore } from "../https/trust.js";
import { readHello, SSH_BANNER, SSH_IDENT, type SshAlgorithms } from "./ssh.js";
import { netSshHybridHostKey } from "./sshHybrid.js";
import { buildClientHello, CERTIFICATE_MAX_BYTES, HELLO_MAX_BYTES, readCertificates, readServerHello, type LegacyVersion } from "./hello.js";
import { describeSent, STARTTLS_MAX_BYTES, startTlsDialogue, tdsTunnel, type StartTlsEnd, type StartTlsProtocol } from "./starttls.js";

/**
 * The crypto inventory's seam (#88, #89, #90): how a crypto scan talks to an
 * address. A plain TCP connect; one TLS handshake with the options it is
 * given, after a STARTTLS dialogue when it names one; a hand-built ClientHello
 * for what OpenSSL cannot offer (#91), closed at the server's first answer or the certificate after it; SSH's opening (identification lines and the server's KEXINIT); and
 * an SSH key exchange far enough to see one host key, by hand where the server takes only one ssh2 lacks (#333). Nothing else: no
 * request is sent after a TLS handshake, no certificate of NerdPoll's is
 * offered, no SSH login is tried, and each connection closes as soon as the
 * server has answered. Tests and the lab use redirectCryptoProbe, which sends the
 * documentation addresses they scan to TLS servers of their own on 127.0.0.1.
 */
export type TlsVersion = "TLSv1.3" | "TLSv1.2" | "TLSv1.1" | "TLSv1";

export type TlsAttempt = {
  minVersion: TlsVersion;
  maxVersion: TlsVersion;
  /** An OpenSSL cipher string; TLS 1.3 suite names restrict TLS 1.3 suites. */
  ciphers?: string;
  /** OpenSSL group names, separated by colons (key exchange groups). */
  groups?: string;
  alpn?: string[];
  /** A DNS name for SNI. Never an address. */
  servername?: string;
  /** Upgrade a plain-text connection first, with this protocol's STARTTLS dialogue. */
  starttls?: StartTlsProtocol;
};

export type TlsGroup = { name: string; type: string; size: number | null };

export type TlsSuccess = {
  ok: true;
  version: string;
  /** OpenSSL's name and the IANA name. */
  suite: { name: string; standardName: string };
  group: TlsGroup | null;
  alpn: string | null;
  /** DER, the server's certificate first, as the handshake gave the chain. */
  chain: Buffer[];
  /** Whether the chain verifies to a CA in Node's CA store; why not when it does not. */
  trusted: boolean;
  trustError: string;
  /** With STARTTLS: what NerdPoll sent before TLS, described. */
  sent?: string[];
};

/**
 * alert: the server answered TLS and refused the handshake. notTls: something answered that is not TLS.
 * With STARTTLS: noStarttls, the service offers none; starttlsRefused, it said no; notService, what answered is not that protocol.
 */
export type TlsFailure = {
  ok: false;
  reason: "alert" | "notTls" | "timeout" | "closed" | "refused" | "noStarttls" | "starttlsRefused" | "notService";
  detail: string;
  /** With STARTTLS: what NerdPoll sent before TLS, described. */
  sent?: string[];
};

export type TlsOutcome = TlsSuccess | TlsFailure;

/** What an SSH server sent first. malformed: it is SSH, but what it sent cannot be read; banner says what it called itself. */
export type SshHelloOutcome =
  | { ok: true; banner: string; algorithms: SshAlgorithms }
  | { ok: false; reason: "notSsh" | "malformed" | "timeout" | "closed" | "refused"; detail: string; banner: string };

/** One host key, as the server sent it during a key exchange limited to the given host key algorithms. */
export type SshHostKeyOutcome = { ok: true; key: Buffer } | { ok: false; detail: string };

/** A hand-built ClientHello (#91): the version and suites it offers, by IANA code. certificate: also wait for the chain after the ServerHello (#328). */
export type HelloAttempt = { version: LegacyVersion; suites: number[]; certificate?: boolean; servername?: string; starttls?: StartTlsProtocol };

/** The server's first answer: the version and suite it chose, with its chain (DER, its own certificate first) when that was asked for, or why it did not choose one. */
export type HelloOutcome = { ok: true; version: LegacyVersion; suite: number; chain?: Buffer[] } | TlsFailure;

/**
 * One UDP conversation with an address and port (#93): the datagrams NerdPoll
 * sends and the ones that come back from there. receive gives the next one
 * within waitMs, null when none came, or "refused" when the host said the port
 * is unreachable; silence says nothing about whether the port is open.
 */
export type UdpSession = {
  send(datagram: Buffer): Promise<void>;
  receive(waitMs: number): Promise<Buffer | null | "refused">;
  close(): void;
};

export type CryptoProbe = {
  tcp: TcpProbe;
  /** A UDP conversation, for IKE and DTLS (#93). */
  udp(address: string, port: number): Promise<UdpSession>;
  /** CAs to trust besides Node's own when checking a chain read by hand (DTLS): the lab's CA. */
  extraCa?: string[];
  tls(address: string, port: number, attempt: TlsAttempt, timeoutMs: number): Promise<TlsOutcome>;
  /** One hand-built ClientHello; the connection closes at the server's first answer, or at its certificate when that is asked for. */
  hello(address: string, port: number, attempt: HelloAttempt, timeoutMs: number): Promise<HelloOutcome>;
  sshHello(address: string, port: number, timeoutMs: number): Promise<SshHelloOutcome>;
  sshHostKey(address: string, port: number, algorithms: string[], timeoutMs: number): Promise<SshHostKeyOutcome>;
  /** The same with a key exchange NerdPoll's SSH client does not have, opened by hand (#333, sshHybrid.ts). */
  sshHybridHostKey(address: string, port: number, kex: string, algorithms: string[], offered: SshAlgorithms, timeoutMs: number): Promise<SshHostKeyOutcome>;
};

/** Why netSshHostKey read no key when the server has no key exchange that NerdPoll's SSH client has. */
export const NO_SHARED_KEX = "No key exchange in common with NerdPoll's SSH client";

/** A ciphers string that also offers what OpenSSL leaves out by default, so a weak server is seen as it is. */
export const OFFER_ALL = "ALL:!aNULL:@SECLEVEL=0";

function chainOf(socket: TLSSocket): Buffer[] {
  const chain: Buffer[] = [];
  const seen = new Set<string>();
  let cert: PeerCertificate | undefined = socket.getPeerCertificate(true) as PeerCertificate & { issuerCertificate?: PeerCertificate };
  while (cert && cert.raw && !seen.has(cert.fingerprint256)) {
    seen.add(cert.fingerprint256);
    chain.push(Buffer.from(cert.raw));
    cert = (cert as PeerCertificate & { issuerCertificate?: PeerCertificate }).issuerCertificate;
    if (chain.length >= 10) break;
  }
  return chain;
}

/** What a failed handshake says about the port. */
export function classifyTlsError(error: NodeJS.ErrnoException): TlsFailure {
  const code = error.code ?? "";
  const text = `${code} ${error.message ?? ""}`;
  if (code === "ECONNREFUSED") return { ok: false, reason: "refused", detail: "Connection refused" };
  if (/ALERT|alert/.test(text)) {
    const alert = /ALERT_([A-Z_]+)/.exec(text)?.[1] ?? /alert ([a-z ]+)/.exec(text)?.[1]?.toUpperCase().replace(/ /g, "_") ?? "HANDSHAKE_FAILURE";
    return { ok: false, reason: "alert", detail: `Alert: ${alert.toLowerCase().replace(/_/g, " ")}` };
  }
  if (/WRONG_VERSION_NUMBER|PACKET_LENGTH_TOO_LONG|RECORD_LAYER_FAILURE|UNEXPECTED_RECORD|HTTP_REQUEST|BAD_RECORD|UNKNOWN_PROTOCOL/i.test(text)) {
    return { ok: false, reason: "notTls", detail: "Not TLS" };
  }
  if (/UNSUPPORTED_PROTOCOL|NO_PROTOCOLS_AVAILABLE|NO_CIPHERS|NO_SHARED|VERSION_TOO_LOW|TLSV1_ALERT_PROTOCOL_VERSION/i.test(text)) {
    return { ok: false, reason: "alert", detail: "Alert: protocol version" };
  }
  if (code === "ECONNRESET" || code === "EPIPE" || /socket disconnected|socket hang up/i.test(text)) {
    return { ok: false, reason: "closed", detail: "Closed during the handshake" };
  }
  if (code === "ETIMEDOUT") return { ok: false, reason: "timeout", detail: "No answer" };
  return { ok: false, reason: "closed", detail: "The handshake failed" };
}

/** The real probe: node:net for the connect, node:tls for the handshake. */
/** extraCa: CAs to trust besides Node's own, for the lab's CA. */
export async function netTlsAttempt(host: string, port: number, attempt: TlsAttempt, timeoutMs: number, extraCa: string[] = []): Promise<TlsOutcome> {
  const started = Date.now();
  let plain: Duplex | undefined;
  let sent: string[] | undefined;
  if (attempt.starttls) {
    const upgraded = await netStartTls(host, port, attempt.starttls, attempt.servername || host, timeoutMs);
    if (!upgraded.ok) return { ...upgraded.failure, sent: upgraded.sent };
    plain = upgraded.socket;
    sent = upgraded.sent;
  }
  const left = Math.max(timeoutMs - (Date.now() - started), 250);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: TlsOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      plain?.destroy();
      resolve(sent ? { ...outcome, sent } : outcome);
    };
    const tls = { minVersion: attempt.minVersion, maxVersion: attempt.maxVersion, ciphers: attempt.ciphers ?? OFFER_ALL, ...(attempt.groups ? { ecdhCurve: attempt.groups } : {}) };
    // The trust store (#218) is for what NerdPoll itself connects to. A scan judges a chain without it.
    const context = extraCa.length ? null : contextWithoutTrustStore(tls);
    const socket = tlsConnect({
      ...(plain ? { socket: plain } : { host, port }),
      servername: attempt.servername && !isIP(attempt.servername) ? attempt.servername : undefined,
      ...tls,
      ...(context ? { secureContext: context } : {}),
      ...(attempt.alpn?.length ? { ALPNProtocols: attempt.alpn } : {}),
      // NerdPoll reads the certificate; whether it verifies is recorded, never enforced, and no data is sent.
      rejectUnauthorized: false,
      ...(extraCa.length ? { ca: [...rootCertificates, ...extraCa] } : {}),
      checkServerIdentity: () => undefined,
    });
    const timer = setTimeout(() => finish({ ok: false, reason: "timeout", detail: "No answer" }), left);
    socket.once("secureConnect", () => {
      const cipher = socket.getCipher();
      const key = socket.getEphemeralKeyInfo() as { type?: string; name?: string; size?: number } | null;
      const group =
        key && key.type ? { name: key.name ?? (key.type === "DH" && key.size ? `ffdhe${key.size}` : key.type), type: key.type, size: key.size ?? null } : null;
      finish({
        ok: true,
        version: socket.getProtocol() ?? "",
        suite: { name: cipher.name, standardName: cipher.standardName ?? cipher.name },
        group,
        alpn: typeof socket.alpnProtocol === "string" ? socket.alpnProtocol : null,
        chain: chainOf(socket),
        trusted: socket.authorized,
        trustError: socket.authorized ? "" : String(socket.authorizationError ?? ""),
      });
    });
    socket.once("error", (error: NodeJS.ErrnoException) => finish(classifyTlsError(error)));
    socket.once("close", () => finish({ ok: false, reason: "closed", detail: "Closed during the handshake" }));
  });
}

/**
 * A hand-built ClientHello (#91), after the STARTTLS dialogue when the port
 * needs one: read the server's first answer, and its certificate when that is
 * asked for, and close. No key exchange starts.
 */
export async function netHelloAttempt(host: string, port: number, attempt: HelloAttempt, timeoutMs: number): Promise<HelloOutcome> {
  const started = Date.now();
  let plain: Duplex | undefined;
  if (attempt.starttls) {
    const upgraded = await netStartTls(host, port, attempt.starttls, attempt.servername || host, timeoutMs);
    if (!upgraded.ok) return upgraded.failure;
    plain = upgraded.socket;
  }
  const left = Math.max(timeoutMs - (Date.now() - started), 250);
  const hello = buildClientHello({ version: attempt.version, suites: attempt.suites, servername: attempt.servername && !isIP(attempt.servername) ? attempt.servername : undefined });
  return new Promise((resolve) => {
    let settled = false;
    let received = Buffer.alloc(0);
    const socket = plain ?? netConnect({ host, port });
    const finish = (outcome: HelloOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeAllListeners("data");
      socket.on("error", () => undefined);
      socket.destroy();
      resolve(outcome);
    };
    /** The ServerHello, while the certificate after it is still to come. A server that sends none is known by its ServerHello alone. */
    let chosen: { ok: true; version: LegacyVersion; suite: number } | null = null;
    const timer = setTimeout(() => finish(chosen ?? { ok: false, reason: "timeout", detail: "No answer" }), left);
    const send = () => socket.write(hello);
    const certificate = (hello: { ok: true; version: LegacyVersion; suite: number }) => {
      const chain = readCertificates(received);
      if (chain) finish({ ...hello, chain });
      else if (received.length > CERTIFICATE_MAX_BYTES) finish(hello);
    };
    if (plain) send();
    else socket.once("connect", send);
    socket.on("data", (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      if (chosen) return certificate(chosen);
      const reply = readServerHello(received, attempt.version);
      if (reply === null) {
        if (received.length > HELLO_MAX_BYTES) finish({ ok: false, reason: "notTls", detail: "Too long" });
        return;
      }
      if (reply.kind === "hello") {
        chosen = { ok: true, version: reply.version, suite: reply.suite };
        if (attempt.certificate) certificate(chosen);
        else finish(chosen);
      }
      else if (reply.kind === "alert") finish({ ok: false, reason: "alert", detail: `Alert: ${reply.detail}` });
      else finish({ ok: false, reason: "notTls", detail: reply.detail });
    });
    socket.once("error", (error: NodeJS.ErrnoException) =>
      finish(chosen ?? (error.code === "ECONNREFUSED" ? { ok: false, reason: "refused", detail: "Connection refused" } : { ok: false, reason: "closed", detail: "Closed before it answered" })),
    );
    socket.once("close", () => finish(chosen ?? { ok: false, reason: "closed", detail: "Closed before it answered" }));
  });
}

/** A STARTTLS dialogue's end, as the reason a TLS attempt did not start. */
function startTlsFailure(end: Exclude<StartTlsEnd, { state: "upgrade" }>): TlsFailure {
  if (end.state === "notOffered") return { ok: false, reason: "noStarttls", detail: end.detail };
  if (end.state === "refused") return { ok: false, reason: "starttlsRefused", detail: end.detail };
  return { ok: false, reason: "notService", detail: end.detail };
}

/**
 * A STARTTLS dialogue on a plain connection: what the protocol needs before
 * TLS, and nothing else. On upgrade, the socket is handed over with no byte
 * of the server's left unread (bytes sent before TLS starts are not used).
 */
export function netStartTls(
  host: string,
  port: number,
  protocol: StartTlsProtocol,
  to: string,
  timeoutMs: number,
): Promise<({ ok: true; socket: Duplex } | { ok: false; failure: TlsFailure }) & { sent: string[] }> {
  return new Promise((resolve) => {
    const dialogue = startTlsDialogue(protocol, to);
    const sent: string[] = [];
    const write = (message: Buffer) => {
      sent.push(describeSent(protocol, message));
      socket.write(message);
    };
    let settled = false;
    let received = Buffer.alloc(0);
    const finish = (result: { ok: true; socket: Duplex } | { ok: false; failure: TlsFailure }, goodbye?: Buffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeAllListeners("data");
      socket.removeAllListeners("error");
      socket.removeAllListeners("close");
      socket.removeAllListeners("connect");
      if (result.ok) {
        socket.on("error", () => undefined);
        // SQL Server carries the handshake inside its own packets.
        return resolve({ ok: true, socket: protocol === "mssql" ? tdsTunnel(socket) : socket, sent });
      }
      socket.on("error", () => undefined);
      if (goodbye) {
        sent.push(describeSent(protocol, goodbye));
        socket.end(goodbye);
      } else socket.destroy();
      setTimeout(() => socket.destroy(), 1000).unref();
      resolve({ ...result, sent });
    };
    const socket = netConnect({ host, port });
    const timer = setTimeout(
      () => finish({ ok: false, failure: received.length ? { ok: false, reason: "notService", detail: "It did not answer as the protocol does" } : { ok: false, reason: "timeout", detail: "No answer" } }),
      timeoutMs,
    );
    socket.once("connect", () => {
      const opening = dialogue.open();
      if (opening) write(opening);
    });
    socket.on("data", (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      if (received.length > STARTTLS_MAX_BYTES) return finish({ ok: false, failure: { ok: false, reason: "notService", detail: "It sent more than the protocol does" } });
      const turn = dialogue.receive(received);
      if (!turn) return;
      if (turn.end?.state === "upgrade") {
        // MySQL answers its last message with TLS alone.
        if (turn.send) write(turn.send);
        return finish({ ok: true, socket });
      }
      if (turn.end) return finish({ ok: false, failure: startTlsFailure(turn.end) }, turn.send);
      if (turn.send) write(turn.send);
    });
    socket.once("error", (error: NodeJS.ErrnoException) =>
      finish({ ok: false, failure: error.code === "ECONNREFUSED" ? { ok: false, reason: "refused", detail: "Connection refused" } : { ok: false, reason: "closed", detail: "Closed before TLS" } }),
    );
    socket.once("close", () => finish({ ok: false, failure: { ok: false, reason: "closed", detail: "Closed before TLS" } }));
  });
}

/**
 * SSH's opening, by hand: connect, send NerdPoll's identification line, and
 * read the server's lines and its first packet. Then close. NerdPoll sends
 * no KEXINIT of its own, so no key exchange starts.
 */
export function netSshHello(host: string, port: number, timeoutMs: number): Promise<SshHelloOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    let received = Buffer.alloc(0);
    let banner = "";
    const finish = (outcome: SshHelloOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(outcome);
    };
    const socket = netConnect({ host, port });
    const timer = setTimeout(
      () => finish({ ok: false, reason: banner ? "malformed" : "timeout", detail: banner ? "it sent no KEXINIT in time" : "No answer", banner }),
      timeoutMs,
    );
    socket.once("connect", () => socket.write(`${SSH_BANNER}\r\n`));
    socket.on("data", (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      if (received.length > 64 * 1024) return finish({ ok: false, reason: "notSsh", detail: "Not SSH", banner });
      const hello = readHello(received);
      if (hello.state === "more") {
        banner = /^SSH-[^\r\n]*/m.exec(received.toString("latin1"))?.[0] ?? banner;
        return;
      }
      if (hello.state === "notSsh") return finish({ ok: false, reason: "notSsh", detail: "Not SSH", banner: "" });
      if (hello.state === "malformed") return finish({ ok: false, reason: "malformed", detail: hello.detail, banner: hello.banner });
      finish({ ok: true, banner: hello.banner, algorithms: hello.algorithms });
    });
    socket.once("error", (error: NodeJS.ErrnoException) =>
      finish({ ok: false, reason: error.code === "ECONNREFUSED" ? "refused" : "closed", detail: error.code === "ECONNREFUSED" ? "Connection refused" : "Closed", banner }),
    );
    socket.once("close", () =>
      finish(banner ? { ok: false, reason: "malformed", detail: "it closed the connection before its KEXINIT", banner } : { ok: false, reason: "closed", detail: "Closed", banner }),
    );
  });
}

/**
 * One host key: an SSH key exchange that offers only the given host key
 * algorithms, and every key exchange, cipher, and MAC NerdPoll's SSH client
 * knows, so it works with old servers too. The key is taken where the
 * client would check it, and refused there, so the connection closes before
 * authentication: no user name or credential is ever sent.
 */
export function netSshHostKey(host: string, port: number, algorithms: string[], timeoutMs: number): Promise<SshHostKeyOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    let key: Buffer | null = null;
    const client = new ssh2.Client();
    const finish = (outcome: SshHostKeyOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.removeAllListeners();
      client.on("error", () => undefined);
      client.end();
      client.destroy();
      resolve(outcome);
    };
    const timer = setTimeout(() => finish(key ? { ok: true, key } : { ok: false, detail: "No answer in time" }), timeoutMs + 500);
    client.on("error", (error: Error) => finish(key ? { ok: true, key } : { ok: false, detail: sshErrorText(error) }));
    client.on("close", () => finish(key ? { ok: true, key } : { ok: false, detail: "The server closed the connection" }));
    try {
      client.connect({
        host,
        port,
        // Never sent: the connection ends at the host key check, before authentication.
        username: "nerdpoll-crypto",
        ident: SSH_IDENT,
        readyTimeout: timeoutMs,
        tryKeyboard: false,
        algorithms: {
          kex: EVERY_ALGORITHM,
          cipher: EVERY_ALGORITHM,
          hmac: EVERY_ALGORITHM,
          serverHostKey: algorithms as never,
        },
        hostVerifier: (presented: Buffer) => {
          key = Buffer.from(presented);
          return false;
        },
      });
    } catch (error) {
      finish({ ok: false, detail: sshErrorText(error) });
    }
  });
}

/** ssh2 appends each algorithm it supports that matches a RegExp; its type definitions do not say so. */
const EVERY_ALGORITHM = { append: /./ } as never;

/** An ssh2 error as a short reason, without addresses or paths. */
function sshErrorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  if (/no matching key exchange/i.test(text)) return NO_SHARED_KEX;
  if (/no matching host key/i.test(text)) return "The server did not use this host key type";
  if (/no matching (cipher|C->S cipher|S->C cipher)/i.test(text)) return "No cipher in common with NerdPoll's SSH client";
  if (/no matching (MAC|C->S MAC|S->C MAC)/i.test(text)) return "No MAC in common with NerdPoll's SSH client";
  if (/Unsupported algorithm/i.test(text)) return "NerdPoll's SSH client cannot use this host key type";
  if (/Timed out/i.test(text)) return "No answer in time";
  if (/ECONNREFUSED/.test(text)) return "Connection refused";
  return "The key exchange failed";
}

/** The most datagrams a conversation keeps unread: an answer is a few, and a flood is dropped. */
const UDP_QUEUE = 32;

/** The real UDP conversation: a node:dgram socket connected to the address and port, so only their datagrams arrive. */
export async function netUdpSession(host: string, port: number): Promise<UdpSession> {
  const socket = createSocket(isIP(host) === 6 ? "udp6" : "udp4");
  const queue: Buffer[] = [];
  let refused = false;
  let closed = false;
  let waiter: (() => void) | null = null;
  const wake = () => {
    const resolve = waiter;
    waiter = null;
    resolve?.();
  };
  socket.on("message", (datagram) => {
    if (queue.length < UDP_QUEUE) queue.push(Buffer.from(datagram));
    wake();
  });
  socket.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "ECONNREFUSED") refused = true;
    wake();
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    socket.connect(port, host, () => {
      socket.off("error", reject);
      resolve();
    });
  });
  return {
    send: (datagram) =>
      new Promise<void>((resolve) => {
        if (closed) return resolve();
        socket.send(datagram, (error) => {
          if ((error as NodeJS.ErrnoException | null)?.code === "ECONNREFUSED") refused = true;
          resolve();
        });
      }),
    receive: async (waitMs) => {
      if (queue.length === 0 && !refused && !closed && waitMs > 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            waiter = null;
            resolve();
          }, waitMs);
          waiter = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
      if (queue.length > 0) return queue.shift()!;
      return refused ? "refused" : null;
    },
    close: () => {
      if (closed) return;
      closed = true;
      wake();
      socket.close();
    },
  };
}

/** A conversation with an address that answers nothing, at once: the redirect's for every address not in its table. */
const SILENT_SESSION: UdpSession = { send: async () => undefined, receive: async () => null, close: () => undefined };

export const netCryptoProbe: CryptoProbe = {
  tcp: netTcpProbe,
  udp: netUdpSession,
  tls: (address, port, attempt, timeoutMs) => netTlsAttempt(address, port, attempt, timeoutMs),
  hello: netHelloAttempt,
  sshHello: netSshHello,
  sshHostKey: netSshHostKey,
  sshHybridHostKey: netSshHybridHostKey,
};

/**
 * For tests and the lab: an address and port in the table connect to the
 * port on 127.0.0.1 it names, with the real TCP and TLS code; any other
 * address answers nothing, at once. No connection leaves the machine.
 * extraCa: the lab's own CA, trusted as a company's private CA would be.
 */
export function redirectCryptoProbe(
  table: Record<string, Record<number, number>>,
  extraCa: string[] = [],
  udpTable: Record<string, Record<number, number>> = {},
): CryptoProbe {
  const local = (address: string, port: number) => table[address]?.[port];
  return {
    extraCa,
    udp: async (address, port) => {
      const target = udpTable[address]?.[port];
      return target === undefined ? SILENT_SESSION : netUdpSession("127.0.0.1", target);
    },
    tcp: async (address, port, timeoutMs) => {
      const target = local(address, port);
      if (target === undefined) return (table[address] ? "refused" : "silent") as TcpAnswer;
      return netTcpProbe("127.0.0.1", target, timeoutMs);
    },
    tls: async (address, port, attempt, timeoutMs) => {
      const target = local(address, port);
      if (target === undefined) return { ok: false, reason: "refused", detail: "Connection refused" };
      return netTlsAttempt("127.0.0.1", target, attempt, timeoutMs, extraCa);
    },
    hello: async (address, port, attempt, timeoutMs) => {
      const target = local(address, port);
      if (target === undefined) return { ok: false, reason: "refused", detail: "Connection refused" };
      return netHelloAttempt("127.0.0.1", target, attempt, timeoutMs);
    },
    sshHello: async (address, port, timeoutMs) => {
      const target = local(address, port);
      if (target === undefined) return { ok: false, reason: "refused", detail: "Connection refused", banner: "" };
      return netSshHello("127.0.0.1", target, timeoutMs);
    },
    sshHostKey: async (address, port, algorithms, timeoutMs) => {
      const target = local(address, port);
      if (target === undefined) return { ok: false, detail: "Connection refused" };
      return netSshHostKey("127.0.0.1", target, algorithms, timeoutMs);
    },
    sshHybridHostKey: async (address, port, kex, algorithms, offered, timeoutMs) => {
      const target = local(address, port);
      if (target === undefined) return { ok: false, detail: "Connection refused" };
      return netSshHybridHostKey("127.0.0.1", target, kex, algorithms, offered, timeoutMs);
    },
  };
}
