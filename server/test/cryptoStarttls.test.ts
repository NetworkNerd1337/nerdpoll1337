/**
 * STARTTLS (#90): each protocol's upgrade dialogue against scripted servers,
 * then a crypto scan of the lab's STARTTLS services on 127.0.0.1, through
 * the API. No connection leaves the machine.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BRIEF_NOTE,
  LDAP_STARTTLS_REQUEST,
  MSSQL_PRELOGIN,
  MYSQL_SSL_REQUEST,
  playDialogue,
  POSTGRES_SSL_REQUEST,
  RDP_CONNECTION_REQUEST,
  STARTTLS_CLIENT_NAME,
  STARTTLS_LABELS,
  STARTTLS_PORTS,
  STARTTLS_SENDS,
  startTlsDialogue,
  type StartTlsProtocol,
} from "../src/crypto/starttls.js";
import { inventoryTls } from "../src/crypto/tls.js";
import { DB_ADDRESS, DB_PLAIN_ADDRESS, mssqlAnswer, mysqlGreeting, startCryptoLab, type CryptoLab } from "./cryptoLab.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type TestApp } from "./helpers.js";

const COMMUNITY = "placeholder-community";

let lab: CryptoLab | undefined;
let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
  await lab?.close();
  lab = undefined;
});

/** A scripted server: each command NerdPoll sends gets the answer the table gives, else nothing. */
function scripted(answers: [RegExp, string][]): (sent: string) => string {
  return (sent) => answers.find(([pattern]) => pattern.test(sent))?.[1] ?? "";
}

const play = (protocol: StartTlsProtocol, greeting: string, answers: [RegExp, string][], to = "mail1.example.com") =>
  playDialogue(startTlsDialogue(protocol, to), scripted(answers), greeting);

/** Words NerdPoll must never send on a STARTTLS port: a sender, a login, a query. */
const NEVER = /MAIL FROM|RCPT TO|\bAUTH (PLAIN|LOGIN)|\bLOGIN\b|\bUSER\b|\bPASS\b|AUTHENTICATE|SELECT|<auth\b|<iq\b|bindRequest/i;

