// HTTPS for the whole application (#220): the port, the routes, and what a certificate brings with it. Every connection is to 127.0.0.1.
import { request as plainRequest, type IncomingHttpHeaders } from "node:http";
import { request as secureRequest } from "node:https";
import { connect } from "node:net";
import { connect as tlsConnect } from "node:tls";
import request from "supertest";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { netTlsAttempt } from "../src/crypto/probe.js";
import { FrontDoor } from "../src/https/door.js";
import { trustAuthorities } from "../src/https/trust.js";
import { unreadableSecrets } from "../src/security/keys.js";
import { SecretBox } from "../src/security/secretBox.js";
import { makeCertificate, type CertificateOptions, type MadeCertificate } from "./certs.js";
import { closeNodes, fixedMaster, freePort, joinToken, node, slave, until } from "./clusterNodes.js";
import { adminAgent, apiToken, makeTestApp, userAgent, type TestApp } from "./helpers.js";
import { makePfx } from "./pfx.js";

const DAY = 86_400_000;
const PASSWORD = "Placeholder-Pfx-1";
let ca: MadeCertificate;
let first: MadeCertificate;
let second: MadeCertificate;
const issue = (options: Partial<CertificateOptions> = {}) => makeCertificate({ commonName: "nerdpoll.example.com", dnsNames: ["localhost"], ipAddresses: ["127.0.0.1"], usage: "server", issuer: ca, ...options });
beforeAll(() => {
  ca = makeCertificate({ commonName: "Example Root CA", isCa: true });
  first = issue();
  second = issue({ commonName: "second.example.com" });
});
const files = (made: MadeCertificate) => ({ certificate: made.cert, key: made.key, authorities: [ca.cert] });

let test: TestApp | undefined;
const doors: FrontDoor[] = [];
afterEach(async () => {
  for (const door of doors.splice(0)) {
    door.closeAllConnections();
    door.close();
  }
  await test?.close();
  test = undefined;
  await closeNodes();
  trustAuthorities([]);
});

async function openDoor(app: TestApp): Promise<{ door: FrontDoor; port: number }> {
  const door = new FrontDoor(createApp(app.ctx));
  doors.push(door);
  app.ctx.https.open(door);
  await new Promise<void>((resolve) => door.listen(0, "127.0.0.1", resolve));
  return { door, port: door.address().port };
}

type Answer = { status: number; headers: IncomingHttpHeaders; text: string; body: Record<string, never> & { [key: string]: unknown }; name: string };
function call(port: number, path: string, options: { tls?: boolean; method?: string; body?: unknown; cookie?: string; headers?: Record<string, string>; ca?: string } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
    const headers = { ...(payload ? { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(payload)) } : {}), ...(options.cookie ? { Cookie: options.cookie } : {}), ...options.headers };
    let name = "";
    const send = (options.tls ? secureRequest : plainRequest)({ host: "127.0.0.1", port, path, method: options.method ?? "GET", headers, agent: false, ...(options.tls ? { ca: options.ca ?? ca.cert } : {}) }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({ status: res.statusCode!, headers: res.headers, text, body: res.headers["content-type"]?.includes("json") ? JSON.parse(text) : {}, name });
      });
    });
    if (options.tls) send.on("socket", (socket) => socket.once("secureConnect", () => (name = (socket as unknown as { getPeerCertificate(): { subject: { CN: string } } }).getPeerCertificate().subject.CN)));
    send.on("error", reject);
    send.end(payload);
  });
}

/** A signed-in administrator's cookie, as each kind of connection names it. */
function cookieFor(app: TestApp, tls = false): string {
  const { token } = app.ctx.sessions.create(app.ctx.users.byUsername("admin")!.id, "session", "127.0.0.1", "test");
  return `${tls ? "__Host-" : ""}nerdpoll_session=${token}`;
}

