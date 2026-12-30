// A certificate signing request (#278): NerdPoll makes the key and the request, a CA signs it, and the key never leaves. Every connection is to 127.0.0.1.
import { createPrivateKey, createPublicKey, verify } from "node:crypto";
import { get as secureGet } from "node:https";
import request from "supertest";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { signingRequest } from "../src/https/csr.js";
import { FrontDoor } from "../src/https/door.js";
import { rekeyIdentity } from "../src/https/store.js";
import { trustAuthorities } from "../src/https/trust.js";
import { rotateSecrets, unreadableSecrets } from "../src/security/keys.js";
import { child, children, oidOf, readDer } from "../src/security/derRead.js";
import { SecretBox } from "../src/security/secretBox.js";
import { makeCertificate, signRequest, type CertificateOptions, type MadeCertificate } from "./certs.js";
import { adminAgent, apiToken, makeTestApp, userAgent, type TestApp } from "./helpers.js";

const NAMES = ["nerdpoll.example.com", "192.0.2.10", "2001:db8::10", "127.0.0.1"];
const SUBJECT = { organization: "Example Networks", unit: "Lab", city: "Zürich", state: "ZH", country: "CH" };
const NOTHING = { organization: "", unit: "", city: "", state: "", country: "" };
let ca: MadeCertificate;
let other: MadeCertificate;
beforeAll(() => {
  ca = makeCertificate({ commonName: "Example Root CA", isCa: true });
  other = makeCertificate({ commonName: "other.example.com", dnsNames: NAMES.slice(0, 1), ipAddresses: NAMES.slice(1), usage: "server", issuer: ca });
});

let test: TestApp | undefined;
let door: FrontDoor | undefined;
afterEach(async () => {
  door?.closeAllConnections();
  door?.close();
  door = undefined;
  await test?.close();
  test = undefined;
  trustAuthorities([]);
});

type Admin = Awaited<ReturnType<typeof adminAgent>>;
type Waiting = { names: string[]; subject: typeof SUBJECT; key: string; csr: string; createdBy: string };
const waiting = async (admin: Admin) => (await admin.get("/api/https")).body.https.request as Waiting | null;
const signed = (csr: string, options: Partial<CertificateOptions> = {}) => signRequest(csr, ca, { commonName: NAMES[0]!, dnsNames: NAMES.slice(0, 1), ipAddresses: NAMES.slice(1), ...options }).cert;
const rows = (app: TestApp) => app.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM https_request")!.n;

async function asked(body: object = {}) {
  test = await makeTestApp();
  const admin = await adminAgent(test);
  const made = await admin.post("/api/https/request").send({ names: NAMES, key: "ec-256", ...body });
  expect(made.status, made.text).toBe(201);
  return { app: test, admin, made, csr: made.body.https.request.csr as string };
}

describe("a signing request", () => {
  it("is signed with its own key, and asks for every name, for each kind of key", async () => {
    for (const [kind, digest] of [["rsa-2048", "sha256"], ["rsa-4096", "sha256"], ["ec-256", "sha256"], ["ec-384", "sha384"]] as const) {
      const { csr, publicKey } = await signingRequest(NAMES, kind, SUBJECT);
      expect(csr).toMatch(/^-----BEGIN CERTIFICATE REQUEST-----\n/);
      const [info, , signature] = children(readDer(Buffer.from(csr.replace(/-----[A-Z ]+-----|\s/g, ""), "base64")));
      expect(createPublicKey({ key: child(info!, 2).raw, format: "der", type: "spki" }).equals(publicKey), kind).toBe(true);
      // A bit string starts with how many bits are unused.
      expect(verify(digest, info!.raw, publicKey, signature!.content.subarray(1)), kind).toBe(true);
      const subject = children(child(info!, 1)).map((part) => [oidOf(child(child(part, 0), 0)), child(child(part, 0), 1).content.toString("utf8")]);
      expect(subject).toEqual([["2.5.4.6", "CH"], ["2.5.4.8", "ZH"], ["2.5.4.7", "Zürich"], ["2.5.4.10", "Example Networks"], ["2.5.4.11", "Lab"], ["2.5.4.3", "nerdpoll.example.com"]]);
      const wanted = child(child(child(info!, 3, 0xa0), 0), 1);
      const names = children(child(wanted, 0)).find((item) => oidOf(child(item, 0)) === "2.5.29.17")!;
      expect(children(readDer(child(names, 1).content)).map((item) => (item.tag === 0x82 ? item.content.toString() : item.content.toString("hex")))).toEqual(["nerdpoll.example.com", "c000020a", "20010db8000000000000000000000010", "7f000001"]);
    }
  });

  it("names only the common name when nothing else was given", async () => {
    const { csr } = await signingRequest(NAMES, "ec-256", NOTHING);
    expect(children(child(child(readDer(Buffer.from(csr.replace(/-----[A-Z ]+-----|\s/g, ""), "base64")), 0), 1))).toHaveLength(1);
  });
});

