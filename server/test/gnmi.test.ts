// gNMI transport, seam, and credential (#155). A fake gNMI device on 127.0.0.1 (fakeGnmi.ts) stands in for every
// device: over TLS with certificates made in memory (certs.ts), or plain text. No test dials a device's address.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { GNMI_EXT_PROTO, GNMI_PROTO } from "../src/discovery/gnmiProto.js";
import {
  decodeTypedValue,
  GNMI_METHODS,
  GnmiError,
  gnmiPathString,
  gnmiReadOnlyService,
  grpcGnmiClient,
  parseGnmiPath,
  redirectGnmiFactory,
  updatesOf,
  type GnmiCredential,
} from "../src/discovery/gnmi.js";
import { makeCertificate } from "./certs.js";
import { startFakeGnmi, type FakeGnmi } from "./fakeGnmi.js";
import { adminAgent, makeTestApp, userAgent, type TestApp } from "./helpers.js";

const ca = makeCertificate({ commonName: "Example gNMI CA", organization: "Example", isCa: true, key: { type: "ec", curve: "P-256" } });
const leaf = makeCertificate({ commonName: "leaf1.example.com", dnsNames: ["leaf1.example.com"], ipAddresses: ["192.0.2.31"], issuer: ca });
const otherCa = makeCertificate({ commonName: "Some Other CA", isCa: true, key: { type: "ec", curve: "P-256" } });
const clientCa = makeCertificate({ commonName: "Example Client CA", isCa: true, key: { type: "ec", curve: "P-256" } });
const client = makeCertificate({ commonName: "nerdpoll.example.com", issuer: clientCa });

const DEVICE = {
  username: "gnmi-reader",
  password: "placeholder-gnmi-pass",
  paths: {
    "/system/state": { "openconfig-system:hostname": "leaf1", "openconfig-system:software-version": "4.32.1F" },
    "/interfaces/interface[name=Ethernet1/1]/state": { "openconfig-interfaces:oper-status": "UP", "openconfig-interfaces:mtu": 9214 },
  },
};

const credential = (over: Partial<GnmiCredential> = {}): GnmiCredential => ({
  id: 1,
  name: "Lab gNMI",
  kind: "gnmi",
  username: DEVICE.username,
  password: DEVICE.password,
  caCertificate: ca.cert,
  clientCertificate: "",
  clientKey: null,
  passphrase: null,
  tlsServerName: "",
  plaintext: false,
  ...over,
});
const target = { host: "192.0.2.31", port: 9339, timeoutMs: 3000 };

const servers: FakeGnmi[] = [];
let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
  await Promise.all(servers.splice(0).map((server) => server.close()));
});
async function fake(device: Parameters<typeof startFakeGnmi>[0] = DEVICE, tls: Parameters<typeof startFakeGnmi>[1] = { leaf }) {
  const server = await startFakeGnmi(device, tls);
  servers.push(server);
  return server;
}
const local = (server: FakeGnmi) => ({ host: "127.0.0.1", port: server.port });

async function failure(promise: Promise<unknown>): Promise<GnmiError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(GnmiError);
  return error as GnmiError;
}

