import { Duplex } from "node:stream";

/**
 * STARTTLS (#90): the few plain-text messages a service needs before it
 * upgrades a connection to TLS. Each protocol is a small dialogue: it reads
 * what the server sends, answers with the next command the upgrade needs,
 * and ends when the server says to start TLS, that it offers no STARTTLS,
 * that it refuses it, or that it is not this protocol at all.
 *
 * NerdPoll sends only what the upgrade needs: a greeting where the protocol
 * requires one, a capability query, the upgrade command, and a polite
 * goodbye when there is no upgrade. Never `MAIL FROM`, a login, a user name,
 * a password, or a query. docs/crypto.md lists what is sent to each, from
 * STARTTLS_SENDS, and crypto.test.ts fails if the two differ.
 */

export type StartTlsProtocol = "smtp" | "imap" | "pop3" | "ftp" | "xmpp" | "ldap" | "postgres" | "rdp" | "mysql" | "mssql";

/** The ports where a service upgrades a plain-text connection, and the dialogue for each. */
export const STARTTLS_PORTS: Readonly<Record<number, StartTlsProtocol>> = {
  21: "ftp",
  25: "smtp",
  110: "pop3",
  143: "imap",
  389: "ldap",
  587: "smtp",
  1433: "mssql",
  3306: "mysql",
  3389: "rdp",
  5222: "xmpp",
  5432: "postgres",
};

export const STARTTLS_LABELS: Readonly<Record<StartTlsProtocol, string>> = {
  smtp: "SMTP",
  imap: "IMAP",
  pop3: "POP3",
  ftp: "FTP",
  xmpp: "XMPP",
  ldap: "LDAP",
  postgres: "PostgreSQL",
  rdp: "RDP",
  mysql: "MySQL",
  mssql: "SQL Server",
};

/** The name NerdPoll gives itself where a protocol asks for one: a reserved name (RFC 2606) that says what it is. */
export const STARTTLS_CLIENT_NAME = "nerdpoll-crypto.invalid";

/** What NerdPoll sends to each, in order; the goodbye only when there is no upgrade. */
export const STARTTLS_SENDS: Readonly<Record<StartTlsProtocol, readonly string[]>> = {
  smtp: [`EHLO ${STARTTLS_CLIENT_NAME}`, "STARTTLS", "QUIT (when there is no upgrade)"],
  imap: ["a1 CAPABILITY", "a2 STARTTLS", "a2 LOGOUT (when there is no upgrade)"],
  pop3: ["CAPA", "STLS", "QUIT (when there is no upgrade)"],
  ftp: ["FEAT", "AUTH TLS", "QUIT (when there is no upgrade)"],
  xmpp: ["<stream:stream to='…'> (the device's name, else its address)", "<starttls/>", "</stream:stream> (when there is no upgrade)"],
  ldap: ["StartTLS extended request (OID 1.3.6.1.4.1.1466.20037)"],
  postgres: ["SSLRequest (8 bytes)"],
  rdp: ["X.224 Connection Request asking for TLS or CredSSP (19 bytes, with no cookie or routing token)"],
  mysql: ["SSLRequest (36 bytes, which name no one)"],
  mssql: ["PRELOGIN asking for encryption (47 bytes)"],
};

/**
 * How a dialogue ended. upgrade: start TLS now. notOffered: the service does
 * not offer STARTTLS. refused: it offers it but said no. notService: what
 * answered is not this protocol.
 */
export type StartTlsEnd =
  | { state: "upgrade" }
  | { state: "notOffered"; detail: string }
  | { state: "refused"; detail: string }
  | { state: "notService"; detail: string };

/** One turn: bytes to send (if any), and the end (if this was the last turn). */
export type StartTlsTurn = { send?: Buffer; end?: StartTlsEnd };

/**
 * A dialogue: open() is what to send on connect (nothing for a protocol
 * where the server speaks first); receive() is given every byte so far and
 * answers null while it needs more.
 */
export type StartTlsDialogue = {
  open(): Buffer | null;
  receive(received: Buffer): StartTlsTurn | null;
};

/** The most a dialogue reads before it calls what answered something else. */
export const STARTTLS_MAX_BYTES = 64 * 1024;