describe("making and discarding one", () => {
  it("keeps the key encrypted and out of every answer, and leaves HTTPS alone", async () => {
    const { app, admin, made, csr } = await asked(SUBJECT);
    expect(made.body.https).toMatchObject({ on: false, certificate: null, authorities: [], request: { names: NAMES, subject: SUBJECT, key: "EC P-256", createdBy: "admin" } });
    const row = app.ctx.db.get<{ private_key_enc: string }>("SELECT private_key_enc FROM https_request")!;
    expect(row.private_key_enc).not.toContain("PRIVATE KEY");
    const file = await admin.get("/api/https/request").buffer(true).parse((res, done) => {
      let text = "";
      res.on("data", (chunk) => (text += chunk));
      res.on("end", () => done(null, text));
    });
    expect(file.headers["content-disposition"]).toBe('attachment; filename="nerdpoll.example.com.csr"');
    expect(file.body).toBe(csr);
    for (const text of [made.text, file.body as string, (await admin.get("/api/https")).text, (await admin.get("/api/audit-log")).text]) {
      expect(text).not.toContain("PRIVATE KEY");
      expect(text).not.toContain(row.private_key_enc);
    }
    expect(app.ctx.audit.page(0, 1, "https.").items).toMatchObject([{ action: "https.request", target: "nerdpoll.example.com", detail: expect.stringContaining("EC P-256, for nerdpoll.example.com, 192.0.2.10") }]);
  });

  it("does not replace one that waits: it must be discarded first", async () => {
    const { app, admin, csr } = await asked();
    const again = await admin.post("/api/https/request").send({ names: ["second.example.com"], key: "ec-256" });
    expect(again).toMatchObject({ status: 409, body: { error: expect.stringContaining("Discard it first") } });
    expect((await waiting(admin))!.csr).toBe(csr);
    const gone = await admin.delete("/api/https/request").send();
    expect(gone).toMatchObject({ status: 200, body: { https: { request: null, on: false } } });
    expect(rows(app)).toBe(0);
    expect((await admin.delete("/api/https/request").send()).status).toBe(404);
    expect((await admin.get("/api/https/request")).status).toBe(404);
    expect(app.ctx.audit.page(0, 1, "https.").items).toMatchObject([{ action: "https.request_delete", target: "nerdpoll.example.com" }]);
    // The certificate of the one before no longer fits, and nothing says otherwise.
    expect((await admin.post("/api/https/check").send({ certificate: signed(csr), authorities: [ca.cert], signed: true })).status).toBe(409);
    expect((await admin.post("/api/https/request").send({ names: ["second.example.com"], key: "ec-256" })).status).toBe(201);
  });

  it("refuses what no certificate can hold, and anyone who is no administrator", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const make = (body: object) => admin.post("/api/https/request").send({ names: NAMES, key: "ec-256", ...body });
    expect((await make({ names: ["two words"] })).body.error).toBe("two words is not a host name or an address.");
    for (const body of [{ names: [] }, { key: "ed25519" }, { country: "CHE" }, { country: "C1" }, { organization: "x".repeat(65) }, { city: "a\nb" }, { privateKey: "x" }]) expect((await make(body)).status, JSON.stringify(body)).toBe(400);
    expect(rows(test)).toBe(0);
    const { agent: viewer } = await userAgent(test, admin);
    const { secret } = await apiToken(test, admin, "scan");
    for (const method of ["get", "post", "delete"] as const) {
      expect((await viewer[method]("/api/https/request").send({})).status, method).toBe(403);
      expect((await request(test.app)[method]("/api/https/request").set("Authorization", `Bearer ${secret}`).send({})).status, method).toBe(403);
      expect((await request(test.app)[method]("/api/https/request").send({})).status, method).toBe(401);
    }
    // Lower case and spaces are how people type it.
    expect((await make({ country: " ch ", organization: " Example Networks " })).body.https.request.subject).toEqual({ ...NOTHING, country: "CH", organization: "Example Networks" });
  });
});

