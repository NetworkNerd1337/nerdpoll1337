import { isIP } from "node:net";
import { rootCertificates, connect as tlsConnect, type PeerCertificate, type TLSSocket } from "node:tls";
import { netTcpProbe, type TcpAnswer, type TcpProbe } from "../discovery/tcp.js";

/**
 * The crypto inventory's seam (#88): how a crypto scan talks to an address.
 * A plain TCP connect, and one TLS handshake with the options it is given.
 * Nothing else: no request is sent after the handshake, no certificate of
 * NerdPoll's is offered, and the connection closes as soon as the server has
 * answered. Tests and the lab use redirectCryptoProbe, which sends the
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
};

/** alert: the server answered TLS and refused the handshake. notTls: something answered that is not TLS. */
export type TlsFailure = { ok: false; reason: "alert" | "notTls" | "timeout" | "closed" | "refused"; detail: string };

export type TlsOutcome = TlsSuccess | TlsFailure;

export type CryptoProbe = {
  tcp: TcpProbe;
  tls(address: string, port: number, attempt: TlsAttempt, timeoutMs: number): Promise<TlsOutcome>;
};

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
export function netTlsAttempt(host: string, port: number, attempt: TlsAttempt, timeoutMs: number, extraCa: string[] = []): Promise<TlsOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: TlsOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(outcome);
    };
    const socket = tlsConnect({
      host,
      port,
      servername: attempt.servername && !isIP(attempt.servername) ? attempt.servername : undefined,
      minVersion: attempt.minVersion,
      maxVersion: attempt.maxVersion,
      ciphers: attempt.ciphers ?? OFFER_ALL,
      ...(attempt.groups ? { ecdhCurve: attempt.groups } : {}),
      ...(attempt.alpn?.length ? { ALPNProtocols: attempt.alpn } : {}),
      // NerdPoll reads the certificate; whether it verifies is recorded, never enforced, and no data is sent.
      rejectUnauthorized: false,
      ...(extraCa.length ? { ca: [...rootCertificates, ...extraCa] } : {}),
      checkServerIdentity: () => undefined,
    });
    const timer = setTimeout(() => finish({ ok: false, reason: "timeout", detail: "No answer" }), timeoutMs);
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

export const netCryptoProbe: CryptoProbe = {
  tcp: netTcpProbe,
  tls: (address, port, attempt, timeoutMs) => netTlsAttempt(address, port, attempt, timeoutMs),
};

/**
 * For tests and the lab: an address and port in the table connect to the
 * port on 127.0.0.1 it names, with the real TCP and TLS code; any other
 * address answers nothing, at once. No connection leaves the machine.
 * extraCa: the lab's own CA, trusted as a company's private CA would be.
 */
export function redirectCryptoProbe(table: Record<string, Record<number, number>>, extraCa: string[] = []): CryptoProbe {
  const local = (address: string, port: number) => table[address]?.[port];
  return {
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
  };
}