const text = (value: string) => Buffer.from(`${value}\r\n`, "latin1");

/** A short, printable form of what a server said, for a note. */
function said(value: string): string {
  const line = value.replace(/[^\x20-\x7e]+/g, " ").trim();
  return line.length > 120 ? `${line.slice(0, 117)}…` : line;
}

/** Complete CRLF- or LF-ended lines, and whether a partial line is waiting. */
function linesOf(received: Buffer): string[] {
  const all = received.toString("latin1");
  const end = all.lastIndexOf("\n");
  if (end < 0) return [];
  return all
    .slice(0, end)
    .split("\n")
    .map((line) => line.replace(/\r$/, ""));
}

/**
 * An SMTP or FTP reply (RFC 5321 section 4.2, RFC 959 section 4.2): one or
 * more lines, the last starting with the code and a space. FTP's lines in
 * between may start with anything.
 */
type Reply = { code: number; lines: string[] };
function nextReply(lines: string[], from: number): { reply: Reply; next: number } | "more" | "bad" {
  if (from >= lines.length) return "more";
  const first = /^(\d{3})([ -])/.exec(lines[from]!) ?? (/^\d{3}$/.test(lines[from]!) ? [lines[from]!, lines[from]!, " "] : null);
  if (!first) return "bad";
  const code = first[1]!;
  if (first[2] === " ") return { reply: { code: Number(code), lines: [lines[from]!] }, next: from + 1 };
  for (let index = from + 1; index < lines.length; index += 1) {
    if (lines[index]!.startsWith(`${code} `) || lines[index] === code) return { reply: { code: Number(code), lines: lines.slice(from, index + 1) }, next: index + 1 };
  }
  return "more";
}

/** Replies after the first `skip` ones, or "more" or "bad". */
function replies(received: Buffer): Reply[] | "bad" {
  const lines = linesOf(received);
  const found: Reply[] = [];
  let at = 0;
  for (;;) {
    const next = nextReply(lines, at);
    if (next === "more") return found;
    if (next === "bad") return found.length ? found : "bad";
    found.push(next.reply);
    at = next.next;
  }
}

function replyText(reply: Reply): string {
  return said(reply.lines.map((line) => line.replace(/^\d{3}[ -]?/, "")).join(" "));
}

/** SMTP (RFC 3207): greeting, EHLO, STARTTLS. */
function smtp(): StartTlsDialogue {
  let stage: "greeting" | "ehlo" | "starttls" = "greeting";
  let seen = 0;
  return {
    open: () => null,
    receive(received) {
      const all = replies(received);
      if (all === "bad") return { end: { state: "notService", detail: "Not SMTP" } };
      if (all.length <= seen) return null;
      const reply = all[seen]!;
      seen += 1;
      if (stage === "greeting") {
        if (reply.code !== 220) {
          return reply.code >= 400 && reply.code < 600
            ? { send: text("QUIT"), end: { state: "refused", detail: `It refused the connection: ${reply.code} ${replyText(reply)}` } }
            : { end: { state: "notService", detail: "Not SMTP" } };
        }
        stage = "ehlo";
        return { send: text(`EHLO ${STARTTLS_CLIENT_NAME}`) };
      }
      if (stage === "ehlo") {
        if (reply.code !== 250) return { send: text("QUIT"), end: { state: "notOffered", detail: `It does not take EHLO (${reply.code}), so it offers no STARTTLS` } };
        if (!reply.lines.some((line) => /^250[ -]STARTTLS\b/i.test(line))) {
          return { send: text("QUIT"), end: { state: "notOffered", detail: "Its EHLO reply lists no STARTTLS" } };
        }
        stage = "starttls";
        return { send: text("STARTTLS") };
      }
      if (reply.code === 220) return { end: { state: "upgrade" } };
      return { send: text("QUIT"), end: { state: "refused", detail: `${reply.code} ${replyText(reply)}` } };
    },
  };
}