describe("gNMI (#155)", () => {
  it("carries the vendored protos unchanged", () => {
    expect(GNMI_PROTO).toBe(readFileSync(new URL("../proto/gnmi/gnmi.proto", import.meta.url), "utf8"));
    expect(GNMI_EXT_PROTO).toBe(readFileSync(new URL("../proto/gnmi_ext/gnmi_ext.proto", import.meta.url), "utf8"));
  });

  it("is read-only: the client's service has only Capabilities and Get, and a device sees nothing else", async () => {
    expect(GNMI_METHODS).toEqual(["Capabilities", "Get"]);
    expect(Object.keys(gnmiReadOnlyService())).toEqual(["Capabilities", "Get"]);
    expect(Object.values(gnmiReadOnlyService()).map((method) => method.path)).toEqual(["/gnmi.gNMI/Capabilities", "/gnmi.gNMI/Get"]);
    const gnmi = grpcGnmiClient(target, credential(), local(await fake()));
    expect(Object.keys(gnmi).sort()).toEqual(["capabilities", "close", "get"]);
    // The source never names Set or Subscribe as a call, and never turns certificate checks off.
    const source = readFileSync(new URL("../src/discovery/gnmi.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/\/gnmi\.gNMI\/(Set|Subscribe)|SetRequest|SubscribeRequest/);
    expect(source).not.toMatch(/rejectUnauthorized|checkServerIdentity|NODE_TLS_REJECT_UNAUTHORIZED/);
    await gnmi.capabilities();
    await gnmi.get(["/system/state"], "JSON_IETF");
    gnmi.close();
    expect(servers[0]!.calls.map((call) => call.method)).toEqual(["Capabilities", "Get"]);
  });

  it("reads gNMI paths with keys, and writes them back", () => {
    expect(parseGnmiPath("/interfaces/interface[name=Ethernet1/1]/state")).toEqual([
      { name: "interfaces", key: {} },
      { name: "interface", key: { name: "Ethernet1/1" } },
      { name: "state", key: {} },
    ]);
    expect(parseGnmiPath("network-instances/network-instance[name=default]/protocols/protocol[identifier=BGP][name=BGP]")[3]).toEqual({
      name: "protocol",
      key: { identifier: "BGP", name: "BGP" },
    });
    const odd = [{ name: "a", key: { k: "x]y\\z=w" } }];
    expect(gnmiPathString(odd)).toBe("/a[k=x\\]y\\\\z=w]");
    expect(parseGnmiPath(gnmiPathString(odd))).toEqual(odd);
    expect(() => parseGnmiPath("/a[k=v")).toThrow(GnmiError);
    expect(() => parseGnmiPath("/a//b")).toThrow("empty element");
  });

  it("decodes each kind of typed value", () => {
    expect(decodeTypedValue({ value: "json_ietf_val", json_ietf_val: Buffer.from('{"a":1}') })).toEqual({ a: 1 });
    expect(decodeTypedValue({ value: "string_val", string_val: "up" })).toBe("up");
    expect(decodeTypedValue({ value: "uint_val", uint_val: "18446744073709551615" })).toBe("18446744073709551615");
    expect(decodeTypedValue({ value: "int_val", int_val: "-3" })).toBe(-3);
    expect(decodeTypedValue({ value: "bool_val", bool_val: true })).toBe(true);
    expect(decodeTypedValue({ value: "decimal_val", decimal_val: { digits: "1234", precision: 2 } })).toBe(12.34);
    expect(decodeTypedValue({ value: "leaflist_val", leaflist_val: { element: [{ value: "string_val", string_val: "a" }, { value: "uint_val", uint_val: "2" }] } })).toEqual(["a", 2]);
    expect(decodeTypedValue({ value: "any_val", any_val: {} })).toBeNull();
    expect(() => decodeTypedValue({ value: "json_val", json_val: Buffer.from("{nope") })).toThrow("does not parse");
    expect(
      updatesOf({ notification: [{ prefix: { elem: [{ name: "system" }] }, update: [{ path: { elem: [{ name: "state" }] }, val: { value: "string_val", string_val: "x" } }] }] }),
    ).toEqual([{ path: "/system/state", value: "x" }]);
  });

  it("asks a device's capabilities and gets its paths over TLS, signing in with the user name and password", async () => {
    const server = await fake();
    const gnmi = grpcGnmiClient(target, credential(), local(server));
    expect(await gnmi.capabilities()).toMatchObject({ version: "0.10.0", encodings: ["JSON", "JSON_IETF", "PROTO"], tls: true });
    expect((await gnmi.capabilities()).models).toContainEqual({ name: "openconfig-interfaces", organization: "OpenConfig working group", version: "3.7.1" });
    expect(await gnmi.get(["/system/state", "/interfaces"], "JSON_IETF")).toEqual([
      { path: "/system/state", value: DEVICE.paths["/system/state"] },
      { path: "/interfaces/interface[name=Ethernet1/1]/state", value: DEVICE.paths["/interfaces/interface[name=Ethernet1/1]/state"] },
    ]);
    gnmi.close();
    expect(server.calls.at(-1)).toMatchObject({ method: "Get", paths: ["/system/state", "/interfaces"], encoding: "JSON_IETF", username: "gnmi-reader" });
    // A path the device has no data for is the device's error, in words.
    const again = grpcGnmiClient(target, credential(), local(server));
    expect((await failure(again.get(["/lldp"], "JSON_IETF"))).message).toBe("192.0.2.31:9339 did not take the request: no data at /lldp");
    again.close();
  });

  it("checks the device's certificate: against the CA, and for the device's own name or the credential's TLS name", async () => {
    const server = await fake();
    const untrusted = await failure(grpcGnmiClient(target, credential({ caCertificate: otherCa.cert }), local(server)).capabilities());
    expect(untrusted.kind).toBe("tls");
    expect(untrusted.message).toMatch(/^The TLS handshake with 192\.0\.2\.31:9339 failed: /);
    // With no CA, only the system's trusted roots count: a private CA's certificate does not verify.
    expect((await failure(grpcGnmiClient(target, credential({ caCertificate: "" }), local(server)).capabilities())).kind).toBe("tls");
    // The certificate names 192.0.2.31 and leaf1.example.com, so another address does not pass ...
    expect((await failure(grpcGnmiClient({ ...target, host: "192.0.2.32" }, credential(), local(server)).capabilities())).kind).toBe("tls");
    // ... unless the credential names a TLS name the certificate holds.
    const named = grpcGnmiClient({ ...target, host: "192.0.2.32" }, credential({ tlsServerName: "leaf1.example.com" }), local(server));
    expect((await named.capabilities()).tls).toBe(true);
    named.close();
    expect((await failure(grpcGnmiClient(target, credential({ tlsServerName: "spine1.example.com" }), local(server)).capabilities())).kind).toBe("tls");
  });

  it("talks plain text only when the credential says so, and says which side expected TLS", async () => {
    const plain = await fake(DEVICE, "plaintext");
    const ok = grpcGnmiClient(target, credential({ plaintext: true, caCertificate: "" }), local(plain));
    expect((await ok.capabilities()).tls).toBe(false);
    ok.close();
    // TLS to a plain-text device fails in the handshake.
    expect((await failure(grpcGnmiClient(target, credential(), local(plain)).capabilities())).kind).toBe("tls");
    // Plain text to a TLS device gets no gNMI answer.
    const tls = await fake();
    const wrong = await failure(grpcGnmiClient({ ...target, timeoutMs: 1500 }, credential({ plaintext: true, caCertificate: "" }), local(tls)).capabilities());
    expect(["unreachable", "timeout", "failed"]).toContain(wrong.kind);
  });

  it("says when the user name or password is wrong, the device is slow, or nothing listens", async () => {
    const server = await fake();
    const refused = await failure(grpcGnmiClient(target, credential({ password: "placeholder-wrong" }), local(server)).capabilities());
    expect(refused).toMatchObject({ kind: "auth", message: "192.0.2.31:9339 refused the user name or password: authentication failed" });
    expect(refused.message).not.toContain("placeholder");
    const slow = await fake({ ...DEVICE, delayMs: 1500 });
    expect(await failure(grpcGnmiClient({ ...target, timeoutMs: 300 }, credential(), local(slow)).capabilities())).toMatchObject({
      kind: "timeout",
      message: "No gNMI answer from 192.0.2.31:9339 within 0 seconds.",
    });
    const closed = await fake();
    const port = closed.port;
    await closed.close();
    servers.splice(servers.indexOf(closed), 1);
    expect((await failure(grpcGnmiClient(target, credential(), { host: "127.0.0.1", port }).capabilities())).kind).toMatch(/refused|unreachable/);
    // The redirect for tests and the lab refuses an address it does not know, without dialing it.
    const unknown = redirectGnmiFactory({})(target, credential());
    expect(await failure(unknown.capabilities())).toMatchObject({ kind: "refused", message: "Nothing answers gNMI at 192.0.2.31:9339: the connection was refused." });
  });

  it("signs in with a client certificate for mutual TLS, its key decrypted with its passphrase", async () => {
    const server = await fake({ paths: DEVICE.paths }, { leaf, clientCa });
    const without = await failure(grpcGnmiClient(target, credential({ username: "", password: null }), local(server)).capabilities());
    expect(["tls", "unreachable"]).toContain(without.kind);
    const encrypted = client.privateKey.export({ format: "pem", type: "pkcs8", cipher: "aes-256-cbc", passphrase: "placeholder-passphrase" }) as string;
    const mutual = grpcGnmiClient(target, credential({ username: "", password: null, clientCertificate: client.cert, clientKey: encrypted, passphrase: "placeholder-passphrase" }), local(server));
    expect((await mutual.capabilities()).tls).toBe(true);
    mutual.close();
    expect(server.calls.at(-1)).toMatchObject({ method: "Capabilities", clientCertificate: true, username: "" });
    const badPass = grpcGnmiClient(target, credential({ clientCertificate: client.cert, clientKey: encrypted, passphrase: "placeholder-wrong" }), local(server));
    expect(await failure(badPass.capabilities())).toMatchObject({ kind: "invalid", message: "The credential's client key could not be read. Check the key and its passphrase." });
  });
});

describe("gNMI credentials (#155)", () => {
  it("are stored encrypted, shown without their secrets, and tested by reading Capabilities", async () => {
    const server = await fake();
    test = await makeTestApp({ gnmiFactory: redirectGnmiFactory({ "192.0.2.31": { 9339: server.port } }) });
    const admin = await adminAgent(test);
    const created = await admin
      .post("/api/credentials")
      .send({ kind: "gnmi", name: "Lab gNMI", username: DEVICE.username, caCertificate: ca.cert, secrets: { secret: DEVICE.password } });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.credential.id as number;
    expect(created.body.credential).toMatchObject({
      kind: "gnmi",
      username: "gnmi-reader",
      gnmi: { caCertificate: ca.cert.trim(), clientCertificate: "", tlsServerName: "", plaintext: false },
      has: { secret: true, privateKey: false, passphrase: false },
    });
    expect(JSON.stringify(created.body)).not.toContain(DEVICE.password);
    const stored = test.ctx.db.get<{ secret_enc: string; gnmi_ca: string }>("SELECT secret_enc, gnmi_ca FROM credentials WHERE id = ?", [id])!;
    expect(stored.secret_enc).not.toContain(DEVICE.password);
    expect(test.ctx.credentials.resolve(id)).toMatchObject({ kind: "gnmi", password: DEVICE.password, caCertificate: ca.cert.trim() });

    const tested = await admin.post(`/api/credentials/${id}/test`).send({ host: "192.0.2.31" });
    expect(tested.body).toEqual({
      ok: true,
      message: "gNMI answered: version 0.10.0, 6 models (5 OpenConfig).",
      details: {
        transport: "TLS, the certificate checked against the credential's CA",
        "gNMI version": "0.10.0",
        encodings: "JSON, JSON_IETF, PROTO",
        models:
          "openconfig-interfaces 3.7.1, openconfig-lldp 0.2.1, openconfig-network-instance 4.4.1, openconfig-platform 0.24.0, openconfig-system 2.1.0, example-vendor-extensions 1.0.0",
      },
    });
    expect(server.calls.map((call) => call.method)).toEqual(["Capabilities"]);
    const elsewhere = await admin.post(`/api/credentials/${id}/test`).send({ host: "192.0.2.31", port: 57400 });
    expect(elsewhere.body).toEqual({
      ok: false,
      message: "Nothing answers gNMI at 192.0.2.31:57400: the connection was refused. Check the port (9339, 57400, and 6030 are common) and that gNMI is turned on.",
    });
    expect((await admin.post(`/api/credentials/${id}/test`).send({})).body.error).toBe("host: Enter the device address or host name to test against.");

    // A field left out keeps its value; a wrong password is reported as such, without the password.
    const renamed = await admin.put(`/api/credentials/${id}`).send({ kind: "gnmi", name: "Lab gNMI renamed", secrets: { secret: "placeholder-wrong-pass" } });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(renamed.body.credential).toMatchObject({ name: "Lab gNMI renamed", username: "gnmi-reader", gnmi: { caCertificate: ca.cert.trim() } });
    const wrong = await admin.post(`/api/credentials/${id}/test`).send({ host: "192.0.2.31" });
    expect(wrong.body.message).toBe(
      "192.0.2.31:9339 refused the user name or password: authentication failed. Check the user name and password, and the user's gNMI access on the device.",
    );
    expect(test.ctx.audit.page(0, 5, "credential.update").items[0]).toMatchObject({ target: "Lab gNMI renamed", detail: "secrets changed: secret" });

    // A viewer sees that it exists, never how it connects.
    const { agent: viewer } = await userAgent(test, admin);
    expect((await viewer.get("/api/credentials")).body.items).toContainEqual({ id, name: "Lab gNMI renamed", kind: "gnmi", description: "" });
    expect((await viewer.get(`/api/credentials/${id}`)).status).toBe(403);
  });

  it("refuses what cannot work: no sign-in, a certificate that is not one, a key that is not the certificate's, or plain text with TLS settings", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const post = (body: Record<string, unknown>) => admin.post("/api/credentials").send({ kind: "gnmi", name: "Bad", ...body });
    expect((await post({})).body.error).toBe("username: Enter the gNMI user name, or a client certificate and key for mutual TLS.");
    expect((await post({ username: "reader" })).body.error).toBe("secrets.secret: Enter the password for the user name.");
    expect((await post({ username: "reader", caCertificate: "not a certificate", secrets: { secret: "pw" } })).body.error).toMatch(/^caCertificate: The CA certificate must be one or more PEM certificates/);
    expect((await post({ username: "reader", caCertificate: `${ca.cert}\nextra`, secrets: { secret: "pw" } })).body.error).toMatch(/^caCertificate: /);
    expect((await post({ clientCertificate: client.cert })).body.error).toBe("gnmi.clientCertificate: Mutual TLS needs both the client certificate and its key.");
    expect((await post({ clientCertificate: client.cert, secrets: { privateKey: leaf.key } })).body.error).toBe("secrets.privateKey: The client key does not belong to the client certificate.");
    expect((await post({ username: "reader", plaintext: true, caCertificate: ca.cert, secrets: { secret: "pw" } })).body.error).toBe(
      "gnmi.plaintext: A credential without TLS has no CA or client certificate. Turn plain text off, or remove them.",
    );
    expect((await post({ username: "reader", tlsServerName: "bad name!", secrets: { secret: "pw" } })).body.error).toMatch(/^tlsServerName: The TLS name is a host name/);
    expect((await post({ username: "reader", insecure: true, secrets: { secret: "pw" } })).status).toBe(400);
    const mutual = await post({ clientCertificate: client.cert, tlsServerName: "leaf1.example.com", secrets: { privateKey: client.key } });
    expect(mutual.status, JSON.stringify(mutual.body)).toBe(201);
    expect(mutual.body.credential).toMatchObject({ username: "", gnmi: { clientCertificate: client.cert.trim(), tlsServerName: "leaf1.example.com" }, has: { privateKey: true } });
    expect(JSON.stringify(mutual.body)).not.toContain("PRIVATE KEY");
  });
});