describe("without a certificate", () => {
  it("serves plain HTTP as before, and says that HTTPS is off", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const { port, door } = await openDoor(test);
    expect(door.secure).toBe(false);
    expect((await call(port, "/api/health")).body).toMatchObject({ ok: true });
    const { body } = await admin.get("/api/https");
    expect(body.https).toEqual({ on: false, heldOff: false, offByEnvironment: false, certificate: null, authorities: [], reached: "http", host: "127.0.0.1", coversHost: null, runs: "terminal" });
    expect((await admin.post("/api/https/on").send()).body.error).toBe("Upload a certificate first.");
    expect((await admin.delete("/api/https/certificate").send()).status).toBe(404);
  });
});

describe("the restart help", () => {
  it("says how NerdPoll runs, for the restart help", async () => {
    const runs = async (env: NodeJS.ProcessEnv) => {
      test = await makeTestApp();
      const { install, service } = loadConfig(env);
      Object.assign(test.ctx.config, { install, service });
      const { body } = await (await adminAgent(test)).get("/api/https");
      await test.close();
      test = undefined;
      return body.https.runs as string;
    };
    expect(await runs({})).toBe("terminal");
    // Both are set in every terminal of a desktop under systemd, with the number of another process.
    expect(await runs({ INVOCATION_ID: "placeholder", SYSTEMD_EXEC_PID: "1" })).toBe("terminal");
    expect(await runs({ SYSTEMD_EXEC_PID: String(process.pid) })).toBe("service");
    expect(await runs({ NERDPOLL_INSTALL: "docker" })).toBe("docker");
  });
});