/** FTP (RFC 4217): greeting, FEAT, AUTH TLS. */
function ftp(): StartTlsDialogue {
  let stage: "greeting" | "feat" | "auth" = "greeting";
  let seen = 0;
  let advertised: boolean | null = null;
  return {
    open: () => null,
    receive(received) {
      const all = replies(received);
      if (all === "bad") return { end: { state: "notService", detail: "Not FTP" } };
      if (all.length <= seen) return null;
      const reply = all[seen]!;
      seen += 1;
      if (stage === "greeting") {
        // 120: ready in a few minutes; the reply that follows is the greeting.
        if (reply.code === 120) return null;
        if (reply.code !== 220) {
          return reply.code >= 400 && reply.code < 600
            ? { end: { state: "refused", detail: `It refused the connection: ${reply.code} ${replyText(reply)}` } }
            : { end: { state: "notService", detail: "Not FTP" } };
        }
        stage = "feat";
        return { send: text("FEAT") };
      }
      if (stage === "feat") {
        if (reply.code === 211) {
          advertised = reply.lines.some((line) => /^\s*AUTH\b.*\bTLS\b/i.test(line));
          if (!advertised) return { send: text("QUIT"), end: { state: "notOffered", detail: "Its FEAT reply lists no AUTH TLS" } };
        }
        stage = "auth";
        return { send: text("AUTH TLS") };
      }
      if (reply.code === 234) return { end: { state: "upgrade" } };
      return {
        send: text("QUIT"),
        end: advertised ? { state: "refused", detail: `${reply.code} ${replyText(reply)}` } : { state: "notOffered", detail: `It does not take AUTH TLS: ${reply.code} ${replyText(reply)}` },
      };
    },
  };
}

/** IMAP (RFC 3501 section 6.2.1): greeting, CAPABILITY, STARTTLS. */
function imap(): StartTlsDialogue {
  let stage: "greeting" | "capability" | "starttls" = "greeting";
  let read = 0;
  let advertised = false;
  return {
    open: () => null,
    receive(received) {
      const lines = linesOf(received);
      for (; read < lines.length; read += 1) {
        const line = lines[read]!;
        if (stage === "greeting") {
          if (/^\* (OK|PREAUTH)\b/i.test(line)) {
            stage = "capability";
            read += 1;
            return { send: text("a1 CAPABILITY") };
          }
          if (/^\* BYE\b/i.test(line)) return { end: { state: "refused", detail: `It refused the connection: ${said(line.slice(2))}` } };
          return { end: { state: "notService", detail: "Not IMAP" } };
        }
        if (stage === "capability") {
          if (/^\* CAPABILITY\b/i.test(line) && /\bSTARTTLS\b/i.test(line)) advertised = true;
          if (/^a1 /i.test(line)) {
            if (!advertised) {
              read += 1;
              return { send: text("a2 LOGOUT"), end: { state: "notOffered", detail: "Its CAPABILITY reply lists no STARTTLS" } };
            }
            stage = "starttls";
            read += 1;
            return { send: text("a2 STARTTLS") };
          }
          continue;
        }
        if (/^a2 OK\b/i.test(line)) return { end: { state: "upgrade" } };
        if (/^a2 /i.test(line)) return { send: text("a2 LOGOUT"), end: { state: "refused", detail: said(line.slice(3)) } };
      }
      return null;
    },
  };
}

/** POP3 (RFC 2595 section 4): greeting, CAPA, STLS. */
function pop3(): StartTlsDialogue {
  let stage: "greeting" | "capa" | "stls" = "greeting";
  let read = 0;
  let advertised: boolean | null = null;
  let inList = false;
  return {
    open: () => null,
    receive(received) {
      const lines = linesOf(received);
      for (; read < lines.length; read += 1) {
        const line = lines[read]!;
        if (stage === "greeting") {
          read += 1;
          if (/^\+OK\b/i.test(line)) {
            stage = "capa";
            return { send: text("CAPA") };
          }
          if (/^-ERR\b/i.test(line)) return { end: { state: "refused", detail: `It refused the connection: ${said(line.slice(4))}` } };
          return { end: { state: "notService", detail: "Not POP3" } };
        }
        if (stage === "capa") {
          if (!inList) {
            if (/^\+OK\b/i.test(line)) {
              inList = true;
              advertised = false;
              continue;
            }
            // A server without CAPA (RFC 1939 only) may still take STLS.
            stage = "stls";
            read += 1;
            return { send: text("STLS") };
          }
          if (line === ".") {
            read += 1;
            if (!advertised) return { send: text("QUIT"), end: { state: "notOffered", detail: "Its CAPA reply lists no STLS" } };
            stage = "stls";
            return { send: text("STLS") };
          }
          if (/^STLS\b/i.test(line)) advertised = true;
          continue;
        }
        read += 1;
        if (/^\+OK\b/i.test(line)) return { end: { state: "upgrade" } };
        return {
          send: text("QUIT"),
          end: advertised ? { state: "refused", detail: said(line.replace(/^-ERR\s*/i, "")) || "It said no" } : { state: "notOffered", detail: `It does not take STLS: ${said(line)}` },
        };
      }
      return null;
    },
  };
}

function xmlAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/'/g, "&apos;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** XMPP (RFC 6120 section 5): stream header, <starttls/>. */
function xmpp(to: string): StartTlsDialogue {
  let stage: "features" | "proceed" = "features";
  let from = 0;
  const close = Buffer.from("</stream:stream>", "latin1");
  return {
    open: () =>
      Buffer.from(
        `<?xml version='1.0'?><stream:stream to='${xmlAttribute(to)}' version='1.0' xmlns='jabber:client' xmlns:stream='http://etherx.jabber.org/streams'>`,
        "latin1",
      ),
    receive(received) {
      const all = received.toString("latin1");
      if (stage === "features") {
        const start = all.trimStart();
        if (start.length > 0 && !start.startsWith("<")) return { end: { state: "notService", detail: "Not XMPP" } };
        if (/<stream:error\b/.test(all)) {
          const condition = /<stream:error>\s*<([a-z-]+)/.exec(all)?.[1] ?? "an error";
          return { end: { state: "refused", detail: `It closed the stream with ${condition}` } };
        }
        const end = /<\/stream:features>|<stream:features\s*\/>/.exec(all);
        if (!end) return null;
        const features = all.slice(0, end.index + end[0].length);
        if (!/<stream:stream\b/.test(features)) return { end: { state: "notService", detail: "Not XMPP" } };
        from = end.index + end[0].length;
        if (!/<starttls\b[^>]*urn:ietf:params:xml:ns:xmpp-tls/.test(features)) {
          return { send: close, end: { state: "notOffered", detail: "Its stream features list no STARTTLS" } };
        }
        stage = "proceed";
        return { send: Buffer.from("<starttls xmlns='urn:ietf:params:xml:ns:xmpp-tls'/>", "latin1") };
      }
      const rest = all.slice(from);
      if (/<proceed\b/.test(rest)) return { end: { state: "upgrade" } };
      if (/<failure\b/.test(rest)) return { send: close, end: { state: "refused", detail: "It answered <failure/>" } };
      if (/<stream:error\b/.test(rest)) return { end: { state: "refused", detail: "It closed the stream" } };
      return null;
    },
  };
}

/** LDAP's StartTLS extended request (RFC 4511 section 4.14), message ID 1. */
export const LDAP_STARTTLS_REQUEST = Buffer.concat([
  Buffer.from([0x30, 0x1d, 0x02, 0x01, 0x01, 0x77, 0x18, 0x80, 0x16]),
  Buffer.from("1.3.6.1.4.1.1466.20037", "latin1"),
]);

/** A BER length at `at`: its value and where the contents start, or null while bytes are missing. */
function berLength(bytes: Buffer, at: number): { length: number; start: number } | "bad" | null {
  if (at >= bytes.length) return null;
  const first = bytes[at]!;
  if (first < 0x80) return { length: first, start: at + 1 };
  const count = first & 0x7f;
  if (count === 0 || count > 4) return "bad";
  if (at + count >= bytes.length) return null;
  let length = 0;
  for (let index = 1; index <= count; index += 1) length = length * 256 + bytes[at + index]!;
  return { length, start: at + 1 + count };
}

const LDAP_RESULTS: Record<number, string> = {
  1: "operations error",
  2: "protocol error",
  3: "time limit exceeded",
  7: "auth method not supported",
  8: "stronger auth required",
  51: "busy",
  52: "unavailable",
  53: "unwilling to perform",
  80: "other",
};