describe("STARTTLS dialogues", () => {
  it("SMTP: EHLO as NerdPoll, then STARTTLS; no STARTTLS in EHLO, a refusal, or another protocol each end it", () => {
    const upgraded = play("smtp", "220-mail1.example.com ESMTP\r\n220 ready\r\n", [
      [/^EHLO/, "250-mail1.example.com\r\n250-PIPELINING\r\n250-STARTTLS\r\n250 8BITMIME\r\n"],
      [/^STARTTLS/, "220 2.0.0 Ready to start TLS\r\n"],
    ]);
    expect(upgraded).toEqual({ sent: [`EHLO ${STARTTLS_CLIENT_NAME}\r\n`, "STARTTLS\r\n"], end: { state: "upgrade" } });

    const none = play("smtp", "220 mail1.example.com ESMTP\r\n", [[/^EHLO/, "250-mail1.example.com\r\n250 8BITMIME\r\n"]]);
    expect(none).toEqual({ sent: [`EHLO ${STARTTLS_CLIENT_NAME}\r\n`, "QUIT\r\n"], end: { state: "notOffered", detail: "Its EHLO reply lists no STARTTLS" } });

    const refused = play("smtp", "220 mail1.example.com ESMTP\r\n", [
      [/^EHLO/, "250-mail1.example.com\r\n250 STARTTLS\r\n"],
      [/^STARTTLS/, "454 4.7.0 TLS not available\r\n"],
    ]);
    expect(refused.end).toEqual({ state: "refused", detail: "454 4.7.0 TLS not available" });
    expect(refused.sent.at(-1)).toBe("QUIT\r\n");

    // An old server that takes only HELO has no STARTTLS.
    expect(play("smtp", "220 old.example.com\r\n", [[/^EHLO/, "500 5.5.1 Command unrecognized\r\n"]]).end).toMatchObject({ state: "notOffered" });
    expect(play("smtp", "554 5.7.1 No service for you\r\n", []).end).toEqual({ state: "refused", detail: "It refused the connection: 554 5.7.1 No service for you" });
    expect(play("smtp", "SSH-2.0-OpenSSH_9.6\r\n", []).end).toEqual({ state: "notService", detail: "Not SMTP" });
    // The greeting in pieces: nothing is sent until it is whole.
    const dialogue = startTlsDialogue("smtp", "x");
    expect(dialogue.receive(Buffer.from("220-first\r\n220 sec"))).toBeNull();
    expect(dialogue.receive(Buffer.from("220-first\r\n220 second\r\n"))?.send?.toString()).toBe(`EHLO ${STARTTLS_CLIENT_NAME}\r\n`);
  });

  it("IMAP: CAPABILITY, then STARTTLS", () => {
    const upgraded = play("imap", "* OK [CAPABILITY IMAP4rev1 STARTTLS] ready\r\n", [
      [/^a1 CAPABILITY/, "* CAPABILITY IMAP4rev1 STARTTLS LOGINDISABLED\r\na1 OK done\r\n"],
      [/^a2 STARTTLS/, "a2 OK Begin TLS negotiation now\r\n"],
    ]);
    expect(upgraded).toEqual({ sent: ["a1 CAPABILITY\r\n", "a2 STARTTLS\r\n"], end: { state: "upgrade" } });
    expect(play("imap", "* OK ready\r\n", [[/^a1/, "* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\na1 OK done\r\n"]])).toEqual({
      sent: ["a1 CAPABILITY\r\n", "a2 LOGOUT\r\n"],
      end: { state: "notOffered", detail: "Its CAPABILITY reply lists no STARTTLS" },
    });
    expect(
      play("imap", "* OK ready\r\n", [
        [/^a1/, "* CAPABILITY IMAP4rev1 STARTTLS\r\na1 OK done\r\n"],
        [/^a2 STARTTLS/, "a2 NO TLS is not available\r\n"],
      ]).end,
    ).toEqual({ state: "refused", detail: "NO TLS is not available" });
    expect(play("imap", "* BYE Too many connections\r\n", []).end).toMatchObject({ state: "refused" });
    expect(play("imap", "+OK POP3 ready\r\n", []).end).toEqual({ state: "notService", detail: "Not IMAP" });
  });

  it("POP3: CAPA, then STLS; a server without CAPA is still asked", () => {
    expect(
      play("pop3", "+OK ready\r\n", [
        [/^CAPA/, "+OK\r\nUSER\r\nSTLS\r\n.\r\n"],
        [/^STLS/, "+OK Begin TLS\r\n"],
      ]),
    ).toEqual({ sent: ["CAPA\r\n", "STLS\r\n"], end: { state: "upgrade" } });
    expect(play("pop3", "+OK ready\r\n", [[/^CAPA/, "+OK\r\nUSER\r\n.\r\n"]]).end).toEqual({ state: "notOffered", detail: "Its CAPA reply lists no STLS" });
    expect(
      play("pop3", "+OK ready\r\n", [
        [/^CAPA/, "+OK\r\nSTLS\r\n.\r\n"],
        [/^STLS/, "-ERR TLS is turned off\r\n"],
      ]).end,
    ).toEqual({ state: "refused", detail: "TLS is turned off" });
    expect(
      play("pop3", "+OK ready\r\n", [
        [/^CAPA/, "-ERR unknown command\r\n"],
        [/^STLS/, "+OK go ahead\r\n"],
      ]),
    ).toEqual({ sent: ["CAPA\r\n", "STLS\r\n"], end: { state: "upgrade" } });
    expect(play("pop3", "220 mail ESMTP\r\n", []).end).toEqual({ state: "notService", detail: "Not POP3" });
  });

  it("FTP: FEAT, then AUTH TLS", () => {
    expect(
      play("ftp", "220-Welcome\r\n220 Ready\r\n", [
        [/^FEAT/, "211-Features:\r\n AUTH TLS\r\n PBSZ\r\n211 End\r\n"],
        [/^AUTH TLS/, "234 Proceed\r\n"],
      ]),
    ).toEqual({ sent: ["FEAT\r\n", "AUTH TLS\r\n"], end: { state: "upgrade" } });
    expect(play("ftp", "220 Ready\r\n", [[/^FEAT/, "211-Features:\r\n UTF8\r\n211 End\r\n"]]).end).toEqual({ state: "notOffered", detail: "Its FEAT reply lists no AUTH TLS" });
    expect(
      play("ftp", "220 Ready\r\n", [
        [/^FEAT/, "211-Features:\r\n AUTH TLS\r\n211 End\r\n"],
        [/^AUTH/, "534 Request denied for policy reasons.\r\n"],
      ]).end,
    ).toEqual({ state: "refused", detail: "534 Request denied for policy reasons." });
    // No FEAT: AUTH TLS is asked anyway, and a 502 means it has none.
    expect(
      play("ftp", "220 Ready\r\n", [
        [/^FEAT/, "502 Not implemented\r\n"],
        [/^AUTH/, "502 Not implemented\r\n"],
      ]).end,
    ).toMatchObject({ state: "notOffered" });
  });

  it("XMPP: a stream to the device's name, then <starttls/>", () => {
    const features = (inner: string) =>
      `<?xml version='1.0'?><stream:stream from='example.com' id='x' version='1.0' xmlns='jabber:client' xmlns:stream='http://etherx.jabber.org/streams'><stream:features>${inner}</stream:features>`;
    const upgraded = play("xmpp", "", [
      [/<stream:stream/, features("<starttls xmlns='urn:ietf:params:xml:ns:xmpp-tls'/>")],
      [/<starttls/, "<proceed xmlns='urn:ietf:params:xml:ns:xmpp-tls'/>"],
    ]);
    expect(upgraded.end).toEqual({ state: "upgrade" });
    expect(upgraded.sent[0]).toContain("to='mail1.example.com'");
    expect(upgraded.sent[1]).toBe("<starttls xmlns='urn:ietf:params:xml:ns:xmpp-tls'/>");
    expect(play("xmpp", "", [[/<stream:stream/, features("<mechanisms/>")]])).toMatchObject({
      end: { state: "notOffered", detail: "Its stream features list no STARTTLS" },
      sent: [expect.any(String), "</stream:stream>"],
    });
    expect(
      play("xmpp", "", [
        [/<stream:stream/, features("<starttls xmlns='urn:ietf:params:xml:ns:xmpp-tls'/>")],
        [/<starttls/, "<failure xmlns='urn:ietf:params:xml:ns:xmpp-tls'/>"],
      ]).end,
    ).toEqual({ state: "refused", detail: "It answered <failure/>" });
    expect(play("xmpp", "", [[/<stream:stream/, "HTTP/1.1 400 Bad Request\r\n\r\n"]]).end).toEqual({ state: "notService", detail: "Not XMPP" });
    // A name is quoted as XML: it cannot add attributes to the stream.
    expect(play("xmpp", "", [], "a'b<c").sent[0]).toContain("to='a&apos;b&lt;c'");
  });

  it("LDAP: the StartTLS extended operation; its result code says yes or no", () => {
    expect(LDAP_STARTTLS_REQUEST.toString("hex")).toBe(`301d02010177188016${Buffer.from("1.3.6.1.4.1.1466.20037").toString("hex")}`);
    const response = (code: number) => Buffer.from([0x30, 0x0c, 0x02, 0x01, 0x01, 0x78, 0x07, 0x0a, 0x01, code, 0x04, 0x00, 0x04, 0x00]).toString("latin1");
    expect(play("ldap", "", [[/./, response(0)]]).end).toEqual({ state: "upgrade" });
    expect(play("ldap", "", [[/./, response(2)]]).end).toEqual({ state: "notOffered", detail: "It does not support the StartTLS operation (result 2, protocol error)" });
    expect(play("ldap", "", [[/./, response(53)]]).end).toEqual({ state: "refused", detail: "Result 53, unwilling to perform" });
    expect(play("ldap", "", [[/./, "220 mail ESMTP\r\n"]]).end).toEqual({ state: "notService", detail: "Not LDAP" });
    // A response in pieces waits for the rest.
    const dialogue = startTlsDialogue("ldap", "x");
    expect(dialogue.receive(Buffer.from(response(0), "latin1").subarray(0, 6))).toBeNull();
  });

  it("PostgreSQL: one SSLRequest; S upgrades, N has no TLS, bytes after S are refused", () => {
    expect(POSTGRES_SSL_REQUEST.readUInt32BE(0)).toBe(8);
    expect(POSTGRES_SSL_REQUEST.readUInt32BE(4)).toBe(80877103);
    expect(play("postgres", "", [[/./, "S"]]).end).toEqual({ state: "upgrade" });
    expect(play("postgres", "", [[/./, "N"]]).end).toEqual({ state: "notOffered", detail: "It answered N: this server does not take TLS" });
    expect(play("postgres", "", [[/./, "Sinjected"]]).end).toMatchObject({ state: "refused" });
    expect(play("postgres", "", [[/./, "H"]]).end).toEqual({ state: "notService", detail: "Not PostgreSQL" });
  });

  it("RDP: one X.224 request for TLS or CredSSP; the confirm says which, and why not", () => {
    expect(RDP_CONNECTION_REQUEST.length).toBe(19);
    expect(RDP_CONNECTION_REQUEST.readUInt16BE(2)).toBe(19);
    // No routing token or mstshash cookie: no user name.
    expect(RDP_CONNECTION_REQUEST.toString("latin1")).not.toMatch(/Cookie|mstshash/);
    expect(RDP_CONNECTION_REQUEST.readUInt32LE(15)).toBe(3);
    const confirm = (type: number, code: number) => Buffer.from([0x03, 0x00, 0x00, 0x13, 0x0e, 0xd0, 0x00, 0x00, 0x12, 0x34, 0x00, type, 0x00, 0x08, 0x00, code, 0x00, 0x00, 0x00]).toString("latin1");
    expect(play("rdp", "", [[/./, confirm(0x02, 1)]]).end).toEqual({ state: "upgrade" });
    expect(play("rdp", "", [[/./, confirm(0x02, 2)]]).end).toEqual({ state: "upgrade" });
    expect(play("rdp", "", [[/./, confirm(0x02, 0)]]).end).toEqual({ state: "notOffered", detail: "It chose standard RDP security, which uses no TLS" });
    expect(play("rdp", "", [[/./, confirm(0x03, 2)]]).end).toEqual({ state: "notOffered", detail: "It allows only standard RDP security, which uses no TLS (SSL_NOT_ALLOWED_BY_SERVER)" });
    expect(play("rdp", "", [[/./, confirm(0x03, 3)]]).end).toEqual({ state: "refused", detail: "It has no certificate for TLS (SSL_CERT_NOT_ON_SERVER)" });
    expect(play("rdp", "", [[/./, confirm(0x03, 9)]]).end).toEqual({ state: "refused", detail: "It refused, with failure code 9" });
    // An old server: a Connection Confirm with no negotiation.
    expect(play("rdp", "", [[/./, Buffer.from([0x03, 0x00, 0x00, 0x0b, 0x06, 0xd0, 0x00, 0x00, 0x12, 0x34, 0x00]).toString("latin1")]]).end).toMatchObject({ state: "notOffered" });
    expect(play("rdp", "", [[/./, "HTTP/1.1 400 Bad Request\r\n\r\n"]]).end).toEqual({ state: "notService", detail: "Not RDP" });
    expect(play("rdp", "", [[/./, `${confirm(0x02, 1)}extra`]]).end).toMatchObject({ state: "refused" });
    // A confirm in pieces waits for the rest.
    expect(startTlsDialogue("rdp", "x").receive(Buffer.from(confirm(0x02, 1), "latin1").subarray(0, 10))).toBeNull();
  });

  it("MySQL: one SSLRequest with no user name, only when the greeting offers TLS", () => {
    expect(MYSQL_SSL_REQUEST.length).toBe(36);
    expect(MYSQL_SSL_REQUEST.readUIntLE(0, 3)).toBe(32);
    expect(MYSQL_SSL_REQUEST[3]).toBe(1);
    // CLIENT_SSL is asked for, and CLIENT_CONNECT_WITH_DB is not.
    expect(MYSQL_SSL_REQUEST.readUInt32LE(4) & 0x0808).toBe(0x0800);
    const text = (bytes: Buffer) => bytes.toString("latin1");
    expect(play("mysql", text(mysqlGreeting(true)), [])).toEqual({ sent: [text(MYSQL_SSL_REQUEST)], end: { state: "upgrade" } });
    expect(play("mysql", text(mysqlGreeting(false)), [])).toEqual({ sent: [], end: { state: "notOffered", detail: "Its greeting does not offer TLS" } });
    const blocked = Buffer.from("\xffi\x04Host '192.0.2.5' is not allowed to connect to this MySQL server", "latin1");
    expect(play("mysql", text(Buffer.concat([Buffer.from([blocked.length, 0, 0, 0]), blocked])), []).end).toEqual({ state: "refused", detail: "Host '192.0.2.5' is not allowed to connect to this MySQL server" });
    expect(play("mysql", `${text(mysqlGreeting(true))}extra`, []).end).toMatchObject({ state: "refused" });
    expect(play("mysql", "SSH-2.0-OpenSSH_9.6\r\n", []).end).toEqual({ state: "notService", detail: "Not MySQL" });
    expect(play("mysql", "\x03\x00\x00\x00\x0a8\x00", []).end).toEqual({ state: "notService", detail: "Not MySQL" });
    // A greeting in pieces waits for the rest.
    expect(startTlsDialogue("mysql", "x").receive(mysqlGreeting(true).subarray(0, 20))).toBeNull();
  });

  it("SQL Server: one PRELOGIN; its encryption option says whether TLS follows", () => {
    expect(MSSQL_PRELOGIN.length).toBe(47);
    expect(MSSQL_PRELOGIN.readUInt16BE(2)).toBe(47);
    const answer = (encryption: number) => mssqlAnswer(encryption).toString("latin1");
    for (const yes of [0, 1, 3]) expect(play("mssql", "", [[/^/, answer(yes)]])).toEqual({ sent: [MSSQL_PRELOGIN.toString("latin1")], end: { state: "upgrade" } });
    expect(play("mssql", "", [[/^/, answer(2)]]).end).toEqual({ state: "notOffered", detail: "It answered that encryption is not available" });
    expect(play("mssql", "", [[/^/, answer(9)]]).end).toEqual({ state: "notService", detail: "Not SQL Server" });
    expect(play("mssql", "", [[/^/, `${answer(1)}extra`]]).end).toMatchObject({ state: "refused" });
    expect(play("mssql", "", [[/^/, "HTTP/1.1 400 Bad Request\r\n\r\n"]]).end).toEqual({ state: "notService", detail: "Not SQL Server" });
    expect(startTlsDialogue("mssql", "x").receive(mssqlAnswer(1).subarray(0, 12))).toBeNull();
    // An option that points outside the message is not read.
    const wrong = mssqlAnswer(1);
    wrong.writeUInt16BE(4000, 8 + 6);
    expect(startTlsDialogue("mssql", "x").receive(wrong)).toEqual({ end: { state: "notService", detail: "Not SQL Server" } });
  });

  it("never sends a sender, a login, or a query; docs/crypto.md lists what is sent to each", () => {
    const sent = (Object.keys(STARTTLS_SENDS) as StartTlsProtocol[]).flatMap((protocol) => [...STARTTLS_SENDS[protocol]]);
    for (const line of sent) expect(line).not.toMatch(NEVER);
    expect(new Set(Object.values(STARTTLS_PORTS))).toEqual(new Set(Object.keys(STARTTLS_LABELS)));
    const doc = readFileSync(join(import.meta.dirname, "..", "..", "docs", "crypto.md"), "utf8");
    const section = doc.slice(doc.indexOf("### STARTTLS"), doc.indexOf("\n## ", doc.indexOf("### STARTTLS")));
    for (const [protocol, label] of Object.entries(STARTTLS_LABELS)) {
      const row = section.split("\n").find((line) => line.startsWith(`| **${label}** |`));
      expect(row, `docs/crypto.md lists ${label}`).toBeDefined();
      const ports = Object.entries(STARTTLS_PORTS)
        .filter(([, value]) => value === protocol)
        .map(([port]) => port);
      for (const port of ports) expect(row).toContain(port);
      for (const line of STARTTLS_SENDS[protocol as StartTlsProtocol]) expect(row).toContain(`\`${line.replace(/ \(.*\)$/, "")}\``);
    }
  });
});