describe("turning HTTPS on", () => {
  it("moves the whole port to HTTPS at once: pages are redirected, and the API and MCP refuse plain HTTP", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const { secret: token } = await apiToken(test, admin, "viewer");
    const { port } = await openDoor(test);
    const cookie = cookieFor(test);
    const on = await call(port, "/api/https", { method: "PUT", body: files(first), cookie });
    expect(on.status, on.text).toBe(200);
    expect(on.body.https).toMatchObject({ on: true, reached: "http", coversHost: true, certificate: { name: "nerdpoll.example.com", chain: [{ name: "Example Root CA" }], addedBy: "admin", expired: false }, authorities: [{ name: "Example Root CA", used: true }] });
    expect(on.text).not.toContain("PRIVATE KEY");

    const health = await call(port, "/api/health", { tls: true });
    expect(health).toMatchObject({ status: 200, body: { ok: true }, name: "nerdpoll.example.com" });
    expect(health.headers["strict-transport-security"]).toBeUndefined();

    const page = await call(port, "/devices?status=up", { headers: { Host: `nerdpoll.example.com:${port}` } });
    expect(page.status).toBe(307);
    expect(page.headers.location).toBe(`https://nerdpoll.example.com:${port}/devices?status=up`);
    expect(page.headers["cache-control"]).toBe("no-store");
    for (const [method, path] of [["GET", "/api/health"], ["GET", "/API/devices"], ["POST", "/api/mcp"], ["POST", "/api/auth/login"], ["GET", "/api?x=1"]] as const) {
      const refused = await call(port, path, { method, headers: { Authorization: `Bearer ${token}` }, ...(method === "POST" ? { body: {} } : {}) });
      expect([refused.status, refused.body.code, refused.headers.location], path).toEqual([403, "https_required", undefined]);
    }
    expect((await call(port, "/", { method: "POST", body: {} })).status).toBe(403);
    expect((await call(port, "/", { headers: { Host: "bad host/evil" } })).status).toBe(403);
    // A proxy that still connects over HTTP is told so. A redirect would go around in circles.
    expect(await call(port, "/", { headers: { "X-Forwarded-Proto": "https" } })).toMatchObject({ status: 502, text: expect.stringContaining("Point the proxy at https://") });

    // The API with a token, and MCP, over HTTPS.
    expect((await call(port, "/api/devices", { tls: true, headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
    test.ctx.settings.update({ mcpEnabled: true });
    const hello = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } } };
    const mcp = await call(port, "/api/mcp", { tls: true, method: "POST", body: hello, headers: { Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream" } });
    expect(mcp.body).toMatchObject({ result: { serverInfo: { name: expect.any(String) } } });
    const audit = test.ctx.audit.page(0, 100, "https.on").items;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ username: "admin", target: "nerdpoll.example.com", detail: expect.stringContaining("from CN=Example Root CA") });
  });

  it("closes a kept-open plain connection to everything but the notice", async () => {
    test = await makeTestApp();
    await adminAgent(test);
    const { port } = await openDoor(test);
    const socket = connect(port, "127.0.0.1");
    let got = "";
    socket.on("data", (chunk: Buffer) => (got += chunk.toString()));
    const ask = () => socket.write("GET /api/health HTTP/1.1\r\nHost: localhost\r\n\r\n");
    ask();
    await until("the first answer", () => got.includes('"ok":true'));
    got = "";
    const done = new Promise((resolve) => socket.once("close", resolve));
    socket.on("error", () => undefined);
    await test.ctx.https.install({ certificate: Buffer.from(first.cert), key: Buffer.from(first.key), authorities: [Buffer.from(ca.cert)] }, "localhost", "admin");
    ask();
    await done;
    expect(got).not.toContain('"ok":true');
  });

  it("ends every session, and names the cookie so that HTTP and HTTPS never share one", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const { port } = await openDoor(test);
    const { agent: viewer } = await userAgent(test, admin);
    expect((await admin.put("/api/https").send(files(first))).status).toBe(200);
    expect([(await admin.get("/api/auth/me")).status, (await viewer.get("/api/auth/me")).status]).toEqual([401, 401]);

    const login = await call(port, "/api/auth/login", { tls: true, method: "POST", body: { username: "viewer", password: "Placeholder-User-Pass-1" } });
    expect(login.status).toBe(200);
    const cookie = login.headers["set-cookie"]!.find((item) => item.includes("session"))!;
    expect(cookie).toMatch(/^__Host-nerdpoll_session=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure/);
    const value = cookie.split(";")[0]!;
    expect((await call(port, "/api/auth/me", { tls: true, cookie: value })).status).toBe(200);
    // The name of plain HTTP counts for nothing over HTTPS: a page over HTTP could have set it.
    expect((await call(port, "/api/auth/me", { tls: true, cookie: value.replace("__Host-", "") })).status).toBe(401);
    expect((await call(port, "/api/auth/logout", { tls: true, method: "POST", cookie: value })).headers["set-cookie"]![0]).toMatch(/^__Host-nerdpoll_session=; .*Max-Age=0; Secure/);
  });

  it("takes a PFX file with its password, in base64", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const pfx = makePfx({ identity: first, also: [ca], password: PASSWORD }).toString("base64");
    expect((await admin.post("/api/https/check").send({ certificate: pfx })).body.check).toMatchObject({ ok: false, problems: [{ field: "password" }] });
    const { port } = await openDoor(test);
    expect((await admin.put("/api/https").send({ certificate: pfx, password: PASSWORD })).status).toBe(200);
    expect((await call(port, "/api/health", { tls: true })).name).toBe("nerdpoll.example.com");
  });

  it("checks without storing, and changes nothing when something is wrong", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const { door } = await openDoor(test);
    const good = await admin.post("/api/https/check").send(files(first));
    expect(good.body.check).toMatchObject({ ok: true, problems: [], refusals: [], warnings: [], certificate: { key: "EC P-256" }, adds: [{ name: "Example Root CA" }] });
    const bad = await admin.put("/api/https").send({ ...files(first), key: second.key });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ code: "invalid", error: expect.stringContaining("does not belong"), details: { problems: [{ field: "key" }] } });
    // Browsers turn it down, so it takes a word more. Then it works.
    const plain = issue({ dnsNames: [], ipAddresses: [] });
    expect((await admin.post("/api/https/check").send(files(plain))).body.check).toMatchObject({ ok: true, refusals: [expect.stringContaining("no Subject Alternative Name")] });
    const unsure = await admin.put("/api/https").send(files(plain));
    expect(unsure).toMatchObject({ status: 400, body: { error: expect.stringContaining("confirm it"), details: { refusals: [expect.any(String)] } } });
    expect((await admin.put("/api/https").send({ certificate: "x".repeat(800_000) })).body.error).toContain("too large");
    expect((await admin.get("/api/https")).body.https).toMatchObject({ on: false, certificate: null, authorities: [] });
    expect(door.secure).toBe(false);
  });

  it("is for administrators, and every signed-in user can fetch the CA certificate", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const { agent: viewer } = await userAgent(test, admin);
    const id = ca.fingerprint256.replaceAll(":", "").toLowerCase();
    expect((await admin.post("/api/https/authorities").send({ authorities: [ca.cert] })).status).toBe(201);
    expect((await admin.post("/api/https/authorities").send({ authorities: [ca.cert] })).status).toBe(200);
    for (const [method, path] of [["get", "/"], ["put", "/"], ["post", "/check"], ["post", "/on"], ["post", "/off"], ["delete", "/certificate"], ["post", "/authorities"], ["delete", `/authorities/${id}`]] as const) {
      expect((await viewer[method](`/api/https${path}`)).status, `${method} ${path}`).toBe(403);
    }
    const file = await viewer.get(`/api/https/authorities/${id}`).buffer(true).parse((res, done) => {
      let text = "";
      res.on("data", (chunk) => (text += chunk));
      res.on("end", () => done(null, text));
    });
    expect(file.headers["content-disposition"]).toBe('attachment; filename="Example-Root-CA.crt"');
    expect(file.body).toBe(ca.cert);
    expect((await viewer.get(`/api/https/authorities/${"0".repeat(64)}`)).status).toBe(404);
    expect((await viewer.get("/api/https/authorities/nonsense")).status).toBe(400);
    expect((await request(test.app).get(`/api/https/authorities/${id}`)).status).toBe(401);
  });
});