/** LDAP: one StartTLS extended request; the ExtendedResponse's result code says yes or no. */
function ldap(): StartTlsDialogue {
  return {
    open: () => LDAP_STARTTLS_REQUEST,
    receive(received) {
      if (received[0] !== 0x30) return { end: { state: "notService", detail: "Not LDAP" } };
      const outer = berLength(received, 1);
      if (outer === "bad") return { end: { state: "notService", detail: "Not LDAP" } };
      if (!outer) return null;
      if (outer.length > STARTTLS_MAX_BYTES) return { end: { state: "notService", detail: "Not LDAP" } };
      if (received.length < outer.start + outer.length) return null;
      const message = received.subarray(outer.start, outer.start + outer.length);
      // messageID INTEGER, then the protocol operation.
      if (message[0] !== 0x02) return { end: { state: "notService", detail: "Not LDAP" } };
      const id = berLength(message, 1);
      if (!id || id === "bad") return { end: { state: "notService", detail: "Not LDAP" } };
      const op = id.start + id.length;
      if (message[op] !== 0x78) return { end: { state: "notService", detail: "Not LDAP" } };
      const body = berLength(message, op + 1);
      if (!body || body === "bad") return { end: { state: "notService", detail: "Not LDAP" } };
      // resultCode ENUMERATED.
      if (message[body.start] !== 0x0a) return { end: { state: "notService", detail: "Not LDAP" } };
      const code = berLength(message, body.start + 1);
      if (!code || code === "bad" || code.length < 1 || code.length > 4) return { end: { state: "notService", detail: "Not LDAP" } };
      let result = 0;
      for (let index = 0; index < code.length; index += 1) result = result * 256 + (message[code.start + index] ?? 0);
      if (result === 0) return { end: { state: "upgrade" } };
      const name = LDAP_RESULTS[result] ? `${result}, ${LDAP_RESULTS[result]}` : String(result);
      // A server that does not know the StartTLS operation answers protocolError (RFC 4511 section 4.12).
      if (result === 2) return { end: { state: "notOffered", detail: `It does not support the StartTLS operation (result ${name})` } };
      return { end: { state: "refused", detail: `Result ${name}` } };
    },
  };
}

/** PostgreSQL's SSLRequest: length 8, code 80877103. */
export const POSTGRES_SSL_REQUEST = Buffer.from([0x00, 0x00, 0x00, 0x08, 0x04, 0xd2, 0x16, 0x2f]);

/** PostgreSQL: one SSLRequest; the server answers one byte, S or N. */
function postgres(): StartTlsDialogue {
  return {
    open: () => POSTGRES_SSL_REQUEST,
    receive(received) {
      const answer = received[0];
      if (answer === 0x53) {
        // Bytes after the S were sent before TLS, so they are not to be trusted (CVE-2021-23222); a server that sends them is not upgraded.
        return received.length === 1 ? { end: { state: "upgrade" } } : { end: { state: "refused", detail: "It sent data after its S, before TLS" } };
      }
      if (answer === 0x4e) return { end: { state: "notOffered", detail: "It answered N: this server does not take TLS" } };
      if (answer === 0x45) return { end: { state: "refused", detail: "It answered with an error" } };
      return { end: { state: "notService", detail: "Not PostgreSQL" } };
    },
  };
}

/**
 * Remote Desktop's X.224 Connection Request (MS-RDPBCGR 2.2.1.1): a TPKT
 * header, the request, and an RDP Negotiation Request for TLS (1) or CredSSP
 * (2), both of which start with a TLS handshake. No routing token or cookie,
 * so no user name. CredSSP's authentication runs inside TLS, after the
 * handshake NerdPoll reads, so NerdPoll closes before it.
 */
export const RDP_CONNECTION_REQUEST = Buffer.from([
  0x03, 0x00, 0x00, 0x13, // TPKT: version 3, 19 bytes
  0x0e, 0xe0, 0x00, 0x00, 0x00, 0x00, 0x00, // X.224 Connection Request
  0x01, 0x00, 0x08, 0x00, 0x03, 0x00, 0x00, 0x00, // RDP_NEG_REQ: PROTOCOL_SSL | PROTOCOL_HYBRID
]);