describe("STARTTLS in a crypto scan", () => {
  it("reads the TLS of every lab STARTTLS service through its protocol", async () => {
    lab = await startCryptoLab();
    const read = (port: number) => inventoryTls(lab!.probe, "192.0.2.22", port, { servername: "access2.example.com", starttls: STARTTLS_PORTS[port], timeoutMs: 3000, take: async () => true });
    const smtp = await read(25);
    expect(smtp).toMatchObject({ tls: true, starttls: { protocol: "smtp", status: "upgraded" }, versions: ["TLSv1.3", "TLSv1.2"], alpn: [], trusted: true });
    expect(await read(587)).toMatchObject({ tls: false, note: "No STARTTLS: Its EHLO reply lists no STARTTLS", starttls: { status: "notOffered" }, handshakes: 1 });
    expect(await read(110)).toMatchObject({ tls: false, starttls: { protocol: "pop3", status: "refused", detail: "TLS is turned off on this server" } });
    expect(await read(143)).toMatchObject({ tls: true, versions: ["TLSv1.3"], starttls: { status: "upgraded" } });
    expect(await read(21)).toMatchObject({ tls: true, versions: ["TLSv1.2"], starttls: { protocol: "ftp", status: "upgraded" } });
    expect((await read(5222)).starttls).toMatchObject({ protocol: "xmpp", status: "upgraded" });
    expect(await read(389)).toMatchObject({ tls: true, versions: ["TLSv1.2", "TLSv1.1", "TLSv1"], starttls: { protocol: "ldap", status: "upgraded" } });
    const postgres = await read(5432);
    expect(postgres).toMatchObject({ tls: true, versions: ["TLSv1.3"], starttls: { protocol: "postgres", status: "upgraded" } });
    expect(postgres.groups.map((group) => group.name)).toEqual(["X25519MLKEM768", "X25519"]);
    const rdp = await read(3389);
    expect(rdp).toMatchObject({ tls: true, versions: ["TLSv1.3", "TLSv1.2"], starttls: { protocol: "rdp", status: "upgraded" }, trusted: false, trustError: "DEPTH_ZERO_SELF_SIGNED_CERT" });
    // Spoken to as SMTP, a server that waits for a TLS ClientHello says nothing: no STARTTLS result.
    const https = await inventoryTls(lab.probe, "192.0.2.1", 443, { starttls: "smtp", timeoutMs: 500, take: async () => true });
    expect(https).toMatchObject({ tls: false, starttls: null });
  });

  it("reads MySQL in few connections, and SQL Server through its own packets", async () => {
    lab = await startCryptoLab();
    const read = (address: string, port: number) => inventoryTls(lab!.probe, address, port, { servername: "db1.example.com", starttls: STARTTLS_PORTS[port], timeoutMs: 3000, take: async () => true });
    const mysql = await read(DB_ADDRESS, 3306);
    expect(mysql).toMatchObject({
      tls: true,
      trusted: true,
      versions: ["TLSv1.3", "TLSv1.2"],
      starttls: { protocol: "mysql", status: "upgraded", detail: BRIEF_NOTE, sent: ["SSLRequest (36 bytes, which name no one)"] },
    });
    // MySQL shuts an address out after 100 connections with no login: far fewer than a full inventory's.
    expect(mysql.handshakes).toBeLessThanOrEqual(6);
    const mssql = await read(DB_ADDRESS, 1433);
    expect(mssql).toMatchObject({ tls: true, trusted: true, versions: ["TLSv1.3", "TLSv1.2"], incomplete: false, starttls: { protocol: "mssql", status: "upgraded", detail: "" } });
    expect(mssql.chain[0]!.equals(lab.certs.db.der)).toBe(true);
    expect(mssql.groups.map((group) => group.name)).toContain("X25519MLKEM768");
    expect(mssql.suites.length).toBeGreaterThan(5);
    expect(await read(DB_PLAIN_ADDRESS, 3306)).toMatchObject({ tls: false, starttls: { status: "notOffered", sent: [] }, handshakes: 1 });
    expect(await read(DB_PLAIN_ADDRESS, 1433)).toMatchObject({ tls: false, starttls: { status: "notOffered" }, handshakes: 1 });
  });

  it("records each STARTTLS port, filters by it, counts it, and logs what each did", async () => {
    lab = await startCryptoLab();
    test = await makeTestApp({
      snmpFactory: fakeSnmpFactory({
        "192.0.2.22": syntheticDevice({ community: COMMUNITY, sysName: "access2.example.com", sysObjectId: "1.3.6.1.4.1.9.1.2588", sysDescr: "Cisco IOS Software", interfaces: [{ ifIndex: 1, name: "Vlan100", ip: "192.0.2.22" }] }),
      }),
      cryptoProbe: lab.probe,
    });
    const admin = await adminAgent(test);
    const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
    expect((await admin.put("/api/settings").send({ cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 32, cryptoPerHost: 4, cryptoTimeoutMs: 2000 })).status).toBe(200);
    const body = { name: "Mail", targets: "192.0.2.22", snmpCredentialIds: [snmp.body.credential.id], snmpTimeoutMs: 250 };
    const networkId = (await admin.post("/api/networks").send(body)).body.network.id as number;
    await admin.post(`/api/networks/${networkId}/scan`).send();
    await test.ctx.discovery.idle();
    await admin.put(`/api/networks/${networkId}`).send({ ...body, cryptoAllowed: true });
    const started = await admin.post(`/api/networks/${networkId}/crypto-scan`).send({ scope: "devices" });
    expect(started.status).toBe(202);
    await test.ctx.cryptoScans.idle();
    const { scan, log } = (await admin.get(`/api/crypto/scans/${started.body.scan.id}`)).body;
    expect(scan).toMatchObject({ status: "completed", openPorts: 9, tlsEndpoints: 7, starttlsEndpoints: 9, certificates: 3 });
    expect(log).toContain("TLS handshakes (after STARTTLS on the ports that use it, with no login or message)");
    expect(log).toContain("192.0.2.22:25 (access2.example.com) SMTP (STARTTLS): TLS after STARTTLS. TLS 1.3, TLS 1.2;");
    expect(log).toContain("192.0.2.22:587 (access2.example.com) SMTP submission (STARTTLS): SMTP in plain text only. Its EHLO reply lists no STARTTLS.");
    expect(log).toContain("192.0.2.22:110 (access2.example.com) POP3 (STARTTLS): POP3 in plain text only. It refused STARTTLS: TLS is turned off on this server.");
    expect(log).toContain("192.0.2.22:5432 (access2.example.com) PostgreSQL (SSLRequest): TLS after STARTTLS. TLS 1.3;");
    expect(log).toContain("192.0.2.22:3389 (access2.example.com) Remote Desktop (X.224, then TLS): TLS after STARTTLS. TLS 1.3, TLS 1.2;");
    expect(log).toMatch(/Done: 1 address, 9 open ports, 7 speaking TLS, 0 speaking SSH, 9 STARTTLS ports, 3 certificates, \d+ connections\./);

    const ports = async (query: string) => (await admin.get(`/api/crypto/endpoints?${query}`)).body.items.map((item: { port: number }) => item.port).sort((a: number, b: number) => a - b);
    expect(await ports("starttls=any")).toEqual([21, 25, 110, 143, 389, 587, 3389, 5222, 5432]);
    expect(await ports("starttls=upgraded")).toEqual([21, 25, 143, 389, 3389, 5222, 5432]);
    expect(await ports("starttls=missing")).toEqual([110, 587]);
    expect((await admin.get("/api/crypto/endpoints?starttls=sometimes")).status).toBe(400);

    const items = (await admin.get(`/api/crypto/endpoints?networkId=${networkId}`)).body.items as Record<string, unknown>[];
    const at = (port: number) => items.find((item) => item.port === port)!;
    expect(at(25)).toMatchObject({
      tls: true,
      servername: "access2.example.com",
      starttls: { protocol: "smtp", label: "SMTP", status: "upgraded", detail: "" },
      certificate: { commonName: "access2.example.com", keyType: "EC", issuerCommonName: "NerdPoll Lab CA" },
      trusted: true,
      nameMatches: true,
    });
    expect(at(587)).toMatchObject({ tls: false, starttls: { protocol: "smtp", status: "notOffered", detail: "Its EHLO reply lists no STARTTLS" }, certificate: null });
    expect(at(110)).toMatchObject({ tls: false, starttls: { protocol: "pop3", label: "POP3", status: "refused" } });
    expect(at(3389)).toMatchObject({ starttls: { protocol: "rdp", label: "RDP", status: "upgraded" }, certificate: { selfSigned: true, keyType: "RSA" } });
    // What each dialogue really sent, in order: no goodbye after an upgrade, no upgrade command where none is offered.
    const sent = (port: number) => (at(port).starttls as { sent: string[] }).sent;
    expect(sent(25)).toEqual(["EHLO nerdpoll-crypto.invalid", "STARTTLS"]);
    expect(sent(587)).toEqual(["EHLO nerdpoll-crypto.invalid", "QUIT"]);
    expect(sent(110)).toEqual(["CAPA", "STLS", "QUIT"]);
    expect(sent(143)).toEqual(["a1 CAPABILITY", "a2 STARTTLS"]);
    expect(sent(21)).toEqual(["FEAT", "AUTH TLS"]);
    expect(sent(5222)).toEqual(["<stream:stream to='access2.example.com'>", "<starttls xmlns='urn:ietf:params:xml:ns:xmpp-tls'/>"]);
    expect(sent(389)).toEqual(["StartTLS extended request (OID 1.3.6.1.4.1.1466.20037)"]);
    expect(sent(5432)).toEqual(["SSLRequest (8 bytes)"]);
    expect(sent(3389)[0]).toContain("X.224 Connection Request");
    for (const port of [21, 25, 110, 143, 389, 587, 3389, 5222, 5432]) for (const line of sent(port)) expect(line).not.toMatch(NEVER);
    expect(at(389)).toMatchObject({ tlsVersions: ["TLSv1.2", "TLSv1.1", "TLSv1"], starttls: { protocol: "ldap", status: "upgraded" } });

    const summary = (await admin.get(`/api/crypto/summary?networkId=${networkId}`)).body.summary;
    expect(summary).toMatchObject({ endpoints: 9, tlsEndpoints: 7, starttlsEndpoints: 9, starttlsUpgraded: 7, starttlsMissing: 2, legacyTls: 1, selfSigned: 2 });
  });
});