describe("with HTTPS on", () => {
  async function running() {
    test = await makeTestApp();
    await adminAgent(test);
    const { port, door } = await openDoor(test);
    await call(port, "/api/https", { method: "PUT", body: files(first), cookie: cookieFor(test) });
    const cookie = cookieFor(test, true);
    const ask = (method: string, path: string, body?: unknown) => call(port, `/api/https${path}`, { tls: true, method, cookie, ...(body === undefined ? {} : { body }) });
    return { app: test, port, door, ask };
  }

  it("replaces the certificate without a pause, and keeps the sessions", async () => {
    const { app, port, ask } = await running();
    const replaced = await ask("PUT", "", files(second));
    expect(replaced.status, replaced.text).toBe(200);
    expect(replaced.body.https).toMatchObject({ on: true, reached: "https", certificate: { name: "second.example.com" } });
    expect((await call(port, "/api/health", { tls: true })).name).toBe("second.example.com");
    expect((await ask("GET", "")).status).toBe(200);
    expect(app.ctx.audit.page(0, 100, "https.replace").items).toHaveLength(1);
  });

  it("lets a script renew the certificate with an administrator's token, as docs/https.md shows", async () => {
    const { app, port } = await running();
    const { secret: token } = app.ctx.tokens.create({ name: "renewal", role: "admin", expiresInDays: 30 }, app.ctx.users.byUsername("admin")!);
    // The certificate and its key alone: NerdPoll has the CA from last time.
    const renewed = await call(port, "/api/https", { tls: true, method: "PUT", body: { certificate: second.cert, key: second.key }, headers: { Authorization: `Bearer ${token}` } });
    expect(renewed.status, renewed.text).toBe(200);
    expect((await call(port, "/api/health", { tls: true })).name).toBe("second.example.com");
  });

  it("goes back to plain HTTP, keeps the certificate, and turns on again with it", async () => {
    const { app, port, door, ask } = await running();
    expect((await ask("DELETE", "/certificate")).body.error).toContain("Turn HTTPS off first");
    expect((await ask("POST", "/off")).body.https).toMatchObject({ on: false, certificate: { name: "nerdpoll.example.com" } });
    expect(door.secure).toBe(false);
    expect((await call(port, "/api/health")).status).toBe(200);
    await expect(call(port, "/api/health", { tls: true })).rejects.toThrow();
    expect((await call(port, "/api/auth/me", { cookie: cookieFor(app, true) })).status).toBe(401);
    const cookie = cookieFor(app);
    expect((await call(port, "/api/https/on", { method: "POST", cookie })).body.https).toMatchObject({ on: true });
    expect((await call(port, "/api/health", { tls: true })).status).toBe(200);
    await call(port, "/api/https/off", { tls: true, method: "POST", cookie: cookieFor(app, true) });
    expect((await call(port, "/api/https/certificate", { method: "DELETE", cookie: cookieFor(app) })).body.https).toMatchObject({ on: false, certificate: null });
    expect(app.ctx.db.get("SELECT 1 FROM https_identity")).toBeUndefined();
    expect(app.ctx.audit.page(0, 100, "https.").items.map((item) => item.action)).toEqual(["https.certificate_delete", "https.off", "https.on", "https.off", "https.on"]);
  });

  it("takes TLS 1.2 and 1.3, the second with a post-quantum key exchange, and nothing older", async () => {
    const { port } = await running();
    const handshake = (version: "TLSv1.1" | "TLSv1.2" | "TLSv1.3") =>
      new Promise<string>((resolve) => {
        const socket = tlsConnect({ host: "127.0.0.1", port, ca: ca.cert, minVersion: version, maxVersion: version, ciphers: "DEFAULT@SECLEVEL=0" }, () => {
          resolve(`${socket.getProtocol()} ${(socket.getEphemeralKeyInfo() as { name?: string }).name}`);
          socket.destroy();
        });
        socket.on("error", () => resolve("refused"));
      });
    expect(await handshake("TLSv1.3")).toBe("TLSv1.3 X25519MLKEM768");
    expect(await handshake("TLSv1.2")).toMatch(/^TLSv1\.2 /);
    expect(await handshake("TLSv1.1")).toBe("refused");
  });

  it("starts again with HTTPS on, never on plain HTTP with a key it cannot read, and with NERDPOLL_HTTPS=off on plain HTTP", async () => {
    const { app } = await running();
    await app.restart();
    const again = await openDoor(app);
    expect((await call(again.port, "/api/health", { tls: true })).status).toBe(200);

    app.ctx.config.https = "off";
    const held = await openDoor(app);
    expect((await call(held.port, "/api/health")).status).toBe(200);
    const cookie = cookieFor(app);
    expect((await call(held.port, "/api/https", { cookie })).body.https).toMatchObject({ on: false, heldOff: true, offByEnvironment: true, certificate: { name: "nerdpoll.example.com" } });
    // A new certificate is stored for the next start. This one stays on HTTP, and nobody is signed out.
    expect((await call(held.port, "/api/https", { method: "PUT", body: files(second), cookie })).body.https).toMatchObject({ on: false, heldOff: true, certificate: { name: "second.example.com" } });
    expect((await call(held.port, "/api/https", { cookie })).status).toBe(200);
    app.ctx.config.https = "auto";

    app.ctx.db.run("UPDATE https_identity SET private_key_enc = ?", [new SecretBox(Buffer.alloc(32, 1)).encrypt("x", "https_identity:1:private_key")]);
    expect(() => app.ctx.https.open(new FrontDoor(createApp(app.ctx)))).toThrow("NERDPOLL_HTTPS=off");
  });

  it("serves a key below OpenSSL's floor when the administrator says so, and a large one", async () => {
    const { port, ask } = await running();
    const small = issue({ key: { type: "rsa", bits: 1024 }, hash: "sha1" });
    expect((await ask("PUT", "", files(small))).status).toBe(400);
    expect((await ask("PUT", "", { ...files(small), anyway: true })).status).toBe(200);
    await expect(call(port, "/api/health", { tls: true })).rejects.toThrow();
    const cookie = cookieFor(test!, true);
    const lax = await new Promise<number>((resolve, reject) => secureRequest({ host: "127.0.0.1", port, path: "/api/https", method: "PUT", agent: false, ca: ca.cert, ciphers: "DEFAULT@SECLEVEL=0", headers: { Cookie: cookie, "Content-Type": "application/json" } }, (res) => resolve(res.resume().statusCode!)).on("error", reject).end(JSON.stringify(files(issue({ key: { type: "rsa", bits: 4096 }, hash: "sha512" })))));
    expect(lax).toBe(200);
    expect((await call(port, "/api/health", { tls: true })).status).toBe(200);
  });

  it("goes on with an expired certificate, never back to HTTP, and says so once at each stage", async () => {
    const { app, port } = await running();
    const { https } = app.ctx;
    const end = Date.parse(https.status().certificate!.notAfter);
    expect(https.expiryEvent()).toBeNull();
    const near = https.expiryEvent(end - 10 * DAY);
    expect(near).toMatchObject({ event: "crypto.certificate_expiring", text: expect.stringMatching(/^NerdPoll's own HTTPS certificate nerdpoll\.example\.com: expires \d{4}-\d\d-\d\d, in 10 days\./) });
    expect(https.expiryEvent(end - 9 * DAY)).toBeNull();
    expect(https.expiryEvent(end + DAY)?.text).toMatch(/: expired \d{4}/);
    expect(https.expiryEvent(end + 2 * DAY)).toBeNull();
    expect(https.status(end - 10 * DAY).certificate).toMatchObject({ expiring: true, expired: false, daysLeft: 10 });
    expect(https.status(end + DAY)).toMatchObject({ on: true, certificate: { expiring: false, expired: true, daysLeft: 0 } });
    expect((await call(port, "/api/health", { tls: true })).status).toBe(200);
  });

  it("drops a connection that says nothing useful, and answers garbage with nothing of the application", async () => {
    const { port } = await running();
    const talk = (bytes: Buffer) =>
      new Promise<string>((resolve) => {
        let got = "";
        const socket = connect(port, "127.0.0.1", () => socket.end(bytes));
        socket.on("data", (chunk: Buffer) => (got += chunk.toString("latin1")));
        socket.on("error", () => undefined);
        socket.on("close", () => resolve(got));
      });
    expect(await talk(Buffer.alloc(0))).toBe("");
    expect(await talk(Buffer.from([0x16, 0x03, 0x01, 0x00, 0x05, 1, 2, 3, 4, 5]))).not.toContain("HTTP");
    expect(await talk(Buffer.from("\x00\x01\x02 not http\r\n\r\n"))).toMatch(/^(HTTP\/1\.1 400|$)/);
    expect((await call(port, "/api/health", { tls: true })).status).toBe(200);
  });
});

describe("the routes by themselves", () => {
  it("turn it off, on, and forget it, with the state after each, and keep the metrics up to date", async () => {
    test = await makeTestApp();
    await adminAgent(test);
    const admin = () => request.agent(test!.app).set("Cookie", cookieFor(test!));
    expect((await admin().put("/api/https").send(files(first))).body.https.on).toBe(true);
    const metrics = (await admin().get("/api/metrics")).text;
    expect(metrics).toContain("nerdpoll_https_enabled 1\n");
    expect(metrics).toMatch(/nerdpoll_https_certificate_expiry_timestamp_seconds\{fingerprint="[0-9A-F:]{95}",subject="nerdpoll\.example\.com"\} \d{10}\n/);
    expect((await admin().post("/api/https/off").send()).body.https).toMatchObject({ on: false, certificate: { name: "nerdpoll.example.com" } });
    expect((await admin().post("/api/https/on").send()).body.https.on).toBe(true);
    expect((await admin().post("/api/https/off").send()).status).toBe(200);
    expect((await admin().delete("/api/https/certificate").send()).body.https).toMatchObject({ on: false, certificate: null, authorities: [{ used: false }] });
    expect((await admin().get("/api/metrics")).text).toContain("nerdpoll_https_enabled 0\n");
  });
});

describe("the trust store", () => {
  it("counts at once for what NerdPoll connects to, and not for crypto scans", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    // Another server with a certificate from the same CA: here a second NerdPoll.
    const elsewhere = new FrontDoor((_req, res) => res.end("hello"));
    doors.push(elsewhere);
    elsewhere.setKeys({ cert: first.cert, key: first.key });
    await new Promise<void>((resolve) => elsewhere.listen(0, "127.0.0.1", resolve));
    const { port } = elsewhere.address();
    const reach = async () => {
      try {
        return await (await fetch(`https://localhost:${port}/`)).text();
      } catch (error) {
        return (error as { cause?: { code?: string } }).cause?.code;
      }
    };
    const scan = async () => {
      const result = await netTlsAttempt("127.0.0.1", port, { servername: "localhost", minVersion: "TLSv1.3", maxVersion: "TLSv1.3" }, 3_000);
      return result.ok ? [result.trusted, result.trustError] : result;
    };
    const judged = await scan();
    expect(judged).toEqual([false, "UNABLE_TO_VERIFY_LEAF_SIGNATURE"]);
    expect(await reach()).toBe("UNABLE_TO_VERIFY_LEAF_SIGNATURE");
    expect((await admin.post("/api/https/authorities").send({ authorities: [ca.cert] })).body.added).toMatchObject([{ name: "Example Root CA" }]);
    expect(await reach()).toBe("hello");
    expect(await scan()).toEqual(judged);
    const id = ca.fingerprint256.replaceAll(":", "").toLowerCase();
    expect((await admin.delete(`/api/https/authorities/${id}`).send()).body.https.authorities).toEqual([]);
    expect((await admin.delete(`/api/https/authorities/${id}`).send()).status).toBe(404);
    // Node keeps a pooled connection that is open already; a new one is judged anew.
    elsewhere.closeAllConnections();
    await until("the trust to end", async () => (await reach()) === "UNABLE_TO_VERIFY_LEAF_SIGNATURE");
  });

  it("keeps the CA NerdPoll's own certificate leads to", async () => {
    test = await makeTestApp();
    await adminAgent(test);
    await test.ctx.https.install({ certificate: Buffer.from(first.cert), key: Buffer.from(first.key), authorities: [Buffer.from(ca.cert)] }, "localhost", "admin");
    expect(() => test!.ctx.https.distrust(ca.fingerprint256.replaceAll(":", "").toLowerCase())).toThrow("was signed by this CA");
  });
});

describe("in a cluster", () => {
  it("is each node's own: a slave and an HA master set theirs, and the copy never takes the master's", async () => {
    const main = await fixedMaster();
    const install = (each: { app: TestApp }, made: MadeCertificate) => each.app.ctx.https.install({ certificate: Buffer.from(made.cert), key: Buffer.from(made.key), authorities: [Buffer.from(ca.cert)] }, "localhost", "admin");
    await install(main, first);
    const helper = await slave(main, "poller2");
    expect((await helper.admin.put("/api/https").send(files(second))).status).toBe(200);

    // The HA master had a certificate before it took the master's secret key.
    const spare = await node({ key: Buffer.alloc(32, 9) });
    await install(spare, second);
    spare.app.ctx.config.clusterPort = await freePort();
    await spare.app.ctx.cluster.join(joinToken(main, "master"), "poller3", `127.0.0.1:${spare.app.ctx.config.clusterPort}`);
    await until("the copy", () => spare.app.ctx.networks !== undefined && spare.app.ctx.cluster.role === "standby" && spare.app.ctx.box.sameKey(main.app.ctx.box));
    expect(spare.app.ctx.https.status().certificate!.name).toBe("second.example.com");
    expect(main.app.ctx.https.status().certificate!.name).toBe("nerdpoll.example.com");
    await until("the copied secrets", () => unreadableSecrets(spare.app.ctx.db, spare.app.ctx.box).length === 0);
    const { port } = await openDoor(spare.app);
    expect((await call(port, "/api/health", { tls: true })).name).toBe("second.example.com");
    // An administrator can still change it there.
    const { token } = spare.app.ctx.sessions.create(spare.app.ctx.users.byUsername("admin")!.id, "session", "127.0.0.1", "test");
    expect((await call(port, "/api/https", { tls: true, method: "PUT", body: files(first), cookie: `__Host-nerdpoll_session=${token}` })).status).toBe(200);
  });
});

describe("NERDPOLL_HTTPS", () => {
  it("is off or auto: HTTPS itself is turned on in the app", () => {
    expect([loadConfig({}).https, loadConfig({ NERDPOLL_HTTPS: "auto" }).https, loadConfig({ NERDPOLL_HTTPS: "Off" }).https]).toEqual(["auto", "auto", "off"]);
    expect(() => loadConfig({ NERDPOLL_HTTPS: "on" })).toThrow("Turn HTTPS on in the app");
  });
});