/** The reasons an RDP server gives for refusing the security NerdPoll asked for (RDP_NEG_FAILURE). */
const RDP_FAILURES: Record<number, { state: "notOffered" | "refused"; detail: string }> = {
  1: { state: "refused", detail: "It requires TLS but would not start it (SSL_REQUIRED_BY_SERVER)" },
  2: { state: "notOffered", detail: "It allows only standard RDP security, which uses no TLS (SSL_NOT_ALLOWED_BY_SERVER)" },
  3: { state: "refused", detail: "It has no certificate for TLS (SSL_CERT_NOT_ON_SERVER)" },
  4: { state: "refused", detail: "It found the request inconsistent (INCONSISTENT_FLAGS)" },
  5: { state: "refused", detail: "It requires CredSSP (HYBRID_REQUIRED_BY_SERVER)" },
  6: { state: "refused", detail: "It requires TLS with user authentication (SSL_WITH_USER_AUTH_REQUIRED_BY_SERVER)" },
};

/** RDP: one Connection Request; the Connection Confirm says which security the server chose. */
function rdp(): StartTlsDialogue {
  return {
    open: () => RDP_CONNECTION_REQUEST,
    receive(received) {
      if (received[0] !== 0x03 || (received.length > 1 && received[1] !== 0x00)) return { end: { state: "notService", detail: "Not RDP" } };
      if (received.length < 4) return null;
      const length = received.readUInt16BE(2);
      if (length < 11) return { end: { state: "notService", detail: "Not RDP" } };
      if (received.length < length) return null;
      if ((received[5]! & 0xf0) !== 0xd0) return { end: { state: "notService", detail: "Not RDP" } };
      // An old server answers with no negotiation: standard RDP security, RC4 and no TLS.
      if (length < 19) return { end: { state: "notOffered", detail: "It answered without negotiation: standard RDP security only, which uses no TLS" } };
      const type = received[11];
      const code = received.readUInt32LE(15);
      if (type === 0x03) return { end: RDP_FAILURES[code] ?? { state: "refused", detail: `It refused, with failure code ${code}` } };
      if (type !== 0x02) return { end: { state: "notService", detail: "Not RDP" } };
      if (code === 0) return { end: { state: "notOffered", detail: "It chose standard RDP security, which uses no TLS" } };
      if (received.length > length) return { end: { state: "refused", detail: "It sent data after its answer, before TLS" } };
      return { end: { state: "upgrade" } };
    },
  };
}

/**
 * MySQL's SSLRequest (#327): the header (32 bytes, sequence 1), then the
 * capabilities CLIENT_SSL, CLIENT_PROTOCOL_41, and CLIENT_SECURE_CONNECTION,
 * the largest packet, the character set (utf8mb4), and 23 zeros. It is a login
 * cut off before the user name: the TLS handshake follows at once.
 */
export const MYSQL_SSL_REQUEST = Buffer.concat([Buffer.from([0x20, 0x00, 0x00, 0x01, 0x00, 0x8a, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x2d]), Buffer.alloc(23)]);
const MYSQL_CLIENT_SSL = 0x0800;

/** MySQL and MariaDB: the server greets with its version and what it can do; CLIENT_SSL among that says it takes TLS. */
function mysql(): StartTlsDialogue {
  return {
    open: () => null,
    receive(received) {
      const not: StartTlsTurn = { end: { state: "notService", detail: "Not MySQL" } };
      if (received.length < 5) return null;
      const length = received.readUIntLE(0, 3);
      // The greeting is the first packet, version 10; an error in its place says why the server will not talk.
      if (received[3] !== 0 || length < 3 || length > 4096 || (received[4] !== 0x0a && received[4] !== 0xff)) return not;
      if (received.length < 4 + length) return null;
      const body = received.subarray(4, 4 + length);
      if (body[0] === 0xff) return { end: { state: "refused", detail: said(body.subarray(3).toString("latin1")) || `Error ${body.readUInt16LE(1)}` } };
      const end = body.indexOf(0, 1);
      // After the version: the connection's number (4), the first part of the challenge (8), a zero, and the lower capabilities (2).
      if (end < 0 || body.length < end + 16) return not;
      if (!(body.readUInt16LE(end + 14) & MYSQL_CLIENT_SSL)) return { end: { state: "notOffered", detail: "Its greeting does not offer TLS" } };
      if (received.length > 4 + length) return { end: { state: "refused", detail: "It sent data after its greeting, before TLS" } };
      return { send: MYSQL_SSL_REQUEST, end: { state: "upgrade" } };
    },
  };
}