describe("the signed certificate", () => {
  it("turns HTTPS on without a private key, and the request is gone", async () => {
    const { app, admin, csr } = await asked();
    door = new FrontDoor(createApp(app.ctx));
    app.ctx.https.open(door);
    await new Promise<void>((resolve) => door!.listen(0, "127.0.0.1", resolve));
    const body = { certificate: signed(csr), authorities: [ca.cert], signed: true };
    const check = (await admin.post("/api/https/check").send(body)).body.check;
    expect(check).toMatchObject({ ok: true, problems: [], refusals: [], warnings: [], certificate: { names: NAMES, key: "EC P-256" } });
    expect(rows(app)).toBe(1);
    const on = await admin.put("/api/https").send(body);
    expect(on.status, on.text).toBe(200);
    expect(on.body.https).toMatchObject({ on: true, request: null, certificate: { name: "nerdpoll.example.com", generated: false, chain: [{ name: "Example Root CA" }] } });
    expect(rows(app)).toBe(0);
    expect(app.ctx.audit.page(0, 1, "https.").items[0]!.detail).toContain("made from the signing request");
    const { port } = door.address() as { port: number };
    const status = await new Promise((resolve, reject) => secureGet({ host: "127.0.0.1", port, path: "/api/health", ca: ca.cert, agent: false }, (res) => (res.resume(), resolve(res.statusCode))).on("error", reject));
    expect(status).toBe(200);
  });

  it("installs the certificate and forgets the request together, or neither", async () => {
    const { app, admin, csr } = await asked();
    app.ctx.db.run("CREATE TRIGGER stuck BEFORE DELETE ON https_request BEGIN SELECT RAISE(ABORT, 'stuck'); END");
    const body = { certificate: signed(csr), authorities: [ca.cert], signed: true };
    expect((await admin.put("/api/https").send(body)).status).toBe(500);
    expect((await admin.get("/api/https")).body.https).toMatchObject({ on: false, certificate: null, authorities: [], request: { csr } });
    app.ctx.db.run("DROP TRIGGER stuck");
    expect((await admin.put("/api/https").send(body)).status).toBe(200);
  });

  it("must have the request's key: another is refused, says why, and the request keeps waiting", async () => {
    const { app, admin, csr } = await asked();
    for (const body of [{ certificate: other.cert }, { certificate: other.cert, key: other.key }]) {
      const refused = await admin.put("/api/https").send({ ...body, authorities: [ca.cert], signed: true });
      expect(refused).toMatchObject({ status: 400, body: { error: expect.stringMatching(/^The certificate other\.example\.com belongs to another key/), details: { problems: [{ field: "certificate" }] } } });
    }
    const swapped = (await admin.post("/api/https/check").send({ certificate: ca.cert, authorities: [signed(csr)], signed: true })).body.check;
    expect(swapped).toMatchObject({ ok: false, problems: [{ field: "certificate", text: expect.stringContaining("the wrong way round") }] });
    expect((await admin.put("/api/https").send({ certificate: csr, signed: true })).body.error).toContain("Send it to your CA");
    expect((await admin.put("/api/https").send({ certificate: signed(csr, { notBefore: new Date(Date.now() - 9e8), notAfter: new Date(Date.now() - 1e8) }), authorities: [ca.cert], signed: true })).body.error).toContain("expired");
    expect((await admin.put("/api/https").send({ certificate: signed(csr), signed: true })).body.details.problems).toMatchObject([{ field: "authorities" }]);
    expect((await admin.get("/api/https")).body.https).toMatchObject({ on: false, certificate: null, request: { csr } });
    expect(rows(app)).toBe(1);
  });

  it("is taken with a warning when the CA left out names, but not for one a wildcard covers", async () => {
    const { admin, csr } = await asked({ names: ["nerdpoll.example.com", "poller.example.com", "192.0.2.10"] });
    const check = async (dnsNames: string[]) => (await admin.post("/api/https/check").send({ certificate: signed(csr, { dnsNames, ipAddresses: ["127.0.0.1"] }), authorities: [ca.cert], signed: true })).body.check;
    expect(await check(["nerdpoll.example.com"])).toMatchObject({ ok: true, refusals: [], warnings: ["Your CA left out names that the request asked for: poller.example.com, 192.0.2.10. Browsers will warn there."] });
    expect((await check(["*.example.com"])).warnings).toEqual(["Your CA left out names that the request asked for: 192.0.2.10. Browsers will warn there."]);
    const on = await admin.put("/api/https").send({ certificate: signed(csr, { ipAddresses: ["127.0.0.1"] }), authorities: [ca.cert], signed: true });
    expect(on).toMatchObject({ status: 200, body: { warnings: [expect.stringContaining("poller.example.com")], https: { on: true, request: null } } });
  });

  it("fits without saying that it is signed, and a certificate with a key of its own works while the request waits", async () => {
    const { app, admin, csr } = await asked();
    // On plain HTTP all along, so nobody is signed out in between.
    app.ctx.config.https = "off";
    // Without its key, another certificate still asks for it.
    expect((await admin.post("/api/https/check").send({ certificate: other.cert, authorities: [ca.cert] })).body.check.problems).toMatchObject([{ field: "key" }]);
    expect((await admin.put("/api/https").send({ certificate: other.cert, key: other.key, authorities: [ca.cert] })).body.https).toMatchObject({ heldOff: true, certificate: { name: "other.example.com" }, request: { csr } });
    expect((await admin.post("/api/https/generate").send({ names: ["localhost"], key: "ec-256" })).body.https).toMatchObject({ certificate: { generated: true }, request: { csr } });
    expect(rows(app)).toBe(1);
    expect((await admin.put("/api/https").send({ certificate: signed(csr) })).body.https).toMatchObject({ certificate: { name: "nerdpoll.example.com", generated: false }, request: null });
  });
});