/** A TDS packet (MS-TDS 2.2.3.1) of type PRELOGIN; `last` ends the message. */
function tdsPacket(body: Buffer, id: number, last: boolean): Buffer {
  const header = Buffer.from([0x12, last ? 1 : 0, 0, 0, 0, 0, id & 0xff, 0]);
  header.writeUInt16BE(body.length + 8, 2);
  return Buffer.concat([header, body]);
}

/**
 * SQL Server's PRELOGIN (#327, MS-TDS 2.2.6.5): the version, encryption on, no
 * instance name, no thread, and no MARS. It names no user, computer, or program.
 */
export const MSSQL_PRELOGIN = tdsPacket(
  Buffer.from([
    0x00, 0x00, 0x1a, 0x00, 0x06, // VERSION, 6 bytes at 26
    0x01, 0x00, 0x20, 0x00, 0x01, // ENCRYPTION, 1 byte at 32
    0x02, 0x00, 0x21, 0x00, 0x01, // INSTOPT, 1 byte at 33
    0x03, 0x00, 0x22, 0x00, 0x04, // THREADID, 4 bytes at 34
    0x04, 0x00, 0x26, 0x00, 0x01, // MARS, 1 byte at 38
    0xff, // TERMINATOR
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, // the version
    0x01, // ENCRYPT_ON
    0x00, // no instance name
    0x00, 0x00, 0x00, 0x00, // no thread
    0x00, // MARS off
  ]),
  0,
  true,
);

/** SQL Server (TDS 7.x): one PRELOGIN; the server's ENCRYPTION option says whether TLS follows. */
function mssql(): StartTlsDialogue {
  return {
    open: () => MSSQL_PRELOGIN,
    receive(received) {
      const not: StartTlsTurn = { end: { state: "notService", detail: "Not SQL Server" } };
      if (received[0] !== 0x04) return not;
      if (received.length < 8) return null;
      const length = received.readUInt16BE(2);
      if (length < 14 || length > 4096) return not;
      if (received.length < length) return null;
      const body = received.subarray(8, length);
      for (let at = 0; at < body.length && body[at] !== 0xff; at += 5) {
        if (at + 5 > body.length) return not;
        const offset = body.readUInt16BE(at + 1);
        if (body[at] !== 0x01) continue;
        const encryption = body[offset];
        if (encryption === undefined || body.readUInt16BE(at + 3) !== 1) return not;
        if (encryption === 0x02) return { end: { state: "notOffered", detail: "It answered that encryption is not available" } };
        if (![0x00, 0x01, 0x03].includes(encryption)) return not;
        if (received.length > length) return { end: { state: "refused", detail: "It sent data after its answer, before TLS" } };
        return { end: { state: "upgrade" } };
      }
      return not;
    },
  };
}

/** The most TLS one TDS packet carries: SQL Server's packets are 4096 bytes until a login agrees on another size. */
const TDS_BODY = 4096 - 8;

/**
 * A connection to SQL Server as TLS sees it: what is written goes out in
 * PRELOGIN packets, and what comes in is taken out of them. Only the handshake
 * travels this way, and NerdPoll closes when it ends.
 */
export function tdsTunnel(socket: Duplex): Duplex {
  let waiting = Buffer.alloc(0);
  const tunnel = new Duplex({
    read() {
      socket.resume();
    },
    write(chunk: Buffer, _encoding, done) {
      const packets: Buffer[] = [];
      for (let at = 0; at < chunk.length; at += TDS_BODY) packets.push(tdsPacket(chunk.subarray(at, at + TDS_BODY), packets.length + 1, at + TDS_BODY >= chunk.length));
      socket.write(Buffer.concat(packets), done);
    },
    final(done) {
      socket.end(done);
    },
    destroy(error, done) {
      socket.destroy();
      done(error);
    },
  });
  socket.on("data", (chunk: Buffer) => {
    waiting = Buffer.concat([waiting, chunk]);
    while (waiting.length >= 8) {
      const length = waiting.readUInt16BE(2);
      // SQL Server 2005 and later answer in PRELOGIN packets, older ones in table responses.
      if ((waiting[0] !== 0x12 && waiting[0] !== 0x04) || length < 8) {
        tunnel.destroy();
        return;
      }
      if (waiting.length < length) return;
      if (length > 8 && !tunnel.push(waiting.subarray(8, length))) socket.pause();
      waiting = waiting.subarray(length);
    }
  });
  socket.on("end", () => tunnel.push(null));
  socket.on("error", (error) => tunnel.destroy(error));
  socket.on("close", () => tunnel.destroy());
  return tunnel;
}

/**
 * MySQL blocks an address after 100 connections in a row that end before a
 * login (max_connect_errors), and a handshake is one. So it is asked only what
 * a modern client gets and which versions it takes, and its details say so.
 */
export const BRIEF_PROTOCOLS: ReadonlySet<StartTlsProtocol> = new Set(["mysql"]);
export const BRIEF_NOTE = "NerdPoll asks MySQL for its versions only, because MySQL blocks an address after 100 connections without a login. The suites and groups listed are the ones it chose, not all it takes";

/**
 * One message NerdPoll sent, as a reader wants it: a text command as sent,
 * the XMPP stream header by its address, a binary request by its name.
 * Recorded with each endpoint, so its details show exactly what was sent.
 */
export function describeSent(protocol: StartTlsProtocol, message: Buffer): string {
  if (protocol === "ldap") return STARTTLS_SENDS.ldap[0]!;
  if (protocol === "postgres") return STARTTLS_SENDS.postgres[0]!;
  if (protocol === "rdp") return STARTTLS_SENDS.rdp[0]!;
  if (protocol === "mysql") return STARTTLS_SENDS.mysql[0]!;
  if (protocol === "mssql") return STARTTLS_SENDS.mssql[0]!;
  const text = message.toString("latin1").replace(/\r?\n$/, "");
  if (protocol === "xmpp") {
    const to = /<stream:stream\b[^>]*\bto='([^']*)'/.exec(text);
    if (to) return `<stream:stream to='${to[1]}'>`;
  }
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

/** The dialogue for a protocol. `to` is the name XMPP addresses its stream to: the device's name, else the address. */
export function startTlsDialogue(protocol: StartTlsProtocol, to: string): StartTlsDialogue {
  switch (protocol) {
    case "smtp":
      return smtp();
    case "imap":
      return imap();
    case "pop3":
      return pop3();
    case "ftp":
      return ftp();
    case "xmpp":
      return xmpp(to);
    case "ldap":
      return ldap();
    case "postgres":
      return postgres();
    case "rdp":
      return rdp();
    case "mysql":
      return mysql();
    case "mssql":
      return mssql();
  }
}

/** For tests: run a dialogue against a scripted server, one answer per thing the client sends. */
export function playDialogue(dialogue: StartTlsDialogue, server: (sent: string) => string, greeting = ""): { sent: string[]; end: StartTlsEnd | null } {
  const sent: string[] = [];
  let received = Buffer.from(greeting, "latin1");
  const opened = dialogue.open();
  if (opened) {
    sent.push(opened.toString("latin1"));
    received = Buffer.concat([received, Buffer.from(server(opened.toString("latin1")), "latin1")]);
  }
  for (let round = 0; round < 20; round += 1) {
    const turn = dialogue.receive(received);
    if (!turn) return { sent, end: null };
    if (turn.send) sent.push(turn.send.toString("latin1"));
    if (turn.end) return { sent, end: turn.end };
    if (turn.send) received = Buffer.concat([received, Buffer.from(server(turn.send.toString("latin1")), "latin1")]);
  }
  return { sent, end: null };
}