describe("the key of a request", () => {
  const readable = (app: TestApp, box: SecretBox) => {
    const row = app.ctx.db.get<{ private_key_enc: string; public_key: string }>("SELECT private_key_enc, public_key FROM https_request")!;
    return createPublicKey(createPrivateKey(box.decrypt(row.private_key_enc, "https_request:1:private_key"))).equals(createPublicKey(row.public_key));
  };

  it("survives a restart and a key rotation", async () => {
    const { app, csr } = await asked();
    await app.restart();
    expect(app.ctx.https.status().request!.csr).toBe(csr);
    expect(readable(app, app.ctx.box)).toBe(true);
    const next = new SecretBox(Buffer.alloc(32, 5));
    rotateSecrets(app.ctx.db, app.ctx.box, next);
    expect(unreadableSecrets(app.ctx.db, next)).toEqual([]);
    expect(readable(app, next)).toBe(true);
  });

  it("goes under the master's secret key when an HA master takes that over", async () => {
    const { app } = await asked();
    const next = new SecretBox(Buffer.alloc(32, 6));
    rekeyIdentity(app.ctx.db, app.ctx.box, next);
    expect(readable(app, next)).toBe(true);
  });

  it("says what to do when it was saved with another secret key", async () => {
    const { app, admin, csr } = await asked();
    app.ctx.db.run("UPDATE https_request SET private_key_enc = ?", [new SecretBox(Buffer.alloc(32, 1)).encrypt("x", "https_request:1:private_key")]);
    const refused = await admin.put("/api/https").send({ certificate: signed(csr), authorities: [ca.cert], signed: true });
    expect(refused).toMatchObject({ status: 400, body: { error: expect.stringContaining("Discard the request and create a new one.") } });
  });
});
